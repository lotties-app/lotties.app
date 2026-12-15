import AVFoundation
import LottiesWakeCore

/// What the phone says (docs/design/51-wake-word.md D7): sentences rendered by `AVSpeechSynthesizer.write` into PCM
/// buffers (never `speak()`, which pauses at lock), converted to the player's format and played by the player node of
/// the recording engine (AudioPipeline), with the tones before and after; and the "answer now" cue of the yes/no stage.
/// "Spoken to its end" means: the synthesizer delivered every buffer and said it was done, every scheduled buffer was
/// reported played back (`.dataPlayedBack`) by a player of the same engine generation, and the playback did not end far
/// sooner than the audio lasts. The device probe of build 63.3 saw this 7 of 7 times, 4 of them locked (speaker; AirPods
/// untested). Every step has a watchdog, so a sentence always ends with an answer. Main thread; the sentences come from
/// the core and are kept in memory only for the time they are spoken.
final class Speaker: NSObject, AVSpeechSynthesizerDelegate {
    /// From the call to the synthesizer's end (a sentence renders in 100-400 ms on the owner's phone).
    static let synthesisMs = 8_000
    /// After scheduling: the audio's length plus this, for the playback callbacks.
    static let playbackMarginMs = 2_000
    /// didFinish of a `write` may reach the main thread before its last buffers: the rendering ends only after this.
    static let didFinishGraceMs = 300

    private let pipeline: AudioPipeline
    private let synthesizer = AVSpeechSynthesizer()
    /// The session's voice; nil: tones only.
    var voice: AVSpeechSynthesisVoice?
    private var run: Run?

    private final class Run {
        let id = UUID()
        let utterance: AVSpeechUtterance?
        let toneBefore: Tone?
        let toneAfter: Tone?
        let done: (Bool) -> Void
        var sources: [AVAudioPCMBuffer] = []
        var synthesisEnded = false
        var failed = false

        init(utterance: AVSpeechUtterance?, toneBefore: Tone?, toneAfter: Tone?, done: @escaping (Bool) -> Void) {
            self.utterance = utterance
            self.toneBefore = toneBefore
            self.toneAfter = toneAfter
            self.done = done
        }
    }

    private enum Delivery {
        case data(AVAudioPCMBuffer)
        case end
        case unusable
    }

    init(pipeline: AudioPipeline) {
        self.pipeline = pipeline
        super.init()
        synthesizer.delegate = self
    }

    /// The voice of a session (D7, `VoicePick`): the locale's, for English the phone's region, US, GB, then the best other
    /// English voice; inside a tag the best quality installed (premium, enhanced, then the default); never a voice of
    /// another language (pt-BR never falls back to another Portuguese), never a novelty, Eloquence or personal voice.
    /// Nil: tones only (`speech: tones_only`).
    static func pickVoice(language: WakeLanguageCode, locale: String) -> AVSpeechSynthesisVoice? {
        let region = (Locale.current as NSLocale).object(forKey: .countryCode) as? String
        let installed = AVSpeechSynthesisVoice.speechVoices()
        let options = installed.map { voice in
            VoiceOption(
                identifier: voice.identifier, language: voice.language, quality: voice.quality.rawValue,
                noveltyOrPersonal: noveltyOrPersonal(voice))
        }
        guard let chosen = VoicePick.choose(
            options, language: language.rawValue, locale: locale, region: region,
            systemDefault: { tag in AVSpeechSynthesisVoice(language: tag)?.identifier })
        else { return nil }
        return installed.first { $0.identifier == chosen.identifier }
    }

    /// The quality of a voice, for the status and the report.
    static func quality(of voice: AVSpeechSynthesisVoice?) -> VoiceQuality? {
        voice.map { VoiceQuality(rawQuality: $0.quality.rawValue) }
    }

    private static func noveltyOrPersonal(_ voice: AVSpeechSynthesisVoice) -> Bool {
        if #available(iOS 17.0, *) {
            return voice.voiceTraits.contains(.isNoveltyVoice) || voice.voiceTraits.contains(.isPersonalVoice)
        }
        return false
    }

    /// Plays `toneBefore`, speaks `text` (nil or no voice: tones only), plays `toneAfter`; `done(spoke)` once, on the
    /// main thread: whether `text` was spoken to its end.
    func say(text: String?, toneBefore: Tone?, toneAfter: Tone?, done: @escaping (Bool) -> Void) {
        // The machine says one thing at a time; a leftover attempt is dropped without an answer.
        cancel(notify: false)
        guard let text, let voice else {
            playTones(toneBefore, toneAfter) { done(false) }
            return
        }
        let utterance = AVSpeechUtterance(string: text)
        utterance.voice = voice
        let run = Run(utterance: utterance, toneBefore: toneBefore, toneAfter: toneAfter, done: done)
        self.run = run
        let id = run.id
        after(Self.synthesisMs) { [weak self] in self?.synthesisDeadline(id) }
        synthesizer.write(utterance, toBufferCallback: { [weak self] buffer in
            // On the synthesizer's own thread: copy now (the buffer may be reused), then go to the main thread.
            let delivery: Delivery
            if let pcm = buffer as? AVAudioPCMBuffer {
                if pcm.frameLength == 0 {
                    delivery = .end
                } else if let copy = Speaker.copy(pcm) {
                    delivery = .data(copy)
                } else {
                    delivery = .unusable
                }
            } else {
                delivery = .unusable
            }
            DispatchQueue.main.async { self?.delivered(id, delivery) }
        })
    }

    /// A tone on its own (the wake tone).
    func playTone(_ tone: Tone) {
        guard let buffer = pipeline.toneBuffer(tone) else { return }
        pipeline.play([buffer], deadlineMs: Tones.durationMs(tone) + Self.playbackMarginMs) { _ in }
    }

    /// The "answer now" cue; `done(true)` once it was reported played back.
    func playCue(done: @escaping (Bool) -> Void) {
        guard let buffer = pipeline.toneBuffer(.answerCue) else {
            DispatchQueue.main.async { done(false) }
            return
        }
        let deadline = Tones.durationMs(.answerCue) + AnswerCue.playbackMarginMs
        pipeline.play([buffer], deadlineMs: deadline) { played in done(played == 1) }
    }

    /// Ends the sentence in progress (its `done` gets false unless `notify` is off) and drops what is still scheduled.
    func cancel(notify: Bool = true) {
        guard let current = run else { return }
        run = nil
        if synthesizer.isSpeaking { synthesizer.stopSpeaking(at: .immediate) }
        pipeline.flushPlayer()
        if notify { current.done(false) }
    }

    // MARK: - Rendering

    private func delivered(_ id: UUID, _ delivery: Delivery) {
        guard let run, run.id == id, !run.synthesisEnded else { return }
        switch delivery {
        case .end:
            synthesisEnded(run)
        case .unusable:
            run.failed = true
            synthesisEnded(run)
        case .data(let buffer):
            if let first = run.sources.first, !first.format.isEqual(buffer.format) {
                run.failed = true
                synthesisEnded(run)
                return
            }
            run.sources.append(buffer)
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let run = self.run, run.utterance === utterance else { return }
            let id = run.id
            self.after(Self.didFinishGraceMs) { [weak self] in
                guard let self, let current = self.run, current.id == id else { return }
                self.synthesisEnded(current)
            }
        }
    }

    func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didCancel utterance: AVSpeechUtterance) {
        DispatchQueue.main.async { [weak self] in
            guard let self, let run = self.run, run.utterance === utterance else { return }
            run.failed = true
            self.synthesisEnded(run)
        }
    }

    private func synthesisDeadline(_ id: UUID) {
        guard let run, run.id == id, !run.synthesisEnded else { return }
        run.failed = true
        synthesisEnded(run)
    }

    /// The rendering is over: play the tones and the sentence (or the tones alone when it failed).
    private func synthesisEnded(_ run: Run) {
        guard self.run === run, !run.synthesisEnded else { return }
        run.synthesisEnded = true
        let rendered: [AVAudioPCMBuffer]? =
            run.failed || run.sources.isEmpty ? nil : pipeline.playerFormat.flatMap { Self.convert(run.sources, to: $0) }
        run.sources = []
        guard let speech = rendered, let format = pipeline.playerFormat else {
            finishWithTones(run)
            return
        }
        var buffers: [AVAudioPCMBuffer] = []
        if let tone = run.toneBefore, let buffer = pipeline.toneBuffer(tone) { buffers.append(buffer) }
        buffers.append(contentsOf: speech)
        if let tone = run.toneAfter, let buffer = pipeline.toneBuffer(tone) { buffers.append(buffer) }
        let audioMs = Int(Double(buffers.reduce(0) { $0 + Int($1.frameLength) }) * 1000 / format.sampleRate)
        let speechMs = Int(Double(speech.reduce(0) { $0 + Int($1.frameLength) }) * 1000 / format.sampleRate)
        let scheduledAt = Date()
        let id = run.id
        let scheduled = buffers.count
        pipeline.play(buffers, deadlineMs: audioMs + Self.playbackMarginMs) { [weak self] played in
            guard let self, let current = self.run, current.id == id else { return }
            self.run = nil
            let playMs = Int(Date().timeIntervalSince(scheduledAt) * 1000)
            // Every buffer played back, and not far sooner than the speech lasts (a stopped player reports early).
            current.done(played == scheduled && playMs * 2 >= speechMs)
        }
    }

    private func finishWithTones(_ run: Run) {
        let id = run.id
        playTones(run.toneBefore, run.toneAfter) { [weak self] in
            guard let self, let current = self.run, current.id == id else { return }
            self.run = nil
            current.done(false)
        }
    }

    private func playTones(_ before: Tone?, _ after: Tone?, done: @escaping () -> Void) {
        let tones = [before, after].compactMap { $0 }
        let buffers = tones.compactMap { pipeline.toneBuffer($0) }
        let length = tones.reduce(0) { $0 + Tones.durationMs($1) }
        pipeline.play(buffers, deadlineMs: length + Self.playbackMarginMs) { _ in done() }
    }

    private func after(_ ms: Int, _ work: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ms), execute: work)
    }

    // MARK: - Buffers (the prototype's ProbeSpeaker)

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

    /// All rendered buffers converted to `format`, in pieces of about half a second. Nil when the conversion fails.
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
