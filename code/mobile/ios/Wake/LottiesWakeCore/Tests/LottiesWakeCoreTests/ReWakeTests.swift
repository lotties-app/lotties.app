import Foundation
import XCTest
@testable import LottiesWakeCore

/// D2: a bare wake inside the command window is a new wake; at most two per wake; the point must move forward 200 ms.
final class ReWakeTests: XCTestCase {
    private let pt = ["lotes", "lótus", "peça ao lotes", "pede pro lotes", "pede ao lotes"]
    private let en = ["lottie", "lot ease", "hey lottie", "ask lottie"]

    private func result(_ words: [(String, Double, Double)]) -> CommandResult {
        let heard = words.map { HeardWord(word: $0.0, start: $0.1, end: $0.2, conf: 0) }
        return CommandResult(
            texts: [VoskResults.withoutUnk(words.map(\.0).joined(separator: " "))].filter { !$0.isEmpty },
            bestWords: heard, bestTokens: words.map(\.0))
    }

    /// Stage 2 began at global sample 160_000 (10 s), its recogniser clock then at 5 s (80_000 samples fed before).
    private func decide(_ r: CommandResult, phrases: [String], soFar: Int = 0, resultEnd: Int64 = 200_000) -> ReWake.Decision {
        ReWake.decide(
            r, phrases: phrases, rewakesSoFar: soFar, stageStartGlobal: 160_000, resultEndGlobal: resultEnd,
            sampleRate: 16_000, toGlobal: { seconds in 160_000 + (Int64(seconds * 16_000) - 80_000) })
    }

    func testOnlyWakePhrasesAreFoundAsAWholeSequence() {
        XCTAssertEqual(ReWake.onlyWakePhrases(["lotes"], phrases: pt), 0)
        XCTAssertEqual(ReWake.onlyWakePhrases(["lotes", "lotes"], phrases: pt), 1)
        XCTAssertEqual(ReWake.onlyWakePhrases(["peça", "ao", "lotes"], phrases: pt), 2)
        XCTAssertEqual(ReWake.onlyWakePhrases(["hey", "lottie", "lot", "ease"], phrases: en), 3)
        XCTAssertNil(ReWake.onlyWakePhrases(["lotes", "fralda"], phrases: pt))
        XCTAssertNil(ReWake.onlyWakePhrases(["lotes", "[unk]"], phrases: pt))
        XCTAssertNil(ReWake.onlyWakePhrases(["ao", "lotes"], phrases: pt))
        XCTAssertNil(ReWake.onlyWakePhrases([], phrases: pt))
    }

    func testABareWakeRestartsAtTheEndOfItsLastWord() {
        // "lotes" said from 5.5 s to 6.0 s on the recogniser clock: global 160_000 + (96_000 - 80_000) = 176_000.
        let decision = decide(result([("lotes", 5.5, 6.0)]), phrases: pt)
        XCTAssertEqual(decision, .rewake(ReWake.Candidate(restartGlobal: 176_000, advanceMs: 1_000)))
    }

    func testACommandAfterTheWakeIsACommand() {
        XCTAssertEqual(decide(result([("lotes", 5.5, 6.0), ("fralda", 6.1, 6.5)]), phrases: pt), .command)
        XCTAssertEqual(decide(result([("fralda", 5.1, 5.5)]), phrases: pt), .command)
    }

    func testAtMostTwoReWakesPerWake() {
        let bare = result([("lottie", 5.5, 6.0)])
        XCTAssertNotEqual(decide(bare, phrases: en, soFar: 1), .nothingHeard)
        XCTAssertEqual(decide(bare, phrases: en, soFar: 2), .nothingHeard)
    }

    func testThePointMustMoveForward() {
        // Ends 0.1 s after the stage began: 100 ms < 200 ms.
        XCTAssertEqual(decide(result([("lotes", 5.0, 5.1)]), phrases: pt), .nothingHeard)
    }

    func testWithoutWordTimesItRestartsAtTheEndOfTheAudioOfTheResult() {
        let noTimes = CommandResult(texts: ["lotes"], bestWords: [], bestTokens: ["lotes"])
        XCTAssertEqual(
            decide(noTimes, phrases: pt, resultEnd: 184_000),
            .rewake(ReWake.Candidate(restartGlobal: 184_000, advanceMs: 1_500)))
        XCTAssertEqual(decide(noTimes, phrases: pt, resultEnd: 162_000), .nothingHeard)
    }
}
