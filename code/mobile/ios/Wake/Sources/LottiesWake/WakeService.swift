import AVFoundation
import LottiesWakeCore
import LottiesWakeJS
import UIKit

/// A refusal of a bridge call: a `WakeErrorCode` and a short reason (never anything heard or said).
struct WakeFailure: Error {
    let code: String
    let reason: String

    var text: String { "\(code): \(reason)" }
}

/// The owner of a wake session on iOS (docs/design/51-wake-word.md D1, D4, D7, D8): it starts the core (JavaScriptCore,
/// `selfCheck`, `wakeData`), the model, the audio and the stages, carries out what the state machine says, asks the
/// core to decide every command on the page's snapshot and the native queue, appends the core's entries to the queue
/// (never anything else, never a command it interpreted itself), keeps the last-state file, and reports the status and
/// queue changes to the bridge. Native never writes an event and never calls the network: the page's runner drains the
/// queue. Nothing here logs; recognised text and sentences exist only in memory while they are used. Main thread.
final class WakeService {
    static let shared = WakeService()

    static let tickMs = 250
    static let heartbeatMs: Int64 = 60_000
    static let batteryCheckMs: Int64 = 60_000

    let files = WakeFiles.shared
    /// The queue files under their lock (used from the main thread and `fileQueue`).
    let queue = QueueStore(storage: WakeFiles.shared)
    /// File reads and writes off the main thread, in order.
    let fileQueue = DispatchQueue(label: "app.lotties.wake.files", qos: .userInitiated)

    /// A status changed (the bridge sends `{type: 'state', status}`).
    var onState: (([String: Any]) -> Void)?
    /// A queue changed (the bridge sends `{type: 'queue', accountKey, count}`).
    var onQueue: ((String, Int) -> Void)?

    final class Session {
        let id: String
        let options: StartOptions
        let data: CoreWakeData
        let host: WakeCoreHost
        let machine: WakeMachine
        let pipeline: AudioPipeline
        let speaker: Speaker
        /// The quality of the session's voice (nil: tones only), for the status and the report.
        let voiceQuality: VoiceQuality?
        /// The session's Live Activity (design 51 T11).
        let activity = LiveActivity()
        let interruptions = Interruptions()
        var stages: VoskStages?
        var wakeEndGlobal: Int64 = 0
        var lastState: LastState
        var lastBeatAt: Int64
        var lastBatteryAt: Int64
        var missingWords: [String] = []
        /// Extra voice phrases the model could not take (design 53 5.3); nil when the session had none.
        var extraDropped: Int?
        var rejectedWakes = 0

        init(
            id: String, options: StartOptions, data: CoreWakeData, host: WakeCoreHost, voice: AVSpeechSynthesisVoice?,
            now: Int64
        ) {
            self.id = id
            self.options = options
            self.data = data
            self.host = host
            // Swift's uuidString is upper case; the core reads ids in lower case (17.6).
            machine = WakeMachine(
                settings: MachineSettings(data), listenOnly: options.listenOnly, night: options.night,
                voice: voice != nil, newId: { UUID().uuidString.lowercased() })
            let audio = AudioPipeline()
            pipeline = audio
            speaker = Speaker(pipeline: audio)
            voiceQuality = Speaker.quality(of: voice)
            lastState = LastState(
                running: true, sessionId: id, accountKey: options.accountKey, startedAt: now, beatAt: now,
                uptimeAtBeat: DeviceMeters.uptime)
            lastBeatAt = now
            lastBatteryAt = now
            speaker.voice = voice
        }
    }

    private(set) var session: Session?
    private var timer: Timer?
    /// A start whose core is still loading; a stop cancels it (the start then answers the stopped status).
    private var startToken: UUID?
    /// That start's account and language (the status of a start, or of one cancelled).
    private var pending: (accountKey: String, language: WakeLanguageCode)?
    /// A start cancelled before its session existed: its reason, account and language for the status.
    private var cancelledStart: (reason: StopReason, accountKey: String, language: WakeLanguageCode?)?
    /// The account of the page's last call that named one (the status's queue when no session runs).
    var pageAccountKey: String?

    private var now: Int64 { DeviceMeters.nowMs }

    var isBusy: Bool { startToken != nil || session?.machine.isRunning == true }

    // MARK: - Status

    func status() -> [String: Any] {
        var facts = StatusFacts()
        facts.models = WakeBundle.statuses()
        if let s = session {
            let m = s.machine
            facts.sessionId = s.id
            facts.accountKey = s.options.accountKey
            facts.language = s.options.language
            facts.phase = m.phase
            facts.pauseReason = m.pauseReason
            facts.stopReason = m.stopReason
            facts.since = m.since
            facts.sessionEndsAt = m.isRunning ? m.sessionEndsAt : nil
            facts.pausedUntil = m.pausedUntil
            facts.listenOnly = s.options.listenOnly
            facts.night = s.options.night
            facts.missingWords = s.missingWords
            facts.extraDropped = s.extraDropped
            facts.voice = m.voice
            facts.voiceQuality = s.voiceQuality
            facts.beepOnWake = s.options.beepOnWake
            facts.liveActivity = s.activity.state
            facts.lastWake = m.lastWake
            facts.resumeTries = m.resumeTries
            if m.isRunning {
                // F1: stage 2, the core's decisions and the yes/no stage, counted (codes and counts only).
                facts.cycleCounters = m.counters
                facts.meters = Meters(
                    cpuMs: DeviceMeters.cpuMs(), batteryPercent: DeviceMeters.batteryPercent(),
                    charging: DeviceMeters.charging, rejectedWakes: s.rejectedWakes)
                if let stages = s.stages {
                    // N1: what reached the spotter (numbers and codes), and whether it stalled while listening.
                    facts.diagnostic = SpotterDiagnostic(
                        counter: stages.spotterCounter, nowMs: stages.elapsedMs(), listening: m.phase == .listening,
                        audioMode: AudioPipeline.audioMode,
                        rejectedWakes: s.rejectedWakes)
                }
            }
        } else if let cancelled = cancelledStart {
            facts.accountKey = cancelled.accountKey
            facts.language = cancelled.language
            facts.phase = .stopped
            facts.stopReason = cancelled.reason
        } else if startToken != nil {
            facts.phase = .starting
            facts.accountKey = pending?.accountKey
            facts.language = pending?.language
        }
        if let key = session?.options.accountKey ?? pageAccountKey, let summary = queue.summary(accountKey: key) {
            facts.queueCount = summary.count
            facts.queueOldestSpokenAt = summary.oldestSpokenAt
        }
        return WakeWire.status(facts)
    }

    private func publish() {
        onState?(status())
    }

    // MARK: - Start

    /// `wakeStart` (17.3.2): from a tap, the app active. Answers `starting` once the core has loaded, passed its
    /// checks and accepted the options; the model, the words and the audio follow (their failures stop the session).
    func start(_ body: [String: Any], done: @escaping (Result<[String: Any], WakeFailure>) -> Void) {
        guard UIApplication.shared.applicationState == .active else {
            return done(.failure(WakeFailure(code: "not_visible", reason: "start only from a tap in the app")))
        }
        guard !isBusy else { return done(.failure(WakeFailure(code: "busy", reason: "a session is running"))) }
        guard let options = body["options"] as? [String: Any], let language = StartOptions.language(of: options) else {
            return done(.failure(WakeFailure(code: "invalid", reason: "options")))
        }
        guard AudioPipeline.microphonePermission == "granted" else {
            return done(.failure(WakeFailure(code: "microphone_denied", reason: "microphone")))
        }
        guard WakeBundle.model(language) != nil else {
            return done(.failure(WakeFailure(code: "model_absent", reason: "no bundled model")))
        }
        guard let script = WakeBundle.coreScript else {
            return done(.failure(WakeFailure(code: "core_problem", reason: "no core")))
        }
        // The snapshot the page wrote before this start: its voice phrases (design 53 5.3) go to `wakeData`, so the
        // grammar holds their extra phrases. Read on the file queue, after the page's write.
        let snapshotKey = (options["accountKey"] as? String).flatMap { AccountKey.isValid($0) ? $0 : nil }
        let files = self.files
        let snapshot = snapshotKey.flatMap { key in fileQueue.sync { files.readSnapshot(accountKey: key) } }
        let token = UUID()
        startToken = token
        cancelledStart = nil
        // A stopped session's status gives way to this start's.
        session = nil
        if let key = options["accountKey"] as? String, AccountKey.isValid(key) {
            pending = (key, language)
            pageAccountKey = key
        } else {
            pending = nil
        }
        let host = WakeCoreHost()
        let fail: (String, String) -> Void = { [weak self] code, reason in
            guard let self else { return }
            guard self.startToken == token else { return done(.success(self.status())) }
            self.startToken = nil
            done(.failure(WakeFailure(code: code, reason: reason)))
        }
        host.load(script: script) { [weak self] loaded in
            guard let self else { return }
            guard self.startToken == token else { return done(.success(self.status())) }
            guard loaded else { return fail("core_problem", "core") }
            host.call("version", "{}") { version in
                guard case .success(let text) = version, CoreCalls.versionMatches(text) else {
                    return fail("core_problem", "version")
                }
                host.call("selfCheck", "{}") { check in
                    guard case .success(let text) = check, CoreCalls.selfCheckPassed(text) else {
                        return fail("core_problem", "self check")
                    }
                    host.call("wakeData", CoreCalls.wakeDataInput(language, snapshot: snapshot)) { answer in
                        guard case .success(let text) = answer,
                              let data = CoreCalls.wakeData(text, language: language)
                        else { return fail("core_problem", "wake data") }
                        guard self.startToken == token else { return done(.success(self.status())) }
                        guard let start = StartOptions.read(options, data: data) else { return fail("invalid", "options") }
                        guard let bundled = WakeBundle.model(language), bundled.name == data.modelName,
                              data.modelSha256 == nil || data.modelSha256 == bundled.sha256
                        else { return fail("model_problem", "the bundled model is not the pinned one") }
                        if SessionRules.batteryStops(
                            percent: DeviceMeters.batteryPercent(), charging: DeviceMeters.charging,
                            floor: data.stopBelowBatteryPercent) {
                            return fail("battery", "battery low")
                        }
                        self.startToken = nil
                        self.begin(start, data: data, host: host)
                        done(.success(self.status()))
                    }
                }
            }
        }
    }

    private func begin(_ options: StartOptions, data: CoreWakeData, host: WakeCoreHost) {
        let voice = Speaker.pickVoice(language: options.language, locale: options.locale)
        let s = Session(
            id: UUID().uuidString.lowercased(), options: options, data: data, host: host, voice: voice, now: now)
        pending = nil
        session = s
        pageAccountKey = options.accountKey
        saveLastState(s.lastState)
        _ = s.machine.start(now: now, limit: options.limit)
        WakeNotifications.prepare(night: options.night)
        // Requested now, while the app is in front (iOS refuses a request from the background); one per session, so an
        // ended one still on the lock screen ("listening stopped") goes first.
        LiveActivity.endAll()
        s.activity.start(view: activityView(s), texts: data.activity, now: now)
        startTimer()
        publish()
        guard let modelURL = WakeBundle.modelURL(options.language) else { return finish(s, .modelProblem) }
        let stages = VoskStages(data: data)
        s.stages = stages
        wire(stages, s)
        // Set before any engine starts (each engine's tap keeps this sink); the stages feed nothing until loaded.
        s.pipeline.onSamples = { [weak stages] samples in
            guard let stages else { return }
            stages.queue.async { stages.feed(samples) }
        }
        wire(s.interruptions, s)
        s.interruptions.start()
        stages.queue.async { [weak self] in
            var missing: [String] = []
            var failed = false
            var dropped = 0
            do {
                dropped = try stages.load(modelPath: modelURL.path)
            } catch VoskStages.LoadError.wordsMissing(let words) {
                missing = words
                failed = true
            } catch {
                failed = true
            }
            // Copied into constants: the main-thread closure never reads a captured var.
            let missingWords = missing
            let loadFailed = failed
            let extraDropped: Int? = data.extraPhrases.isEmpty ? nil : dropped
            DispatchQueue.main.async {
                guard let self, self.session === s, s.machine.isRunning else { return }
                s.extraDropped = extraDropped
                guard !loadFailed else {
                    s.missingWords = missingWords
                    return self.finish(s, .modelProblem)
                }
                // Paused while starting (D8, "any running"): the microphone opens at Resume (acquireMicrophone); the
                // stages' queue runs the load before anything sent to it later.
                guard s.machine.phase == .starting else { return }
                self.openAudio(s)
            }
        }
    }

    private func openAudio(_ s: Session) {
        do {
            try s.pipeline.activateSession()
            try s.pipeline.startEngine()
        } catch {
            s.pipeline.stop(deactivate: true)
            return finish(s, .audioError)
        }
        run(s.machine.ready(now: now), s)
    }

    private func finish(_ s: Session, _ reason: StopReason) {
        run(s.machine.stop(now: now, reason: reason), s)
    }

    // MARK: - Page calls

    /// `wakeStop`: the page's reasons only; also cancels a start whose core is still loading.
    func stop(_ reason: StopReason) {
        if WakeNotifications.clears(after: reason) { WakeNotifications.clear() }
        if startToken != nil {
            startToken = nil
            if let pending {
                cancelledStart = (reason, pending.accountKey, pending.language)
                session = nil
            }
            pending = nil
            publish()
            return
        }
        guard let s = session, s.machine.isRunning else { return }
        finish(s, reason)
    }

    /// Stops a running (or starting) session of `accountKey` (nil: any), with `reason`.
    func stop(accountKey: String?, reason: StopReason) {
        if WakeNotifications.clears(after: reason) { WakeNotifications.clear() }
        if startToken != nil, accountKey == nil || accountKey == pending?.accountKey {
            stop(reason)
            return
        }
        guard let s = session, s.machine.isRunning else { return }
        if let accountKey, s.options.accountKey != accountKey { return }
        finish(s, reason)
    }

    /// Stops a session that is not `accountKey`'s.
    func stopOthers(than accountKey: String) {
        WakeNotifications.clear()
        if startToken != nil, let pending, pending.accountKey != accountKey {
            stop(.accountSwitch)
            return
        }
        guard let s = session, s.machine.isRunning, s.options.accountKey != accountKey else { return }
        finish(s, .accountSwitch)
    }

    func pause() {
        guard let s = session else { return }
        run(s.machine.pause(now: now), s)
    }

    /// Resume tapped: the person's pause ends (the microphone is asked for); a pause by an interruption is tried again.
    func resume() {
        guard let s = session else { return }
        if s.machine.phase == .paused, s.machine.pauseReason == .interrupted { return tryResume(s) }
        run(s.machine.resume(now: now), s)
    }

    /// `wakeDeleteModel`: with a language, stops a session in it; without, stops any and deletes the last state. The
    /// bundled models stay (D9).
    func deleteModel(_ language: WakeLanguageCode?) {
        if language == nil { WakeNotifications.clear() }
        if let s = session, s.machine.isRunning, language == nil || s.options.language == language {
            finish(s, .optedOut)
        } else if startToken != nil, language == nil || language == pending?.language {
            stop(.optedOut)
        }
        if language == nil {
            let files = self.files
            fileQueue.async { files.deleteLastState() }
        }
    }

    /// `wakeLastStop`: how the last session ended while the app was not running (null for the running one). Read on
    /// the file queue, after every write sent before it; `done` on the main thread.
    func lastStop(done: @escaping (Any) -> Void) {
        let runningId = session.flatMap { $0.machine.isRunning ? $0.id : nil }
        let files = self.files
        fileQueue.async {
            let text = files.readLastState()
            DispatchQueue.main.async {
                guard let state = LastState.decode(text) else { return done(NSNull()) }
                if let runningId, runningId == state.sessionId { return done(NSNull()) }
                done(WakeWire.lastStop(state.lastStop(nowMs: DeviceMeters.nowMs, uptimeNow: DeviceMeters.uptime)))
            }
        }
    }

    func clearLastStop() {
        if let s = session, s.machine.isRunning { return }
        let files = self.files
        fileQueue.async { files.deleteLastState() }
    }

    /// Every write and delete of the wake folder goes through `fileQueue`, in order (fix round 1, item 9): an account
    /// folder deleted there can never race a last-state write and take its temporary file.
    private func saveLastState(_ state: LastState) {
        let text = state.encode()
        let files = self.files
        fileQueue.async { files.writeLastState(text) }
    }

    /// The running session's account key, if any.
    var runningAccountKey: String? {
        guard let s = session, s.machine.isRunning else { return nil }
        return s.options.accountKey
    }

    /// A queue changed: the count to the page.
    func queueChanged(_ accountKey: String, count: Int) {
        onQueue?(accountKey, count)
        publish()
    }

    // MARK: - Effects

    private func run(_ effects: [MachineEffect], _ s: Session) {
        guard session === s else { return }
        var changed = false
        for effect in effects {
            switch effect {
            case .stateChanged:
                changed = true
            case .spot(let echoGuard):
                let guardMs = echoGuard ? EchoGuard.guardMs(wirelessOutput: AudioPipeline.wirelessOutput) : 0
                onStages(s) { stages in stages.spot(echoGuardMs: guardMs) }
            case .mute:
                onStages(s) { stages in stages.mute() }
            case .beginCommand:
                let from = s.wakeEndGlobal
                onStages(s) { stages in stages.beginCommand(fromGlobal: from) }
            case .restartCommand(let from):
                onStages(s) { stages in stages.beginCommand(fromGlobal: from) }
            case .endCommand:
                onStages(s) { stages in stages.endCommand() }
            case .playTone(let tone):
                s.speaker.playTone(tone)
            case .notify(let text):
                WakeNotifications.post(text)
            case .say(let text, let before, let after):
                s.speaker.say(text: text, toneBefore: before, toneAfter: after) { [weak self] spoke in
                    guard let self, self.session === s else { return }
                    self.run(s.machine.speakingDone(now: self.now, spoke: spoke), s)
                }
            case .decide(let utterance):
                decide(utterance, s)
            case .confirm(let id, let pending):
                confirm(id, pending, s)
            case .append(let id, let entry):
                apply(id, s) { $0.append(accountKey: s.options.accountKey, utteranceId: id, raw: entry) }
            case .remove(let id, let target):
                apply(id, s) { $0.remove(accountKey: s.options.accountKey, id: target) }
            case .beginConfirm:
                let wireless = AudioPipeline.wirelessOutput
                let echo = EchoGuard.guardMs(wirelessOutput: wireless)
                let cue = AnswerCue.guardMs(wirelessOutput: wireless)
                let listen = s.data.listenMs
                let cueMax = Tones.durationMs(.answerCue) + AnswerCue.playbackMarginMs
                onStages(s) { stages in
                    stages.beginConfirm(echoGuardMs: echo, cueGuardMs: cue, listenMs: listen, cueMaxMs: cueMax)
                }
            case .releaseMicrophone:
                onStages(s) { stages in stages.mute() }
                s.speaker.cancel(notify: false)
                s.pipeline.stop(deactivate: true)
            case .acquireMicrophone:
                if changed { publish() }
                changed = false
                openAgain(s)
            case .stop(let reason):
                teardown(s, reason)
            }
        }
        if changed { publish() }
        saveCycles(s)
        showActivity(s)
    }

    // MARK: - The cycle log (the wake test build only, design 51 17.11)

    /// The session's diagnostic as it is now, saved with the cycle log so the report has it while no session runs.
    private func savedDiagnostic(_ s: Session) -> SavedDiagnostic {
        let m = s.machine
        let spotter = s.stages.map {
            SpotterDiagnostic(
                counter: $0.spotterCounter, nowMs: $0.elapsedMs(), listening: m.phase == .listening,
                audioMode: AudioPipeline.audioMode, rejectedWakes: s.rejectedWakes)
        }
        return SavedDiagnostic(
            savedAt: now, sessionId: s.id, language: s.options.language.rawValue, running: m.isRunning,
            stopReason: m.stopReason?.rawValue, listenOnly: s.options.listenOnly, night: s.options.night,
            counters: m.counters, spotter: spotter, audioMode: AudioPipeline.audioMode, lastWake: m.lastWake,
            voiceQuality: s.voiceQuality, liveActivity: s.activity.state)
    }

    /// The cycles that ended (and, with `force`, the diagnostic alone) into this account's `cycles.json`, on the file
    /// queue: in order with the folder's deletion at sign-out, opt-out and account switch, which is always sent after
    /// the stop that ends the last cycle.
    private func saveCycles(_ s: Session, force: Bool = false) {
        let ended = s.machine.takeEndedCycles()
        guard !ended.isEmpty || force else { return }
        let key = s.options.accountKey
        let diagnostic = savedDiagnostic(s)
        let time = now
        let files = self.files
        fileQueue.async {
            let next = CycleLog.appending(
                ended, diagnostic: diagnostic, to: files.readCycles(accountKey: key), accountKey: key, now: time)
            guard !next.isEmpty else { return }
            try? files.writeCycles(accountKey: key, data: Data(next.utf8))
        }
    }

    /// `wakeCycles`: this account's cycle log, pruned (an empty one when none). Read on the file queue.
    func cycles(accountKey: String, done: @escaping (String) -> Void) {
        let files = self.files
        let time = now
        fileQueue.async {
            let text = CycleLog.read(files.readCycles(accountKey: accountKey), accountKey: accountKey, now: time)
            DispatchQueue.main.async { done(text) }
        }
    }

    /// Work on the session's stages, on their queue.
    private func onStages(_ s: Session, _ work: @escaping (VoskStages) -> Void) {
        guard let stages = s.stages else { return }
        stages.queue.async { work(stages) }
    }

    private func teardown(_ s: Session, _ reason: StopReason) {
        // The cycle the stop ended and the session's last diagnostic, while the stages still exist.
        saveCycles(s, force: true)
        s.interruptions.stop()
        s.speaker.cancel(notify: false)
        s.pipeline.onSamples = nil
        s.pipeline.stop(deactivate: true)
        // The recognisers and the model are freed on their own queue, after any work still queued there.
        let stages = s.stages
        s.stages = nil
        stages?.queue.async { _ = stages }
        if WakeNotifications.clears(after: reason) { WakeNotifications.clear() }
        // The activity ends with the session: at once when the person (or the page for the person) stopped it, else
        // showing "listening stopped" until the system or the person removes it.
        s.activity.end(view: activityView(s), atOnce: WakeActivity.endsAtOnce(reason))
        s.lastState = s.lastState.stopped(at: now, reason: reason.rawValue)
        saveLastState(s.lastState)
        stopTimerIfIdle()
    }

    // MARK: - The core

    private func decide(_ utterance: Utterance, _ s: Session) {
        let key = s.options.accountKey
        fileQueue.async { [weak self] in
            guard let self else { return }
            let snapshot = self.files.readSnapshot(accountKey: key)
            let forCore = self.queue.forCore(accountKey: key)
            DispatchQueue.main.async {
                guard self.session === s, s.machine.pendingId == utterance.id else { return }
                guard case .ok(let queueText, let inFlight) = forCore else {
                    return self.run(s.machine.decided(now: self.now, id: utterance.id, decision: nil), s)
                }
                let input = CoreCalls.decideInput(
                    language: s.options.language, nowMs: self.now, accountKey: key, utteranceId: utterance.id,
                    spokenAt: utterance.spokenAt, alternatives: utterance.alternatives, snapshot: snapshot,
                    queue: queueText, inFlight: inFlight)
                s.host.call("decide", input) { result in
                    guard self.session === s else { return }
                    guard case .success(let output) = result else { return self.finish(s, .coreProblem) }
                    let decision = CoreCalls.decision(output, utteranceId: utterance.id, accountKey: key)
                    self.run(s.machine.decided(now: self.now, id: utterance.id, decision: decision), s)
                }
            }
        }
    }

    private func confirm(_ id: String, _ pending: String, _ s: Session) {
        let key = s.options.accountKey
        fileQueue.async { [weak self] in
            guard let self else { return }
            let snapshot = self.files.readSnapshot(accountKey: key)
            let forCore = self.queue.forCore(accountKey: key)
            DispatchQueue.main.async {
                guard self.session === s, s.machine.pendingId == id else { return }
                guard case .ok(let queueText, let inFlight) = forCore,
                      let input = CoreCalls.confirmInput(
                        language: s.options.language, nowMs: self.now, accountKey: key, pending: pending,
                        snapshot: snapshot, queue: queueText, inFlight: inFlight)
                else { return self.run(s.machine.decided(now: self.now, id: id, decision: nil), s) }
                s.host.call("confirm", input) { result in
                    guard self.session === s else { return }
                    guard case .success(let output) = result else { return self.finish(s, .coreProblem) }
                    let decision = CoreCalls.decision(output, utteranceId: id, accountKey: key, fromConfirm: true)
                    self.run(s.machine.decided(now: self.now, id: id, decision: decision), s)
                }
            }
        }
    }

    /// Reads the yes/no stage's answer with the core (`parseConfirmation`), after native's overlap rule.
    private func confirmation(_ report: VoskStages.ConfirmReport, _ s: Session) {
        s.machine.answerHeard(
            now: now, text: report.rawText, afterOpenMs: report.afterOpenMs, early: report.early,
            windowOpened: report.opened)
        guard report.counted else { return run(s.machine.confirmHeard(now: now, answer: .nothing), s) }
        let input = CoreCalls.confirmationInput(
            language: s.options.language, rawText: report.rawText, lowestConfidence: report.lowestConfidence)
        s.host.call("confirmation", input) { [weak self] result in
            guard let self, self.session === s else { return }
            guard case .success(let output) = result else { return self.finish(s, .coreProblem) }
            self.run(s.machine.confirmHeard(now: self.now, answer: CoreCalls.confirmation(output) ?? .nothing), s)
        }
    }

    /// One queue change under the queue's lock, then its answer to the machine and the queue event.
    private func apply(_ id: String, _ s: Session, _ change: @escaping (QueueStore) -> QueueStore.Applied) {
        let key = s.options.accountKey
        fileQueue.async { [weak self] in
            guard let self else { return }
            let applied = change(self.queue)
            let count = self.queue.summary(accountKey: key)?.count
            DispatchQueue.main.async {
                let result: ApplyResult
                switch applied {
                case .appended, .removed: result = .done
                case .inFlight, .absent: result = .drained
                case .full, .refused, .duplicate, .failed: result = .failed
                }
                // The change is announced to the page whatever the session is doing now: the event, and the status with the
                // new count (an entry appended just as an interruption paused listening changes no phase, so nothing
                // else would publish it: the machine ignores `applied` once it is paused).
                if let count, result == .done { self.queueChanged(key, count: count) }
                guard self.session === s else { return }
                self.run(s.machine.applied(now: self.now, id: id, result: result), s)
            }
        }
    }

    // MARK: - The stages and the system

    /// The stages' reports to the machine. The closures hold the session and the stages weakly (the session owns the
    /// stages: no cycle survives a teardown).
    private func wire(_ stages: VoskStages, _ s: Session) {
        stages.onWake = { [weak self, weak s, weak stages] report in
            guard let self, let s, self.session === s else { return }
            s.wakeEndGlobal = report.endGlobal
            let moment = WakeMoment(
                phrase: report.hit.phrase, confidence: report.hit.confidence, partial: report.partial,
                at: self.now - Int64(report.agoMs), screenLocked: DeviceMeters.screenLocked)
            let effects = s.machine.wake(now: self.now, moment: moment)
            if effects.isEmpty, s.machine.phase == .listening, let stages {
                stages.queue.async { stages.spot(echoGuardMs: 0) }
            }
            self.run(effects, s)
        }
        stages.onSpeech = { [weak self, weak s] in
            guard let self, let s, self.session === s else { return }
            self.run(s.machine.speechStarted(now: self.now), s)
        }
        stages.onUnkOnly = { [weak self, weak s] in
            guard let self, let s, self.session === s else { return }
            s.machine.unkHeard(now: self.now)
        }
        stages.onCommand = { [weak self, weak s] report in
            guard let self, let s, self.session === s else { return }
            let rate = VoskStages.sampleRate
            let decision = ReWake.decide(
                report.result, phrases: s.data.wakePhrases, rewakesSoFar: s.machine.rewakes,
                stageStartGlobal: report.stageStartGlobal, resultEndGlobal: report.resultEndGlobal, sampleRate: rate,
                toGlobal: { seconds in report.stageStartGlobal + (Int64(seconds * Double(rate)) - report.clockAtStart) })
            var restartSpokenAt: Int64?
            if case .rewake(let candidate) = decision {
                restartSpokenAt = self.now - (report.resultEndGlobal - candidate.restartGlobal) * 1000 / Int64(rate)
            }
            self.run(
                s.machine.commandHeard(
                    now: self.now, texts: report.result.texts, decision: decision, restartSpokenAt: restartSpokenAt),
                s)
        }
        stages.onCommandEnded = { [weak self, weak s] in
            guard let self, let s, self.session === s else { return }
            self.run(s.machine.commandEnded(now: self.now), s)
        }
        stages.onPlayCue = { [weak self, weak s, weak stages] in
            guard let self, let s, self.session === s, let stages else { return }
            s.speaker.playCue { [weak self] played in
                if let self, self.session === s { s.machine.cuePlayed(now: self.now, played: played) }
                stages.queue.async { stages.cuePlayed(played) }
            }
        }
        stages.onConfirm = { [weak self, weak s] report in
            guard let self, let s, self.session === s else { return }
            self.confirmation(report, s)
        }
        stages.onRejectedWake = { [weak s] count in s?.rejectedWakes = count }
    }

    private func wire(_ interruptions: Interruptions, _ s: Session) {
        interruptions.onBegan = { [weak self, weak s] in
            guard let self, let s else { return }
            self.interrupted(s)
        }
        interruptions.onMediaLost = { [weak self, weak s] in
            guard let self, let s else { return }
            self.interrupted(s)
        }
        interruptions.onEnded = { [weak self, weak s] shouldResume in
            guard let self, let s, shouldResume else { return }
            self.tryResume(s)
        }
        interruptions.onRouteChange = { [weak self, weak s] in
            guard let self, let s else { return }
            self.tryResume(s)
        }
        interruptions.onAppActive = { [weak self, weak s] in
            guard let self, let s, self.session === s else { return }
            self.setWakeTone(s)
            self.run(s.machine.tick(now: self.now, appActive: true), s)
            self.tryResume(s)
        }
        interruptions.onMediaReset = { [weak self, weak s] in
            guard let self, let s, self.session === s, s.machine.isRunning else { return }
            // Everything in progress is dropped; the audio session and the engine are rebuilt.
            self.interrupted(s)
            s.pipeline.stop(deactivate: false)
            self.tryResume(s, failureStops: true)
        }
        interruptions.onEngineConfigurationChange = { [weak self, weak s] in
            guard let self, let s, self.session === s, s.machine.isRunning, s.machine.phase != .paused,
                  !s.pipeline.isRunning
            else { return }
            self.interrupted(s)
            self.tryResume(s)
        }
    }

    /// A call, Siri, an alarm or another app's audio: nothing in progress is kept (nothing appended).
    private func interrupted(_ s: Session) {
        guard session === s, s.machine.isRunning else { return }
        s.speaker.cancel(notify: false)
        s.pipeline.stopEngine()
        onStages(s) { stages in stages.audioGap() }
        run(s.machine.interrupted(now: now), s)
    }

    /// After an interruption (its end with "should resume", a route change, the app active, Resume): the audio session
    /// and the engine again. `!int` in the background after a call is common (D8): listening then stays paused until
    /// the app is opened, and the tries are counted in the status. Only a media services reset that cannot be rebuilt
    /// stops the session (`audio_error`).
    private func tryResume(_ s: Session, failureStops: Bool = false) {
        guard session === s, s.machine.phase == .paused, s.machine.pauseReason == .interrupted else { return }
        openAgain(s, failureStops: failureStops)
    }

    /// The audio session and the engine again (a Resume, an interruption over): listening, or still paused with one
    /// more try counted (another app holds the audio). Never a stop, unless `failureStops`.
    private func openAgain(_ s: Session, failureStops: Bool = false) {
        do {
            try s.pipeline.activateSession()
            try s.pipeline.startEngine()
        } catch {
            s.pipeline.stop(deactivate: true)
            if failureStops { return finish(s, .audioError) }
            return run(s.machine.resumeFailed(), s)
        }
        // Audio from before the pause is never joined to what comes now.
        onStages(s) { stages in stages.audioGap() }
        run(s.machine.audioResumed(now: now), s)
    }

    // MARK: - The Live Activity (design 51 T11)

    /// What the activity shows now; nil without the core's texts (an older core: no activity).
    private func activityView(_ s: Session) -> ActivityView? {
        guard let texts = s.data.activity else { return nil }
        let m = s.machine
        return WakeActivity.view(
            phase: m.phase, pauseReason: m.pauseReason, outcome: m.activity, outcomeAt: m.activityAt, now: now,
            texts: texts)
    }

    private func showActivity(_ s: Session) {
        guard session === s, s.machine.isRunning, let view = activityView(s) else { return }
        s.activity.update(view: view, now: now)
    }

    /// The wake tone plays with "Beep when listening", or whenever no activity shows (`WakeTone`).
    private func setWakeTone(_ s: Session) {
        s.machine.wakeTone = WakeTone.plays(
            beepOnWake: s.options.beepOnWake, activityShowing: s.activity.showing(now: now))
    }

    /// The page wrote these queue entries to the log (`wakeAckQueue` with `written`): a "queued" result becomes
    /// "logged" on the activity.
    func entriesWritten(_ accountKey: String, ids: [String]) {
        guard !ids.isEmpty, let s = session, s.machine.isRunning, s.options.accountKey == accountKey else { return }
        if s.machine.written(ids: ids) { showActivity(s) }
    }

    // MARK: - Time

    private func startTimer() {
        guard timer == nil else { return }
        let timer = Timer(timeInterval: Double(Self.tickMs) / 1000, repeats: true) { [weak self] _ in self?.tick() }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    private func stopTimerIfIdle() {
        guard session?.machine.isRunning != true else { return }
        timer?.invalidate()
        timer = nil
    }

    private func tick() {
        guard let s = session, s.machine.isRunning else { return stopTimerIfIdle() }
        let time = now
        let active = UIApplication.shared.applicationState == .active
        setWakeTone(s)
        run(s.machine.tick(now: time, appActive: active), s)
        guard session === s, s.machine.isRunning else { return }
        // A result's 30 s, the stale date's heartbeat, an activity the person dismissed.
        showActivity(s)
        if time - s.lastBeatAt >= Self.heartbeatMs {
            s.lastBeatAt = time
            s.lastState = s.lastState.beat(at: time, uptime: DeviceMeters.uptime)
            saveLastState(s.lastState)
            saveCycles(s, force: true)
        }
        if time - s.lastBatteryAt >= Self.batteryCheckMs {
            s.lastBatteryAt = time
            if SessionRules.batteryStops(
                percent: DeviceMeters.batteryPercent(), charging: DeviceMeters.charging,
                floor: s.data.stopBelowBatteryPercent) {
                finish(s, .battery)
            }
        }
    }
}
