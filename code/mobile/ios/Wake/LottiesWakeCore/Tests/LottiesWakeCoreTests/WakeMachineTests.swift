import Foundation
import XCTest
@testable import LottiesWakeCore

/// The iOS session machine (D8, D7 as changed on 2026-12-01): every path to a queue change goes through a core write;
/// nothing is confirmed unheard; the "answer now" cue's sequence is inside the confirming timeout; deadlines fail closed.
final class WakeMachineTests: XCTestCase {
    static let settings = MachineSettings(
        commandStartWindowMs: 1_500, toneAfterSilenceMs: 1_000, afterToneWindowMs: 5_000, commandMaxMs: 8_000,
        pauseMinutes: 30, confirmListenMs: 4_000,
        selfWake: ["lótis", "lotis", "lotties", "lottie", "lotes", "lótus", "peça ao lotes"],
        confirmWords: ["sim", "pode", "confirmo", "não"], notConfirmed: "Não anotei.",
        openApp: "Não consegui anotar agora. Abra o aplicativo.", checkInApp: "Confira no aplicativo se foi anotado.")

    private let t0: Int64 = 1_764_561_000_000
    private let entry = QueueStoreTests.entry(1)
    private let id = QueueStoreTests.id(1)

    /// A listening machine. Each machine numbers its own utterances from 1 (upper case, as Swift's uuidString), so a
    /// machine's first command is always `id`, its second `id(2)`, whatever other machines the test made.
    private func machine(listenOnly: Bool = false, night: Bool = false, voice: Bool = true) -> WakeMachine {
        var made = 0
        let machine = WakeMachine(
            settings: Self.settings, listenOnly: listenOnly, night: night, voice: voice,
            newId: {
                made += 1
                return QueueStoreTests.id(made).uppercased()
            })
        _ = machine.start(now: t0, limit: .until(ms: 2 * SessionRules.hourMs))
        _ = machine.ready(now: t0)
        return machine
    }

    private func moment(_ at: Int64) -> WakeMoment {
        WakeMoment(phrase: "lotes", confidence: 0.92, partial: false, at: at, screenLocked: true)
    }

    /// A machine waiting for the core's `decide` of utterance 1.
    private func deciding(_ m: WakeMachine) -> [MachineEffect] {
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = m.speechStarted(now: t0 + 1_200)
        return m.commandHeard(now: t0 + 3_000, texts: ["acaba de dormir"], decision: .command)
    }

    private func says(_ effects: [MachineEffect]) -> MachineEffect? {
        effects.first { if case .say = $0 { return true } else { return false } }
    }

    private func touchesQueue(_ effects: [MachineEffect]) -> Bool {
        effects.contains {
            switch $0 {
            case .append, .remove: return true
            default: return false
            }
        }
    }

    func testStartsListening() {
        let m = WakeMachine(settings: Self.settings, listenOnly: false, night: false, voice: true, newId: { "x" })
        XCTAssertEqual(m.start(now: t0, limit: .untilStopped), [.stateChanged])
        XCTAssertEqual(m.phase, .starting)
        XCTAssertNil(m.sessionEndsAt)
        XCTAssertEqual(m.ready(now: t0 + 5), [.spot(echoGuard: false), .stateChanged])
        XCTAssertEqual(m.phase, .listening)
    }

    func testACommandGoesToTheCoreWithALowerCaseIdAndTheSpokenMoment() {
        let m = machine()
        XCTAssertEqual(m.wake(now: t0 + 1_000, moment: moment(t0 + 900)), [.beginCommand, .stateChanged])
        XCTAssertEqual(m.phase, .wakeHeard)
        XCTAssertEqual(m.lastWake?.at, t0 + 900)
        XCTAssertEqual(m.speechStarted(now: t0 + 1_200), [.stateChanged])
        XCTAssertEqual(m.phase, .command)
        let effects = m.commandHeard(now: t0 + 3_000, texts: ["acaba de dormir"], decision: .command)
        XCTAssertEqual(effects, [
            .mute, .decide(Utterance(id: id, spokenAt: t0 + 900, alternatives: ["acaba de dormir"])), .stateChanged,
        ])
        XCTAssertEqual(m.phase, .waitingPage)
        XCTAssertEqual(m.pendingId, id)
    }

    func testATierAWriteIsAppendedThenSaidWithTheSuccessTone() {
        let m = machine()
        _ = deciding(m)
        let write = m.decided(now: t0 + 3_100, id: id, decision: .append(code: "bottle_logged", entry: entry, speech: "Anotei."))
        XCTAssertEqual(write, [.append(id: id, entry: entry), .stateChanged])
        XCTAssertEqual(m.phase, .writing)
        let said = m.applied(now: t0 + 3_150, id: id, result: .done)
        XCTAssertEqual(said, [.mute, .say(text: "Anotei.", toneBefore: nil, toneAfter: .success), .stateChanged])
        XCTAssertEqual(m.speakingDone(now: t0 + 5_000, spoke: true), [.spot(echoGuard: true), .stateChanged])
        XCTAssertEqual(m.phase, .listening)
    }

    func testTheWholeQuestionPathWithTheCue() {
        let m = machine()
        _ = deciding(m)
        let question = "Diga sim para anotar que dormiu."
        let ask = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "sleep_started", speech: question, pending: "{\"v\":1}"))
        XCTAssertEqual(ask, [.mute, .say(text: question, toneBefore: nil, toneAfter: nil), .stateChanged])
        XCTAssertFalse(touchesQueue(ask), "nothing is appended before the yes")
        XCTAssertEqual(m.speakingDone(now: t0 + 6_000, spoke: true), [.beginConfirm, .stateChanged])
        XCTAssertEqual(m.phase, .confirming)
        let yes = m.confirmHeard(now: t0 + 9_000, answer: .yes)
        XCTAssertEqual(yes, [.mute, .confirm(id: id, pending: "{\"v\":1}"), .stateChanged])
        XCTAssertEqual(m.phase, .waitingPage)
        let write = m.decided(now: t0 + 9_100, id: id, decision: .append(code: "sleep_started", entry: entry, speech: "Anotei."))
        XCTAssertEqual(write, [.append(id: id, entry: entry), .stateChanged])
        XCTAssertEqual(m.applied(now: t0 + 9_150, id: id, result: .done).count, 3)
    }

    /// Nothing is confirmed unheard: a question cut, not spoken or unspeakable opens no yes/no stage.
    func testAQuestionNotSpokenToItsEndOpensNoWindow() {
        let m = machine()
        _ = deciding(m)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        let cut = m.speakingDone(now: t0 + 4_000, spoke: false)
        XCTAssertEqual(cut, [.mute, .say(text: nil, toneBefore: .refusal, toneAfter: nil), .stateChanged])
        XCTAssertFalse(cut.contains(.beginConfirm))
        XCTAssertEqual(m.confirmHeard(now: t0 + 5_000, answer: .yes), [], "a yes with no question is nothing")
        XCTAssertEqual(m.speakingDone(now: t0 + 5_100, spoke: true), [.spot(echoGuard: true), .stateChanged])
    }

    func testAtNightOrWithoutAVoiceAQuestionIsTheRefusalTone() {
        for m in [machine(night: true), machine(voice: false)] {
            _ = deciding(m)
            let ask = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
            XCTAssertEqual(ask, [.mute, .say(text: nil, toneBefore: .refusal, toneAfter: nil), .stateChanged])
            XCTAssertEqual(m.speakingDone(now: t0 + 3_500, spoke: false), [.spot(echoGuard: true), .stateChanged])
        }
        // A tier A write at night: the success tone, no sentence.
        let night = machine(night: true)
        _ = deciding(night)
        _ = night.decided(now: t0 + 3_100, id: id, decision: .append(code: "c", entry: entry, speech: "Anotei."))
        XCTAssertEqual(
            says(night.applied(now: t0 + 3_200, id: id, result: .done)),
            .say(text: nil, toneBefore: nil, toneAfter: .success))
    }

    func testNativeChecksEverySentenceAgain() {
        // A question ending with a confirm word: its echo would be the answer.
        let m = machine()
        _ = deciding(m)
        let bad = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Anoto? Diga sim.", pending: "{}"))
        XCTAssertEqual(says(bad), .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
        XCTAssertEqual(m.speakingDone(now: t0 + 4_000, spoke: true), [.spot(echoGuard: true), .stateChanged])
        // A logged sentence naming the wake word: nothing is appended.
        _ = deciding(m)
        let id2 = QueueStoreTests.id(2)
        let named = m.decided(now: t0 + 3_100, id: id2, decision: .append(code: "c", entry: entry, speech: "Abra o Lotties."))
        XCTAssertFalse(touchesQueue(named))
        XCTAssertEqual(says(named), .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
    }

    func testNoOrNothingIsNotLogged() {
        for answer in [ConfirmAnswer.no, .nothing] {
            let m = machine()
            _ = deciding(m)
            _ = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
            _ = m.speakingDone(now: t0 + 6_000, spoke: true)
            let heard = m.confirmHeard(now: t0 + 9_000, answer: answer)
            XCTAssertEqual(heard, [.mute, .say(text: "Não anotei.", toneBefore: .refusal, toneAfter: nil), .stateChanged])
            XCTAssertFalse(touchesQueue(heard))
        }
    }

    func testOneQuestionPerCommandAndRemovalsOnlyAfterAYes() {
        let m = machine()
        _ = deciding(m)
        // `decide` never removes: a removal straight away is a core error.
        let remove = m.decided(now: t0 + 3_100, id: id, decision: .remove(code: "undone", id: id, speech: "Desfeito."))
        XCTAssertFalse(touchesQueue(remove))
        _ = m.speakingDone(now: t0 + 4_000, spoke: true)
        _ = deciding(m)
        let id2 = QueueStoreTests.id(2)
        _ = m.decided(now: t0 + 3_100, id: id2, decision: .ask(code: "c", speech: "Diga sim para desfazer.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 6_000, spoke: true)
        _ = m.confirmHeard(now: t0 + 9_000, answer: .yes)
        let again = m.decided(now: t0 + 9_100, id: id2, decision: .ask(code: "c", speech: "Diga sim de novo.", pending: "{}"))
        XCTAssertEqual(says(again), .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
        // After a yes, a removal goes to the queue.
        _ = m.speakingDone(now: t0 + 10_000, spoke: true)
        _ = deciding(m)
        let id3 = QueueStoreTests.id(3)
        _ = m.decided(now: t0 + 3_100, id: id3, decision: .ask(code: "c", speech: "Diga sim para desfazer.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 6_000, spoke: true)
        _ = m.confirmHeard(now: t0 + 9_000, answer: .yes)
        let undo = m.decided(now: t0 + 9_100, id: id3, decision: .remove(code: "undone", id: id, speech: "Desfeito."))
        XCTAssertEqual(undo, [.remove(id: id3, target: id), .stateChanged])
        XCTAssertEqual(
            says(m.applied(now: t0 + 9_200, id: id3, result: .drained)),
            .say(text: Self.settings.checkInApp, toneBefore: .refusal, toneAfter: nil),
            "the entry the undo would remove is held by the drain or gone")
    }

    func testACoreErrorAndDeadlinesFailClosed() {
        let m = machine()
        _ = deciding(m)
        XCTAssertEqual(
            says(m.decided(now: t0 + 3_100, id: id, decision: nil)),
            .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
        _ = m.speakingDone(now: t0 + 4_000, spoke: true)
        // No answer from the core in time: "open the app"; its late answer is dropped.
        _ = deciding(m)
        let id2 = QueueStoreTests.id(2)
        XCTAssertEqual(m.tick(now: t0 + 3_000 + WakeMachine.decideMs - 1, appActive: false), [])
        XCTAssertEqual(
            says(m.tick(now: t0 + 3_000 + WakeMachine.decideMs, appActive: false)),
            .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
        XCTAssertEqual(m.decided(now: t0 + 8_000, id: id2, decision: .append(code: "c", entry: entry, speech: "Anotei.")), [])
        _ = m.speakingDone(now: t0 + 9_000, spoke: true)
        // A write that never reported back may have happened: "check in the app".
        _ = deciding(m)
        let id3 = QueueStoreTests.id(3)
        _ = m.decided(now: t0 + 3_100, id: id3, decision: .append(code: "c", entry: entry, speech: "Anotei."))
        XCTAssertEqual(
            says(m.tick(now: t0 + 3_100 + WakeMachine.writeMs, appActive: false)),
            .say(text: Self.settings.checkInApp, toneBefore: .refusal, toneAfter: nil))
        XCTAssertEqual(m.applied(now: t0 + 9_000, id: id3, result: .done), [])
    }

    func testAFailedOrFullQueueSaysOpenTheApp() {
        let m = machine()
        _ = deciding(m)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .append(code: "c", entry: entry, speech: "Anotei."))
        XCTAssertEqual(
            says(m.applied(now: t0 + 3_200, id: id, result: .failed)),
            .say(text: Self.settings.openApp, toneBefore: .refusal, toneAfter: nil))
    }

    /// D8's confirming timeout covers the echo guard, the cue, its guard, the window, the core's reading and a grace.
    func testTheConfirmingTimeoutCoversTheCue() {
        let m = machine()
        _ = deciding(m)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 6_000, spoke: true)
        let timeout = m.confirmTimeoutMs
        XCTAssertGreaterThanOrEqual(
            timeout,
            Int64(EchoGuard.maxMs + Tones.durationMs(.answerCue) + AnswerCue.playbackMarginMs
                + AnswerCue.guardMs(wirelessOutput: true) + 4_000))
        XCTAssertEqual(m.tick(now: t0 + 6_000 + timeout, appActive: false), [])
        XCTAssertEqual(
            says(m.tick(now: t0 + 6_001 + timeout, appActive: false)),
            .say(text: "Não anotei.", toneBefore: .refusal, toneAfter: nil))
    }

    func testTheWakeToneAfterASilenceThenTheWindowAfterIt() {
        let m = machine()
        _ = m.wake(now: t0, moment: moment(t0))
        XCTAssertEqual(m.tick(now: t0 + 999, appActive: false), [])
        XCTAssertEqual(m.tick(now: t0 + 1_000, appActive: false), [.playTone(.wake), .stateChanged])
        XCTAssertEqual(m.tick(now: t0 + 6_000, appActive: false), [])
        XCTAssertEqual(m.tick(now: t0 + 6_001, appActive: false), [.endCommand])
        XCTAssertEqual(m.commandEnded(now: t0 + 6_100), [.spot(echoGuard: true), .stateChanged], "the tone played")
        // Stage 2 that never answers: listening after the grace.
        _ = m.wake(now: t0 + 10_000, moment: moment(t0 + 10_000))
        _ = m.speechStarted(now: t0 + 10_500)
        XCTAssertEqual(m.tick(now: t0 + 18_500, appActive: false), [.endCommand])
        XCTAssertEqual(
            m.tick(now: t0 + 18_501 + WakeMachine.commandGraceMs, appActive: false),
            [.spot(echoGuard: false), .stateChanged])
    }

    /// D2: a bare wake inside the command window restarts stage 2; the utterance gets the later spoken moment.
    func testABareReWake() {
        let m = machine()
        _ = m.wake(now: t0, moment: moment(t0))
        let candidate = ReWake.Candidate(restartGlobal: 80_000, advanceMs: 1_500)
        let rewake = m.commandHeard(now: t0 + 2_000, texts: ["lotes"], decision: .rewake(candidate), restartSpokenAt: t0 + 1_500)
        XCTAssertEqual(rewake, [.restartCommand(fromGlobal: 80_000), .stateChanged])
        XCTAssertEqual(m.phase, .wakeHeard)
        XCTAssertEqual(m.rewakes, 1)
        let effects = m.commandHeard(now: t0 + 4_000, texts: ["fralda de xixi"], decision: .command)
        XCTAssertEqual(effects[1], .decide(Utterance(id: id, spokenAt: t0 + 1_500, alternatives: ["fralda de xixi"])))
        XCTAssertEqual(
            m.commandHeard(now: t0 + 4_100, texts: ["lotes"], decision: .nothingHeard), [],
            "only while hearing a command")
        _ = m.decided(now: t0 + 4_200, id: id, decision: .ignored)
        _ = m.wake(now: t0 + 9_000, moment: moment(t0 + 9_000))
        XCTAssertEqual(m.rewakes, 0, "counted per wake")
        XCTAssertEqual(m.commandHeard(now: t0 + 9_500, texts: ["lotes"], decision: .nothingHeard), [
            .spot(echoGuard: false), .stateChanged,
        ])
    }

    func testListenOnlyCallsNoCore() {
        let m = machine(listenOnly: true)
        _ = m.wake(now: t0, moment: moment(t0))
        XCTAssertEqual(m.commandHeard(now: t0 + 2_000, texts: ["fralda"], decision: .command), [
            .spot(echoGuard: false), .stateChanged,
        ])
        _ = m.wake(now: t0 + 5_000, moment: moment(t0 + 5_000))
        XCTAssertEqual(m.tick(now: t0 + 6_501, appActive: false), [.endCommand], "no wake tone in listen-only")
    }

    func testThePersonsPauseResumesOnlyWithTheAppInFront() {
        let m = machine()
        XCTAssertEqual(m.pause(now: t0 + 1_000), [.releaseMicrophone, .stateChanged])
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.pauseReason, .user)
        XCTAssertEqual(m.pausedUntil, t0 + 1_000 + 30 * 60_000)
        XCTAssertEqual(m.pause(now: t0 + 2_000), [])
        XCTAssertEqual(m.tick(now: t0 + 1_000 + 30 * 60_000, appActive: false), [])
        // Due, the app in front: the microphone is asked for once; listening only when it is open again.
        XCTAssertEqual(m.tick(now: t0 + 1_000 + 30 * 60_000, appActive: true), [.acquireMicrophone])
        XCTAssertEqual(m.tick(now: t0 + 1_250 + 30 * 60_000, appActive: true), [], "one request at a time")
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.audioResumed(now: t0 + 1_300 + 30 * 60_000), [.spot(echoGuard: false), .stateChanged])
        XCTAssertEqual(m.phase, .listening)
        _ = m.pause(now: t0 + 40 * 60_000)
        XCTAssertEqual(m.resume(now: t0 + 41 * 60_000), [.acquireMicrophone])
        XCTAssertEqual(m.audioResumed(now: t0 + 41 * 60_000), [.spot(echoGuard: false), .stateChanged])
    }

    /// D8: a Resume whose microphone cannot be had (another app holds the audio) leaves the session paused, as
    /// interrupted, with the tries counted; it is never a stop. The next trigger tries again.
    func testAFailedResumeStaysPausedAndCountsTries() {
        let m = machine()
        _ = m.pause(now: t0 + 1_000)
        XCTAssertEqual(m.resume(now: t0 + 2_000), [.acquireMicrophone])
        XCTAssertEqual(m.resumeFailed(), [.stateChanged])
        XCTAssertTrue(m.isRunning)
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.pauseReason, .interrupted)
        XCTAssertNil(m.pausedUntil)
        XCTAssertEqual(m.resumeTries, 1)
        XCTAssertEqual(m.tick(now: t0 + 60 * 60_000, appActive: true), [], "no timer retries an interruption")
        XCTAssertEqual(m.resumeFailed(), [.stateChanged])
        XCTAssertEqual(m.resumeTries, 2)
        XCTAssertEqual(m.audioResumed(now: t0 + 61 * 60_000), [.spot(echoGuard: false), .stateChanged])
        XCTAssertEqual(m.phase, .listening)
        // A new pause counts its own tries.
        _ = m.pause(now: t0 + 62 * 60_000)
        XCTAssertEqual(m.resumeTries, 0)
    }

    /// D8 "any running": a pause sent while the session starts is honoured; the microphone opens only at Resume.
    func testAPauseWhileStartingIsHonoured() {
        let m = WakeMachine(settings: Self.settings, listenOnly: false, night: false, voice: true, newId: { "x" })
        _ = m.start(now: t0, limit: .untilStopped)
        XCTAssertEqual(m.pause(now: t0 + 100), [.releaseMicrophone, .stateChanged])
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.ready(now: t0 + 2_000), [], "the model loaded meanwhile: no listening yet")
        XCTAssertEqual(m.resume(now: t0 + 5_000), [.acquireMicrophone])
        XCTAssertEqual(m.audioResumed(now: t0 + 5_000), [.spot(echoGuard: false), .stateChanged])
        XCTAssertEqual(m.phase, .listening)
        XCTAssertEqual(m.stop(now: t0 + 6_000, reason: .user), [.stateChanged, .stop(.user)])
    }

    func testAnInterruptionDropsAQuestionAndNothingIsAppended() {
        let m = machine()
        _ = deciding(m)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 6_000, spoke: true)
        XCTAssertEqual(m.interrupted(now: t0 + 7_000), [.mute, .stateChanged])
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.pauseReason, .interrupted)
        XCTAssertEqual(m.confirmHeard(now: t0 + 8_000, answer: .yes), [])
        XCTAssertEqual(m.resumeFailed(), [.stateChanged])
        XCTAssertEqual(m.resumeTries, 1)
        XCTAssertEqual(m.tick(now: t0 + 99_000, appActive: true), [], "an interruption is not the person's pause")
        XCTAssertEqual(m.audioResumed(now: t0 + 100_000), [.spot(echoGuard: false), .stateChanged])
        // During a person's pause an interruption changes nothing.
        _ = m.pause(now: t0 + 101_000)
        XCTAssertEqual(m.interrupted(now: t0 + 102_000), [])
    }

    /// N1 (P2 item 5): an entry appended just as an interruption pauses listening is already in the file, and the
    /// machine says nothing about it (no phase changes), so the service must announce the queue itself.
    func testAnAppendFinishingAfterAnInterruptionChangesNothingInTheMachine() {
        let m = machine()
        _ = deciding(m)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .append(code: "bottle_logged", entry: entry, speech: "Anotei."))
        XCTAssertEqual(m.phase, .writing)
        XCTAssertEqual(m.interrupted(now: t0 + 3_120), [.mute, .stateChanged])
        XCTAssertNil(m.pendingId)
        XCTAssertEqual(m.applied(now: t0 + 3_150, id: id, result: .done), [], "no sentence, no state change")
        XCTAssertEqual(m.phase, .paused)
        XCTAssertEqual(m.pauseReason, .interrupted)
    }

    func testControlsByVoice() {
        let pause = machine()
        _ = deciding(pause)
        _ = pause.decided(now: t0 + 3_100, id: id, decision: .control(pause: true, speech: "Escuta pausada por 30 minutos."))
        XCTAssertEqual(pause.speakingDone(now: t0 + 6_000, spoke: true), [.releaseMicrophone, .stateChanged])
        let stop = machine()
        _ = deciding(stop)
        _ = stop.decided(now: t0 + 3_100, id: id, decision: .control(pause: false, speech: "Parei de ouvir."))
        XCTAssertEqual(stop.speakingDone(now: t0 + 6_000, spoke: true), [.stateChanged, .stop(.voice)])
        XCTAssertEqual(stop.stopReason, .voice)
        XCTAssertFalse(stop.isRunning)
    }

    func testTheSessionLimit() {
        let m = machine()
        XCTAssertEqual(m.tick(now: t0 + 2 * SessionRules.hourMs, appActive: false), [.stateChanged, .stop(.limit)])
        XCTAssertEqual(m.stop(now: t0 + 2 * SessionRules.hourMs + 1, reason: .user), [])
    }

    /// Guard: no event but a core write reaches the queue.
    func testOnlyACoreWriteTouchesTheQueue() {
        let m = machine()
        var all: [MachineEffect] = []
        all += m.wake(now: t0, moment: moment(t0))
        all += m.speechStarted(now: t0 + 100)
        all += m.commandHeard(now: t0 + 2_000, texts: ["fralda"], decision: .command)
        for decision: CoreDecision? in [nil, .ignored, .info(code: "c", speech: "Dormiu às dez."),
                                        .refused(code: "c", speech: "Não anotei."),
                                        .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}")] {
            all += m.decided(now: t0 + 2_100, id: id, decision: decision)
            all += m.speakingDone(now: t0 + 3_000, spoke: true)
            all += m.confirmHeard(now: t0 + 4_000, answer: .no)
            all += m.speakingDone(now: t0 + 5_000, spoke: true)
            all += m.applied(now: t0 + 5_100, id: id, result: .done)
            all += m.tick(now: t0 + 60_000, appActive: true)
            all += m.wake(now: t0 + 61_000, moment: moment(t0 + 61_000))
            all += m.commandHeard(now: t0 + 62_000, texts: ["fralda"], decision: .command)
        }
        all += m.interrupted(now: t0 + 70_000)
        all += m.audioResumed(now: t0 + 71_000)
        all += m.pause(now: t0 + 72_000)
        all += m.resume(now: t0 + 73_000)
        XCTAssertFalse(touchesQueue(all))
    }
}

/// Night mode's notification (design 51 section 18): what was not said is shown as one local notification, right after
/// the tones; listen-only and the day never notify. Unverified: Swift does not build on the development machine.
extension WakeMachineTests {
    private static let nightSettings = MachineSettings(
        commandStartWindowMs: 1_500, toneAfterSilenceMs: 1_000, afterToneWindowMs: 5_000, commandMaxMs: 8_000,
        pauseMinutes: 30, confirmListenMs: 4_000, selfWake: settings.selfWake, confirmWords: settings.confirmWords,
        notConfirmed: settings.notConfirmed, openApp: settings.openApp, checkInApp: settings.checkInApp,
        notLoggedNight: "Nada anotado: no modo noturno não posso pedir confirmação. Anote no aplicativo.")

    private func nightMachine(listenOnly: Bool = false, night: Bool = true) -> WakeMachine {
        let machine = WakeMachine(
            settings: Self.nightSettings, listenOnly: listenOnly, night: night, voice: true,
            newId: { QueueStoreTests.id(1).uppercased() })
        _ = machine.start(now: t0, limit: .until(ms: 2 * SessionRules.hourMs))
        _ = machine.ready(now: t0)
        return machine
    }

    private func notifies(_ effects: [MachineEffect]) -> [String] {
        effects.compactMap { if case .notify(let text) = $0 { return text } else { return nil } }
    }

    func testAtNightAnAnswerIsShownNotSaid() {
        let m = nightMachine()
        _ = deciding(m)
        let info = m.decided(now: t0 + 3_100, id: id, decision: .info(code: "last_feed", speech: "Mamou às duas."))
        XCTAssertEqual(says(info), .say(text: nil, toneBefore: nil, toneAfter: nil))
        XCTAssertEqual(notifies(info), ["Mamou às duas."])
        let at = info.firstIndex(of: .notify(text: "Mamou às duas."))
        XCTAssertEqual(at, 2, "right after the say")
    }

    func testAtNightARefusalAndAWriteAreShown() {
        let refused = nightMachine()
        _ = deciding(refused)
        let effects = refused.decided(now: t0 + 3_100, id: id, decision: .refused(code: "question", speech: "Ainda não sei responder isso."))
        XCTAssertEqual(says(effects), .say(text: nil, toneBefore: .refusal, toneAfter: nil))
        XCTAssertEqual(notifies(effects), ["Ainda não sei responder isso."])

        let write = nightMachine()
        _ = deciding(write)
        let queued = write.decided(now: t0 + 3_100, id: id, decision: .append(code: "c", entry: entry, speech: "Anotei."))
        XCTAssertEqual(notifies(queued), [], "nothing before the queue said done")
        let done = write.applied(now: t0 + 3_200, id: id, result: .done)
        XCTAssertEqual(says(done), .say(text: nil, toneBefore: nil, toneAfter: .success))
        XCTAssertEqual(notifies(done), ["Anotei."])
    }

    func testAtNightAQuestionThatCannotBeAskedSaysNothingWasLogged() {
        let m = nightMachine()
        _ = deciding(m)
        let ask = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        XCTAssertEqual(says(ask), .say(text: nil, toneBefore: .refusal, toneAfter: nil))
        XCTAssertEqual(notifies(ask), [Self.nightSettings.notLoggedNight!])
        XCTAssertFalse(ask.contains(.beginConfirm))
        XCTAssertFalse(touchesQueue(ask))
    }

    func testTheDayAndListenOnlyNeverNotify() {
        let day = nightMachine(night: false)
        _ = deciding(day)
        let info = day.decided(now: t0 + 3_100, id: id, decision: .info(code: "last_feed", speech: "Mamou às duas."))
        XCTAssertEqual(says(info), .say(text: "Mamou às duas.", toneBefore: nil, toneAfter: nil))
        XCTAssertEqual(notifies(info), [])

        let listening = nightMachine(listenOnly: true)
        var all = listening.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        all += listening.speechStarted(now: t0 + 1_200)
        all += listening.commandHeard(now: t0 + 3_000, texts: ["acaba de dormir"], decision: .command)
        all += listening.tick(now: t0 + 20_000, appActive: false)
        XCTAssertEqual(notifies(all), [])
    }

    func testWithoutTheSentenceAnUnaskedQuestionStaysTonesOnly() {
        // An older core without `notLoggedNight`: the refusal tone only, as before.
        let m = machine(night: true)
        _ = deciding(m)
        let ask = m.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        XCTAssertEqual(ask, [.mute, .say(text: nil, toneBefore: .refusal, toneAfter: nil), .stateChanged])
    }
}
