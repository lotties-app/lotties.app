import CVosk
import Foundation
import LottiesWakeSpikeCore

/// The two Vosk stages of docs/design/51-wake-word.md section 2.5, on one serial queue: stage 1 listens with the wake
/// grammar (the configured spellings plus `[unk]` and distractors); after a wake, stage 2 (the command grammar, or the
/// model's free-form recogniser) gets the audio from the end of the wake word (replayed from the ring buffer) plus the
/// live audio until its first non-empty final answer or `commandMaxMs`. Audio and text stay in memory: nothing here
/// writes a file, logs, or sends anything; the command text goes to the screen only.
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
        vosk_recognizer_reset(commandRecognizer)
        inCommand = true
        commandStartGlobal = ring.end
        commandWakeAt = now
        let replay = ring.samples(from: endGlobal)
        if !replay.isEmpty { feedCommand(replay, live: false) }
    }

    private func feedCommand(_ samples: [Int16], live: Bool = true) {
        guard let commandRecognizer, inCommand else { return }
        if accept(commandRecognizer, samples) == 1 {
            let text = VoskResults.text(String(cString: vosk_recognizer_result(commandRecognizer)))
            if !text.isEmpty {
                finishCommand(text: text, reason: "final")
                return
            }
        }
        let elapsedMs = Int((ring.end - commandStartGlobal) * 1000 / Int64(Self.sampleRate))
        guard live, elapsedMs >= language.commandMaxMs else { return }
        let text = VoskResults.text(String(cString: vosk_recognizer_final_result(commandRecognizer)))
        finishCommand(text: text, reason: text.isEmpty ? "timeout_empty" : "timeout")
    }

    private func finishCommand(text: String, reason: String) {
        inCommand = false
        let durationMs = Int(Date().timeIntervalSince(commandWakeAt) * 1000)
        onCommand?(Command(at: commandWakeAt, text: text, reason: reason, durationMs: durationMs))
        if let commandRecognizer { vosk_recognizer_reset(commandRecognizer) }
        segmentFed = wakeFed
        segmentGlobal = ring.end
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
