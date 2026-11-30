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
/// controller may set the command recogniser's endpointer mode; it is applied at the start of a stage 2, never to the
/// wake recogniser, and free listening always runs with the model's default.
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
    /// What the controller asks for (a guided test), and the mode the command recogniser has now.
    private var wantedEndpointMode: CommandEndpointMode = .current
    private var appliedEndpointMode: CommandEndpointMode = .current
    private var captureText = false

    /// Samples received since start (read on `queue`).
    private(set) var samplesReceived: Int64 = 0

    init(language: WakeLanguage) {
        self.language = language
        matcher = WakeMatcher(language.wakePhrases)
        ring = RingBuffer(capacity: language.ringBufferMs * Self.sampleRate / 1000)
    }

    deinit {
        if let wakeRecognizer { vosk_recognizer_free(wakeRecognizer) }
        if let commandRecognizer { vosk_recognizer_free(commandRecognizer) }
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
        commandRecognizer = command
    }

    /// Set by `load()`: grammar or free-form, and the command grammar words the model lacks (config words, not speech).
    private(set) var commandMode = "?"
    private(set) var commandWordsMissing: [String] = []

    /// The guided test's options: stage 2's endpointer mode (`current` outside a guided test) and whether the next
    /// stage 2 keeps its raw text, words and partials (only during a guided step with "include recognised text" on).
    /// Both take effect at the start of the next stage 2, so one stage never mixes two settings. Call on `queue`.
    func setGuidedOptions(endpointMode: CommandEndpointMode, captureText: Bool) {
        wantedEndpointMode = endpointMode
        self.captureText = captureText
        // Turned off in the middle of a stage 2: what it kept so far goes too.
        if !captureText { recorder?.stopKeepingText() }
    }

    /// 16 kHz mono samples from the microphone. Call on `queue`.
    func feed(_ samples: [Int16]) {
        guard !samples.isEmpty, wakeRecognizer != nil else { return }
        ring.append(samples)
        samplesReceived += Int64(samples.count)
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
        onCommand?(Command(
            at: commandWakeAt, text: text, reason: reason, durationMs: durationMs, diagnostics: diagnostics))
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
