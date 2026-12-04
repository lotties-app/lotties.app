import Foundation
import XCTest
@testable import LottiesWakeCore

/// The yes/no stage on iOS (D7 as changed on 2026-12-01): echo guard, the "answer now" cue, its guard, the window, the
/// overlap rule without any sound level, and the tones.
final class ConfirmSequenceTests: XCTestCase {
    private func sequence(echo: Int = 400, cueGuard: Int = AnswerCue.guardMs, listen: Int = 4_000) -> ConfirmSequence {
        ConfirmSequence(echoGuardMs: echo, cueGuardMs: cueGuard, listenMs: listen, cueMaxMs: 1_800)
    }

    func testEchoGuardThenCueThenItsGuardThenTheWindow() {
        var s = sequence()
        s.begin(nowMs: 1_000)
        XCTAssertEqual(s.frame(nowMs: 1_100), .discard)
        XCTAssertEqual(s.frame(nowMs: 1_399), .discard)
        XCTAssertEqual(s.frame(nowMs: 1_400), .playCue, "the cue plays only after the echo guard")
        // While the cue plays, everything is dropped: the cue is never fed to a recogniser.
        XCTAssertEqual(s.frame(nowMs: 1_500), .discard)
        XCTAssertEqual(s.frame(nowMs: 1_600), .discard)
        s.cuePlayedBack(nowMs: 1_610)
        XCTAssertEqual(s.frame(nowMs: 1_700), .discard, "the cue's guard")
        XCTAssertFalse(s.isOpen)
        XCTAssertEqual(s.frame(nowMs: 1_760), .feed(opening: true))
        XCTAssertTrue(s.isOpen)
        XCTAssertEqual(s.frame(nowMs: 3_000), .feed(opening: false))
        XCTAssertEqual(s.frame(nowMs: 5_760), .end)
        XCTAssertEqual(s.frame(nowMs: 5_800), .discard)
        XCTAssertEqual(s.stage, .ended)
    }

    func testTheCueIsPlayedOnce() {
        var s = sequence()
        s.begin(nowMs: 0)
        XCTAssertEqual(s.frame(nowMs: 400), .playCue)
        XCTAssertEqual(s.frame(nowMs: 500), .discard)
        XCTAssertEqual(s.frame(nowMs: 600), .discard)
    }

    func testACueNeverReportedPlayedOpensNoWindow() {
        var s = sequence()
        s.begin(nowMs: 0)
        XCTAssertEqual(s.frame(nowMs: 400), .playCue)
        XCTAssertEqual(s.frame(nowMs: 2_200), .discard)
        XCTAssertEqual(s.frame(nowMs: 2_201), .cueFailed)
        XCTAssertEqual(s.frame(nowMs: 2_300), .discard)
        s.cuePlayedBack(nowMs: 2_400)
        XCTAssertEqual(s.stage, .ended, "a late report does not reopen it")
        var t = sequence()
        t.begin(nowMs: 0)
        XCTAssertFalse(t.cueNotPlayed(), "only during the cue step")
        _ = t.frame(nowMs: 400)
        XCTAssertTrue(t.cueNotPlayed())
        XCTAssertEqual(t.frame(nowMs: 500), .discard)
    }

    func testAPlaybackReportOutsideTheCueStepIsIgnored() {
        var s = sequence()
        s.begin(nowMs: 0)
        s.cuePlayedBack(nowMs: 100)
        XCTAssertEqual(s.stage, .echoGuard(untilMs: 400))
    }

    func testTheWirelessGuardsAreLongerAndTheTotalCoversEverything() {
        XCTAssertEqual(AnswerCue.guardMs(wirelessOutput: false), 150)
        XCTAssertEqual(AnswerCue.guardMs(wirelessOutput: true), 450)
        let total = AnswerCue.sequenceMaxMs(listenMs: 4_000)
        XCTAssertEqual(total, 1_200 + Tones.durationMs(.answerCue) + 1_500 + 450 + 4_000)
    }

    /// The overlap rule: the first word within 150 ms of the opening is leftover audio, whatever its level.
    func testAWordRightAtTheOpeningDoesNotCount() {
        let opening = 12.0
        let early = [HeardWord(word: "sim", start: opening + 0.04, end: opening + 0.3, conf: 0.99)]
        let edge = [HeardWord(word: "sim", start: opening + 0.149, end: opening + 0.4, conf: 0.99)]
        let fine = [HeardWord(word: "sim", start: opening + 0.15, end: opening + 0.5, conf: 0.99)]
        let late = [HeardWord(word: "yes", start: opening + 0.6, end: opening + 0.9, conf: 0.76)]
        XCTAssertFalse(ConfirmWindow.accepts(early, windowStartSeconds: opening))
        XCTAssertFalse(ConfirmWindow.accepts(edge, windowStartSeconds: opening))
        XCTAssertTrue(ConfirmWindow.accepts(fine, windowStartSeconds: opening))
        XCTAssertTrue(ConfirmWindow.accepts(late, windowStartSeconds: opening))
        XCTAssertTrue(ConfirmWindow.accepts([], windowStartSeconds: opening))
    }

    func testTheCueIsClearlyAnotherSoundAndShort() {
        let cue = Tones.notes(.answerCue)
        for other in [Tone.wake, .success, .refusal] {
            XCTAssertNotEqual(Tones.notes(other), cue)
            XCTAssertTrue(Set(Tones.notes(other).map(\.hz)).isDisjoint(with: cue.map(\.hz)), "\(other)")
        }
        XCTAssertLessThan(Tones.durationMs(.answerCue), 300)
        XCTAssertEqual(Tones.durationMs(.answerCue), 170)
    }

    func testTonesAreQuietAndFadeAtTheEnds() {
        for tone in Tone.allCases {
            let samples = Tones.samples(tone, sampleRate: 48_000)
            XCTAssertFalse(samples.isEmpty)
            XCTAssertEqual(samples.count, Int(48_000 * Double(Tones.durationMs(tone)) / 1000), "\(tone)")
            XCTAssertLessThanOrEqual(samples.map { abs($0) }.max() ?? 1, 0.21)
            XCTAssertEqual(samples.first ?? 1, 0, accuracy: 0.001)
            XCTAssertEqual(samples.last ?? 1, 0, accuracy: 0.001)
        }
        XCTAssertEqual(Tones.samples(.wake, sampleRate: 0).count, 44_100 * 120 / 1000, "an unknown rate uses 44.1 kHz")
    }
}
