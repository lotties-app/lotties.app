import Foundation

// Reading Vosk's answers, the wake matcher, its debounce, the ring buffer and the grammar words: copied from the
// prototype (code/mobile/ios/WakeSpike/LottiesWakeSpikeCore/Sources/LottiesWakeSpikeCore/VoskResults.swift, the rules of
// the Android engine, VoskResults.kt), plus the n-best reading of the command recogniser (`command`), as Android's
// `VoskResults.alternatives`. Texts stay in memory: nothing here logs or stores.

/// One word of a Vosk answer: its MBR confidence and its times on the recogniser's clock (seconds of audio fed since the
/// recogniser was made; `vosk_recognizer_reset` does not restart that clock).
public struct HeardWord: Equatable {
    public let word: String
    public let start: Double
    public let end: Double
    public let conf: Double

    public init(word: String, start: Double, end: Double, conf: Double) {
        self.word = word
        self.start = start
        self.end = end
        self.conf = conf
    }
}

/// A wake: which configured spelling fired, its lowest word confidence, where it ended on the recogniser's clock.
public struct WakeHit: Equatable {
    public let phrase: String
    public let confidence: Double
    public let endSeconds: Double

    public init(phrase: String, confidence: Double, endSeconds: Double) {
        self.phrase = phrase
        self.confidence = confidence
        self.endSeconds = endSeconds
    }
}

/// What the command recogniser (n-best, `vosk_recognizer_set_max_alternatives(3)`) gave for one final answer.
public struct CommandResult: Equatable {
    /// The alternatives, best first, without `[unk]`, blank ones and repeats (Android's `VoskResults.alternatives`).
    public let texts: [String]
    /// The best alternative's words with their times (empty when Vosk gave none in n-best mode).
    public let bestWords: [HeardWord]
    /// The best alternative's words as text, `[unk]` kept, split on spaces (for the re-wake rule).
    public let bestTokens: [String]

    public init(texts: [String], bestWords: [HeardWord], bestTokens: [String]) {
        self.texts = texts
        self.bestWords = bestWords
        self.bestTokens = bestTokens
    }

    /// Nothing but noise or silence.
    public var isEmpty: Bool { texts.isEmpty }
}

/// What a stage 2 partial answer holds (`VoskResults.partialSpeech`).
public enum PartialSpeech: String, Equatable {
    /// Nothing yet. Not named `none`, which reads as nil (as `ConfirmAnswer.nothing`).
    case nothing = "none"
    /// Only `[unk]`: noise, not the start of a command.
    case unkOnly = "unk_only"
    /// At least one word of the grammar: the command started.
    case words
}

/// Reading Vosk's JSON answers; the same rules as the Android engine (VoskResults.kt).
public enum VoskResults {
    public static let unk = "[unk]"

    /// The words of a partial (`partial_result`) or final (`result`) answer; empty when there are none.
    public static func words(_ json: String) -> [HeardWord] {
        guard let root = object(json) else { return [] }
        let list = (root["partial_result"] as? [[String: Any]]) ?? (root["result"] as? [[String: Any]]) ?? []
        return wordsOf(list)
    }

    /// The text of a final answer without `[unk]`; empty when nothing but noise was heard. Kept in memory only.
    public static func text(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        return withoutUnk(root["text"] as? String ?? "")
    }

    /// The text of a final answer as Vosk gave it, `[unk]` kept (the yes/no stage passes it to the core as it is, so
    /// any other sound heard with a yes word is not a clear yes). Kept in memory only.
    public static func rawText(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        return (root["text"] as? String ?? "").trimmingCharacters(in: .whitespaces)
    }

    /// The text of a partial answer as Vosk gave it, `[unk]` kept; empty when none.
    public static func partialText(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        return (root["partial"] as? String ?? "").trimmingCharacters(in: .whitespaces)
    }

    /// The n-best answer of the command recogniser (`{"alternatives": [{"text", "result"?}, ...]}`), or a plain one
    /// (`{"text", "result"}`) when the recogniser gave no alternatives.
    public static func command(_ json: String) -> CommandResult {
        guard let root = object(json) else { return CommandResult(texts: [], bestWords: [], bestTokens: []) }
        let items: [[String: Any]]
        if let alternatives = root["alternatives"] as? [[String: Any]] {
            items = alternatives
        } else {
            items = [root]
        }
        var texts: [String] = []
        for item in items {
            let text = withoutUnk(item["text"] as? String ?? "")
            if !text.isEmpty && !texts.contains(text) { texts.append(text) }
        }
        let best = items.first ?? [:]
        let bestTokens = (best["text"] as? String ?? "").split(separator: " ").map(String.init)
        let bestWords = wordsOf(best["result"] as? [[String: Any]] ?? [])
        return CommandResult(texts: texts, bestWords: bestWords, bestTokens: bestTokens)
    }

    /// What a stage 2 partial answer holds (F2, build 63.5): only a partial with a word other than `[unk]` is the start
    /// of a command. A partial of `[unk]` alone is noise (breath, the TV, a fan): it starts nothing, so the wake tone
    /// still plays after the silence and the command's time limit does not start from noise.
    public static func partialSpeech(_ partialText: String) -> PartialSpeech {
        let trimmed = partialText.trimmingCharacters(in: .whitespaces)
        if trimmed.isEmpty { return .nothing }
        return withoutUnk(trimmed).isEmpty ? .unkOnly : .words
    }

    static func withoutUnk(_ text: String) -> String {
        text.split(separator: " ").filter { $0 != unk && !$0.isEmpty }.joined(separator: " ")
    }

    private static func wordsOf(_ list: [[String: Any]]) -> [HeardWord] {
        list.compactMap { item in
            guard let word = item["word"] as? String, !word.isEmpty else { return nil }
            return HeardWord(
                word: word, start: number(item["start"]), end: number(item["end"]), conf: number(item["conf"]))
        }
    }

    /// A JSON number as a Double (an NSNumber on Apple platforms; possibly a Swift number on Linux, where the tests run).
    private static func number(_ value: Any?) -> Double {
        if let number = value as? NSNumber { return number.doubleValue }
        if let double = value as? Double { return double }
        if let int = value as? Int { return Double(int) }
        return 0
    }

    private static func object(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}

/// The words of a grammar (phrases split on spaces, `[unk]` kept whole), sorted and unique: each one is checked against
/// the model's vocabulary, since Vosk silently drops a missing word from a grammar ("lot ease" needs "lot" and "ease").
public enum GrammarWords {
    public static func of(_ phrases: [String]) -> [String] {
        var words = Set<String>()
        for phrase in phrases {
            if phrase == VoskResults.unk { words.insert(phrase); continue }
            for word in phrase.split(separator: " ") where !word.isEmpty { words.insert(String(word)) }
        }
        return words.sorted()
    }
}

/// The voice phrases' extra grammar (docs/design/53-voice-synonym-catalog.md 5.3 and 5.4): read leniently from
/// `commandGrammar.extra` (anything else is no extra), and split by the model's words. The committed grammar is checked
/// fail closed as before; an extra phrase with a word the model lacks is dropped and counted, never a reason to stop.
public enum GrammarExtras {
    /// `extra` as the core sends it (`{phrasesVersion, phrases}`), without `[unk]`, a repeat, an empty phrase or one
    /// already in `base`; nil when it is absent or not one, or nothing is left.
    public static func read(_ value: Any?, base: [String], unk: String) -> (version: Int, phrases: [String])? {
        guard let extra = value as? [String: Any], let version = JSONValue.int64(extra["phrasesVersion"]),
              JSONValue.bool(extra["phrasesVersion"]) == nil, version > 0, version <= Int64(Int32.max),
              let list = extra["phrases"] as? [Any]
        else { return nil }
        var seen = Set(base)
        var phrases: [String] = []
        for item in list {
            guard let phrase = item as? String, phrase != unk, !phrase.isEmpty,
                  !phrase.split(separator: " ").isEmpty, !seen.contains(phrase)
            else { continue }
            seen.insert(phrase)
            phrases.append(phrase)
        }
        return phrases.isEmpty ? nil : (Int(version), phrases)
    }

    /// The extra phrases whose every word the model has (`has`, Vosk's find-word check), in order, and how many were
    /// dropped. Each word is asked once.
    public static func keep(_ phrases: [String], has: (String) -> Bool) -> (kept: [String], dropped: Int) {
        var known: [String: Bool] = [:]
        var kept: [String] = []
        for phrase in phrases {
            let words = GrammarWords.of([phrase])
            let ok = !words.isEmpty && words.allSatisfy { word in
                if let found = known[word] { return found }
                let found = has(word)
                known[word] = found
                return found
            }
            if ok { kept.append(phrase) }
        }
        return (kept, phrases.count - kept.count)
    }
}

/// Finds the configured wake phrases in a word sequence (stage 1). A phrase of several words ("lot ease", "hey lottie")
/// fires only as consecutive words, each at least `threshold` sure.
public struct WakeMatcher {
    public static let endToleranceSeconds = 0.1
    private let phrases: [(phrase: String, tokens: [String])]

    public init(_ phrases: [String]) {
        self.phrases = phrases
            .map { (phrase: $0, tokens: $0.split(separator: " ").map(String.init)) }
            .filter { !$0.tokens.isEmpty }
    }

    /// The latest phrase whose every word is at least `threshold` sure; at the same end the longest wins.
    public func find(_ words: [HeardWord], threshold: Double) -> WakeHit? {
        var best: WakeHit?
        var bestLength = 0
        for (phrase, tokens) in phrases where tokens.count <= words.count {
            for start in 0...(words.count - tokens.count) {
                let slice = Array(words[start..<(start + tokens.count)])
                guard slice.map(\.word) == tokens else { continue }
                let confidence = slice.map(\.conf).min() ?? 0
                guard confidence >= threshold, let end = slice.last?.end else { continue }
                if let current = best {
                    let later = end > current.endSeconds + Self.endToleranceSeconds
                    let sameEndLonger = end >= current.endSeconds - Self.endToleranceSeconds && tokens.count > bestLength
                    guard later || sameEndLonger else { continue }
                }
                best = WakeHit(phrase: phrase, confidence: confidence, endSeconds: end)
                bestLength = tokens.count
            }
        }
        return best
    }

    /// A rejected candidate (the meters count them): a wake phrase is there, but not sure enough, so no wake.
    public func rejected(_ words: [HeardWord], threshold: Double) -> Bool {
        find(words, threshold: threshold) == nil && find(words, threshold: 0) != nil
    }
}

/// A partial answer can still change: a partial wake counts only when two partials in a row agree.
public struct WakeDebounce {
    private var last: WakeHit?

    public init() {}

    public mutating func partial(_ hit: WakeHit?) -> WakeHit? {
        let previous = last
        last = hit
        guard let hit, let previous else { return nil }
        let same = previous.phrase == hit.phrase
            && abs(previous.endSeconds - hit.endSeconds) <= WakeMatcher.endToleranceSeconds
        return same ? hit : nil
    }

    public mutating func reset() {
        last = nil
    }
}

/// The last seconds of 16 kHz audio, memory only, so the command said in the same breath as the wake word is not lost.
public struct RingBuffer {
    private var storage: [Int16]
    private var head = 0
    /// Global index (samples since the session started) of the sample after the newest one.
    public private(set) var end: Int64 = 0

    public init(capacity: Int) {
        storage = [Int16](repeating: 0, count: max(capacity, 1))
    }

    /// The oldest global index still held (never one from before the last `clear()`).
    public var start: Int64 { max(cleared, max(0, end - Int64(storage.count))) }

    public mutating func append(_ samples: [Int16]) {
        for sample in samples {
            storage[head] = sample
            head = (head + 1) % storage.count
        }
        end += Int64(samples.count)
    }

    /// The samples with global indices in [from, end), clamped to what is still held.
    public func samples(from: Int64) -> [Int16] {
        let first = max(from, start)
        guard first < end else { return [] }
        let count = Int(end - first)
        var result = [Int16]()
        result.reserveCapacity(count)
        var index = (head - count + storage.count * 2) % storage.count
        for _ in 0..<count {
            result.append(storage[index])
            index = (index + 1) % storage.count
        }
        return result
    }

    /// Forgets the audio (an interruption: audio before a gap is never joined to audio after it). The global index goes
    /// on, so positions taken before stay comparable.
    public mutating func clear() {
        head = 0
        for index in storage.indices { storage[index] = 0 }
        cleared = end
    }

    /// The first global index after the last `clear()`: nothing before it is returned.
    public private(set) var cleared: Int64 = 0
}
