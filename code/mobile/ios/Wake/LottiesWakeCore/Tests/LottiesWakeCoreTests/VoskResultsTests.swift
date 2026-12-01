import Foundation
import XCTest
@testable import LottiesWakeCore

/// Stage 1 and stage 2 readings (copied from the prototype's WakeMatcherTests, plus the n-best command reading), against
/// the repository's wake data of both languages.
final class VoskResultsTests: XCTestCase {
    private func word(_ text: String, _ start: Double, _ end: Double, _ conf: Double = 0.95) -> HeardWord {
        HeardWord(word: text, start: start, end: end, conf: conf)
    }

    func testEveryWakePhraseOfBothLanguagesMatchesItself() throws {
        for language in try RepoData.both() {
            let matcher = WakeMatcher(language.phrases)
            for phrase in language.phrases {
                let tokens = phrase.split(separator: " ").map(String.init)
                let heard = tokens.enumerated().map { word($1, Double($0), Double($0) + 0.5) }
                XCTAssertEqual(matcher.find(heard, threshold: 0.8)?.phrase, phrase, language.code)
            }
            XCTAssertTrue(GrammarWords.of(language.phrases + language.distractors + ["[unk]"]).contains("[unk]"))
        }
    }

    func testLotEaseNeedsBothWordsInOrder() {
        let matcher = WakeMatcher(["lottie", "lot ease", "hey lottie", "ask lottie"])
        let hit = matcher.find([word("lot", 0.2, 0.5, 0.9), word("ease", 0.5, 0.9, 0.85)], threshold: 0.8)
        XCTAssertEqual(hit, WakeHit(phrase: "lot ease", confidence: 0.85, endSeconds: 0.9))
        XCTAssertNil(matcher.find([word("ease", 0, 0.3), word("lot", 0.3, 0.6)], threshold: 0.8))
        XCTAssertNil(matcher.find([word("a", 0, 0.2), word("lot", 0.2, 0.5), word("easier", 0.5, 0.9)], threshold: 0.8))
        XCTAssertNil(matcher.find([word("lot", 0, 0.3, 0.95), word("ease", 0.3, 0.6, 0.7)], threshold: 0.8))
        XCTAssertTrue(matcher.rejected([word("lot", 0, 0.3, 0.95), word("ease", 0.3, 0.6, 0.7)], threshold: 0.8))
        XCTAssertFalse(matcher.rejected([word("latte", 0, 0.3, 0.95)], threshold: 0.8))
    }

    func testTheLongestPhraseWinsAtTheSameEnd() {
        let matcher = WakeMatcher(["lotes", "peça ao lotes"])
        let hit = matcher.find([word("peça", 0, 0.3), word("ao", 0.3, 0.4), word("lotes", 0.4, 0.8)], threshold: 0.8)
        XCTAssertEqual(hit?.phrase, "peça ao lotes")
    }

    func testReadsVoskAnswers() {
        let final = #"{"result":[{"conf":1.000000,"end":1.02,"start":0.6,"word":"lot"},{"conf":0.871,"end":1.4,"start":1.02,"word":"ease"}],"text":"lot ease"}"#
        XCTAssertEqual(VoskResults.words(final), [word("lot", 0.6, 1.02, 1.0), word("ease", 1.02, 1.4, 0.871)])
        let partial = #"{"partial":"hey lottie","partial_result":[{"conf":0.9,"end":0.4,"start":0.1,"word":"hey"}]}"#
        XCTAssertEqual(VoskResults.words(partial).map(\.word), ["hey"])
        XCTAssertEqual(VoskResults.partialText(partial), "hey lottie")
        XCTAssertEqual(VoskResults.partialText(#"{"partial":""}"#), "")
        XCTAssertEqual(VoskResults.text(#"{"text":"[unk] wet diaper [unk]"}"#), "wet diaper")
        XCTAssertEqual(VoskResults.text(#"{"text":"[unk]"}"#), "")
        XCTAssertEqual(VoskResults.rawText(#"{"text":"sim [unk]"}"#), "sim [unk]")
        XCTAssertEqual(VoskResults.words("not json"), [])
    }

    func testReadsTheNBestCommandAnswer() {
        let json = #"""
            {"alternatives":[
              {"confidence":312.5,"result":[{"end":0.9,"start":0.5,"word":"lotes"},{"end":1.4,"start":0.95,"word":"fralda"}],"text":"lotes fralda"},
              {"confidence":300.1,"text":"[unk] fralda"},
              {"confidence":299.0,"text":"fralda"},
              {"confidence":12.0,"text":"[unk]"}
            ]}
            """#
        let result = VoskResults.command(json)
        XCTAssertEqual(result.texts, ["lotes fralda", "fralda"])
        XCTAssertEqual(result.bestWords.map(\.word), ["lotes", "fralda"])
        XCTAssertEqual(result.bestWords.first?.end, 0.9)
        XCTAssertEqual(result.bestTokens, ["lotes", "fralda"])
        XCTAssertFalse(result.isEmpty)
        let plain = VoskResults.command(#"{"text":"[unk]"}"#)
        XCTAssertTrue(plain.isEmpty)
        XCTAssertEqual(plain.bestTokens, ["[unk]"])
        XCTAssertTrue(VoskResults.command("{").isEmpty)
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

    func testRingBufferKeepsTheLastSamplesAndForgetsAcrossAGap() {
        var ring = RingBuffer(capacity: 4)
        ring.append([1, 2, 3])
        ring.append([4, 5, 6])
        XCTAssertEqual(ring.end, 6)
        XCTAssertEqual(ring.samples(from: 0), [3, 4, 5, 6])
        XCTAssertEqual(ring.samples(from: 4), [5, 6])
        XCTAssertEqual(ring.samples(from: 9), [])
        ring.clear()
        XCTAssertEqual(ring.end, 6, "the global index goes on")
        XCTAssertEqual(ring.samples(from: 0), [])
        ring.append([7, 8])
        XCTAssertEqual(ring.samples(from: 0), [7, 8], "nothing from before the gap")
        XCTAssertEqual(ring.start, 6)
    }
}
