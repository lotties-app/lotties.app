import Foundation
import XCTest
@testable import LottiesWakeCore

/// The wake test build's cycle log and counters (design 51 17.11) and F2 (only a partial with a word other than `[unk]`
/// starts a command): what the machine records after each wake, without changing a single effect, and the file's
/// rules (the last 20 cycles, nothing older than 24 h, another account's file never read).
final class WakeCycleTests: XCTestCase {
    private let t0: Int64 = 1_764_561_000_000
    private let entry = QueueStoreTests.entry(1)
    private let id = QueueStoreTests.id(1)
    private let key = "a" + String(repeating: "0", count: 40)

    private func machine(listenOnly: Bool = false, night: Bool = false, voice: Bool = true) -> WakeMachine {
        var made = 0
        let machine = WakeMachine(
            settings: WakeMachineTests.settings, listenOnly: listenOnly, night: night, voice: voice,
            newId: {
                made += 1
                return QueueStoreTests.id(made).uppercased()
            })
        _ = machine.start(now: t0, limit: .untilStopped)
        _ = machine.ready(now: t0)
        return machine
    }

    private func moment(_ at: Int64, locked: Bool? = true) -> WakeMoment {
        WakeMoment(phrase: "lótis", confidence: 0.91, partial: false, at: at, screenLocked: locked)
    }

    private func steps(_ cycle: WakeCycle) -> [String] {
        cycle.steps.map(\.step)
    }

    // MARK: - F2

    func testOnlyAWordOtherThanUnkStartsACommand() {
        XCTAssertEqual(VoskResults.partialSpeech(""), .nothing)
        XCTAssertEqual(VoskResults.partialSpeech("   "), .nothing)
        XCTAssertEqual(VoskResults.partialSpeech("[unk]"), .unkOnly)
        XCTAssertEqual(VoskResults.partialSpeech("[unk] [unk]"), .unkOnly)
        XCTAssertEqual(VoskResults.partialSpeech("[unk] dormiu"), .words)
        XCTAssertEqual(VoskResults.partialSpeech("acaba de dormir"), .words)
        XCTAssertEqual(VoskResults.partialSpeech(VoskResults.partialText(#"{"partial":"[unk]"}"#)), .unkOnly)
    }

    /// Noise after the wake starts nothing: the wake tone still plays after 1 s, and the command's limit does not run.
    func testNoiseAfterTheWakeKeepsTheToneAndTheCommandWindow() {
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        m.unkHeard(now: t0 + 1_200)
        XCTAssertEqual(m.phase, .wakeHeard, "an [unk] partial is not speech")
        XCTAssertEqual(m.tick(now: t0 + 2_000, appActive: false), [.playTone(.wake), .stateChanged])
        XCTAssertEqual(m.speechStarted(now: t0 + 3_000), [.stateChanged])
        XCTAssertEqual(m.phase, .command)
        XCTAssertEqual(m.counters.value(.partialUnkOnly), 1)
        XCTAssertEqual(m.counters.value(.speechWords), 1)
        XCTAssertEqual(m.counters.value(.wakeTone), 1)
    }

    // MARK: - The cycle log

    func testAQuestionNotConfirmedIsRecordedWithWhatWasHeard() throws {
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = m.speechStarted(now: t0 + 1_200)
        _ = m.commandHeard(now: t0 + 3_000, texts: ["acaba de dormir", "acabou de dormir"], decision: .command)
        _ = m.decided(
            now: t0 + 3_100, id: id, decision: .ask(code: "sleep_started", speech: "Diga sim para anotar.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 6_000, spoke: true)
        m.cuePlayed(now: t0 + 6_600, played: true)
        m.answerHeard(now: t0 + 9_000, text: "[unk]", afterOpenMs: nil, early: "sim", windowOpened: true)
        _ = m.confirmHeard(now: t0 + 9_100, answer: .nothing)
        XCTAssertTrue(m.takeEndedCycles().isEmpty, "the refusal is still being said")
        _ = m.speakingDone(now: t0 + 10_000, spoke: true)
        let cycle = try XCTUnwrap(m.takeEndedCycles().first)
        XCTAssertEqual(cycle.wakeAt, t0 + 900)
        XCTAssertEqual(cycle.screenLocked, true)
        XCTAssertEqual(cycle.speech, "words")
        XCTAssertEqual(cycle.heard, ["acaba de dormir", "acabou de dormir"])
        XCTAssertEqual(cycle.result, "text")
        XCTAssertEqual(cycle.decide, CycleDecision(kind: "ask", code: "sleep_started"))
        XCTAssertEqual(cycle.question, "spoken")
        XCTAssertEqual(cycle.cue, "played")
        XCTAssertEqual(
            cycle.answer,
            CycleAnswer(text: "[unk]", reading: "none", afterOpenMs: nil, early: "sim", windowOpened: true))
        XCTAssertEqual(cycle.outcome, "not_confirmed")
        XCTAssertEqual(cycle.code, "none")
        XCTAssertEqual(
            steps(cycle),
            ["wake", "speech", "result", "decided", "question", "said", "cue", "answer", "answer_read", "said", "end"])
        XCTAssertEqual(cycle.steps.first?.ms, 0)
        XCTAssertEqual(cycle.steps.last?.ms, 9_000)
        XCTAssertTrue(m.takeEndedCycles().isEmpty, "handed out once")
        XCTAssertEqual(m.counters.value(.answerNone), 1)
        XCTAssertEqual(m.counters.value(.notConfirmed), 1)
        XCTAssertEqual(m.counters.value(.questionSpoken), 1)
    }

    func testAConfirmedWriteIsQueued() throws {
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = m.speechStarted(now: t0 + 1_200)
        _ = m.commandHeard(now: t0 + 3_000, texts: ["dormiu"], decision: .command)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "sleep_started", speech: "Diga sim para anotar que dormiu.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 5_000, spoke: true)
        m.answerHeard(now: t0 + 6_000, text: "sim", afterOpenMs: 420, early: "", windowOpened: true)
        _ = m.confirmHeard(now: t0 + 6_100, answer: .yes)
        _ = m.decided(now: t0 + 6_200, id: id, decision: .append(code: "sleep_started", entry: entry, speech: "Anotei."))
        _ = m.applied(now: t0 + 6_250, id: id, result: .done)
        _ = m.speakingDone(now: t0 + 7_000, spoke: true)
        let cycle = try XCTUnwrap(m.takeEndedCycles().first)
        XCTAssertEqual(cycle.outcome, "queued")
        XCTAssertEqual(cycle.code, "sleep_started")
        XCTAssertEqual(cycle.confirmDecide, CycleDecision(kind: "append", code: "sleep_started"))
        XCTAssertEqual(cycle.answer?.reading, "yes")
        XCTAssertEqual(cycle.answer?.afterOpenMs, 420)
        XCTAssertEqual(m.counters.value(.queued), 1)
        XCTAssertEqual(m.counters.value(.decideAsk), 1)
        XCTAssertEqual(m.counters.value(.decideWrite), 1)
    }

    /// The 63.5 report: "lótis", the beep, a command, nothing logged and nothing said. Each silent way back is named.
    func testSilentReturnsAreNamed() throws {
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        m.unkHeard(now: t0 + 1_100)
        _ = m.tick(now: t0 + 2_000, appActive: false)
        _ = m.tick(now: t0 + 7_100, appActive: false)
        _ = m.commandEnded(now: t0 + 7_200)
        let empty = try XCTUnwrap(m.takeEndedCycles().first)
        XCTAssertEqual(empty.outcome, "silent_return")
        XCTAssertEqual(empty.speech, "unk_only")
        XCTAssertEqual(empty.result, "empty")
        XCTAssertTrue(empty.tone)
        XCTAssertEqual(steps(empty), ["wake", "unk", "tone", "empty", "end"])
        XCTAssertEqual(m.counters.value(.silentReturn), 1)

        _ = m.wake(now: t0 + 20_000, moment: moment(t0 + 19_900))
        _ = m.speechStarted(now: t0 + 20_100)
        _ = m.commandHeard(now: t0 + 21_000, texts: ["xixi"], decision: .command)
        _ = m.decided(now: t0 + 21_100, id: QueueStoreTests.id(1), decision: .ignored)
        XCTAssertEqual(m.takeEndedCycles().first?.outcome, "ignored")
    }

    /// Native's own sentence check (a question must not end with a confirm word) is named, not silent.
    func testAQuestionEndingWithAConfirmWordIsNamedSentenceRefused() throws {
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = m.commandHeard(now: t0 + 2_000, texts: ["dormiu"], decision: .command)
        _ = m.decided(now: t0 + 2_100, id: id, decision: .ask(code: "sleep_started", speech: "Diga sim.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 4_000, spoke: true)
        let cycle = try XCTUnwrap(m.takeEndedCycles().first)
        XCTAssertEqual(cycle.outcome, "sentence_refused")
        XCTAssertEqual(cycle.code, "sleep_started")
        XCTAssertNil(cycle.question, "never asked")
    }

    func testANightQuestionAndACoreFailureAreNamed() throws {
        let night = machine(night: true)
        _ = night.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = night.commandHeard(now: t0 + 2_000, texts: ["dormiu"], decision: .command)
        _ = night.decided(now: t0 + 2_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar que dormiu.", pending: "{}"))
        _ = night.speakingDone(now: t0 + 2_500, spoke: false)
        let cycle = try XCTUnwrap(night.takeEndedCycles().first)
        XCTAssertEqual(cycle.outcome, "question_unheard")
        XCTAssertEqual(cycle.code, "night")
        XCTAssertEqual(cycle.question, "unheard")

        let core = machine()
        _ = core.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = core.commandHeard(now: t0 + 2_000, texts: ["dormiu"], decision: .command)
        _ = core.stop(now: t0 + 4_100, reason: .coreProblem)
        let failed = try XCTUnwrap(core.takeEndedCycles().first)
        XCTAssertEqual(failed.outcome, "stopped")
        XCTAssertEqual(failed.code, "core_problem")
        XCTAssertEqual(core.counters.value(.coreFailure), 1)
    }

    func testAListenOnlySessionLogsNothingAndSaysSo() throws {
        let m = machine(listenOnly: true)
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900, locked: nil))
        _ = m.commandHeard(now: t0 + 2_000, texts: ["dormiu"], decision: .command)
        let cycle = try XCTUnwrap(m.takeEndedCycles().first)
        XCTAssertEqual(cycle.outcome, "listen_only")
        XCTAssertTrue(cycle.listenOnly)
        XCTAssertNil(cycle.screenLocked)
    }

    func testCountersHaveEveryKey() {
        let counters = CycleCounters()
        XCTAssertEqual(counters.dictionary.count, CycleCounters.Key.allCases.count)
        XCTAssertEqual(counters.dictionary["stage2_began"], 0)
    }

    func testTheStatusCarriesTheCountersInsideTheDiagnostic() {
        var counters = CycleCounters()
        counters.bump(.wakes)
        counters.bump(.partialUnkOnly)
        var facts = StatusFacts()
        facts.phase = .listening
        facts.cycleCounters = counters
        XCTAssertTrue(WakeWire.status(facts)["diagnostic"] is NSNull, "none without the spotter's counters")
        facts.diagnostic = SpotterDiagnostic(counter: SpotterCounter(), nowMs: 0, listening: true, audioMode: .standard)
        let diagnostic = WakeWire.status(facts)["diagnostic"] as? [String: Any]
        let cycles = diagnostic?["cycles"] as? [String: Any]
        XCTAssertEqual((cycles?["wakes"] as? NSNumber)?.intValue, 1)
        XCTAssertEqual((cycles?["partial_unk_only"] as? NSNumber)?.intValue, 1)
        XCTAssertEqual((cycles?["answer_yes"] as? NSNumber)?.intValue, 0)
    }

    // MARK: - The file

    private func cycle(endedAt: Int64) -> WakeCycle {
        var cycle = WakeCycle(
            wakeAt: endedAt - 2_000, heardAt: endedAt - 1_900, phrase: "lótis", confidence: 0.9, partial: true,
            screenLocked: false, listenOnly: false, night: false, voice: true)
        cycle.heard = ["fralda de \"xixi\""]
        cycle.outcome = "refused"
        cycle.endedAt = endedAt
        return cycle
    }

    func testTheFileKeepsTwentyCyclesOfTheLastDay() throws {
        let now = t0 + 30 * 3_600_000
        var text: String? = nil
        let old = cycle(endedAt: now - 25 * 3_600_000)
        text = CycleLog.appending([old], diagnostic: nil, to: text, accountKey: key, now: now - 25 * 3_600_000)
        for n in 0..<25 {
            text = CycleLog.appending(
                [cycle(endedAt: now - Int64(25 - n) * 1_000)], diagnostic: nil, to: text, accountKey: key, now: now)
        }
        let file = try XCTUnwrap(CycleLog.decode(text, accountKey: key))
        XCTAssertEqual(file.cycles.count, CycleLog.maxCycles)
        XCTAssertFalse(file.cycles.contains(old))
        XCTAssertEqual(file.cycles.last?.endedAt, now - 1_000)
        XCTAssertEqual(file.cycles.first?.heard, ["fralda de \"xixi\""], "text survives the round trip")
        XCTAssertEqual(file.format, "lotties-wake-cycles")
    }

    func testAnotherAccountsOrADamagedFileIsNeverRead() {
        let other = "a" + String(repeating: "1", count: 40)
        let text = CycleLog.appending([cycle(endedAt: t0)], diagnostic: nil, to: nil, accountKey: other, now: t0)
        XCTAssertNil(CycleLog.decode(text, accountKey: key))
        XCTAssertNil(CycleLog.decode("{not json", accountKey: key))
        let fresh = CycleLog.appending([cycle(endedAt: t0)], diagnostic: nil, to: text, accountKey: key, now: t0)
        XCTAssertEqual(CycleLog.decode(fresh, accountKey: key)?.cycles.count, 1)
        let empty = CycleLog.read(nil, accountKey: key, now: t0)
        XCTAssertEqual(CycleLog.decode(empty, accountKey: key)?.cycles, [])
    }

    func testTheSavedDiagnosticExpiresAfterADay() throws {
        var counters = CycleCounters()
        counters.bump(.wakes)
        let saved = SavedDiagnostic(
            savedAt: t0, sessionId: "s", language: "pt-BR", running: false, stopReason: "user", listenOnly: false,
            night: false, counters: counters, spotter: nil, audioMode: .standard, lastWake: moment(t0 - 5_000))
        let text = CycleLog.appending([], diagnostic: saved, to: nil, accountKey: key, now: t0)
        let file = try XCTUnwrap(CycleLog.decode(text, accountKey: key))
        XCTAssertEqual(file.diagnostic?.counters["wakes"], 1)
        XCTAssertEqual(file.diagnostic?.lastWake?.screenLocked, true)
        let later = CycleLog.read(text, accountKey: key, now: t0 + CycleLog.maxAgeMs + 1)
        XCTAssertNil(CycleLog.decode(later, accountKey: key)?.diagnostic)
    }
}
