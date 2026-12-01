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
///
/// The guided test v2 (a session started for it, `guidedV2`): the engine is PARKED (discards all audio, no limit) except
/// while the controller opens one attempt's listening (`v2Listen`: the beep's guard, then the wake word for at most
/// `maxWaitMs`, then stage 2 as usual, after which it parks again) or a yes/no window from the park (`beginConfirm`).
/// Every sample fed to a recogniser in those phases also goes into the attempt's clip (`ClipBuffer`, memory only; the
/// controller takes it with `v2TakeClip` and writes it to the test's folder): the person's voice only, never the phone's
/// own speech or beeps, which play while the engine is parked. Stage 2 always keeps its text, words and partials then,
/// and a second command recogniser fed the same audio gives up to three alternatives.
final class WakeEngine {
    struct Wake {
        let phrase: String
        let confidence: Double
        let partial: Bool
        let at: Date
        /// Guided test v2: the attempt whose listening heard it, and the audio from the beep's report to the wake.
        let v2Seq: Int?
        let msFromBeep: Int?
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
        /// Guided test v2 only: the alternatives recogniser's n-best answer, and the attempt.
        let alternatives: [VoskAlternative]
        let v2Seq: Int?
    }

    /// Where the probe holds the audio (read and written on `queue`).
    private enum Hold {
        /// Everything discarded while the app speaks; `sinceMs` on the audio clock.
        case muted(sinceMs: Int)
        /// The yes/no window (its guard, then listening).
        case confirm
        /// The echo guard after a sentence that did not lead to a window, then spotting.
        case guarding(untilMs: Int)
        /// Guided test v2: everything discarded until the controller opens a listening or a yes/no window.
        case parked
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
    /// Guided test v2: an attempt's listening ended without a wake (`timeout`, or `interrupted` by an audio gap).
    var onV2ListenEnded: ((_ seq: Int, _ reason: String) -> Void)?

    /// Whether this session may hold for the probe (the switch as it was at Start); it decides whether the yes/no
    /// recogniser is made at all.
    let probe: Bool
    /// Whether this session runs the guided test v2 (parked between attempts, clips, alternatives).
    let guidedV2: Bool

    private var model: OpaquePointer?
    private var wakeRecognizer: OpaquePointer?
    private var commandRecognizer: OpaquePointer?
    /// Guided test v2: a second command recogniser with `set_max_alternatives`, fed the same stage 2 audio (Vosk gives
    /// either per-word confidences or an n-best list from one recogniser, not both).
    private var alternativesRecognizer: OpaquePointer?
    /// Its n-best answer when it closed a segment on the chunk being fed (nil on any other chunk).
    private var alternativesAtThisChunk: [VoskAlternative]?

    // Guided test v2 (read and written on `queue`).
    private var v2Seq: Int?
    /// From `v2Listen` to the end of that listening (no wake in time, an audio gap, or the end of its stage 2).
    private var v2Listening = false
    /// The audio clock when the beep was reported played back, when spotting starts (after the beep's guard), and how
    /// long it waits for the wake word.
    private var v2BeepMs = 0
    private var v2SpotStartMs = 0
    private var v2MaxWaitMs = 0
    private var clip = ClipBuffer(maxSamples: V2Timings.maxClipMs * WakeEngine.sampleRate / 1000)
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

    init(language: WakeLanguage, probe: Bool, guidedV2: Bool = false) {
        self.language = language
        self.probe = probe && !guidedV2
        self.guidedV2 = guidedV2
        matcher = WakeMatcher(language.wakePhrases)
        ring = RingBuffer(capacity: language.ringBufferMs * Self.sampleRate / 1000)
        // A guided test v2 session hears nothing until the controller opens the first attempt.
        if guidedV2 { hold = .parked }
    }

    deinit {
        if let wakeRecognizer { vosk_recognizer_free(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_free(commandRecognizer) }
        if let alternativesRecognizer { vosk_recognizer_free(alternativesRecognizer) }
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
        if guidedV2 {
            // The same grammar (or free-form) as the command recogniser, answering with up to three alternatives. A
            // failure only leaves the alternatives empty.
            let alternatives: OpaquePointer?
            if let phrases = language.commandGrammar, commandWordsMissing.isEmpty, let commandJSON = Self.json(phrases) {
                alternatives = vosk_recognizer_new_grm(loaded, Float(Self.sampleRate), commandJSON)
            } else {
                alternatives = vosk_recognizer_new(loaded, Float(Self.sampleRate))
            }
            if let alternatives {
                vosk_recognizer_set_max_alternatives(alternatives, Int32(V2Command.maxAlternatives))
                vosk_recognizer_set_words(alternatives, 1)
                alternativesRecognizer = alternatives
            }
        }
        // The yes/no recogniser: the probe's window, or the guided test v2's rounds.
        guard probe || guidedV2 else { return }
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
        // A guided test v2 session spots only inside an attempt's listening.
        if guidedV2 && !v2Listening && !inCommand {
            hold = .parked
            return
        }
        // Guided test v2: what the recognisers are fed now is the attempt's clip.
        if v2Listening { clip.append(samples) }
        if inCommand {
            feedCommand(samples)
        } else {
            feedWake(samples)
            v2CheckWait()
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
            endConfirmHold()
            onConfirm?(outcome)
        }
        // A guided test v2 attempt that was still waiting for the wake word ends without one.
        if v2Listening, let seq = v2Seq {
            v2Listening = false
            hold = .parked
            onV2ListenEnded?(seq, "interrupted")
        }
    }

    // MARK: - Probe (T10, design 51 section 17.4 P0)

    /// The audio clock: ms of audio received since start.
    private var audioMs: Int {
        Int(samplesReceived * 1000 / Int64(Self.sampleRate))
    }

    /// The question was spoken to its end: discard `guardMs` more, then listen `listenMs` with the yes/no grammar.
    /// Only from a probe hold, or from the guided test v2's park. Call on `queue`.
    func beginConfirm(guardMs: Int, listenMs: Int) {
        guard let current = hold, Self.mayConfirm(from: current) else {
            onConfirm?(ConfirmOutcome.skipped("not_held", guardMs: guardMs, listenMs: listenMs))
            return
        }
        guard let confirmRecognizer, confirmWordsMissing.isEmpty else {
            hold = guidedV2 ? .parked : .guarding(untilMs: audioMs + guardMs)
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

    private static func mayConfirm(from hold: Hold) -> Bool {
        switch hold {
        case .muted, .parked: return true
        case .confirm, .guarding: return false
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
            // Also the beep's guard of a guided test v2 attempt, which then spots.
            if now >= until { resumeSpotting() }
        case .confirm:
            feedConfirm(samples, now: now)
        case .parked:
            return
        }
    }

    /// After a yes/no window: the probe spots again; the guided test v2 parks until its next attempt.
    private func endConfirmHold() {
        if guidedV2 {
            confirmWindow = nil
            windowStartSeconds = -1
            confirmOpenDb = nil
            hold = .parked
        } else {
            resumeSpotting()
        }
    }

    private func feedConfirm(_ samples: [Int16], now: Int) {
        guard var window = confirmWindow, let confirmRecognizer else {
            endConfirmHold()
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
            // Guided test v2: the answer joins the attempt's clip (what the yes/no recogniser hears).
            if guidedV2 { clip.append(samples) }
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

    /// The answer as numbers and codes; the words themselves are dropped here (the probe), or kept with their times for
    /// the guided test v2, whose report shows what was heard.
    private func finishConfirm(_ json: String, reason: String) {
        guard let window = confirmWindow else {
            endConfirmHold()
            return
        }
        let words = VoskResults.words(json)
        var outcome = ConfirmOutcome.of(
            words, yes: language.yesWords, no: language.noWords, window: window,
            windowStartSeconds: windowStartSeconds, openDb: confirmOpenDb, reason: reason)
        if guidedV2 {
            outcome.heard = words
            outcome.windowStartSeconds = windowStartSeconds >= 0 ? windowStartSeconds : nil
        }
        endConfirmHold()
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
        let fromBeep: Int? = v2Listening ? max(0, audioMs - v2BeepMs) : nil
        onWake?(Wake(
            phrase: hit.phrase, confidence: hit.confidence, partial: partial, at: now,
            v2Seq: v2Listening ? v2Seq : nil, msFromBeep: fromBeep))
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        debounce.reset()
        guard let commandRecognizer else { return }
        applyEndpointMode()
        vosk_recognizer_reset(commandRecognizer)
        if let alternativesRecognizer { vosk_recognizer_reset(alternativesRecognizer) }
        alternativesAtThisChunk = nil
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
            // The guided test v2 always keeps what stage 2 heard (its start screen says so).
            keepText: captureText || v2Listening)
        if !replay.isEmpty { feedCommand(replay, live: false) }
    }

    /// The guided test's endpointer mode, set on the command recognisers only (it persists across
    /// `vosk_recognizer_reset`, so going back to `current` sets the model's default again). Never the wake recogniser.
    private func applyEndpointMode() {
        guard wantedEndpointMode != appliedEndpointMode else { return }
        for recognizer in [commandRecognizer, alternativesRecognizer].compactMap({ $0 }) {
            switch wantedEndpointMode {
            case .current: vosk_recognizer_set_endpointer_mode(recognizer, VOSK_EP_ANSWER_DEFAULT)
            case .patient: vosk_recognizer_set_endpointer_mode(recognizer, VOSK_EP_ANSWER_VERY_LONG)
            }
        }
        appliedEndpointMode = wantedEndpointMode
    }

    private func feedCommand(_ samples: [Int16], live: Bool = true) {
        guard let commandRecognizer, inCommand else { return }
        let state = accept(commandRecognizer, samples)
        stageFed += Int64(samples.count)
        commandClockFed += Int64(samples.count)
        feedAlternatives(samples)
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
        // The alternatives of the segment that ended the stage: the one closed on this very chunk, else what the
        // recogniser holds now (it is fed in step with the command recogniser).
        var alternatives: [VoskAlternative] = []
        if let alternativesRecognizer, reason != "interrupted" {
            alternatives = alternativesAtThisChunk
                ?? VoskResults.alternatives(String(cString: vosk_recognizer_final_result(alternativesRecognizer)))
        }
        alternativesAtThisChunk = nil
        // The probe holds from this very sample, so the spotter never hears the sentence the controller is about to
        // speak (an interruption never leads to a probe).
        let held = probeAfterCommand && reason != "interrupted"
        if held { hold = .muted(sinceMs: audioMs) }
        // The guided test v2 parks from this very sample too: the attempt's listening part of the clip ends here.
        let seq: Int? = guidedV2 ? v2Seq : nil
        if guidedV2 {
            if v2Listening { clip.markCommandEnd() }
            v2Listening = false
            hold = .parked
        }
        onCommand?(Command(
            at: commandWakeAt, text: text, reason: reason, durationMs: durationMs, diagnostics: diagnostics,
            heldForProbe: held, alternatives: alternatives, v2Seq: seq))
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        if let alternativesRecognizer { vosk_recognizer_reset(alternativesRecognizer) }
        segmentFed = wakeFed
        segmentGlobal = ring.end
    }

    /// Feeds the alternatives recogniser the same stage 2 audio; keeps its n-best answer when it closes a segment on
    /// this chunk.
    private func feedAlternatives(_ samples: [Int16]) {
        guard let alternativesRecognizer else { return }
        let state = accept(alternativesRecognizer, samples)
        alternativesAtThisChunk = state == 1
            ? VoskResults.alternatives(String(cString: vosk_recognizer_result(alternativesRecognizer)))
            : nil
    }

    // MARK: - Guided test v2

    /// Opens one attempt's listening (the beep was just reported played back): discard `guardMs` (the beep's tail),
    /// then spot the wake word for at most `maxWaitMs`, then stage 2. The clip starts empty. Call on `queue`.
    func v2Listen(seq: Int, guardMs: Int, maxWaitMs: Int) {
        guard guidedV2 else { return }
        v2Abort()
        if let wakeRecognizer { vosk_recognizer_reset(wakeRecognizer) }
        debounce.reset()
        clip.reset()
        v2Seq = seq
        v2Listening = true
        v2BeepMs = audioMs
        v2SpotStartMs = audioMs + max(0, guardMs)
        v2MaxWaitMs = max(0, maxWaitMs)
        if guardMs > 0 {
            hold = .guarding(untilMs: v2SpotStartMs)
        } else {
            resumeSpotting()
        }
    }

    /// No wake word within the wait: the attempt's listening ends (the engine parks).
    private func v2CheckWait() {
        guard v2Listening, !inCommand, hold == nil, let seq = v2Seq, audioMs - v2SpotStartMs >= v2MaxWaitMs else {
            return
        }
        v2Listening = false
        hold = .parked
        onV2ListenEnded?(seq, "timeout")
    }

    /// Parks now, whatever runs (the controller ends an attempt, or stops the test); nothing is reported. Call on
    /// `queue`.
    func v2Abort() {
        guard guidedV2 else { return }
        if inCommand {
            inCommand = false
            recorder = nil
            alternativesAtThisChunk = nil
            if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
            if let alternativesRecognizer { vosk_recognizer_reset(alternativesRecognizer) }
            segmentFed = wakeFed
            segmentGlobal = ring.end
        }
        v2Listening = false
        confirmWindow = nil
        windowStartSeconds = -1
        confirmOpenDb = nil
        hold = .parked
    }

    /// The attempt's clip (and empties it). Call on `queue`, after the attempt ended (the engine is parked).
    func v2TakeClip() -> ClipBuffer {
        let taken = clip
        clip.reset()
        return taken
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
