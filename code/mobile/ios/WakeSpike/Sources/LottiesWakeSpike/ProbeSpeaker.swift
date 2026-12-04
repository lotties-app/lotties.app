import AVFoundation
import LottiesWakeSpikeCore

/// One spoken sentence of the T10 probe (docs/design/51-wake-word.md section 17.4, P0 item a), measured as times and
/// counts. Two ways, as D7 plans:
/// - `write`: `AVSpeechSynthesizer.write` renders the sentence into PCM buffers (often 22,050 Hz, Float32 or Int16,
///   whatever the voice gives); each buffer is copied on the synthesizer's own thread and handed to the main thread;
///   the end is the zero-length buffer (or the delegate's didFinish after a short grace, whichever comes first); then
///   everything is converted to the player node's format (the recording engine's output rate) and scheduled on that
///   node with `.dataPlayedBack` callbacks. "Spoken to its end" = every scheduled buffer reported played back while the
///   same engine kept running.
/// - `speak` (the control): `AVSpeechSynthesizer.speak`, judged by the delegate (didStart, didPause, didFinish,
///   didCancel).
/// Every step has a watchdog (`ProbeTimings`), so an attempt always ends with a report, also when a callback never
/// comes. The synthesizer is kept for the whole session (one that is released while it writes never calls back).
/// Main thread only; the sentence is fixed (no recognised text, no baby data).
final class ProbeSpeaker: NSObject, AVSpeechSynthesizerDelegate {
    struct Request {
        let sentence: String
        let voice: AVSpeechSynthesisVoice
        let mode: SpeechProbeMode
        /// write: the player node on the recording engine, its connection format, and that engine's generation.
        let player: AVAudioPlayerNode?
        let format: AVAudioFormat?
        let engineGeneration: Int
    }

    struct Report {
        let facts: SpeechProbeFacts
        let verdict: SpeechProbeVerdict
        let totalMs: Int
        let synthMs: Int?
    }

    /// The controller's engine: running or not, and its generation (a rebuilt engine is a new one). Main thread.
    var engineState: () -> (running: Bool, generation: Int) = { (false, -1) }

    /// didFinish of a `write` may reach the main thread before its last buffers: it ends the rendering only after this.
    private static let didFinishGraceMs = 300

    private let synthesizer = AVSpeechSynthesizer()
    private var run: Run?

    private enum Delivery {
        case data(AVAudioPCMBuffer)
        case end
        case unusable
    }

    private enum Event {
        case started, paused, finished, cancelled
    }

    private final class Run {
        let id = UUID()
        let request: Request
        let utterance: AVSpeechUtterance
        let startedAt = Date()
        let done: (Report) -> Void
        var facts: SpeechProbeFacts
        var sources: [AVAudioPCMBuffer] = []
        var synthesisEndedAt: Date?
        var scheduledAt: Date?

        init(request: Request, utterance: AVSpeechUtterance, done: @escaping (Report) -> Void) {
            self.request = request
            self.utterance = utterance
            self.done = done
            facts = SpeechProbeFacts(mode: request.mode)
        }
    }

    override init() {
        super.init()
        synthesizer.delegate = self
    }

    var isBusy: Bool { run != nil }

    /// Speaks one sentence; `done` runs once, on the main thread, with what happened.
    func speak(_ request: Request, done: @escaping (Report) -> Void) {
        cancel("replaced")
        let utterance = AVSpeechUtterance(string: request.sentence)
        utterance.voice = request.voice
        let run = Run(request: request, utterance: utterance, done: done)
        self.run = run
        let id = run.id
        switch request.mode {
        case .write:
            after(ProbeTimings.synthesisMs) { [weak self] in self?.synthesisDeadline(id) }
            synthesizer.write(utterance, toBufferCallback: { [weak self] buffer in
                // On the synthesizer's own thread: copy now (the buffer may be reused), then go to the main thread.
                let delivery: Delivery
                if let pcm = buffer as? AVAudioPCMBuffer {
                    if pcm.frameLength == 0 {
                        delivery = .end
                    } else if let copy = ProbeSpeaker.copy(pcm) {
                        delivery = .data(copy)
                    } else {
                        delivery = .unusable
                    }
                } else {
                    delivery = .unusable
                }
                DispatchQueue.main.async { self?.delivered(id, delivery) }
            })
        case .speak:
            after(ProbeTimings.speakMs) { [weak self] in self?.speakDeadline(id) }
            synthesizer.speak(utterance)
        }
    }

    /// Ends the attempt now (Stop, an interruption, a guided test, a media reset); its report says so.
    func cancel(_ cause: String) {
        guard let run else { return }
        run.facts.cancelled = cause
        finish(run)
        // Buffers still queued on the player are dropped; the node is ready for the next attempt.
        if let player = run.request.player, run.facts.buffersScheduled > 0, player.engine?.isRunning == true {
            player.stop()
            player.play()
        }
    }

    // MARK: - write

    private func delivered(_ id: UUID, _ delivery: Delivery) {
        guard let run, run.id == id, run.synthesisEndedAt == nil else { return }
        switch delivery {
        case .end:
            synthesisEnded(run, by: "empty_buffer")
        case .unusable:
            run.facts.formatError = true
            finish(run)
        case .data(let buffer):
            if let first = run.sources.first, !first.format.isEqual(buffer.format) {
                run.facts.formatError = true
                finish(run)
                return
            }
            run.sources.append(buffer)
            run.facts.buffersReceived += 1
            run.facts.framesReceived += Int(buffer.frameLength)
        }
    }

    private func synthesisEnded(_ run: Run, by: String) {
        guard self.run === run, run.synthesisEndedAt == nil else { return }
        run.facts.synthesisEnded = true
        run.facts.endedBy = by
        run.synthesisEndedAt = Date()
        play(run)
    }

    private func play(_ run: Run) {
        let state = engineState()
        if state.generation != run.request.engineGeneration { run.facts.engineRestarted = true }
        if !state.running { run.facts.engineRunning = false }
        guard state.running, !run.facts.engineRestarted, !run.sources.isEmpty,
              let player = run.request.player, let format = run.request.format
        else {
            finish(run)
            return
        }
        guard let output = Self.convert(run.sources, to: format) else {
            run.facts.formatError = true
            finish(run)
            return
        }
        run.sources = []
        let frames = output.reduce(0) { $0 + Int($1.frameLength) }
        let audioMs = Int(Double(frames) * 1000 / format.sampleRate)
        run.facts.audioMs = audioMs
        run.facts.buffersScheduled = output.count
        run.scheduledAt = Date()
        let id = run.id
        for buffer in output {
            player.scheduleBuffer(
                buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack,
                completionHandler: { [weak self] _ in
                    // On an audio thread.
                    DispatchQueue.main.async { self?.playedBack(id) }
                })
        }
        // play() on a node whose engine is not running raises an exception: check right before.
        guard player.engine?.isRunning == true else {
            run.facts.engineRunning = false
            finish(run)
            return
        }
        if !player.isPlaying { player.play() }
        after(ProbeTimings.playbackDeadlineMs(audioMs: audioMs)) { [weak self] in self?.playbackDeadline(id) }
    }

    private func playedBack(_ id: UUID) {
        guard let run, run.id == id else { return }
        run.facts.buffersPlayedBack += 1
        if let scheduledAt = run.scheduledAt { run.facts.playMs = Self.ms(since: scheduledAt) }
        if run.facts.buffersPlayedBack >= run.facts.buffersScheduled { finish(run) }
    }

    private func synthesisDeadline(_ id: UUID) {
        guard let run, run.id == id, run.synthesisEndedAt == nil else { return }
        run.facts.timedOut = true
        finish(run)
    }

    private func playbackDeadline(_ id: UUID) {
        guard let run, run.id == id else { return }
        run.facts.timedOut = true
        finish(run)
    }

    // MARK: - speak

    private func speakDeadline(_ id: UUID) {
        guard let run, run.id == id else { return }
        run.facts.timedOut = true
        finish(run)
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didStart utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in self?.event(.started, utterance) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didPause utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in self?.event(.paused, utterance) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in self?.event(.finished, utterance) }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in self?.event(.cancelled, utterance) }
    }

    private func event(_ event: Event, _ utterance: AVSpeechUtterance) {
        guard let run, run.utterance === utterance else { return }
        switch run.request.mode {
        case .write:
            guard event == .finished else { return }
            let id = run.id
            after(Self.didFinishGraceMs) { [weak self] in
                guard let self, let current = self.run, current.id == id else { return }
                self.synthesisEnded(current, by: "did_finish")
            }
        case .speak:
            switch event {
            case .started:
                run.facts.started = true
            case .paused:
                run.facts.paused = true
            case .finished:
                run.facts.finished = true
                finish(run)
            case .cancelled:
                run.facts.systemCancelled = true
                finish(run)
            }
        }
    }

    // MARK: - Ending

    private func finish(_ run: Run) {
        guard self.run === run else { return }
        self.run = nil
        if run.request.mode == .write, run.facts.buffersScheduled > 0 {
            let state = engineState()
            if !state.running { run.facts.engineRunning = false }
            if state.generation != run.request.engineGeneration { run.facts.engineRestarted = true }
        }
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        let report = Report(
            facts: run.facts, verdict: SpeechProbeRules.classify(run.facts), totalMs: Self.ms(since: run.startedAt),
            synthMs: run.synthesisEndedAt.map { Int($0.timeIntervalSince(run.startedAt) * 1000) })
        run.done(report)
    }

    private func after(_ ms: Int, _ work: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: work)
    }

    private static func ms(since date: Date) -> Int {
        Int(Date().timeIntervalSince(date) * 1000)
    }

    // MARK: - Buffers

    /// A copy of one rendered buffer, whatever its layout (interleaved or not, Float32 or Int16).
    static func copy(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard buffer.frameLength > 0,
              let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength)
        else { return nil }
        copy.frameLength = buffer.frameLength
        let source = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: buffer.audioBufferList))
        let target = UnsafeMutableAudioBufferListPointer(copy.mutableAudioBufferList)
        guard source.count == target.count else { return nil }
        for index in 0..<source.count {
            guard let from = source[index].mData, let to = target[index].mData else { return nil }
            let bytes = min(Int(source[index].mDataByteSize), Int(target[index].mDataByteSize))
            memcpy(to, from, bytes)
        }
        return copy
    }

    /// All rendered buffers converted to `format` (sample rate, sample type and channels), in pieces of about half a
    /// second, so the playback callbacks show how far playback got. Nil when the conversion fails or gives nothing.
    static func convert(_ sources: [AVAudioPCMBuffer], to format: AVAudioFormat) -> [AVAudioPCMBuffer]? {
        guard let first = sources.first, let converter = AVAudioConverter(from: first.format, to: format) else {
            return nil
        }
        let chunk = AVAudioFrameCount(max(1_024, Int(format.sampleRate / 2)))
        var index = 0
        var output: [AVAudioPCMBuffer] = []
        for _ in 0..<400 {
            guard let piece = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: chunk) else { return nil }
            var error: NSError?
            let status = converter.convert(to: piece, error: &error) { _, inputStatus in
                guard index < sources.count else {
                    inputStatus.pointee = .endOfStream
                    return nil
                }
                inputStatus.pointee = .haveData
                index += 1
                return sources[index - 1]
            }
            if status == .error { return nil }
            if piece.frameLength > 0 { output.append(piece) }
            if status == .endOfStream || status == .inputRanDry { break }
        }
        return output.isEmpty ? nil : output
    }
}

/// The voices the probe uses and counts (D7): `AVSpeechSynthesisVoice(language:)` of the session's tags in order, kept
/// only when the voice really is of that language; English may fall back to the best other English voice.
enum ProbeVoices {
    static var region: String? {
        (Locale.current as NSLocale).object(forKey: .countryCode) as? String
    }

    static func voice(for language: String) -> AVSpeechSynthesisVoice? {
        for tag in VoiceTags.candidates(language: language, region: region) {
            if let voice = AVSpeechSynthesisVoice(language: tag),
               VoiceTags.belongs(voiceLanguage: voice.language, to: language) {
                return voice
            }
        }
        guard VoiceTags.allowsAnyVariant(language) else { return nil }
        return AVSpeechSynthesisVoice.speechVoices()
            .filter { VoiceTags.belongs(voiceLanguage: $0.language, to: language) }
            .max { $0.quality.rawValue < $1.quality.rawValue }
    }

    /// The quality (raw value) of every voice of the language on this phone.
    static func qualities(for language: String) -> [Int] {
        AVSpeechSynthesisVoice.speechVoices()
            .filter { VoiceTags.belongs(voiceLanguage: $0.language, to: language) }
            .map { $0.quality.rawValue }
    }
}
