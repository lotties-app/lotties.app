import CVosk
import Foundation
import LottiesWakeCore

/// The three Vosk stages of a session on one serial queue (docs/design/51-wake-word.md D2, D7, D8), from the prototype's
/// WakeEngine: stage 1, the spotter (wake grammar: the session language's phrases, `[unk]`, distractors; word
/// confidences; a final result, or two agreeing partials, every word at least `confidenceMin` sure); stage 2, the
/// command recogniser (the core's command grammar, patient endpointer `VOSK_EP_ANSWER_VERY_LONG`, word times, 3
/// alternatives) fed from the wake's end out of the 10 s ring buffer, then live; stage 3, the yes/no recogniser (yes and
/// no words, `[unk]`, distractors) inside ConfirmSequence: the echo guard, the "answer now" cue, its guard, the window,
/// and the overlap rule (a result whose first word starts within 150 ms of the opening counts as none; listening goes on
/// for the rest of the window). After every report the stages hold (nothing fed) until the main thread says what next.
/// Audio and text stay in memory; nothing here logs, writes or sends. Every word of every grammar must be in the model
/// (Vosk silently drops a missing word), else the session does not listen (`model_problem`).
final class VoskStages {
    struct WakeReport {
        let hit: WakeHit
        let partial: Bool
        /// The end of the wake word on the global audio index, and how long ago that was (ms of audio).
        let endGlobal: Int64
        let agoMs: Int
    }

    struct CommandReport {
        let result: CommandResult
        /// Where this stage 2 began on the global index, the recogniser clock there (samples), and the audio fed when
        /// the result came: the re-wake rule maps word times with them.
        let stageStartGlobal: Int64
        let clockAtStart: Int64
        let resultEndGlobal: Int64
    }

    struct ConfirmReport {
        /// A result that counts: words, not inside the overlap.
        let counted: Bool
        /// As Vosk gave it (`[unk]` kept), memory only; empty when nothing counted.
        let rawText: String
        let lowestConfidence: Double?
        /// The window never opened (no cue played back, an interruption).
        let opened: Bool
        /// The wake test build's cycle log only (memory, then the device file; never sent): when the first counted word
        /// began, ms after the window opened (150 ms after the cue ended); nil when nothing counted.
        let afterOpenMs: Int?
        /// The last result with words that did not count because it began inside the overlap (too soon after the cue),
        /// as Vosk gave it; empty when none. For the cycle log only.
        let early: String
    }

    enum LoadError: Error {
        case modelMissing
        case modelLoadFailed
        case wordsMissing([String])
        case recognizerFailed
    }

    private enum Mode {
        case held
        case spot
        case guardThenSpot(untilMs: Int)
        case command
        case confirm
    }

    static let sampleRate = AudioPipeline.sampleRate
    static let ringMs = 10_000
    private static let partialEvery = 3
    static let commandAlternatives: Int32 = 3

    let queue = DispatchQueue(label: "app.lotties.wake.stages", qos: .userInitiated)
    let data: CoreWakeData

    // Callbacks, posted to the main thread.
    var onWake: ((WakeReport) -> Void)?
    var onSpeech: (() -> Void)?
    /// Stage 2 gave a partial of `[unk]` only (noise): reported once per stage 2, for the counters and the cycle log.
    var onUnkOnly: (() -> Void)?
    var onCommand: ((CommandReport) -> Void)?
    var onCommandEnded: (() -> Void)?
    var onPlayCue: (() -> Void)?
    var onConfirm: ((ConfirmReport) -> Void)?
    /// The count of rejected wake candidates changed (the meters).
    var onRejectedWake: ((Int) -> Void)?

    private var model: OpaquePointer?
    private var wakeRecognizer: OpaquePointer?
    private var commandRecognizer: OpaquePointer?
    private var confirmRecognizer: OpaquePointer?
    private let matcher: WakeMatcher
    private var debounce = WakeDebounce()
    private var ring: RingBuffer
    private var mode: Mode = .held
    private var chunks = 0

    // Stage 1 clock (Vosk word times count the samples fed to that recogniser since it was made).
    private var wakeFed: Int64 = 0
    private var segmentFed: Int64 = 0
    private var segmentGlobal: Int64 = 0

    // Stage 2.
    private var commandFed: Int64 = 0
    private var stageStartGlobal: Int64 = 0
    private var clockAtStart: Int64 = 0
    private var speechReported = false
    private var unkReported = false

    // Stage 3.
    private var sequence = ConfirmSequence(echoGuardMs: 0, cueGuardMs: 0, listenMs: 0, cueMaxMs: 0)
    private var confirmFed: Int64 = 0
    private var windowStartSeconds = -1.0
    private var windowOpened = false
    /// The cycle log's "too soon after the cue" text of the current yes/no stage (memory only).
    private var early = ""

    /// Samples received since the session started (the audio clock), read on `queue`.
    private(set) var samplesReceived: Int64 = 0
    /// Final spotter results that held a wake phrase below the threshold (the meters), read on `queue`.
    private(set) var rejectedWakes = 0

    // The audio fed to the spotter (N1, design 51 17.10): written on `queue`, read from the main thread (the status), so
    // under a lock. Numbers only.
    private let counterLock = NSLock()
    private var counter = SpotterCounter(sampleRate: AudioPipeline.sampleRate)
    /// The session's start on the monotonic clock (seconds since boot): the counters' times are ms since then.
    private let startedUptime = DeviceMeters.uptime

    /// Ms since the session's stages were made (any thread).
    func elapsedMs() -> Int {
        max(0, Int((DeviceMeters.uptime - startedUptime) * 1000))
    }

    /// A copy of the spotter's counters (any thread).
    var spotterCounter: SpotterCounter {
        counterLock.lock()
        defer { counterLock.unlock() }
        return counter
    }

    private func count(_ change: (inout SpotterCounter) -> Void) {
        counterLock.lock()
        change(&counter)
        counterLock.unlock()
    }

    init(data: CoreWakeData) {
        self.data = data
        matcher = WakeMatcher(data.wakePhrases)
        ring = RingBuffer(capacity: Self.ringMs * Self.sampleRate / 1000)
    }

    deinit {
        if let wakeRecognizer { vosk_recognizer_free(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_free(commandRecognizer) }
        if let confirmRecognizer { vosk_recognizer_free(confirmRecognizer) }
        if let model { vosk_model_free(model) }
    }

    /// Loads the model and makes the three recognisers; every word of the committed grammars must be in the model (fail
    /// closed). The voice phrases' extra phrases (design 53 5.3) join the command grammar only when the model has all
    /// their words: each other one is dropped, never a reason to stop. Returns how many were dropped (0 without any).
    /// Call on `queue`.
    @discardableResult
    func load(modelPath: String) throws -> Int {
        vosk_set_log_level(-1)
        guard let loaded = vosk_model_new(modelPath) else { throw LoadError.modelLoadFailed }
        model = loaded
        let grammars = [data.wakeGrammar, data.grammarPhrases, data.confirmGrammar]
        var missing: [String] = []
        for word in GrammarWords.of(grammars.flatMap { $0 }) where vosk_model_find_word(loaded, word) < 0 {
            missing.append(word)
        }
        guard missing.isEmpty else { throw LoadError.wordsMissing(missing) }
        let extras = GrammarExtras.keep(data.extraPhrases) { vosk_model_find_word(loaded, $0) >= 0 }
        guard let wakeJSON = Self.json(data.wakeGrammar), let commandJSON = Self.json(data.grammarPhrases + extras.kept),
              let confirmJSON = Self.json(data.confirmGrammar),
              let wake = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), wakeJSON),
              let command = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), commandJSON),
              let confirm = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), confirmJSON)
        else { throw LoadError.recognizerFailed }
        vosk_recognizer_set_words(wake, 1)
        vosk_recognizer_set_partial_words(wake, 1)
        wakeRecognizer = wake
        // D2: word times (the re-wake rule), 3 alternatives (as Android), the patient endpointer for every session.
        vosk_recognizer_set_words(command, 1)
        vosk_recognizer_set_max_alternatives(command, Self.commandAlternatives)
        vosk_recognizer_set_endpointer_mode(command, VOSK_EP_ANSWER_VERY_LONG)
        commandRecognizer = command
        vosk_recognizer_set_words(confirm, 1)
        confirmRecognizer = confirm
        return extras.dropped
    }

    // MARK: - Instructions from the main thread (call on `queue`)

    /// Stage 1 again, after discarding `echoGuardMs` of audio.
    func spot(echoGuardMs: Int) {
        let requestedAt = elapsedMs()
        count { $0.spotRequested(atMs: requestedAt) }
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        debounce.reset()
        if echoGuardMs > 0 {
            mode = .guardThenSpot(untilMs: audioMs + echoGuardMs)
        } else {
            resumeSpotting()
        }
    }

    /// Feed nothing (deciding, writing, speaking).
    func mute() {
        mode = .held
    }

    /// Stage 2 from `fromGlobal` (the wake's end, or a re-wake's), replayed out of the ring buffer, then live.
    func beginCommand(fromGlobal: Int64) {
        guard let commandRecognizer else { return }
        vosk_recognizer_reset(commandRecognizer)
        let start = max(fromGlobal, ring.start)
        stageStartGlobal = start
        clockAtStart = commandFed
        speechReported = false
        unkReported = false
        mode = .command
        let replay = ring.samples(from: start)
        if !replay.isEmpty { feedCommand(replay) }
    }

    /// Stage 2's final answer now (the machine's deadline).
    func endCommand() {
        guard case .command = mode, let commandRecognizer else { return }
        let result = VoskResults.command(String(cString: vosk_recognizer_final_result(commandRecognizer)))
        report(result)
    }

    /// The yes/no stage after a question spoken to its end.
    func beginConfirm(echoGuardMs: Int, cueGuardMs: Int, listenMs: Int, cueMaxMs: Int) {
        guard let confirmRecognizer else {
            post {
                $0.onConfirm?(
                    ConfirmReport(
                        counted: false, rawText: "", lowestConfidence: nil, opened: false, afterOpenMs: nil, early: ""))
            }
            return
        }
        vosk_recognizer_reset(confirmRecognizer)
        sequence = ConfirmSequence(
            echoGuardMs: echoGuardMs, cueGuardMs: cueGuardMs, listenMs: listenMs, cueMaxMs: cueMaxMs)
        sequence.begin(nowMs: audioMs)
        windowStartSeconds = -1
        windowOpened = false
        early = ""
        mode = .confirm
    }

    /// The cue was reported played back (or could not be played).
    func cuePlayed(_ played: Bool) {
        guard case .confirm = mode else { return }
        if played {
            sequence.cuePlayedBack(nowMs: audioMs)
        } else if sequence.cueNotPlayed() {
            finishNothing()
        }
    }

    /// A gap in the audio (an interruption, a rebuilt engine): audio before it is never joined to audio after it; a
    /// stage 2 or a yes/no stage in progress ends with nothing.
    func audioGap() {
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        if let confirmRecognizer { vosk_recognizer_reset(confirmRecognizer) }
        debounce.reset()
        ring.clear()
        switch mode {
        case .command:
            mode = .held
            post { $0.onCommandEnded?() }
        case .confirm:
            finishNothing()
        default:
            mode = .held
        }
    }

    // MARK: - Audio

    private var audioMs: Int {
        Int(samplesReceived * 1000 / Int64(Self.sampleRate))
    }

    func feed(_ samples: [Int16]) {
        guard !samples.isEmpty, wakeRecognizer != nil else { return }
        ring.append(samples)
        samplesReceived += Int64(samples.count)
        let arrivedAt = elapsedMs()
        // The level is measured outside the lock, one pass over the chunk (numbers only).
        let level = ChunkLevel.measure(samples)
        count { $0.audio(samples: samples.count, atMs: arrivedAt, level: level) }
        switch mode {
        case .held:
            return
        case .spot:
            feedWake(samples)
        case .guardThenSpot(let until):
            if audioMs >= until { resumeSpotting() }
        case .command:
            feedCommand(samples)
        case .confirm:
            feedConfirm(samples)
        }
    }

    private func resumeSpotting() {
        debounce.reset()
        segmentFed = wakeFed
        segmentGlobal = ring.end
        mode = .spot
        count { $0.armed() }
    }

    private func feedWake(_ samples: [Int16]) {
        guard let wakeRecognizer else { return }
        let fedAt = elapsedMs()
        count { $0.spotFed(samples: samples.count, atMs: fedAt) }
        let state = accept(wakeRecognizer, samples)
        wakeFed += Int64(samples.count)
        chunks += 1
        if state == 1 {
            debounce.reset()
            let words = VoskResults.words(String(cString: vosk_recognizer_result(wakeRecognizer)))
            if !words.isEmpty { count { $0.spotterFinal() } }
            if let hit = matcher.find(words, threshold: data.confidenceMin) {
                wake(hit, partial: false)
            } else if matcher.rejected(words, threshold: data.confidenceMin) {
                rejectedWakes += 1
                let total = rejectedWakes
                post { $0.onRejectedWake?(total) }
            }
        } else if state == 0, chunks % Self.partialEvery == 0 {
            let words = VoskResults.words(String(cString: vosk_recognizer_partial_result(wakeRecognizer)))
            if !words.isEmpty { count { $0.spotterPartial() } }
            if let hit = debounce.partial(matcher.find(words, threshold: data.confidenceMin)) {
                wake(hit, partial: true)
            }
        }
    }

    private func wake(_ hit: WakeHit, partial: Bool) {
        let endGlobal = segmentGlobal + (Int64(hit.endSeconds * Double(Self.sampleRate)) - segmentFed)
        let ago = max(0, Int((ring.end - endGlobal) * 1000 / Int64(Self.sampleRate)))
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        debounce.reset()
        // Held until the main thread starts stage 2 (the ring buffer keeps the audio meanwhile).
        mode = .held
        let report = WakeReport(hit: hit, partial: partial, endGlobal: endGlobal, agoMs: ago)
        post { $0.onWake?(report) }
    }

    private func feedCommand(_ samples: [Int16]) {
        guard let commandRecognizer else { return }
        let state = accept(commandRecognizer, samples)
        commandFed += Int64(samples.count)
        chunks += 1
        if state == 1 {
            let result = VoskResults.command(String(cString: vosk_recognizer_result(commandRecognizer)))
            // An endpoint on noise or silence: keep listening (the machine's deadline ends stage 2).
            guard !result.isEmpty else { return }
            report(result)
        } else if state == 0, !speechReported, chunks % Self.partialEvery == 0 {
            let partial = VoskResults.partialText(String(cString: vosk_recognizer_partial_result(commandRecognizer)))
            // F2: only a word other than `[unk]` starts the command (noise neither starts its time limit nor skips the
            // wake tone).
            switch VoskResults.partialSpeech(partial) {
            case .nothing:
                return
            case .unkOnly:
                guard !unkReported else { return }
                unkReported = true
                post { $0.onUnkOnly?() }
            case .words:
                speechReported = true
                post { $0.onSpeech?() }
            }
        }
    }

    private func report(_ result: CommandResult) {
        mode = .held
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        guard !result.isEmpty else {
            post { $0.onCommandEnded?() }
            return
        }
        let report = CommandReport(
            result: result, stageStartGlobal: stageStartGlobal, clockAtStart: clockAtStart, resultEndGlobal: ring.end)
        post { $0.onCommand?(report) }
    }

    private func feedConfirm(_ samples: [Int16]) {
        guard let confirmRecognizer else { return finishNothing() }
        switch sequence.frame(nowMs: audioMs) {
        case .discard:
            return
        case .playCue:
            post { $0.onPlayCue?() }
        case .cueFailed:
            finishNothing()
        case .feed(let opening):
            if opening {
                windowStartSeconds = Double(confirmFed) / Double(Self.sampleRate)
                windowOpened = true
            }
            let state = accept(confirmRecognizer, samples)
            confirmFed += Int64(samples.count)
            guard state == 1 else { return }
            let json = String(cString: vosk_recognizer_result(confirmRecognizer))
            let words = VoskResults.words(json)
            // Silence, noise only (`[unk]`), or leftover audio right at the opening (the overlap rule): it counts as
            // none and the window goes on for its remaining time.
            guard Self.counts(words, windowStartSeconds: windowStartSeconds) else {
                noteEarly(words, json)
                return
            }
            finishConfirm(words: words, rawText: VoskResults.rawText(json))
        case .end:
            let json = String(cString: vosk_recognizer_final_result(confirmRecognizer))
            let words = VoskResults.words(json)
            guard Self.counts(words, windowStartSeconds: windowStartSeconds) else {
                noteEarly(words, json)
                return finishNothing()
            }
            finishConfirm(words: words, rawText: VoskResults.rawText(json))
        }
    }

    /// A yes/no result that counts: some word other than `[unk]`, and not inside the overlap.
    private static func counts(_ words: [HeardWord], windowStartSeconds: Double) -> Bool {
        guard words.contains(where: { $0.word != VoskResults.unk }) else { return false }
        return ConfirmWindow.accepts(words, windowStartSeconds: windowStartSeconds)
    }

    /// A result with words that the overlap rule dropped (the cycle log's "too soon after the cue").
    private func noteEarly(_ words: [HeardWord], _ json: String) {
        guard words.contains(where: { $0.word != VoskResults.unk }) else { return }
        early = VoskResults.rawText(json)
    }

    private func finishConfirm(words: [HeardWord], rawText: String) {
        sequence.finish()
        mode = .held
        if let confirmRecognizer { vosk_recognizer_reset(confirmRecognizer) }
        let first = words.first { $0.word != VoskResults.unk }?.start
        let afterOpen = first.map { max(0, Int((($0 - windowStartSeconds) * 1000).rounded())) }
        let report = ConfirmReport(
            counted: !rawText.isEmpty, rawText: rawText, lowestConfidence: words.map(\.conf).min(),
            opened: windowOpened, afterOpenMs: windowStartSeconds >= 0 ? afterOpen : nil, early: early)
        post { $0.onConfirm?(report) }
    }

    /// Nothing counted (silence, leftover audio only, no cue, a gap).
    private func finishNothing() {
        sequence.finish()
        mode = .held
        if let confirmRecognizer { vosk_recognizer_reset(confirmRecognizer) }
        let report = ConfirmReport(
            counted: false, rawText: "", lowestConfidence: nil, opened: windowOpened, afterOpenMs: nil, early: early)
        post { $0.onConfirm?(report) }
    }

    // MARK: - Helpers

    private func post(_ work: @escaping (VoskStages) -> Void) {
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            work(self)
        }
    }

    private func accept(_ recognizer: OpaquePointer, _ samples: [Int16]) -> Int32 {
        samples.withUnsafeBufferPointer { buffer in
            vosk_recognizer_accept_waveform_s(recognizer, buffer.baseAddress, Int32(buffer.count))
        }
    }

    private static func json(_ phrases: [String]) -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: phrases) else { return nil }
        return String(data: data, encoding: .utf8)
    }
}
