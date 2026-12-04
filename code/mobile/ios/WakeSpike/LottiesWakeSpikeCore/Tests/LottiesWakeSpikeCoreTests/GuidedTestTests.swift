import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

final class GuidedTestTests: XCTestCase {
    private let context = GuidedContext(commandMode: "grammar", listeningState: "listening", screenLocked: false)
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func at(_ seconds: Double) -> Date { t0.addingTimeInterval(seconds) }

    private func session(_ prompts: [GuidedPrompt], includeText: Bool = false) -> GuidedSession {
        GuidedSession(language: "en", prompts: prompts, startedAt: t0, includeText: includeText)
    }

    private let three = [
        GuidedPrompt(id: "w1", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "c1", kind: .command, say: "Lotties, wet diaper"),
        GuidedPrompt(id: "n1", kind: .negative, say: "lots of fun"),
    ]

    private func wake(_ run: inout GuidedSession, _ seconds: Double, _ phrase: String = "lottie") {
        run.wake(at: at(seconds), phrase: phrase, confidence: 0.9, partial: false, screenLocked: true, appState: "background")
    }

    func testScriptsCoverWakeCommandsNegativesAndSilence() {
        for language in ["pt-BR", "en"] {
            let prompts = GuidedScript.prompts(language)
            XCTAssertEqual(Set(prompts.map(\.id)).count, prompts.count, "ids are unique")
            XCTAssertGreaterThanOrEqual(prompts.filter { $0.kind == .wake }.count, 5)
            XCTAssertGreaterThanOrEqual(prompts.filter { $0.kind == .command }.count, 8)
            XCTAssertGreaterThanOrEqual(prompts.filter { $0.kind == .negative }.count, 3)
            XCTAssertEqual(prompts.filter { $0.kind == .silence }.map(\.seconds), [Optional(GuidedScript.silenceSeconds)])
            XCTAssertTrue(prompts.filter(\.shouldWake).allSatisfy { $0.kind == .wake || $0.kind == .command })
        }
        let english = GuidedScript.prompts("en").map(\.say)
        XCTAssertTrue(english.contains("Lotties, bottle of 120 milliliters"))
        XCTAssertTrue(english.contains("Lotties, bottle of 4 ounces"))
        // "Lottie" is a wake phrase in English: never a must-not-wake prompt.
        XCTAssertFalse(GuidedScript.prompts("en").contains { $0.kind == .negative && $0.say.lowercased().contains("lottie") })
        let portuguese = GuidedScript.prompts("pt-BR").map(\.say)
        XCTAssertTrue(portuguese.contains("lótis, mamadeira de 120 ml"))
        XCTAssertTrue(portuguese.contains("lotes de terreno") && portuguese.contains("loteria") && portuguese.contains("olha o pote"))
    }

    func testHitsMissesAndFalseWakes() {
        var run = session(three)
        XCTAssertTrue(run.begin(context, at: at(0)))
        XCTAssertFalse(run.begin(context, at: at(0)), "one step at a time")
        wake(&run, 1.5)
        run.commandEnded(reason: "timeout_empty", durationMs: 8000, text: "")
        run.next(context, at: at(10))
        XCTAssertEqual(run.current?.promptId, "c1")
        run.next(context, at: at(20))
        wake(&run, 21.2, "lot ease")
        run.commandEnded(reason: "final", durationMs: 900, text: "lots of fun")
        run.next(context, at: at(30))
        XCTAssertTrue(run.finished)
        XCTAssertNil(run.current)

        XCTAssertEqual(run.steps.map(\.outcome), [.hit, .miss, .falseWake])
        XCTAssertEqual(run.steps[0].wake?.latencyMs, 1500)
        XCTAssertEqual(run.steps[0].wake?.screenLocked, true)
        XCTAssertEqual(run.steps[0].command?.reason, "timeout_empty")
        XCTAssertNil(run.steps[2].command?.text, "no text unless the tester turned it on")
        XCTAssertEqual(run.falseWakes.map(\.promptId), ["n1"])
        XCTAssertEqual(run.falseWakes.first?.phrase, "lot ease")
        let summary = run.summary
        XCTAssertEqual(summary.wakeSteps, 2)
        XCTAssertEqual(summary.hits, 1)
        XCTAssertEqual(summary.misses, 1)
        XCTAssertEqual(summary.negativeSteps, 1)
        XCTAssertEqual(summary.falseWakeSteps, 1)
        XCTAssertEqual(summary.falseWakes, 1)
        XCTAssertEqual(summary.commandsRecognised, 0)
        XCTAssertEqual(summary.medianLatencyMs, 1500)
    }

    func testTextOnlyWhenIncludedAndForgottenWhenTurnedOff() {
        var run = session(three, includeText: true)
        run.begin(context, at: at(0))
        run.next(context, at: at(1))
        wake(&run, 2)
        run.commandEnded(reason: "final", durationMs: 700, text: "wet diaper")
        XCTAssertEqual(run.current?.command?.text, "wet diaper")
        run.next(context, at: at(5))
        wake(&run, 6)
        run.commandEnded(reason: "final", durationMs: 700, text: "lots of")
        XCTAssertEqual(run.falseWakes.first?.command?.text, "lots of")
        XCTAssertTrue(GuidedReport.lines([run], time: { _ in "t" }).joined().contains("\"wet diaper\""))
        run.setIncludeText(false)
        XCTAssertNil(run.steps.last?.command?.text)
        XCTAssertNil(run.current?.command?.text)
        XCTAssertNil(run.falseWakes.first?.command?.text)
        XCTAssertEqual(run.current?.command?.reason, "final", "the reason and duration stay")
        let lines = GuidedReport.lines([run], time: { _ in "t" }).joined(separator: "\n")
        XCTAssertFalse(lines.contains("\"wet diaper\""))
        XCTAssertFalse(lines.contains("\"lots of\""))
        XCTAssertFalse(GuidedReport.json([run], meta: [:], codes: []).contains("\"text\""))
    }

    func testACommandEndingAfterNextStillBelongsToItsStep() {
        var run = session(three)
        run.begin(context, at: at(0))
        wake(&run, 1)
        run.next(context, at: at(2))
        run.commandEnded(reason: "final", durationMs: 3000, text: "x")
        XCTAssertEqual(run.steps.first?.command?.reason, "final")
        XCTAssertNil(run.current?.command)
    }

    func testRepeatSkipNotesAndExtraWakes() {
        var run = session(three)
        run.begin(context, at: at(0))
        run.setNote("too far from the phone")
        run.repeatStep(context, at: at(5))
        XCTAssertEqual(run.current?.promptId, "w1")
        XCTAssertEqual(run.current?.attempt, 2)
        wake(&run, 6)
        wake(&run, 7)
        XCTAssertEqual(run.current?.extraWakes, 1)
        run.skip(context, at: at(8))
        XCTAssertEqual(run.current?.promptId, "c1")
        XCTAssertEqual(run.steps.map(\.outcome), [.miss, .skipped])
        XCTAssertEqual(run.steps.first?.note, "too far from the phone")
        run.setNote(String(repeating: "a", count: 900))
        XCTAssertEqual(run.current?.note?.count, GuidedSession.maxNoteLength)
        XCTAssertEqual(run.summary.skipped, 1)
        XCTAssertEqual(run.summary.wakeSteps, 1, "a skipped step does not count")
    }

    func testPauseEndAndWakesBetweenSteps() {
        var run = session(three)
        run.begin(context, at: at(0))
        run.pause(at: at(3))
        XCTAssertNil(run.current)
        XCTAssertEqual(run.index, 1)
        wake(&run, 4)
        XCTAssertEqual(run.falseWakes.count, 1)
        XCTAssertNil(run.falseWakes.first?.promptId)
        XCTAssertTrue(run.begin(context, at: at(5)))
        XCTAssertEqual(run.current?.promptId, "c1")
        run.end(at: at(6))
        XCTAssertTrue(run.ended && run.finished)
        XCTAssertFalse(run.begin(context, at: at(7)))
        wake(&run, 8)
        XCTAssertEqual(run.falseWakes.count, 1, "nothing is counted after the end")
        XCTAssertEqual(run.steps.count, 2)
    }

    func testReportAndJson() throws {
        var run = session(three)
        run.begin(context, at: at(0))
        wake(&run, 1)
        run.next(context, at: at(2))
        run.setEndNote("kitchen, TV off")
        let lines = GuidedReport.lines([run], time: { _ in "t" })
        XCTAssertTrue(lines[0].hasPrefix("guided test en"))
        XCTAssertTrue(lines.contains { $0.contains("hit 1, miss 0") })
        XCTAssertTrue(lines.contains { $0.contains("1 w1 wake #1: hit | lottie 0.90 final 1000 ms") })
        XCTAssertTrue(lines.contains("  note: \"kitchen, TV off\""))
        XCTAssertTrue(lines.contains { $0.contains("2 c1 command #1: running | no wake") })
        XCTAssertEqual(GuidedReport.lines([], time: { _ in "t" }), ["guided test: not run"])

        let json = GuidedReport.json([run], meta: ["device": "iPhone17,1"], codes: ["state listening"])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(object["format"] as? String, "lotties-wake-guided")
        let runs = try XCTUnwrap(object["runs"] as? [[String: Any]])
        let steps = try XCTUnwrap(runs.first?["steps"] as? [[String: Any]])
        XCTAssertEqual(steps.count, 2)
        XCTAssertEqual(steps.first?["outcome"] as? String, "hit")
        XCTAssertEqual(steps.last?["outcome"] as? String, "running")
        XCTAssertEqual(steps.first?["spelling"] as? String, "lottie")
        XCTAssertEqual((object["meta"] as? [String: String])?["device"], "iPhone17,1")
    }
}
