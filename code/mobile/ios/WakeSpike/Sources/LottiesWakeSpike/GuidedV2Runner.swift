import Combine
import Foundation
import LottiesWakeSpikeCore

/// The guided test v2 (build 63.4; docs/IPHONE-WAKE-TEST.md "Teste guiado v2"), hands-free once started: for each
/// prompt of the script (`V2Script`, in the order of `V2Plan`) the phone says the phrase to be said, never the wake word
/// (ProbeSpeaker `write` into the recording engine, the engine parked meanwhile), beeps, opens the attempt's listening
/// (the beep's guard, the wake word, stage 2) and, for a yes/no round, asks the question, waits the echo guard, beeps
/// "answer now" and opens the yes/no window; then the attempt (with its clip) is saved at once and the next prompt
/// starts by itself. A prompt that should wake and heard nothing is tried once more. Between block A and B the phone
/// asks to lock the screen and waits 2 minutes; before block C it asks to unlock (two of its phrases cannot be said by
/// the phone and are read from the screen). An interruption ends the attempt in progress; the test goes on when
/// listening comes back. When it ends, listening stops and the review opens: the tester marks, per attempt, what she
/// really said. Everything is on the phone (`GuidedV2Store`) until she deletes it. Main thread.
final class GuidedV2Runner: ObservableObject {
    enum Phase: Equatable {
        case idle
        /// Listening is being started for the test.
        case starting
        /// The opening sentence.
        case speaking
        case cue
        case beep
        /// Waiting for the wake word.
        case listening
        /// Stage 2 after the wake.
        case command
        case question
        /// The echo guard after the question and the answer-now beep.
        case answerBeep
        case answering
        case saving
        case between
        /// A wait between blocks; `until` is nil while its sentence is spoken.
        case pause(V2Pause, until: Date?)
        /// The system took the audio; the test goes on when listening comes back.
        case interrupted
        /// The closing sentence.
        case ending
    }

    /// The prompt on the screen.
    struct Showing: Equatable {
        let prompt: V2Prompt
        let number: Int
        let total: Int
        let attempt: Int
    }

    /// The clips handed to the share sheet.
    struct AudioShare: Identifiable {
        let id = UUID()
        let urls: [URL]
        let clips: Int
    }

    weak var host: WakeSpikeController?
    let store = GuidedV2Store()
    let player = ClipPlayer()

    @Published private(set) var phase: Phase = .idle
    @Published private(set) var test: V2Test?
    @Published private(set) var attempts: [V2Attempt] = []
    @Published private(set) var showing: Showing?
    /// Opens the review (when a test ends, or from the screen).
    @Published var showReview = false
    @Published private(set) var preparingShare = false
    @Published private(set) var shareFailed = false
    @Published var audioShare: AudioShare?

    private var plan: V2Plan?
    private var wakeWords: V2WakeWords?
    private var draft: V2Attempt?
    private var pauseRecord: V2PauseRecord?
    /// The question of the round in progress, as the phone reported it.
    private var question: V2Spoken?
    private var lastWoke: Bool?
    private var clipsSaved = 0
    /// The current step: a callback of an older step (speech, beep, timer) is ignored.
    private var step = UUID()
    /// The test the in-memory list belongs to (a save that ends after a delete or a new test is not listed).
    private var testID = UUID()
    /// A share sheet that closed without its completion report yet.
    private var pendingShareClips: Int?

    var isRunning: Bool { phase != .idle }

    // MARK: - Tester actions

    /// Starts a new test in the picked language (the previous v2 test and its clips are deleted first).
    func start() {
        guard phase == .idle, let host else { return }
        player.stop()
        host.prepareForGuidedV2()
        let language = host.languageCode
        testID = UUID()
        store.deleteAll()
        GuidedV2Store.deleteShareStaging()
        let newTest = V2Test(language: language, startedAt: Date(), endpointMode: CommandEndpointMode.patient.rawValue)
        test = newTest
        attempts = []
        showing = nil
        showReview = false
        shareFailed = false
        plan = nil
        draft = nil
        pauseRecord = nil
        question = nil
        lastWoke = nil
        clipsSaved = 0
        store.saveTest(newTest)
        phase = .starting
        host.v2Record(
            "guided2_start", detail: "script \(V2Script.version) prompts \(V2Script.prompts(language).count)")
        host.startForGuidedV2()
    }

    /// "End the test": the attempt in progress is saved as stopped, listening stops.
    func end() {
        guard isRunning else { return }
        finish("stopped")
        host?.stop()
    }

    /// The saved test, read again from the phone (when idle).
    func reload() {
        guard phase == .idle else { return }
        let id = testID
        store.load { [weak self] test, attempts in
            guard let self, self.phase == .idle, self.testID == id else { return }
            self.test = test
            self.attempts = attempts
            self.clipsSaved = attempts.filter { $0.clip != nil }.count
        }
    }

    func mark(_ seq: Int, _ mark: V2Mark) {
        guard let index = attempts.firstIndex(where: { $0.seq == seq }) else { return }
        let text = mark == .other ? attempts[index].review.text : nil
        attempts[index].review = V2Review(mark: mark, text: text, at: Date())
        store.saveRecord(attempts[index])
    }

    /// What she really said ("I said something else").
    func setReviewText(_ seq: Int, _ text: String) {
        guard let index = attempts.firstIndex(where: { $0.seq == seq }), attempts[index].review.mark == .other else {
            return
        }
        attempts[index].review = V2Review(mark: .other, text: text, at: Date())
        store.saveRecord(attempts[index])
    }

    /// Plays an attempt's clip (never while listening: the spotter would hear it).
    func play(_ attempt: V2Attempt) {
        guard host?.isListening != true, let name = attempt.clip?.file, let url = store.clipURL(name) else { return }
        if player.playing == name {
            player.stop()
        } else {
            player.play(url, name: name)
        }
    }

    /// "Share the audio": the clips as a zip (or separate files) for the share sheet; only on this tap.
    func shareAudio() {
        guard phase == .idle, !preparingShare, let test else { return }
        let withClips = attempts.filter { $0.clip != nil }
        guard !withClips.isEmpty else { return }
        preparingShare = true
        shareFailed = false
        let id = testID
        store.prepareAudioShare(withClips, language: test.language) { [weak self] urls in
            guard let self else { return }
            self.preparingShare = false
            guard self.testID == id, !urls.isEmpty else {
                self.shareFailed = true
                return
            }
            self.audioShare = AudioShare(urls: urls, clips: withClips.count)
        }
    }

    /// The share sheet's own report: done or not.
    func audioShareCompleted(_ completed: Bool) {
        let clips = audioShare?.clips ?? pendingShareClips
        audioShare = nil
        pendingShareClips = nil
        if let clips { recordShare(clips: clips, completed: completed) }
        GuidedV2Store.deleteShareStaging()
    }

    /// The sheet closed; its report may come a moment later (or never): without one, it counts as not done.
    func audioShareDismissed() {
        guard let share = audioShare else { return }
        audioShare = nil
        pendingShareClips = share.clips
        DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(1)) { [weak self] in
            guard let self, let clips = self.pendingShareClips else { return }
            self.pendingShareClips = nil
            self.recordShare(clips: clips, completed: false)
            GuidedV2Store.deleteShareStaging()
        }
    }

    /// "Delete the audio and the test".
    func deleteAll() {
        guard phase == .idle else { return }
        player.stop()
        testID = UUID()
        store.deleteAll()
        GuidedV2Store.deleteShareStaging()
        test = nil
        attempts = []
        clipsSaved = 0
        showReview = false
        audioShare = nil
        pendingShareClips = nil
        host?.v2Record("guided2_deleted")
    }

    // MARK: - Session (from the controller)

    func sessionBegan() {
        guard phase == .starting, let host, let language = host.v2Language else { return }
        plan = V2Plan(items: V2Script.items(language.code))
        wakeWords = V2WakeWords(
            spellings: language.recognizedSpellings, spokenWakeWord: language.spokenWakeWord,
            wakePhrases: language.wakePhrases, confirmWords: language.yesWords + language.noWords)
        phase = .speaking
        speak(V2Speech.intro(language.code)) { [weak self] _ in self?.advance() }
    }

    func startFailed() {
        guard phase == .starting else { return }
        test?.endedAt = Date()
        test?.end = "not_started"
        saveTest()
        phase = .idle
        step = UUID()
    }

    /// Listening stops (Stop, the screen closing): the test ends as stopped.
    func sessionStopping() {
        switch phase {
        case .idle:
            return
        case .starting:
            test?.endedAt = Date()
            test?.end = "stopped"
            saveTest()
            phase = .idle
            step = UUID()
        case .ending:
            phase = .idle
            step = UUID()
            showReview = true
        default:
            finish("stopped")
        }
    }

    /// The system took the audio: the attempt in progress ends as interrupted (saved), a wait between blocks stops.
    func audioPaused() {
        switch phase {
        case .idle, .starting, .interrupted, .ending:
            return
        case .pause:
            savePause(finished: false)
            phase = .interrupted
            step = UUID()
        case .speaking:
            phase = .interrupted
            step = UUID()
        default:
            if draft != nil {
                endAttempt(listenEnd: "interrupted", advanceAfter: false)
            }
            phase = .interrupted
            step = UUID()
        }
        host?.v2CancelSpeech("interrupted")
    }

    /// Listening came back: the test goes on with the next prompt (a prompt cut by the interruption is tried again).
    func audioResumed() {
        guard phase == .interrupted else { return }
        phase = .between
        let token = newStep()
        arm(after: V2Timings.betweenAttemptsMs, token) { [weak self] in self?.advance() }
    }

    // MARK: - Engine events (from the controller, main thread)

    func engineWake(_ wake: WakeEngine.Wake) {
        guard phase == .listening, let seq = wake.v2Seq, draft?.seq == seq else { return }
        draft?.wake = V2Wake(
            spelling: wake.phrase, conf: wake.confidence, partial: wake.partial, msFromBeep: wake.msFromBeep,
            locked: WakeSpikeController.screenLocked, app: WakeSpikeController.appState)
        phase = .command
    }

    func engineCommand(_ command: WakeEngine.Command) {
        guard let seq = command.v2Seq, draft?.seq == seq, phase == .command || phase == .listening else { return }
        draft?.command = V2Command.make(
            reason: command.reason, durationMs: command.durationMs, text: command.text,
            diagnostics: command.diagnostics, alternatives: command.alternatives)
        // An audio gap without a system interruption (the engine restarted after a configuration change) cuts stage 2:
        // the attempt ends and the test goes on. A real interruption ended the attempt already (`audioPaused`).
        let interrupted = command.reason == "interrupted"
        draft?.listenEnd = interrupted ? "interrupted" : "wake"
        if let answer = draft?.answerExpected, !interrupted {
            ask(answer)
        } else {
            endAttempt(listenEnd: interrupted ? "interrupted" : "wake", advanceAfter: true)
        }
    }

    func engineListenEnded(seq: Int, reason: String) {
        guard phase == .listening, draft?.seq == seq else { return }
        endAttempt(listenEnd: reason, advanceAfter: true)
    }

    func engineConfirm(_ outcome: ConfirmOutcome) {
        guard phase == .answering, let answer = draft?.answerExpected, let language = host?.v2Language else { return }
        draft?.confirm = V2Confirm.make(
            outcome, expected: answer, question: question, beepPlayed: true, yes: language.yesWords,
            no: language.noWords)
        endAttempt(listenEnd: "wake", advanceAfter: true)
    }

    // MARK: - The steps

    private func newStep() -> UUID {
        step = UUID()
        return step
    }

    private func arm(after ms: Int, _ token: UUID, _ action: @escaping () -> Void) {
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(max(0, ms))) { [weak self] in
            guard let self, self.step == token else { return }
            action()
        }
    }

    /// One sentence; `then` runs only if this is still the current step.
    private func speak(_ sentence: String, then: @escaping (V2Spoken) -> Void) {
        let token = newStep()
        guard let host else { return }
        host.v2Speak(sentence) { [weak self] report in
            guard let self, self.step == token else { return }
            then(V2Spoken(
                outcome: report.verdict.outcome.rawValue, reason: report.verdict.reason, totalMs: report.totalMs))
        }
    }

    private func advance() {
        guard var current = plan else { return }
        let next = current.next(lastWoke: lastWoke)
        plan = current
        lastWoke = nil
        switch next {
        case .pause(let pause):
            runPause(pause)
        case .prompt(let prompt, let number, let attempt, let seq):
            runPrompt(prompt, number: number, attempt: attempt, seq: seq)
        case .done:
            finish("completed")
        }
    }

    private func runPause(_ pause: V2Pause) {
        guard let code = host?.v2Language?.code else {
            abortTest()
            return
        }
        showing = nil
        pauseRecord = V2PauseRecord(pause: pause, startedAt: Date())
        phase = .pause(pause, until: nil)
        speak(V2Speech.pause(pause, code)) { [weak self] spoken in
            guard let self else { return }
            self.pauseRecord?.spoken = spoken
            // Counted from the end of the sentence.
            self.phase = .pause(pause, until: Date().addingTimeInterval(TimeInterval(pause.seconds)))
            let token = self.newStep()
            self.arm(after: pause.seconds * 1000, token) { [weak self] in
                self?.savePause(finished: true)
                self?.advance()
            }
        }
    }

    /// The wait goes into the test file: finished (and whether the screen was locked at its end) or cut short.
    private func savePause(finished: Bool) {
        guard var record = pauseRecord else { return }
        pauseRecord = nil
        if finished {
            record.endedAt = Date()
            record.lockedAtEnd = WakeSpikeController.screenLocked
        }
        test?.pauses.append(record)
        saveTest()
    }

    private func runPrompt(_ prompt: V2Prompt, number: Int, attempt: Int, seq: Int) {
        guard let host, let language = host.v2Language, let wakeWords else {
            abortTest()
            return
        }
        var record = V2Attempt(seq: seq, prompt: prompt, number: number, attempt: attempt, startedAt: Date())
        let cue = V2Speech.cue(prompt, number: number, retry: attempt > 1, language: language.code, words: wakeWords)
        record.cueText = cue
        record.lockedAtCue = WakeSpikeController.screenLocked
        record.appAtCue = WakeSpikeController.appState
        let output = host.v2Output
        record.output = output.port
        record.wireless = output.wireless
        draft = record
        question = nil
        showing = Showing(prompt: prompt, number: number, total: plan?.promptCount ?? 0, attempt: attempt)
        phase = .cue
        // A cue that could not be spoken (no voice, cut) still goes on: the screen shows the phrase.
        speak(cue) { [weak self] spoken in
            self?.draft?.cue = spoken
            self?.beepThenListen()
        }
    }

    private func beepThenListen() {
        guard let host else { return }
        phase = .beep
        let token = newStep()
        host.v2Beep { [weak self] played in
            guard let self, self.step == token else { return }
            self.draft?.beepPlayed = played
            self.listen()
        }
    }

    private func listen() {
        guard let host, let engine = host.v2Engine, let language = host.v2Language, let seq = draft?.seq else {
            endAttempt(listenEnd: "stopped", advanceAfter: false)
            return
        }
        phase = .listening
        let guardMs = V2Timings.beepGuardMs(wireless: draft?.wireless == true)
        let token = newStep()
        engine.queue.async { [weak engine] in
            engine?.v2Listen(seq: seq, guardMs: guardMs, maxWaitMs: V2Timings.waitForWakeMs)
        }
        // The engine ends the listening by itself; this only catches a lost event.
        arm(after: V2Timings.listenWatchdogMs(commandMaxMs: language.commandMaxMs, guardMs: guardMs), token) {
            [weak self] in self?.endAttempt(listenEnd: "watchdog", advanceAfter: true)
        }
    }

    /// The yes/no round: the question, the echo guard, the answer-now beep, the window (T10's order, D7 as changed on
    /// 2026-12-01). No window when the question was not spoken to its end or the beep was not reported played.
    private func ask(_ answer: V2Answer) {
        guard let language = host?.v2Language else {
            endAttempt(listenEnd: "stopped", advanceAfter: false)
            return
        }
        phase = .question
        let listenMs = language.confirmListenMs
        speak(V2Speech.question(answer, language.code)) { [weak self] spoken in
            guard let self else { return }
            self.question = spoken
            let wireless = self.host?.v2Output.wireless == true
            let beepGuard = V2Timings.beepGuardMs(wireless: wireless)
            guard spoken.full else {
                self.draft?.confirm = V2Confirm.skipped(
                    "not_spoken", expected: answer, question: spoken, beepPlayed: nil, guardMs: beepGuard,
                    listenMs: listenMs)
                self.endAttempt(listenEnd: "wake", advanceAfter: true)
                return
            }
            self.phase = .answerBeep
            let token = self.newStep()
            self.arm(after: EchoGuard.guardMs(wirelessOutput: wireless), token) { [weak self] in
                self?.answerBeep(answer, guardMs: beepGuard, listenMs: listenMs)
            }
        }
    }

    private func answerBeep(_ answer: V2Answer, guardMs: Int, listenMs: Int) {
        guard let host else { return }
        let token = newStep()
        host.v2Beep { [weak self] played in
            guard let self, self.step == token else { return }
            guard played, let engine = self.host?.v2Engine else {
                self.draft?.confirm = V2Confirm.skipped(
                    played ? "stopped" : "beep_not_played", expected: answer, question: self.question,
                    beepPlayed: played, guardMs: guardMs, listenMs: listenMs)
                self.endAttempt(listenEnd: "wake", advanceAfter: true)
                return
            }
            self.phase = .answering
            let window = self.newStep()
            engine.queue.async { [weak engine] in engine?.beginConfirm(guardMs: guardMs, listenMs: listenMs) }
            self.arm(after: V2Timings.answerWatchdogMs(guardMs: guardMs, listenMs: listenMs), window) { [weak self] in
                guard let self else { return }
                self.draft?.confirm = V2Confirm.skipped(
                    "watchdog", expected: answer, question: self.question, beepPlayed: true, guardMs: guardMs,
                    listenMs: listenMs)
                self.endAttempt(listenEnd: "wake", advanceAfter: true)
            }
        }
    }

    /// Ends the attempt: the engine parks, its clip is taken, the attempt and the clip are saved at once; then, unless
    /// the test stopped or was interrupted, the next prompt starts after a short pause.
    private func endAttempt(listenEnd: String, advanceAfter: Bool) {
        guard var attempt = draft else { return }
        draft = nil
        attempt.endedAt = Date()
        if attempt.listenEnd == nil { attempt.listenEnd = listenEnd }
        lastWoke = attempt.woke
        phase = .saving
        let token = newStep()
        let finished = attempt
        guard let engine = host?.v2Engine else {
            save(finished, clip: nil, token: token, advanceAfter: advanceAfter)
            return
        }
        engine.queue.async { [weak self, weak engine] in
            engine?.v2Abort()
            let clip = engine?.v2TakeClip()
            DispatchQueue.main.async {
                self?.save(finished, clip: clip, token: token, advanceAfter: advanceAfter)
            }
        }
    }

    private func save(_ attempt: V2Attempt, clip: ClipBuffer?, token: UUID, advanceAfter: Bool) {
        var record = attempt
        var samples: [Int16]?
        let rate = WakeEngine.sampleRate
        if let clip, !clip.isEmpty {
            if clipsSaved < V2Timings.maxClips {
                record.clip = V2Clip(
                    file: V2Files.wav(record.fileBase), ms: ClipBuffer.ms(samples: clip.samples.count, sampleRate: rate),
                    listenMs: ClipBuffer.ms(samples: clip.commandEnd ?? clip.samples.count, sampleRate: rate),
                    droppedMs: ClipBuffer.ms(samples: clip.droppedSamples, sampleRate: rate))
                samples = clip.samples
                clipsSaved += 1
            } else {
                record.clipNote = "cap_reached"
            }
        } else {
            record.clipNote = "empty"
        }
        let id = testID
        store.saveAttempt(record, clip: samples) { [weak self] saved in
            guard let self, self.testID == id else { return }
            self.attempts.append(saved)
            // Codes only (the prompt id, how the listening ended, whether a clip and which answer code).
            let end = saved.listenEnd ?? "-"
            let clipped = saved.clip == nil ? 0 : 1
            let answer = saved.confirm?.answer ?? "-"
            self.host?.v2Record(
                "guided2_attempt", ok: saved.woke,
                detail: "\(saved.seq) \(saved.promptId) #\(saved.attempt) \(end) clip \(clipped) answer \(answer)")
            guard advanceAfter, self.step == token, self.phase == .saving else { return }
            self.phase = .between
            let next = self.newStep()
            self.arm(after: V2Timings.betweenAttemptsMs, next) { [weak self] in self?.advance() }
        }
    }

    /// The end of the test: completed (the closing sentence, then listening stops and the review opens) or stopped.
    private func finish(_ end: String) {
        guard phase != .idle, phase != .ending else { return }
        if draft != nil { endAttempt(listenEnd: "stopped", advanceAfter: false) }
        if pauseRecord != nil { savePause(finished: false) }
        test?.endedAt = Date()
        test?.end = end
        saveTest()
        showing = nil
        plan = nil
        host?.v2Record("guided2_end", detail: "\(end) attempts \(attempts.count)")
        guard end == "completed", let code = host?.v2Language?.code else {
            phase = .idle
            step = UUID()
            return
        }
        phase = .ending
        speak(V2Speech.end(code)) { [weak self] _ in
            guard let self else { return }
            self.phase = .idle
            self.step = UUID()
            // Listening stops (the microphone is released; the review can play the clips), then the review opens.
            self.host?.stop()
            self.showReview = true
        }
    }

    /// The session is gone while the test runs: it ends as stopped and listening stops.
    private func abortTest() {
        finish("stopped")
        host?.stop()
    }

    private func saveTest() {
        if let test { store.saveTest(test) }
    }

    private func recordShare(clips: Int, completed: Bool) {
        test?.shares.append(V2Share(at: Date(), clips: clips, completed: completed))
        saveTest()
        host?.v2Record("guided2_audio_share", ok: completed, detail: "clips \(clips)")
    }
}
