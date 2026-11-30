import AVFoundation
import Combine
import LottiesWakeSpikeCore
import UIKit

/// The prototype's listening session (docs/design/51-wake-word.md section 15). It answers three questions on a real
/// iPhone: does Vosk hear the wake word and short commands; does listening go on with the screen locked
/// (`UIBackgroundModes` audio, `.playAndRecord` + `.mixWithOthers`, started by a tap in the foreground); what happens
/// after a call, Siri, an alarm or another app taking the audio. It WRITES NOTHING: no baby data, no event, no outbox,
/// no server call; it does not touch the web app. Audio is never kept; recognised text stays in memory (the screen's
/// list, and the guided test's steps only when the tester turns "include recognised text" on) and is forgotten when
/// the screen closes; the on-device log (`WakeLog`) holds times and codes only. Main thread, except the audio tap and
/// the engine queue.
final class WakeSpikeController: ObservableObject {
    static let shared = WakeSpikeController()

    enum State: String {
        case idle, loading, listening, command, paused, modelProblem, micDenied, failed
    }

    struct WakeRow: Identifiable {
        let id = UUID()
        let at: Date
        let lang: String
        let phrase: String
        let confidence: Double
        let partial: Bool
    }

    /// What stage 2 heard after a wake: on the screen only, never written or copied.
    struct CommandRow: Identifiable {
        let id = UUID()
        let at: Date
        let text: String
        let reason: String
        let durationMs: Int
    }

    @Published private(set) var state: State = .idle
    @Published var languageCode = "pt-BR"
    @Published var beepOnWake = true
    @Published var noInterruptionsFromAlerts = false
    @Published private(set) var sessionStartedAt: Date?
    @Published private(set) var listeningSince: Date?
    @Published private(set) var listenedSeconds: TimeInterval = 0
    @Published private(set) var batteryAtStart: Int?
    @Published private(set) var wakes: [WakeRow] = []
    @Published private(set) var commands: [CommandRow] = []
    @Published private(set) var events: [WakeLog.Entry] = []
    @Published private(set) var missingWords: [String] = []
    /// Stage 2 of the running (or last) session: grammar, free-form, or free-form (grammar words missing).
    @Published private(set) var commandMode = "?"
    @Published private(set) var commandWordsMissing: [String] = []
    /// The guided test on the screen, and the ones ended during this visit of the screen (memory only).
    @Published private(set) var guided: GuidedSession? {
        didSet { pushGuidedOptions() }
    }
    @Published private(set) var guidedRuns: [GuidedSession] = []
    /// Off by default; only the guided test's steps ever keep text, in memory, and only while this is on.
    @Published private(set) var includeRecognisedText = false {
        didSet { pushGuidedOptions() }
    }
    /// Stage 2's endpointer for the next guided test (each test keeps the mode it started with; free listening always
    /// uses `current`). It cannot change while a guided test is on the screen.
    @Published private(set) var guidedEndpointMode: CommandEndpointMode = .current

    let log = WakeLog()

    private static let heartbeatSeconds: TimeInterval = 300
    private static let shownRows = 50

    private var engine: AVAudioEngine?
    private var wakeEngine: WakeEngine?
    private var language: WakeLanguage?
    private var tonePlayer: AVAudioPlayerNode?
    private var toneBuffer: AVAudioPCMBuffer?
    private var heartbeat: Timer?
    private var observers: [NSObjectProtocol] = []
    private var samplesAtLastHeartbeat: Int64 = 0
    private var sessionActive = false
    /// Identifies the load in progress: a Stop, or a newer Start, makes an older load's answer void.
    private var loadToken = UUID()
    /// Start the guided test's step as soon as listening begins (the test was started while stopped).
    private var guidedWanted = false
    private var guidedTimer: Timer?
    /// The options last handed to the engine (nil: none yet for this engine).
    private var pushedOptions: (mode: CommandEndpointMode, captureText: Bool)?

    private init() {
        UIDevice.current.isBatteryMonitoringEnabled = true
        events = Array(log.entries.suffix(Self.shownRows))
        observe()
    }

    // MARK: - Session

    /// Called when the scene connects: records the launch and whether the previous session ended without a Stop
    /// (the app was killed or the phone restarted), with the time of the last entry it wrote.
    func appLaunched() {
        let closing: Set<String> = ["session_stop", "previous_session_unexpected_end"]
        let lastStart = log.entries.lastIndex { $0.code == "session_start" }
        let lastClose = log.entries.lastIndex { closing.contains($0.code) }
        if let lastStart, lastClose.map({ $0 < lastStart }) ?? true, let last = log.entries.last {
            record("previous_session_unexpected_end", detail: "last entry \(Self.isoTime(last.at)) \(last.code)")
        }
        record("app_launch")
        WakeShareFile.delete()
    }

    func start() {
        guard [.idle, .failed, .modelProblem, .micDenied].contains(state) else { return }
        guard let language = WakeBundle.language(languageCode) else {
            state = .failed
            guidedWanted = false
            record("bundle_missing", lang: languageCode)
            return
        }
        // A new session never shows the rows of an earlier one, also when it fails to start (model problem).
        missingWords = []
        commandWordsMissing = []
        commandMode = "?"
        wakes = []
        commands = []
        let token = UUID()
        loadToken = token
        state = .loading
        requestMicrophone { [weak self] granted in
            guard let self, self.loadToken == token else { return }
            guard granted else {
                self.state = .micDenied
                self.guidedWanted = false
                self.record("mic_denied", lang: language.code)
                return
            }
            self.load(language, token: token)
        }
    }

    func stop() {
        loadToken = UUID()
        guidedWanted = false
        pauseGuided()
        guard sessionActive || state == .loading else {
            state = .idle
            return
        }
        stopAudio(deactivate: true)
        accumulateListening()
        heartbeat?.invalidate()
        heartbeat = nil
        let engineToFree = wakeEngine
        wakeEngine = nil
        engineToFree?.queue.async { _ = engineToFree }
        sessionActive = false
        state = .idle
        record("session_stop", lang: language?.code, detail: "listened \(Int(listenedSeconds)) s")
    }

    func clearLog() {
        log.clear()
        events = []
    }

    var totalListenedSeconds: TimeInterval {
        listenedSeconds + (listeningSince.map { Date().timeIntervalSince($0) } ?? 0)
    }

    /// Loads off the main thread; the answer counts only if this is still the latest Start (`token`), so a load that a
    /// Stop or a newer Start (perhaps in the other language) replaced can neither start listening nor show its error.
    private func load(_ language: WakeLanguage, token: UUID) {
        let engine = WakeEngine(language: language)
        engine.onWake = { [weak self] wake in DispatchQueue.main.async { self?.heard(wake) } }
        engine.onCommand = { [weak self] command in DispatchQueue.main.async { self?.heard(command) } }
        engine.queue.async { [weak self] in
            do {
                try engine.load()
                DispatchQueue.main.async {
                    guard let self = self, self.loadToken == token else { return }
                    self.begin(language, engine)
                }
            } catch WakeEngine.LoadError.wordsMissing(let words) {
                DispatchQueue.main.async {
                    guard let self = self, self.loadToken == token else { return }
                    self.missingWords = words
                    self.state = .modelProblem
                    self.guidedWanted = false
                    self.record("model_words_missing", lang: language.code, detail: words.joined(separator: " "))
                }
            } catch {
                DispatchQueue.main.async {
                    guard let self = self, self.loadToken == token else { return }
                    self.state = .failed
                    self.guidedWanted = false
                    self.record("model_load_failed", lang: language.code, detail: "\(error)")
                }
            }
        }
    }

    private func begin(_ language: WakeLanguage, _ engine: WakeEngine) {
        guard state == .loading else { return }
        self.language = language
        wakeEngine = engine
        // Before the audio starts: the engine queue gets the options ahead of the first samples.
        pushedOptions = nil
        pushGuidedOptions()
        commandMode = engine.commandMode
        commandWordsMissing = engine.commandWordsMissing
        listenedSeconds = 0
        sessionStartedAt = Date()
        batteryAtStart = Self.batteryPercent
        do {
            try startAudio()
        } catch {
            stopAudio(deactivate: true)
            wakeEngine = nil
            state = .failed
            guidedWanted = false
            record("audio_start_failed", lang: language.code, ok: false, detail: Self.code(error))
            return
        }
        sessionActive = true
        listeningSince = Date()
        state = .listening
        record(
            "session_start", lang: language.code,
            detail: "beep \(beepOnWake ? 1 : 0) no_alert_interruptions \(noInterruptionsFromAlerts ? 1 : 0) command \(engine.commandMode)")
        if !engine.commandWordsMissing.isEmpty {
            missingWords = engine.commandWordsMissing
            record("command_words_missing", lang: language.code, detail: engine.commandWordsMissing.joined(separator: " "))
        }
        startHeartbeat()
        if guidedWanted {
            guidedWanted = false
            beginGuidedStep()
        }
    }

    // MARK: - Audio

    private func startAudio() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.mixWithOthers, .defaultToSpeaker])
        if #available(iOS 14.5, *) {
            try session.setPrefersNoInterruptionsFromSystemAlerts(noInterruptionsFromAlerts)
        }
        try session.setActive(true)
        try startEngine()
    }

    private func startEngine() throws {
        guard let wakeEngine else { throw SpikeError.noEngine }
        let engine = AVAudioEngine()
        let input = engine.inputNode
        let hardware = input.outputFormat(forBus: 0)
        guard hardware.sampleRate > 0, hardware.channelCount > 0 else { throw SpikeError.noInput }
        guard let target = AVAudioFormat(
                commonFormat: .pcmFormatInt16, sampleRate: Double(WakeEngine.sampleRate), channels: 1,
                interleaved: true),
              let converter = AVAudioConverter(from: hardware, to: target)
        else { throw SpikeError.noConverter }
        let ratio = target.sampleRate / hardware.sampleRate
        input.installTap(onBus: 0, bufferSize: 4096, format: hardware) { [weak wakeEngine] buffer, _ in
            guard let wakeEngine else { return }
            let capacity = AVAudioFrameCount(Double(buffer.frameLength) * ratio) + 64
            guard let converted = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            let status = converter.convert(to: converted, error: &error) { _, inputStatus in
                if supplied {
                    inputStatus.pointee = .noDataNow
                    return nil
                }
                supplied = true
                inputStatus.pointee = .haveData
                return buffer
            }
            guard status != .error, converted.frameLength > 0, let channel = converted.int16ChannelData else { return }
            let samples = Array(UnsafeBufferPointer(start: channel[0], count: Int(converted.frameLength)))
            wakeEngine.queue.async { wakeEngine.feed(samples) }
        }
        if beepOnWake { attachTone(to: engine) }
        engine.prepare()
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw error
        }
        tonePlayer?.play()
        self.engine = engine
    }

    private func stopAudio(deactivate: Bool) {
        if let engine {
            engine.inputNode.removeTap(onBus: 0)
            engine.stop()
        }
        engine = nil
        tonePlayer = nil
        if deactivate {
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }

    /// A short soft tone on each wake, played through our own engine, so the owner can hear a wake with the screen
    /// locked (and the test shows whether our own playback goes on while locked).
    private func attachTone(to engine: AVAudioEngine) {
        let player = AVAudioPlayerNode()
        let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate > 0
            ? engine.outputNode.outputFormat(forBus: 0).sampleRate : 44_100
        guard let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(rate * 0.15)),
              let channel = buffer.floatChannelData?[0]
        else { return }
        buffer.frameLength = buffer.frameCapacity
        let frames = Int(buffer.frameLength)
        for frame in 0..<frames {
            let fade = min(1, min(Double(frame), Double(frames - frame)) / (rate * 0.01))
            channel[frame] = Float(sin(2 * Double.pi * 880 * Double(frame) / rate) * 0.25 * fade)
        }
        engine.attach(player)
        engine.connect(player, to: engine.mainMixerNode, format: format)
        tonePlayer = player
        toneBuffer = buffer
    }

    private func playTone() {
        guard let tonePlayer, let toneBuffer, engine?.isRunning == true else { return }
        tonePlayer.scheduleBuffer(toneBuffer, at: nil, options: [], completionHandler: nil)
        if !tonePlayer.isPlaying { tonePlayer.play() }
    }

    /// After an interruption or when the app comes back: reactivate the session and restart the engine, and log
    /// whether it worked (the developer report of design 51 section 3.2: `!int` in the background after a call).
    private func tryResume(_ trigger: String) {
        guard sessionActive, state == .paused || engine?.isRunning != true else { return }
        do {
            try AVAudioSession.sharedInstance().setActive(true)
            if engine?.isRunning != true {
                stopAudio(deactivate: false)
                try startEngine()
            }
            wakeEngine?.queue.async { [weak wakeEngine] in wakeEngine?.audioGap() }
            if listeningSince == nil { listeningSince = Date() }
            state = .listening
            record("resume", lang: language?.code, ok: true, detail: trigger)
        } catch {
            accumulateListening()
            state = .paused
            record("resume", lang: language?.code, ok: false, detail: "\(trigger) \(Self.code(error))")
        }
    }

    private func pauseByInterruption(_ code: String, detail: String) {
        guard sessionActive else { return }
        accumulateListening()
        state = .paused
        record(code, lang: language?.code, detail: detail)
    }

    private func accumulateListening() {
        if let since = listeningSince { listenedSeconds += Date().timeIntervalSince(since) }
        listeningSince = nil
    }

    // MARK: - Results

    private func heard(_ wake: WakeEngine.Wake) {
        guard sessionActive else { return }
        let row = WakeRow(
            at: wake.at, lang: language?.code ?? "?", phrase: wake.phrase, confidence: wake.confidence,
            partial: wake.partial)
        wakes.insert(row, at: 0)
        if wakes.count > Self.shownRows { wakes.removeLast() }
        record(
            "wake", lang: row.lang, phrase: wake.phrase, conf: (wake.confidence * 100).rounded() / 100,
            detail: wake.partial ? "partial" : "final")
        state = .command
        if beepOnWake { playTone() }
        guided?.wake(
            at: wake.at, phrase: wake.phrase, confidence: wake.confidence, partial: wake.partial,
            screenLocked: Self.screenLocked, appState: Self.appState)
    }

    private func heard(_ command: WakeEngine.Command) {
        guard sessionActive else { return }
        // The text stays in this in-memory list only; the log gets the reason and the time it took.
        commands.insert(
            CommandRow(at: command.at, text: command.text, reason: command.reason, durationMs: command.durationMs),
            at: 0)
        if commands.count > Self.shownRows { commands.removeLast() }
        record("command_end", lang: language?.code, ok: !command.text.isEmpty,
               detail: "\(command.reason) \(command.durationMs) ms")
        if state == .command { state = .listening }
        // The guided test keeps the text (and the diagnostics' raw text, words and partials) only when the tester turned
        // it on (GuidedSession.commandEnded); outside a guided test the diagnostics are dropped here.
        guided?.commandEnded(
            reason: command.reason, durationMs: command.durationMs, text: command.text,
            diagnostics: command.diagnostics)
    }

    // MARK: - Guided test (docs/design/51-wake-word.md section 15.3)

    /// Every guided test of this visit of the screen, the one on the screen last.
    var allGuidedRuns: [GuidedSession] { guidedRuns + (guided.map { [$0] } ?? []) }

    /// Starts a new guided test (an earlier one is ended and kept for the report): in the language being listened to,
    /// or in the picked language, starting to listen first.
    func startGuided() {
        endGuided()
        let code = sessionActive ? (language?.code ?? languageCode) : languageCode
        let prompts = GuidedScript.prompts(code)
        guided = GuidedSession(
            language: code, prompts: prompts, startedAt: Date(), includeText: includeRecognisedText,
            endpointMode: guidedEndpointMode)
        record(
            "guided_start", lang: code,
            detail: "steps \(prompts.count) text \(includeRecognisedText ? 1 : 0) endpoint \(guidedEndpointMode.rawValue)")
        if sessionActive {
            beginGuidedStep()
        } else {
            guidedWanted = true
            start()
        }
    }

    /// Continue, after a stop: the next prompt, in the test's own language (listening first when needed). If listening
    /// already runs in the other language, a new test starts in that language instead (the old one is kept).
    func continueGuided() {
        guard let guided, !guided.finished, guided.current == nil else { return }
        if sessionActive {
            if language?.code == guided.language {
                beginGuidedStep()
            } else {
                startGuided()
            }
        } else {
            languageCode = guided.language
            guidedWanted = true
            start()
        }
    }

    func guidedNext() {
        changeGuidedStep { run, context in run.next(context, at: Date()) }
    }

    func guidedRepeat() {
        changeGuidedStep { run, context in run.repeatStep(context, at: Date()) }
    }

    func guidedSkip() {
        changeGuidedStep { run, context in run.skip(context, at: Date()) }
    }

    /// Ends the guided test on the screen; it stays in the report until the screen closes.
    func endGuided() {
        guidedTimer?.invalidate()
        guidedTimer = nil
        guidedWanted = false
        guard var run = guided else { return }
        let finishedBefore = run.steps.count
        run.end(at: Date())
        logSteps(of: run, from: finishedBefore)
        let summary = run.summary
        record(
            "guided_end", lang: run.language,
            detail: "hit \(summary.hits)/\(summary.wakeSteps) false_wakes \(summary.falseWakes) skipped \(summary.skipped)")
        guidedRuns.append(run)
        guided = nil
    }

    func setIncludeRecognisedText(_ on: Bool) {
        includeRecognisedText = on
        guided?.setIncludeText(on)
        // Turning it off forgets the text of the ended tests too; turning it on never adds text to them.
        if !on {
            for index in guidedRuns.indices { guidedRuns[index].setIncludeText(false) }
        }
    }

    /// Only between guided tests: a running (or paused) test keeps the mode it started with.
    func setGuidedEndpointMode(_ mode: CommandEndpointMode) {
        guard guided == nil else { return }
        guidedEndpointMode = mode
    }

    /// Hands the engine the guided test's options: the test's endpointer mode (`current` with no test on the screen,
    /// so free listening is unchanged) and whether stage 2 may keep raw text, words and partials (a test on the screen
    /// with "include recognised text" on; GuidedSession keeps them only for wakes during a step). Turning either off
    /// reaches the engine at once; the mode is applied at the next stage 2.
    private func pushGuidedOptions() {
        guard let wakeEngine else { return }
        let options = (mode: guided?.endpointMode ?? .current, captureText: includeRecognisedText && guided != nil)
        if let pushed = pushedOptions, pushed.mode == options.mode, pushed.captureText == options.captureText { return }
        pushedOptions = options
        wakeEngine.queue.async { [weak wakeEngine] in
            wakeEngine?.setGuidedOptions(endpointMode: options.mode, captureText: options.captureText)
        }
    }

    func setGuidedNote(_ note: String) {
        guided?.setNote(note)
    }

    /// The note for the whole test: the one on the screen, else the last one ended.
    func setGuidedEndNote(_ note: String) {
        if guided != nil {
            guided?.setEndNote(note)
        } else if !guidedRuns.isEmpty {
            guidedRuns[guidedRuns.count - 1].setEndNote(note)
        }
    }

    var guidedEndNote: String {
        guided?.endNote ?? guidedRuns.last?.endNote ?? ""
    }

    /// Closing the screen: everything heard is forgotten (the lists, the guided tests with their text and stage 2
    /// details), the switch goes back to off, the endpointer mode back to current, and any report file left for the
    /// share sheet is deleted.
    func forgetScreen() {
        guidedTimer?.invalidate()
        guidedTimer = nil
        guidedWanted = false
        guided = nil
        guidedRuns = []
        includeRecognisedText = false
        guidedEndpointMode = .current
        wakes = []
        commands = []
        WakeShareFile.delete()
    }

    private var guidedContext: GuidedContext {
        GuidedContext(commandMode: commandMode, listeningState: state.rawValue, screenLocked: Self.screenLocked)
    }

    private func beginGuidedStep() {
        guard sessionActive, guided != nil else { return }
        let context = guidedContext
        if guided?.begin(context, at: Date()) == true { scheduleGuidedTimer() }
    }

    private func changeGuidedStep(_ change: (inout GuidedSession, GuidedContext) -> Void) {
        guard var run = guided, run.current != nil else { return }
        let finishedBefore = run.steps.count
        change(&run, guidedContext)
        guided = run
        logSteps(of: run, from: finishedBefore)
        if run.finished {
            endGuided()
        } else {
            scheduleGuidedTimer()
        }
    }

    /// Listening stopped: the running step ends as it is; Start continues with the next prompt.
    private func pauseGuided() {
        guidedTimer?.invalidate()
        guidedTimer = nil
        guard var run = guided, run.current != nil else { return }
        let finishedBefore = run.steps.count
        run.pause(at: Date())
        guided = run
        logSteps(of: run, from: finishedBefore)
    }

    /// A timed step (silence or TV) moves on by itself when its time is up.
    private func scheduleGuidedTimer() {
        guidedTimer?.invalidate()
        guidedTimer = nil
        guard let step = guided?.current, let seconds = guided?.currentPrompt?.seconds else { return }
        let seq = step.seq
        let timer = Timer(timeInterval: TimeInterval(seconds), repeats: false) { [weak self] _ in
            guard let self, self.guided?.current?.seq == seq else { return }
            self.guidedNext()
        }
        RunLoop.main.add(timer, forMode: .common)
        guidedTimer = timer
    }

    /// The log gets each finished step as codes (prompt id, attempt, outcome), never what was said.
    private func logSteps(of run: GuidedSession, from start: Int) {
        guard run.steps.count > start else { return }
        for step in run.steps[start...] {
            record("guided_step", lang: run.language, detail: "\(step.promptId) #\(step.attempt) \(step.outcome.rawValue)")
        }
    }

    // MARK: - Observers

    private func observe() {
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        let handled: Set<Notification.Name> = [
            AVAudioSession.interruptionNotification, AVAudioSession.routeChangeNotification,
            AVAudioSession.mediaServicesWereResetNotification, AVAudioSession.mediaServicesWereLostNotification,
        ]
        add(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) {
            [weak self] note in self?.interruption(note)
        })
        add(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) {
            [weak self] note in
            let reason = note.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
            self?.recordIfActive("route_change", detail: "reason \(reason.map(String.init) ?? "?")")
        })
        add(center.addObserver(forName: AVAudioSession.mediaServicesWereLostNotification, object: session, queue: .main) {
            [weak self] _ in self?.pauseByInterruption("media_services_lost", detail: "")
        })
        add(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main) {
            [weak self] _ in
            guard let self, self.sessionActive else { return }
            self.record("media_services_reset", lang: self.language?.code)
            self.stopAudio(deactivate: false)
            do {
                try self.startAudio()
                if self.listeningSince == nil { self.listeningSince = Date() }
                self.state = .listening
                self.record("resume", lang: self.language?.code, ok: true, detail: "media_reset")
            } catch {
                self.accumulateListening()
                self.state = .paused
                self.record("resume", lang: self.language?.code, ok: false, detail: "media_reset \(Self.code(error))")
            }
        })
        // Any other notification the session posts (for example the life-cycle notifications of iOS 27, which this
        // SDK does not declare): its system name and, when the object answers them, its source, recommendation and
        // reason numbers. No user data is in these.
        add(center.addObserver(forName: nil, object: session, queue: .main) { [weak self] note in
            guard !handled.contains(note.name) else { return }
            self?.recordIfActive("session_note", detail: "\(note.name.rawValue) \(Self.describe(note.userInfo))")
        })
        add(center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) {
            [weak self] _ in
            guard let self, self.sessionActive else { return }
            self.record("engine_config_change", lang: self.language?.code, ok: self.engine?.isRunning == true)
            if self.engine?.isRunning != true { self.tryResume("engine_config_change") }
        })
        let app: [(Notification.Name, String)] = [
            (UIApplication.didEnterBackgroundNotification, "app_background"),
            (UIApplication.willEnterForegroundNotification, "app_foreground"),
            (UIApplication.protectedDataWillBecomeUnavailableNotification, "screen_locked"),
            (UIApplication.protectedDataDidBecomeAvailableNotification, "screen_unlocked"),
            (UIApplication.didReceiveMemoryWarningNotification, "memory_warning"),
            (UIApplication.willTerminateNotification, "app_terminating"),
            (ProcessInfo.thermalStateDidChangeNotification, "thermal_state"),
        ]
        for (name, code) in app {
            add(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                let thermal = code == "thermal_state" ? "\(ProcessInfo.processInfo.thermalState.rawValue)" : nil
                self.recordIfActive(code, detail: thermal)
                if code == "app_foreground", self.sessionActive, self.state == .paused { self.tryResume("foreground") }
            })
        }
    }

    private func interruption(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw)
        else { return }
        switch type {
        case .began:
            var detail = ""
            if #available(iOS 14.5, *), let reason = note.userInfo?[AVAudioSessionInterruptionReasonKey] as? UInt {
                detail += "reason \(reason)"
            }
            if let suspended = note.userInfo?[AVAudioSessionInterruptionWasSuspendedKey] as? Bool {
                detail += " was_suspended \(suspended ? 1 : 0)"
            }
            pauseByInterruption("interruption_began", detail: detail)
            wakeEngine?.queue.async { [weak wakeEngine] in wakeEngine?.audioGap() }
        case .ended:
            let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
            let shouldResume = AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume)
            recordIfActive("interruption_ended", ok: shouldResume)
            // Tried whatever the option says: the prototype measures whether resuming works, also in the background.
            tryResume(shouldResume ? "interruption_end_should_resume" : "interruption_end")
        @unknown default:
            recordIfActive("interruption_unknown", detail: "\(raw)")
        }
    }

    private func add(_ observer: NSObjectProtocol) {
        observers.append(observer)
    }

    // MARK: - Heartbeat, battery, log

    private func startHeartbeat() {
        heartbeat?.invalidate()
        samplesAtLastHeartbeat = 0
        let timer = Timer(timeInterval: Self.heartbeatSeconds, repeats: true) { [weak self] _ in self?.beat() }
        RunLoop.main.add(timer, forMode: .common)
        heartbeat = timer
    }

    private func beat() {
        guard sessionActive, let wakeEngine else { return }
        wakeEngine.queue.async { [weak self, weak wakeEngine] in
            let samples = wakeEngine?.samplesReceived ?? 0
            DispatchQueue.main.async {
                guard let self else { return }
                let seconds = Double(samples - self.samplesAtLastHeartbeat) / Double(WakeEngine.sampleRate)
                self.samplesAtLastHeartbeat = samples
                let charging = UIDevice.current.batteryState == .charging || UIDevice.current.batteryState == .full
                self.record(
                    "alive", lang: self.language?.code, ok: self.engine?.isRunning == true,
                    detail: "\(self.state.rawValue) audio \(Int(seconds)) s charging \(charging ? 1 : 0) thermal \(ProcessInfo.processInfo.thermalState.rawValue)")
            }
        }
    }

    private func recordIfActive(_ code: String, ok: Bool? = nil, detail: String? = nil) {
        guard sessionActive else { return }
        record(code, lang: language?.code, ok: ok, detail: detail)
    }

    private func record(
        _ code: String, lang: String? = nil, phrase: String? = nil, conf: Double? = nil, ok: Bool? = nil,
        detail: String? = nil
    ) {
        let entry = WakeLog.Entry(
            at: Date(), code: code, lang: lang, phrase: phrase, conf: conf, ok: ok, detail: detail,
            battery: Self.batteryPercent, app: Self.appState)
        let saved = log.add(entry, allowedPhrases: language?.wakePhrases ?? [])
        events.append(saved)
        if events.count > Self.shownRows { events.removeFirst(events.count - Self.shownRows) }
    }

    private func requestMicrophone(_ done: @escaping (Bool) -> Void) {
        let session = AVAudioSession.sharedInstance()
        switch session.recordPermission {
        case .granted: done(true)
        case .denied: done(false)
        default:
            session.requestRecordPermission { granted in DispatchQueue.main.async { done(granted) } }
        }
    }

    static var batteryPercent: Int? {
        let level = UIDevice.current.batteryLevel
        return level < 0 ? nil : Int((level * 100).rounded())
    }

    /// Whether iOS reports the protected data unavailable: the phone is locked with a passcode (a few seconds after the
    /// lock). Without a passcode it stays false, so "unlocked" in a report may still mean locked.
    static var screenLocked: Bool {
        !UIApplication.shared.isProtectedDataAvailable
    }

    static var appState: String {
        switch UIApplication.shared.applicationState {
        case .active: return "active"
        case .inactive: return "inactive"
        case .background: return "background"
        @unknown default: return "unknown"
        }
    }

    static func isoTime(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        formatter.timeZone = .current
        return formatter.string(from: date)
    }

    /// An error as a code: the OSStatus as four characters when it is one (`!int`, `!rec`), else the domain and number.
    static func code(_ error: Error) -> String {
        let nsError = error as NSError
        let value = UInt32(truncatingIfNeeded: nsError.code)
        let bytes = [24, 16, 8, 0].map { UInt8((value >> UInt32($0)) & 0xFF) }
        if bytes.allSatisfy({ $0 >= 32 && $0 < 127 }) {
            return "'\(String(decoding: bytes, as: UTF8.self))'"
        }
        return "\(nsError.domain) \(nsError.code)"
    }

    /// Keys of a notification's user info and, for objects that answer them, the numeric source, recommendation and
    /// reason (the iOS 27 context objects); never a free value.
    static func describe(_ info: [AnyHashable: Any]?) -> String {
        guard let info, !info.isEmpty else { return "" }
        return info.map { key, value -> String in
            var text = "\(key)"
            if let number = value as? NSNumber {
                text += "=\(number)"
            } else if let object = value as? NSObject {
                text += "=\(type(of: object))"
                for property in ["source", "recommendation", "reason"]
                where object.responds(to: NSSelectorFromString(property)) {
                    if let number = object.value(forKey: property) as? NSNumber { text += " \(property) \(number)" }
                }
            }
            return text
        }
        .sorted()
        .joined(separator: ", ")
    }

    enum SpikeError: Error {
        case noEngine, noInput, noConverter
    }
}
