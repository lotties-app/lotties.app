import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

/// The stage 1 rules against the wake data the prototype bundles (the English copy in WakeSpike/data and the pt-BR
/// file of the repository), so a data change that the matcher or the grammar handling would get wrong fails here.
final class WakeMatcherTests: XCTestCase {
    private static let spike = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private func wakeConfig(_ path: URL) throws -> [String: Any] {
        let data = try Data(contentsOf: path)
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    private func phrases(_ config: [String: Any]) throws -> [String] {
        try XCTUnwrap((config["wake"] as? [String: Any])?["phrases"] as? [String])
    }

    private func word(_ text: String, _ start: Double, _ end: Double, _ conf: Double = 0.95) -> HeardWord {
        HeardWord(word: text, start: start, end: end, conf: conf)
    }

    func testEnglishDataIsTheFinalWakeList() throws {
        let config = try wakeConfig(Self.spike.appendingPathComponent("data/wakeConfig.en.json"))
        XCTAssertEqual(try phrases(config), ["lottie", "lot ease", "hey lottie", "ask lottie"])
        let distractors = try XCTUnwrap((config["garbage"] as? [String: Any])?["distractors"] as? [String])
        let words = GrammarWords.of(try phrases(config) + distractors + ["[unk]"])
        // "lottie's" is not in the English model's vocabulary (design 51, English section): never in the wake grammar.
        XCTAssertFalse(words.contains("lottie's"))
        XCTAssertTrue(words.contains("lot") && words.contains("ease") && words.contains("[unk]"))
        XCTAssertFalse(distractors.contains("lottie"), "a wake phrase cannot be a distractor")
    }

    func testEnglishCommandGrammarStartsWithTheWakeList() throws {
        let data = try Data(contentsOf: Self.spike.appendingPathComponent("data/commandGrammar.en.json"))
        let grammar = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let list = try XCTUnwrap(grammar["phrases"] as? [String])
        XCTAssertEqual(Array(list.prefix(4)), ["lottie", "lot ease", "hey lottie", "ask lottie"])
        XCTAssertFalse(GrammarWords.of(list).contains("lottie's"))
        XCTAssertTrue(list.contains("bottle of one hundred twenty milliliters"))
        XCTAssertTrue(list.contains("bottle of four ounces"))
    }

    func testEveryWakePhraseOfBothLanguagesMatchesItself() throws {
        let english = try phrases(wakeConfig(Self.spike.appendingPathComponent("data/wakeConfig.en.json")))
        let portuguese = try phrases(wakeConfig(Self.spike
            .appendingPathComponent("../../../web/src/handsFree/wakeConfig.json").standardizedFileURL))
        for list in [english, portuguese] {
            let matcher = WakeMatcher(list)
            for phrase in list {
                let tokens = phrase.split(separator: " ").map(String.init)
                let heard = tokens.enumerated().map { word($1, Double($0), Double($0) + 0.5) }
                XCTAssertEqual(matcher.find(heard, threshold: 0.8)?.phrase, phrase)
            }
        }
    }

    func testLotEaseNeedsBothWordsInOrder() {
        let matcher = WakeMatcher(["lottie", "lot ease", "hey lottie", "ask lottie"])
        let hit = matcher.find([word("lot", 0.2, 0.5, 0.9), word("ease", 0.5, 0.9, 0.85)], threshold: 0.8)
        XCTAssertEqual(hit, WakeHit(phrase: "lot ease", confidence: 0.85, endSeconds: 0.9))
        XCTAssertNil(matcher.find([word("ease", 0, 0.3), word("lot", 0.3, 0.6)], threshold: 0.8))
        XCTAssertNil(matcher.find([word("a", 0, 0.2), word("lot", 0.2, 0.5), word("easier", 0.5, 0.9)], threshold: 0.8))
        XCTAssertNil(matcher.find([word("lot", 0, 0.3), word("is", 0.3, 0.5)], threshold: 0.8))
        XCTAssertNil(matcher.find([word("lot", 0, 0.3, 0.95), word("ease", 0.3, 0.6, 0.7)], threshold: 0.8))
    }

    func testTheLongestPhraseWinsAtTheSameEnd() {
        let matcher = WakeMatcher(["lottie", "lot ease", "hey lottie", "ask lottie"])
        let hit = matcher.find([word("hey", 0, 0.3), word("lottie", 0.3, 0.8)], threshold: 0.8)
        XCTAssertEqual(hit?.phrase, "hey lottie")
        let later = matcher.find([word("lottie", 0, 0.4), word("ask", 1.0, 1.2), word("lottie", 1.2, 1.6)], threshold: 0.8)
        XCTAssertEqual(later?.phrase, "ask lottie")
        XCTAssertEqual(later?.endSeconds, 1.6)
    }

    func testReadsVoskAnswers() {
        let final = #"{"result":[{"conf":1.000000,"end":1.02,"start":0.6,"word":"lot"},{"conf":0.871,"end":1.4,"start":1.02,"word":"ease"}],"text":"lot ease"}"#
        XCTAssertEqual(VoskResults.words(final), [word("lot", 0.6, 1.02, 1.0), word("ease", 1.02, 1.4, 0.871)])
        let partial = #"{"partial":"hey lottie","partial_result":[{"conf":0.9,"end":0.4,"start":0.1,"word":"hey"}]}"#
        XCTAssertEqual(VoskResults.words(partial).map(\.word), ["hey"])
        XCTAssertEqual(VoskResults.text(#"{"text":"[unk] wet diaper [unk]"}"#), "wet diaper")
        XCTAssertEqual(VoskResults.text(#"{"text":"[unk]"}"#), "")
        XCTAssertEqual(VoskResults.words("not json"), [])
    }

    func testPartialsCountOnlyWhenTwoAgree() {
        var debounce = WakeDebounce()
        let hit = WakeHit(phrase: "lottie", confidence: 0.9, endSeconds: 1.0)
        XCTAssertNil(debounce.partial(hit))
        XCTAssertEqual(debounce.partial(WakeHit(phrase: "lottie", confidence: 0.92, endSeconds: 1.05))?.phrase, "lottie")
        XCTAssertNil(debounce.partial(WakeHit(phrase: "lot ease", confidence: 0.9, endSeconds: 1.05)))
        debounce.reset()
        XCTAssertNil(debounce.partial(hit))
    }

    func testRingBufferKeepsTheLastSamples() {
        var ring = RingBuffer(capacity: 4)
        ring.append([1, 2, 3])
        ring.append([4, 5, 6])
        XCTAssertEqual(ring.end, 6)
        XCTAssertEqual(ring.samples(from: 0), [3, 4, 5, 6])
        XCTAssertEqual(ring.samples(from: 4), [5, 6])
        XCTAssertEqual(ring.samples(from: 9), [])
        ring.clear()
        XCTAssertEqual(ring.samples(from: 0), [])
    }
}
