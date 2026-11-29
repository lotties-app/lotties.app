import Foundation

/// One word of a Vosk answer: its MBR confidence and its times on the recogniser's clock (seconds of audio fed).
struct HeardWord: Equatable {
    let word: String
    let start: Double
    let end: Double
    let conf: Double
}

/// A wake: which configured spelling fired, its lowest word confidence, where it ended on the recogniser's clock.
struct WakeHit: Equatable {
    let phrase: String
    let confidence: Double
    let endSeconds: Double
}

/// Reading Vosk's JSON answers; the same rules as the Android engine (VoskResults.kt on the Android wake branch).
enum VoskResults {
    static let unk = "[unk]"

    static func words(_ json: String) -> [HeardWord] {
        guard let root = object(json) else { return [] }
        let list = (root["partial_result"] as? [[String: Any]]) ?? (root["result"] as? [[String: Any]]) ?? []
        return list.compactMap { item in
            guard let word = item["word"] as? String, !word.isEmpty else { return nil }
            return HeardWord(
                word: word,
                start: (item["start"] as? NSNumber)?.doubleValue ?? 0,
                end: (item["end"] as? NSNumber)?.doubleValue ?? 0,
                conf: (item["conf"] as? NSNumber)?.doubleValue ?? 0)
        }
    }

    /// The text of a final answer without `[unk]`; empty when nothing but noise was heard. Kept in memory only.
    static func text(_ json: String) -> String {
        guard let root = object(json) else { return "" }
        let text = root["text"] as? String ?? ""
        return text.split(separator: " ").filter { $0 != unk }.joined(separator: " ")
    }

    private static func object(_ json: String) -> [String: Any]? {
        guard let data = json.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}

/// Finds the configured wake phrases in a word sequence (stage 1).
struct WakeMatcher {
    static let endToleranceSeconds = 0.1
    private let phrases: [(phrase: String, tokens: [String])]

    init(_ phrases: [String]) {
        self.phrases = phrases
            .map { (phrase: $0, tokens: $0.split(separator: " ").map(String.init)) }
            .filter { !$0.tokens.isEmpty }
    }

    /// The latest phrase whose every word is at least `threshold` sure; at the same end the longest wins.
    func find(_ words: [HeardWord], threshold: Double) -> WakeHit? {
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
struct WakeDebounce {
    private var last: WakeHit?

    mutating func partial(_ hit: WakeHit?) -> WakeHit? {
        let previous = last
        last = hit
        guard let hit, let previous else { return nil }
        let same = previous.phrase == hit.phrase
            && abs(previous.endSeconds - hit.endSeconds) <= WakeMatcher.endToleranceSeconds
        return same ? hit : nil
    }

    mutating func reset() {
        last = nil
    }
}

/// The last seconds of 16 kHz audio, memory only, so the command said in the same breath as the wake word is not lost.
struct RingBuffer {
    private var storage: [Int16]
    private var head = 0
    /// Global index (samples since the session started) of the sample after the newest one.
    private(set) var end: Int64 = 0

    init(capacity: Int) {
        storage = [Int16](repeating: 0, count: max(capacity, 1))
    }

    var start: Int64 { max(0, end - Int64(storage.count)) }

    mutating func append(_ samples: [Int16]) {
        for sample in samples {
            storage[head] = sample
            head = (head + 1) % storage.count
        }
        end += Int64(samples.count)
    }

    /// The samples with global indices in [from, end), clamped to what is still held.
    func samples(from: Int64) -> [Int16] {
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

    mutating func clear() {
        head = 0
        end = 0
        for index in storage.indices { storage[index] = 0 }
    }
}
