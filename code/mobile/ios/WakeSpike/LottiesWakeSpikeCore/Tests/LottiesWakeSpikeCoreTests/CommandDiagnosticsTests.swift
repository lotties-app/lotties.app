import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

final class CommandDiagnosticsTests: XCTestCase {
    private let context = GuidedContext(commandMode: "grammar", listeningState: "listening", screenLocked: false)
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func at(_ seconds: Double) -> Date { t0.addingTimeInterval(seconds) }

    private let prompts = [
        GuidedPrompt(id: "c1", kind: .command, say: "Lotties, wet diaper"),
        GuidedPrompt(id: "n1", kind: .negative, say: "lots of fun"),
    ]

    /// Sentinel words that must never reach a report unless the text is included.
    private let withWords = """
        {"result": [{"conf": 0.91, "end": 10.9, "start": 10.5, "word": "zebra"},
                    {"conf": 0.40, "end": 11.2, "start": 10.9, "word": "[unk]"}],
         "text": "zebra [unk]"}
        """

    private func base(clockStartMs: Int = 10_000) -> CommandDiagnostics {
        CommandDiagnostics(
            endpointMode: .patient, replayMs: 640, wakeEndMs: 3210, wakeFedMs: 3850,
            recogniserClockStartMs: clockStartMs)
    }

    /// A stage 2 with an empty segment, an all-[unk] one, partials and a final one with words.
    private func recorded(keepText: Bool) -> CommandDiagnostics {
        var recorder = CommandRecorder(diagnostics: base(), keepText: keepText)
        recorder.segment("{\"text\" : \"\"}", offsetMs: 640, source: .replay, end: .endpoint)
        recorder.partial("{\"partial\" : \"zebrinha\"}", offsetMs: 900, source: .live)
        recorder.segment("{\"text\" : \"[unk] [unk]\"}", offsetMs: 1500, source: .live, end: .endpoint)
        recorder.segment(withWords, offsetMs: 2100, source: .live, end: .endpoint)
        return recorder.finish(audioMs: 2100)
    }

    private func runWithCommand(includeText: Bool, diagnostics: CommandDiagnostics) -> GuidedSession {
        var run = GuidedSession(
            language: "en", prompts: prompts, startedAt: t0, includeText: includeText, endpointMode: .patient)
        run.begin(context, at: at(0))
        run.wake(at: at(1), phrase: "lottie", confidence: 0.9, partial: true, screenLocked: false, appState: "active")
        run.commandEnded(reason: "final", durationMs: 2300, text: "zebra", diagnostics: diagnostics)
        return run
    }

    private func report(_ runs: [GuidedSession]) -> String {
        GuidedReport.lines(runs, time: { _ in "t" }).joined(separator: "\n") + "\n"
            + GuidedReport.json(runs, meta: [:], codes: [])
    }

    private func assertNoText(_ report: String, file: StaticString = #filePath, line: UInt = #line) {
        for leak in ["zebra", "zebrinha", "[unk] [unk]", "\"raw\"", "\"words\"", "\"partials\"", "partials:", "words:"] {
            XCTAssertFalse(report.contains(leak), "the report holds \(leak)", file: file, line: line)
        }
    }

    func testVoskRawAndPartialText() {
        XCTAssertEqual(VoskResults.rawText(withWords), "zebra [unk]")
        XCTAssertEqual(VoskResults.text(withWords), "zebra", "the shown text keeps stripping [unk]")
        XCTAssertEqual(VoskResults.partialText("{\"partial\" : \"mama [unk]\"}"), "mama [unk]")
        XCTAssertEqual(VoskResults.partialText("{\"text\" : \"\"}"), "")
        XCTAssertEqual(VoskResults.rawText("not json"), "")
    }

    func testSegmentsAndCountsWithoutText() {
        let diagnostics = recorded(keepText: false)
        XCTAssertEqual(diagnostics.segmentCount, 3)
        XCTAssertEqual(diagnostics.unkTokens, 3)
        XCTAssertEqual(diagnostics.otherTokens, 1)
        XCTAssertEqual(diagnostics.audioMs, 2100)
        XCTAssertEqual(diagnostics.segments.map(\.offsetMs), [640, 1500, 2100])
        XCTAssertEqual(diagnostics.segments.map(\.source), [.replay, .live, .live])
        XCTAssertEqual(diagnostics.segments.map(\.endedStage), [false, false, true], "empty and all-[unk] do not end it")
        XCTAssertEqual(diagnostics.segments.map(\.unkTokens), [0, 2, 1])
        XCTAssertTrue(diagnostics.segments.allSatisfy { $0.raw == nil && $0.words == nil })
        XCTAssertTrue(diagnostics.partials.isEmpty)
        XCTAssertFalse(diagnostics.hasText)
    }

    func testRawTextWordsAndPartialsWithText() {
        var recorder = CommandRecorder(diagnostics: base(), keepText: true)
        recorder.partial("{\"partial\" : \"zeb\"}", offsetMs: 300, source: .replay)
        recorder.partial("{\"partial\" : \"zeb\"}", offsetMs: 400, source: .live)
        recorder.partial("{\"partial\" : \"\"}", offsetMs: 500, source: .live)
        recorder.partial("{\"partial\" : \"zebra [unk]\"}", offsetMs: 600, source: .live)
        recorder.segment(withWords, offsetMs: 1200, source: .live, end: .endpoint)
        recorder.partial("{\"partial\" : \"zebra [unk]\"}", offsetMs: 1300, source: .live)
        let diagnostics = recorder.finish(audioMs: 1300)
        XCTAssertEqual(diagnostics.partials.map(\.text), ["zeb", "zebra [unk]", "zebra [unk]"], "changes only, never empty")
        XCTAssertEqual(diagnostics.partials.map(\.offsetMs), [300, 600, 1300])
        XCTAssertEqual(diagnostics.segments.first?.raw, "zebra [unk]")
        XCTAssertEqual(diagnostics.segments.first?.words?.map(\.word), ["zebra", "[unk]"])
        XCTAssertEqual(diagnostics.segments.first?.words?.first?.startMs, 500, "ms from the stage's start")
        XCTAssertEqual(diagnostics.segments.first?.words?.first?.endMs, 900)
        XCTAssertTrue(diagnostics.hasText)
    }

    func testPartialsAndSegmentsAreCapped() {
        var recorder = CommandRecorder(diagnostics: base(), keepText: true)
        for index in 0..<(CommandDiagnostics.maxPartials + 5) {
            recorder.partial("{\"partial\" : \"p\(index)\"}", offsetMs: index, source: .live)
        }
        for index in 0..<(CommandDiagnostics.maxSegments + 2) {
            recorder.segment("{\"text\" : \"\"}", offsetMs: index, source: .live, end: .endpoint)
        }
        let diagnostics = recorder.finish(audioMs: 0)
        XCTAssertEqual(diagnostics.partials.count, CommandDiagnostics.maxPartials)
        XCTAssertEqual(diagnostics.partialsDropped, 5)
        XCTAssertEqual(diagnostics.segments.count, CommandDiagnostics.maxSegments)
        XCTAssertEqual(diagnostics.segmentCount, CommandDiagnostics.maxSegments + 2)
    }

    func testMaxTimeEndsTheStageAndStopKeepingTextForgets() {
        var recorder = CommandRecorder(diagnostics: base(), keepText: true)
        recorder.partial("{\"partial\" : \"zebrinha\"}", offsetMs: 100, source: .live)
        recorder.segment(withWords, offsetMs: 900, source: .live, end: .endpoint)
        recorder.stopKeepingText()
        recorder.partial("{\"partial\" : \"zebrinha\"}", offsetMs: 1000, source: .live)
        recorder.segment("{\"text\" : \"\"}", offsetMs: 8000, source: .live, end: .maxTime)
        let diagnostics = recorder.finish(audioMs: 8000)
        XCTAssertFalse(diagnostics.hasText)
        XCTAssertEqual(diagnostics.segments.last?.end, .maxTime)
        XCTAssertEqual(diagnostics.segments.last?.endedStage, true)
        XCTAssertEqual(diagnostics.segmentCount, 2)
    }

    func testNoRawTextWordOrPartialInTheReportWhenTextIsOff() throws {
        // Even when the engine handed text (it should not), a test without the switch keeps numbers only.
        let run = runWithCommand(includeText: false, diagnostics: recorded(keepText: true))
        let diagnostics = try XCTUnwrap(run.current?.command?.diagnostics)
        XCTAssertFalse(diagnostics.hasText)
        XCTAssertEqual(diagnostics.segmentCount, 3)
        XCTAssertNil(run.current?.command?.text)
        let text = report([run])
        assertNoText(text)
        XCTAssertTrue(text.contains("segment 2: 1500 ms live endpoint, [unk] 2, other 0"))
        XCTAssertTrue(text.contains("replay 640 ms, wake end 3210 ms / stage 1 fed 3850 ms"))
    }

    func testTurningTextOffForgetsRawWordsAndPartialsOfRunningAndEndedRuns() {
        var ended = runWithCommand(includeText: true, diagnostics: recorded(keepText: true))
        ended.end(at: at(5))
        var running = runWithCommand(includeText: true, diagnostics: recorded(keepText: true))
        XCTAssertTrue(report([ended, running]).contains("\"zebra [unk]\""), "kept while the switch is on")
        XCTAssertTrue(report([running]).contains("words: zebra 500-900 ms 0.91"))
        ended.setIncludeText(false)
        running.setIncludeText(false)
        assertNoText(report([ended, running]))
        XCTAssertEqual(running.current?.command?.diagnostics?.segmentCount, 3, "the numbers stay")
        // Turning it on again never brings the text back.
        running.setIncludeText(true)
        assertNoText(report([ended, running]))
    }

    func testNoTextForAWakeBetweenSteps() {
        var run = GuidedSession(language: "en", prompts: prompts, startedAt: t0, includeText: true)
        run.wake(at: at(1), phrase: "lottie", confidence: 0.9, partial: false, screenLocked: false, appState: "active")
        run.commandEnded(reason: "final", durationMs: 900, text: "zebra", diagnostics: recorded(keepText: true))
        XCTAssertEqual(run.falseWakes.first?.command?.diagnostics?.hasText, false)
        XCTAssertEqual(run.falseWakes.first?.command?.diagnostics?.segmentCount, 3)
        let text = report([run])
        XCTAssertFalse(text.contains("\"raw\"") || text.contains("words:") || text.contains("zebrinha"))
    }

    func testFalseWakeDuringAStepKeepsTextWhenOn() {
        var run = GuidedSession(language: "en", prompts: prompts, startedAt: t0, includeText: true)
        run.begin(context, at: at(0))
        run.next(context, at: at(1))
        run.wake(at: at(2), phrase: "lot ease", confidence: 0.8, partial: false, screenLocked: false, appState: "active")
        run.commandEnded(reason: "final", durationMs: 900, text: "zebra", diagnostics: recorded(keepText: true))
        XCTAssertEqual(run.falseWakes.first?.command?.diagnostics?.hasText, true)
        XCTAssertTrue(GuidedReport.lines([run], time: { _ in "t" }).joined(separator: "\n").contains("\"zebra [unk]\""))
    }

    func testEndpointModeIsInTheReportAndJson() throws {
        let patient = runWithCommand(includeText: false, diagnostics: recorded(keepText: false))
        let current = GuidedSession(language: "pt-BR", prompts: prompts, startedAt: t0, includeText: false)
        XCTAssertEqual(current.endpointMode, .current, "the default")
        let lines = GuidedReport.lines([current, patient], time: { _ in "t" })
        XCTAssertEqual(lines.filter { $0.contains("command endpoint mode current") }.count, 1)
        XCTAssertEqual(lines.filter { $0.contains("command endpoint mode patient") }.count, 1)
        XCTAssertTrue(lines.contains { $0.contains("stage 2 detail: mode patient") })

        let json = GuidedReport.json([current, patient], meta: [:], codes: [])
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        XCTAssertEqual(object["version"] as? Int, 1, "additive fields only")
        let runs = try XCTUnwrap(object["runs"] as? [[String: Any]])
        XCTAssertEqual(runs.compactMap { $0["endpointMode"] as? String }, ["current", "patient"])
        let steps = try XCTUnwrap(runs.last?["steps"] as? [[String: Any]])
        let command = try XCTUnwrap(steps.first?["command"] as? [String: Any])
        let diagnostics = try XCTUnwrap(command["diagnostics"] as? [String: Any])
        XCTAssertEqual(diagnostics["replayMs"] as? Int, 640)
        XCTAssertEqual(diagnostics["unkTokens"] as? Int, 3)
        let segments = try XCTUnwrap(diagnostics["segments"] as? [[String: Any]])
        XCTAssertEqual(segments.map { $0["source"] as? String }, ["replay", "live", "live"])
        XCTAssertNil(segments.first?["raw"])
    }
}
