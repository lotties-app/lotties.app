import Foundation

/// One word of a Vosk answer: its MBR confidence and its times on the recogniser's clock (seconds of audio fed).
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

/// One answer of a recogniser's n-best list: its text as Vosk gave it (`[unk]` kept) and its score.
public struct VoskAlternative: Equatable {
    public let raw: String
    public let score: Double

    public init(raw: String, score: Double) {
        self.raw = raw
        self.score = score
    }

    /// The text without `[unk]`.
    public var text: String {
        raw.split(separator: " ").filter { $0 != VoskResults.unk }.joined(separator: " ")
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

/// Reading Vosk's JSON answers; the same rules as the Android engine (VoskResults.kt on the Android wake branch).
public enum VoskResults {
    public static let unk = "[unk]"

    public static func words(_ json: String) -> [HeardWord] {
        guard let root = object(json) else { return [] }
        let list = (root["partial_result"] as? [[String: Any]]) ?? (root["result"] as? [[String: Any]]) ?? []
        return list.compactMap { item in
            guard let word = item["word"] as? String, !word.isEmpty else { return nil }
            return HeardWord(
                word: word, start: number(item["start"]), end: number(item["end"]), conf: number(item["conf"]))
        }
    }

    /// The text of a final answer without `[unk]`; empty when nothing but noise was heard. Kept in memory only.
    public static func text(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        let text = root["text"] as? String ?? ""
        return text.split(separator: " ").filter { $0 != unk }.joined(separator: " ")
    }

    /// The text of a final answer as Vosk gave it, `[unk]` kept (diagnostics only). Kept in memory only.
    public static func rawText(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        return root["text"] as? String ?? ""
    }

    /// The text of a partial answer as Vosk gave it, `[unk]` kept; empty when none (diagnostics only).
    public static func partialText(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        return root["partial"] as? String ?? ""
    }

    /// The n-best answer of a recogniser with `vosk_recognizer_set_max_alternatives` (the guided test v2):
    /// `{"alternatives":[{"confidence":..., "text":...}, ...]}`, best first. Vosk's `confidence` here is the path's
    /// score (larger is better), not a 0-1 confidence; such an answer has no per-word confidence. Kept in memory and in
    /// the guided test v2's files only.
    public static func alternatives(_ json: String) -> [VoskAlternative] {
        guard let root = object(json), let list = root["alternatives"] as? [[String: Any]] else { return [] }
        return list.map { item in
            VoskAlternative(raw: item["text"] as? String ?? "", score: number(item["confidence"]))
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

    public var start: Int64 { max(0, end - Int64(storage.count)) }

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

    public mutating func clear() {
        head = 0
        end = 0
        for index in storage.indices { storage[index] = 0 }
    }
}
