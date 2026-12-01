import CVosk
import Foundation
import LottiesWakeSpikeCore

/// The two Vosk stages of docs/design/51-wake-word.md section 2.5, on one serial queue: stage 1 listens with the wake
/// grammar (the configured spellings plus `[unk]` and distractors); after a wake, stage 2 (the command grammar, or the
/// model's free-form recogniser) gets the audio from the end of the wake word (replayed from the ring buffer) plus the
/// live audio until its first non-empty final answer or `commandMaxMs`. Audio and text stay in memory: nothing here
/// writes a file, logs, or sends anything; the command text goes to the screen only. Each stage 2 also reports its
/// diagnostics (CommandDiagnostics: every segment, counts, clocks); raw text, words and partials only while the
/// controller asks for them (a guided test step with "include recognised text" on). During a guided test the
/// controller sets the command recogniser's endpointer mode (the tester's choice); free listening runs it patient
/// (T10 probe, design 51 section 17.4 P0 item b); it is applied at the start of a stage 2, never to the wake recogniser.
/// The command recogniser reports word times (`set_words`).
///
/// The T10 probe (P0 item a, only when the session was started with it on): after a stage 2 in free listening the
/// engine HOLDS (discards all audio, so the spotter cannot hear the app's own sentence) until the controller either
/// opens the yes/no window (`beginConfirm`: the echo guard, then `confirm.listenMs` of the yes/no grammar, then
/// spotting again) or releases it (`releaseProbe`: the echo guard, then spotting). A hold the controller never ends
/// stops by itself after `ProbeTimings.muteMaxMs`. The yes/no answer goes to the controller as numbers and codes only.
final class WakeEngine {
    struct Wake {
        let phrase: String
        let confidence: Double
        let partial: Bool
        let at: Date
    }

    struct Command {
        let at: Date
        /// What stage 2 recognised: shown on the screen, never stored or copied.
        let text: String
        /// final, timeout or timeout_empty.
        let reason: String
        let durationMs: Int
        /// Segments, counts and clocks of this stage 2 (memory only; text in it only when it was asked for).
        let diagnostics: CommandDiagnostics?
        /// The engine holds after this stage 2 for the probe: the controller must open the yes/no window or release.
        let heldForProbe: Bool
    }

    /// Where the probe holds the audio (read and written on `queue`).
    private enum Hold {
        /// Everything discarded while the app speaks; `sinceMs` on the audio clock.
        case muted(sinceMs: Int)
        /// The yes/no window (its guard, then listening).
        case confirm
        /// The echo guard after a sentence that did not lead to a window, then spotting.
        case guarding(untilMs: Int)
    }

    enum LoadError: Error {
        case modelMissing
        case modelLoadFailed
        case wordsMissing([String])
        case recognizerFailed
    }

    static let sampleRate = 16_000
    /// A partial answer every third chunk (about 0.25 s) is enough to catch a wake before the speech ends.
    private static let partialEvery = 3

    let queue = DispatchQueue(label: "app.lotties.wake-spike.engine", qos: .userInitiated)
    let language: WakeLanguage

    var onWake: ((Wake) -> Void)?
    var onCommand: ((Command) -> Void)?
    /// The probe's yes/no window ended (or could not open).
    var onConfirm: ((ConfirmOutcome) -> Void)?
    /// A probe hold that the controller never ended was released by the engine itself.
    var onProbeHoldExpired: (() -> Void)?

    /// Whether this session may hold for the probe (the switch as it was at Start); it decides whether the yes/no
    /// recogniser is made at all.
    let probe: Bool

    private var model: OpaquePointer?
    private var wakeRecognizer: OpaquePointer?
    private var commandRecognizer: OpaquePointer?
    private let matcher: WakeMatcher
    private var debounce = WakeDebounce()
    private var ring: RingBuffer
    private var chunks = 0

    // Stage 1 clock: Vosk's word times count the samples fed to that recogniser since it was made, so a wake's end is
    // mapped to a global sample index through the segment in which stage 1 was last resumed.
    private var wakeFed: Int64 = 0
    private var segmentFed: Int64 = 0
    private var segmentGlobal: Int64 = 0

    private var inCommand = false
    private var commandStartGlobal: Int64 = 0
    private var commandWakeAt = Date()

    // Diagnostics of stage 2 (read and written on `queue`).
    /// Audio fed to the command recogniser in this stage 2 (replayed plus live), and since it was made (its clock).
    private var stageFed: Int64 = 0
    private var commandClockFed: Int64 = 0
    private var recorder: CommandRecorder?
    /// What the controller asks for (the guided test's mode, else patient: P0 item b), and the mode the command
    /// recogniser has now (it starts with the model's default, so the first stage 2 applies the wanted one).
    private var wantedEndpointMode: CommandEndpointMode = .patient
    private var appliedEndpointMode: CommandEndpointMode = .current
    private var captureText = false

    // The probe (read and written on `queue`).
    private var probeAfterCommand = false
    private var hold: Hold?
    private var confirmRecognizer: OpaquePointer?
    private var confirmWindow: ConfirmWindow?
    /// Audio fed to the yes/no recogniser since it was made (its word clock), where the window opened on that clock,
    /// and the level of the first chunk fed.
    private var confirmFed: Int64 = 0
    private var windowStartSeconds = -1.0
    private var confirmOpenDb: Double?

    /// Samples received since start (read on `queue`).
    private(set) var samplesReceived: Int64 = 0

    init(language: WakeLanguage, probe: Bool) {
        self.language = language
        self.probe = probe
        matcher = WakeMatcher(language.wakePhrases)
        ring = RingBuffer(capacity: language.ringBufferMs * Self.sampleRate / 1000)
    }

    deinit {
        if let wakeRecognizer { vosk_recognizer_free(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_free(commandRecognizer) }
        if let confirmRecognizer { vosk_recognizer_free(confirmRecognizer) }
        if let model { vosk_model_free(model) }
    }

    /// Loads the model, checks every grammar word against its vocabulary (fail closed: a missing word would be
    /// silently dropped from the grammar) and makes both recognisers. Call on `queue`.
    func load() throws {
        vosk_set_log_level(-1)
        guard FileManager.default.fileExists(atPath: language.modelURL.path) else { throw LoadError.modelMissing }
        guard let loaded = vosk_model_new(language.modelURL.path) else { throw LoadError.modelLoadFailed }
        model = loaded
        let missing = language.wakeWords.filter { vosk_model_find_word(loaded, $0) < 0 }
        guard missing.isEmpty else { throw LoadError.wordsMissing(missing) }
        guard let wakeJSON = Self.json(language.wakeGrammar),
              let wake = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), wakeJSON)
        else { throw LoadError.recognizerFailed }
        vosk_recognizer_set_words(wake, 1)
        vosk_recognizer_set_partial_words(wake, 1)
        wakeRecognizer = wake
        commandWordsMissing = language.commandWords.filter { vosk_model_find_word(loaded, $0) < 0 }
        let command: OpaquePointer?
        if let phrases = language.commandGrammar, commandWordsMissing.isEmpty, let commandJSON = Self.json(phrases) {
            command = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), commandJSON)
            commandMode = "grammar"
        } else {
            command = vosk_recognizer_new(loaded, Float(Self.sampleRate))
            commandMode = language.commandGrammar == nil ? "free-form" : "free-form (grammar words missing)"
        }
        guard let command else { throw LoadError.recognizerFailed }
        // Word times on the command recogniser too (P0 item b; the prototype set them on the spotter only).
        vosk_recognizer_set_words(command, 1)
        commandRecognizer = command
        guard probe else { return }
        // The probe's yes/no stage: every word must be in the model (Vosk drops a missing one silently), else no window
        // ever opens and each probe logs `words_missing`; listening itself is not affected.
        confirmWordsMissing = language.confirmWords.filter { vosk_model_find_word(loaded, $0) < 0 }
        if language.yesWords.isEmpty || language.noWords.isEmpty { confirmWordsMissing.append("(no yes or no words)") }
        if confirmWordsMissing.isEmpty, let confirmJSON = Self.json(language.confirmGrammar),
           let confirm = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), confirmJSON) {
            vosk_recognizer_set_words(confirm, 1)
            confirmRecognizer = confirm
        }
    }

    /// The probe's yes/no words the model lacks (config words, not speech); set by `load()`.
    private(set) var confirmWordsMissing: [String] = []

    /// Set by `load()`: grammar or free-form, and the command grammar words the model lacks (config words, not speech).
    private(set) var commandMode = "?"
    private(set) var commandWordsMissing: [String] = []

    /// The guided test's options: stage 2's endpointer mode (`patient` outside a guided test) and whether the next
    /// stage 2 keeps its raw text, words and partials (only during a guided step with "include recognised text" on).
    /// Both take effect at the start of the next stage 2, so one stage never mixes two settings. Call on `queue`.
    func setGuidedOptions(endpointMode: CommandEndpointMode, captureText: Bool) {
        wantedEndpointMode = endpointMode
        self.captureText = captureText
        // Turned off in the middle of a stage 2: what it kept so far goes too.
        if !captureText { recorder?.stopKeepingText() }
    }

    /// Whether the next stage 2 ends in a probe hold (free listening with the probe on; never during a guided test).
    /// Call on `queue`.
    func setProbe(afterCommand: Bool) {
        probeAfterCommand = probe && afterCommand
    }

    /// 16 kHz mono samples from the microphone. Call on `queue`.
    func feed(_ samples: [Int16]) {
        guard !samples.isEmpty, wakeRecognizer != nil else { return }
        ring.append(samples)
        samplesReceived += Int64(samples.count)
        if let current = hold {
            feedHold(current, samples)
            return
        }
        if inCommand {
            feedCommand(samples)
        } else {
            feedWake(samples)
        }
    }

    /// A gap in the audio (an interruption): the recognisers start a fresh utterance and the ring buffer is emptied,
    /// so audio from before the gap is never joined to audio after it. Call on `queue`.
    func audioGap() {
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        debounce.reset()
        if inCommand { finishCommand(text: "", reason: "interrupted") }
        ring.clear()
        segmentFed = wakeFed
        segmentGlobal = ring.end
        // A yes/no window cut by the gap ends with nothing; a mute stays until the controller ends it (or its limit).
        if let current = hold, case .confirm = current {
            let outcome = ConfirmOutcome.skipped(
                "interrupted", guardMs: confirmWindow?.guardMs ?? 0, listenMs: confirmWindow?.listenMs ?? 0)
            resumeSpotting()
            onConfirm?(outcome)
        }
    }

    // MARK: - Probe (T10, design 51 section 17.4 P0)

    /// The audio clock: ms of audio received since start.
    private var audioMs: Int {
        Int(samplesReceived * 1000 / Int64(Self.sampleRate))
    }

    /// The question was spoken to its end: discard `guardMs` more, then listen `listenMs` with the yes/no grammar.
    /// Only from a probe hold. Call on `queue`.
    func beginConfirm(guardMs: Int, listenMs: Int) {
        guard let current = hold, case .muted = current else {
            onConfirm?(ConfirmOutcome.skipped("not_held", guardMs: guardMs, listenMs: listenMs))
            return
        }
        guard let confirmRecognizer, confirmWordsMissing.isEmpty else {
            hold = .guarding(untilMs: audioMs + guardMs)
            onConfirm?(ConfirmOutcome.skipped("words_missing", guardMs: guardMs, listenMs: listenMs))
            return
        }
        vosk_recognizer_reset(confirmRecognizer)
        var window = ConfirmWindow(guardMs: guardMs, listenMs: listenMs)
        window.begin(nowMs: audioMs)
        confirmWindow = window
        windowStartSeconds = -1
        confirmOpenDb = nil
        hold = .confirm
    }

    /// No window (the question was not spoken to its end, or the probe was cancelled): discard `guardMs` more (our
    /// own sound may still be in the air), then spot again. A yes/no window that is open ends by itself. Call on
    /// `queue`.
    func releaseProbe(guardMs: Int) {
        guard let current = hold else { return }
        if case .confirm = current { return }
        if guardMs > 0 {
            hold = .guarding(untilMs: audioMs + guardMs)
        } else {
            resumeSpotting()
        }
    }

    private func feedHold(_ current: Hold, _ samples: [Int16]) {
        let now = audioMs
        switch current {
        case .muted(let since):
            guard now - since >= ProbeTimings.muteMaxMs else { return }
            resumeSpotting()
            onProbeHoldExpired?()
        case .guarding(let until):
            if now >= until { resumeSpotting() }
        case .confirm:
            feedConfirm(samples, now: now)
        }
    }

    private func feedConfirm(_ samples: [Int16], now: Int) {
        guard var window = confirmWindow, let confirmRecognizer else {
            resumeSpotting()
            return
        }
        let step = window.frame(nowMs: now, loud: AudioLevel.dbfs(samples) >= AudioLevel.loudDb)
        confirmWindow = window
        switch step {
        case .discard:
            return
        case .feed:
            if windowStartSeconds < 0 {
                windowStartSeconds = Double(confirmFed) / Double(Self.sampleRate)
                confirmOpenDb = AudioLevel.dbfs(samples)
            }
            let state = accept(confirmRecognizer, samples)
            confirmFed += Int64(samples.count)
            guard state == 1 else { return }
            let json = String(cString: vosk_recognizer_result(confirmRecognizer))
            // An endpoint on silence before the time is up: keep listening.
            guard !VoskResults.words(json).isEmpty else { return }
            finishConfirm(json, reason: "endpoint")
        case .end:
            finishConfirm(String(cString: vosk_recognizer_final_result(confirmRecognizer)), reason: "window_end")
        }
    }

    /// The answer as numbers and codes; the words themselves are dropped here.
    private func finishConfirm(_ json: String, reason: String) {
        guard let window = confirmWindow else {
            resumeSpotting()
            return
        }
        let outcome = ConfirmOutcome.of(
            VoskResults.words(json), yes: language.yesWords, no: language.noWords, window: window,
            windowStartSeconds: windowStartSeconds, openDb: confirmOpenDb, reason: reason)
        resumeSpotting()
        onConfirm?(outcome)
    }

    /// Back to the wake word: the spotter's clock mapping restarts at the newest sample (the held audio was never fed
    /// to it), as at the end of a stage 2.
    private func resumeSpotting() {
        hold = nil
        confirmWindow = nil
        windowStartSeconds = -1
        confirmOpenDb = nil
        debounce.reset()
        segmentFed = wakeFed
        segmentGlobal = ring.end
    }

    private func feedWake(_ samples: [Int16]) {
        guard let wakeRecognizer else { return }
        let state = accept(wakeRecognizer, samples)
        wakeFed += Int64(samples.count)
        chunks += 1
        if state == 1 {
            debounce.reset()
            let words = VoskResults.words(String(cString: vosk_recognizer_result(wakeRecognizer)))
            if let hit = matcher.find(words, threshold: language.confidenceMin) { wake(hit, partial: false) }
        } else if state == 0, chunks % Self.partialEvery == 0 {
            let words = VoskResults.words(String(cString: vosk_recognizer_partial_result(wakeRecognizer)))
            if let hit = debounce.partial(matcher.find(words, threshold: language.confidenceMin)) {
                wake(hit, partial: true)
            }
        }
    }

    private func wake(_ hit: WakeHit, partial: Bool) {
        let endGlobal = segmentGlobal + (Int64(hit.endSeconds * Double(Self.sampleRate)) - segmentFed)
        let now = Date()
        onWake?(Wake(phrase: hit.phrase, confidence: hit.confidence, partial: partial, at: now))
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        debounce.reset()
        guard let commandRecognizer else { return }
        applyEndpointMode(commandRecognizer)
        vosk_recognizer_reset(commandRecognizer)
        inCommand = true
        commandStartGlobal = ring.end
        commandWakeAt = now
        let replay = ring.samples(from: endGlobal)
        stageFed = 0
        recorder = CommandRecorder(
            diagnostics: CommandDiagnostics(
                endpointMode: appliedEndpointMode, replayMs: Self.ms(Int64(replay.count)),
                wakeEndMs: Int((hit.endSeconds * 1000).rounded()), wakeFedMs: Self.ms(wakeFed),
                recogniserClockStartMs: Self.ms(commandClockFed)),
            keepText: captureText)
        if !replay.isEmpty { feedCommand(replay, live: false) }
    }

    /// The guided test's endpointer mode, set on the command recogniser only (it persists across
    /// `vosk_recognizer_reset`, so going back to `current` sets the model's default again). Never the wake recogniser.
    private func applyEndpointMode(_ recognizer: OpaquePointer) {
        guard wantedEndpointMode != appliedEndpointMode else { return }
        switch wantedEndpointMode {
        case .current: vosk_recognizer_set_endpointer_mode(recognizer, VOSK_EP_ANSWER_DEFAULT)
        case .patient: vosk_recognizer_set_endpointer_mode(recognizer, VOSK_EP_ANSWER_VERY_LONG)
        }
        appliedEndpointMode = wantedEndpointMode
    }

    private func feedCommand(_ samples: [Int16], live: Bool = true) {
        guard let commandRecognizer, inCommand else { return }
        let state = accept(commandRecognizer, samples)
        stageFed += Int64(samples.count)
        commandClockFed += Int64(samples.count)
        let source: CommandAudioSource = live ? .live : .replay
        if state == 1 {
            let json = String(cString: vosk_recognizer_result(commandRecognizer))
            recorder?.segment(json, offsetMs: Self.ms(stageFed), source: source, end: .endpoint)
            let text = VoskResults.text(json)
            if !text.isEmpty {
                finishCommand(text: text, reason: "final")
                return
            }
        } else if state == 0, recorder?.keepText == true {
            // Only while text is kept (a guided test with the switch on): Vosk's partial answer is a read of the
            // decoder's best path (const in Kaldi), so asking does not change what is recognised.
            let json = String(cString: vosk_recognizer_partial_result(commandRecognizer))
            recorder?.partial(json, offsetMs: Self.ms(stageFed), source: source)
        }
        let elapsedMs = Int((ring.end - commandStartGlobal) * 1000 / Int64(Self.sampleRate))
        guard live, elapsedMs >= language.commandMaxMs else { return }
        let json = String(cString: vosk_recognizer_final_result(commandRecognizer))
        recorder?.segment(json, offsetMs: Self.ms(stageFed), source: source, end: .maxTime)
        let text = VoskResults.text(json)
        finishCommand(text: text, reason: text.isEmpty ? "timeout_empty" : "timeout")
    }

    private func finishCommand(text: String, reason: String) {
        inCommand = false
        let durationMs = Int(Date().timeIntervalSince(commandWakeAt) * 1000)
        let diagnostics = recorder?.finish(audioMs: Self.ms(stageFed))
        recorder = nil
        // The probe holds from this very sample, so the spotter never hears the sentence the controller is about to
        // speak (an interruption never leads to a probe).
        let held = probeAfterCommand && reason != "interrupted"
        if held { hold = .muted(sinceMs: audioMs) }
        onCommand?(Command(
            at: commandWakeAt, text: text, reason: reason, durationMs: durationMs, diagnostics: diagnostics,
            heldForProbe: held))
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        segmentFed = wakeFed
        segmentGlobal = ring.end
    }

    private static func ms(_ samples: Int64) -> Int {
        Int(samples * 1000 / Int64(sampleRate))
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
