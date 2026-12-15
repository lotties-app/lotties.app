import Foundation

// The iOS wake session as a state machine (docs/design/51-wake-word.md D8, D7 as changed on 2026-12-01, and 17.3):
// Android's WakeMachine.kt without the page round trip. Native hears (Vosk), the TypeScript core in JavaScriptCore
// decides on the snapshot and the queue, native appends the core's entry to its queue file and answers; the page's
// runner writes later (D1, D5). Pure: no clock (every event carries `now`, epoch ms), no I/O, no audio. Each event returns
// the effects the service carries out. Main thread only.
//
// Fail closed everywhere: the only way to an `append` or a `remove` effect is a `write` the core returned (and native's
// own sentence check passed); a question that was not spoken to its end never opens the yes/no stage (the refusal tone,
// nothing appended); a core error, a late answer, a full queue or a failed write is the refusal tone and "open the app".

/// The values the machine decides with: the core's `wakeData` of the session language.
public struct MachineSettings: Equatable {
    public let commandStartWindowMs: Int
    public let toneAfterSilenceMs: Int
    public let afterToneWindowMs: Int
    public let commandMaxMs: Int
    public let pauseMinutes: Int
    public let confirmListenMs: Int
    public let selfWake: [String]
    public let confirmWords: [String]
    public let notConfirmed: String
    public let openApp: String
    public let checkInApp: String
    /// Night mode: the notification instead of a question that cannot be asked ("nothing was logged"); nil: none.
    public let notLoggedNight: String?

    public init(
        commandStartWindowMs: Int, toneAfterSilenceMs: Int, afterToneWindowMs: Int, commandMaxMs: Int, pauseMinutes: Int,
        confirmListenMs: Int, selfWake: [String], confirmWords: [String], notConfirmed: String, openApp: String,
        checkInApp: String, notLoggedNight: String? = nil
    ) {
        self.commandStartWindowMs = commandStartWindowMs
        self.toneAfterSilenceMs = toneAfterSilenceMs
        self.afterToneWindowMs = afterToneWindowMs
        self.commandMaxMs = commandMaxMs
        self.pauseMinutes = pauseMinutes
        self.confirmListenMs = confirmListenMs
        self.selfWake = selfWake
        self.confirmWords = confirmWords
        self.notConfirmed = notConfirmed
        self.openApp = openApp
        self.checkInApp = checkInApp
        self.notLoggedNight = notLoggedNight
    }

    public init(_ data: CoreWakeData) {
        self.init(
            commandStartWindowMs: data.commandStartWindowMs, toneAfterSilenceMs: data.toneAfterSilenceMs,
            afterToneWindowMs: data.afterToneWindowMs, commandMaxMs: data.commandMaxMs,
            pauseMinutes: data.pauseMinutes, confirmListenMs: data.listenMs, selfWake: data.selfWake,
            confirmWords: data.confirmWords, notConfirmed: data.notConfirmed, openApp: data.openApp,
            checkInApp: data.checkInApp, notLoggedNight: data.notLoggedNight)
    }
}

/// What stage 2 heard, handed to the core: n-best texts (memory only), the id made for it, the spoken moment.
public struct Utterance: Equatable {
    /// A lower-case UUID: the queue entry id and later the event id.
    public let id: String
    /// Epoch ms of the end of the wake word.
    public let spokenAt: Int64
    public let alternatives: [String]

    public init(id: String, spokenAt: Int64, alternatives: [String]) {
        self.id = id
        self.spokenAt = spokenAt
        self.alternatives = alternatives
    }
}

/// How a queue change went (QueueStore.Applied, as the machine answers it).
public enum ApplyResult: Equatable {
    case done
    /// The entry to remove is held by the page's drain, or is gone: "check in the app".
    case drained
    /// A full queue, a refused entry or a failed write: "open the app".
    case failed
}

public enum MachineEffect: Equatable {
    /// Anything the status shows changed.
    case stateChanged
    /// Stage 1 (the spotter, reset) is fed again; any stage 2 or yes/no stage ends. `echoGuard`: the phone played a
    /// sound since the spotter last listened, so the echo guard is discarded first (the phone must not wake itself).
    case spot(echoGuard: Bool)
    /// Feed no recogniser (deciding, writing, speaking); the capture keeps running.
    case mute
    /// Stage 2 from the end of the wake word (the ring buffer), then live audio.
    case beginCommand
    /// Stage 2 again from this global audio index (a bare re-wake, D2).
    case restartCommand(fromGlobal: Int64)
    /// Stage 2 must give its final answer now (`commandHeard` or `commandEnded` follows).
    case endCommand
    case playTone(Tone)
    /// Plays `toneBefore`, speaks `text` (nil: nothing), plays `toneAfter`, then reports `speakingDone(spoke:)`: whether
    /// `text` was spoken to its end.
    case say(text: String?, toneBefore: Tone?, toneAfter: Tone?)
    /// Night mode (design 51 section 18): the sentence that was not spoken, as a local notification on the phone that
    /// replaces the previous one; the service posts it only when notifications are allowed (tones stay either way).
    case notify(text: String)
    /// Ask the core's `decide` (async); `decided` follows.
    case decide(Utterance)
    /// Ask the core's `confirm` with the pending question as it returned it (async); `decided` follows.
    case confirm(id: String, pending: String)
    /// Append the core's entry to the queue (under its lock); `applied` follows.
    case append(id: String, entry: String)
    /// Remove a queued entry (a confirmed undo; never one in flight); `applied` follows.
    case remove(id: String, target: String)
    /// The yes/no stage: the echo guard, the "answer now" cue, its guard, the window (ConfirmSequence); the overlap
    /// rule, then the core's `confirmation`; `confirmHeard` follows.
    case beginConfirm
    /// The person's pause: the microphone is closed and the audio session released.
    case releaseMicrophone
    /// Open the audio session and the engine again; `audioResumed` or `resumeFailed` follows.
    case acquireMicrophone
    /// The session is over: release everything, write the last state.
    case stop(StopReason)
}

public final class WakeMachine {
    /// The core's `decide` and `confirm` answer within this (its host stops the session after 2 s).
    public static let decideMs: Int64 = 4_000
    /// Appending or removing under the queue's lock.
    public static let writeMs: Int64 = 3_000
    /// Stage 2 asked to end and gave nothing back.
    public static let commandGraceMs: Int64 = 2_000
    /// The core's `confirmation` call after the window, plus grace.
    public static let confirmGraceMs: Int64 = 3_500
    /// A sentence the speaker never reported done.
    public static let answerMaxMs: Int64 = 30_000

    private enum After: Equatable {
        case listen
        case confirm(id: String, pending: String)
        case pause
        case stop(StopReason)
    }

    public let settings: MachineSettings
    public let listenOnly: Bool
    /// Tones only: no sentence, every question becomes the refusal tone; what was not said becomes a local notification
    /// (`notify`, design 51 section 18). Listen-only stays silent.
    public let night: Bool
    /// An offline voice of the session language exists; without one, tones only.
    public let voice: Bool
    private let newId: () -> String

    public private(set) var phase: Phase = .off
    public private(set) var pauseReason: PauseReason?
    public private(set) var stopReason: StopReason?
    /// Epoch ms when the phase began.
    public private(set) var since: Int64 = 0
    /// Epoch ms of the session limit; nil: until stopped.
    public private(set) var sessionEndsAt: Int64?
    /// Epoch ms when the person's pause ends.
    public private(set) var pausedUntil: Int64?
    /// The session's last wake (kept after its command).
    public private(set) var lastWake: WakeMoment?
    /// Bare re-wakes of the current wake.
    public private(set) var rewakes = 0
    /// Tries to resume in the current interruption.
    public private(set) var resumeTries = 0
    /// The stage 2, decision and confirmation counters of this session (F1).
    public private(set) var counters = CycleCounters()
    /// The wake cycle in progress (the wake test build's cycle log, WakeCycle.swift); never an effect.
    public private(set) var recorder = CycleRecorder()
    private var endedCycles: [WakeCycle] = []
    /// The write in progress appends (`queued`) or removes (`removed`), with its code.
    private var writeOutcome: (outcome: String, code: String)?
    /// The core's short label of the command being asked about or written (the Live Activity only).
    private var commandLabel: String?
    /// The wake tone plays when no command started in time (design 51 T11: set by the service before every tick from
    /// "Beep when listening" and whether a Live Activity shows). Off: the same window opens silently.
    public var wakeTone = true
    /// What the Live Activity shows of the last command (`WakeActivity.view`), and when it was set.
    public private(set) var activity: ActivityOutcome?
    public private(set) var activityAt: Int64 = 0

    private var wakeAt: Int64 = 0
    private var spokenAt: Int64 = 0
    private var toneAt: Int64?
    private var speechAt: Int64?
    private var endAskedAt: Int64?
    private var currentId: String?
    /// The current command was already asked and confirmed: a second question is a core error.
    private var confirmed = false
    private var deadline: Int64 = 0
    private var writeSpeech: String?
    private var confirmAt: Int64 = 0
    private var after: After = .listen
    private var soundSinceSpot = false
    /// The microphone was asked for (`acquireMicrophone`) and its answer has not come yet.
    private var acquiring = false

    public init(settings: MachineSettings, listenOnly: Bool, night: Bool, voice: Bool, newId: @escaping () -> String) {
        self.settings = settings
        self.listenOnly = listenOnly
        self.night = night
        self.voice = voice
        self.newId = newId
    }

    public var isRunning: Bool { phase != .off && phase != .stopped }

    /// The id the core is deciding or the queue is applying for, if any.
    public var pendingId: String? { currentId }

    // MARK: - Session

    public func start(now: Int64, limit: SessionRules.Limit) -> [MachineEffect] {
        guard phase == .off else { return [] }
        if case .until(let ms) = limit { sessionEndsAt = now + ms }
        return enter(.starting, now)
    }

    /// The core passed its checks, the model and the words are fine, the microphone is open.
    public func ready(now: Int64) -> [MachineEffect] {
        guard phase == .starting else { return [] }
        soundSinceSpot = false
        return [.spot(echoGuard: false)] + enter(.listening, now)
    }

    public func stop(now: Int64, reason: StopReason) -> [MachineEffect] {
        guard phase != .stopped else { return [] }
        if reason == .coreProblem { counters.bump(.coreFailure) }
        closeCycle(now, fallback: "stopped", code: reason.rawValue)
        currentId = nil
        stopReason = reason
        return enter(.stopped, now) + [.stop(reason)]
    }

    // MARK: - Hearing

    /// Stage 1 heard a wake phrase (`moment.at`: the spoken moment, epoch ms).
    public func wake(now: Int64, moment: WakeMoment) -> [MachineEffect] {
        guard phase == .listening else { return [] }
        lastWake = moment
        spokenAt = moment.at
        rewakes = 0
        note(nil, now)
        commandLabel = nil
        closeCycle(now, fallback: "silent_return")
        recorder.begin(
            WakeCycle(
                wakeAt: moment.at, heardAt: now, phrase: moment.phrase, confidence: moment.confidence,
                partial: moment.partial, screenLocked: moment.screenLocked, listenOnly: listenOnly, night: night,
                voice: voice))
        counters.bump(.wakes)
        counters.bump(.stage2Began)
        return [.beginCommand] + beginWake(now)
    }

    private func beginWake(_ now: Int64) -> [MachineEffect] {
        wakeAt = now
        toneAt = nil
        speechAt = nil
        endAskedAt = nil
        confirmed = false
        return enter(.wakeHeard, now)
    }

    /// Stage 2's partial answer holds a word other than `[unk]` (F2, `VoskResults.partialSpeech`): the command started.
    public func speechStarted(now: Int64) -> [MachineEffect] {
        guard phase == .wakeHeard else { return [] }
        speechAt = now
        counters.bump(.speechWords)
        recorder.mark("speech", now: now)
        recorder.update { $0.speech = PartialSpeech.words.rawValue }
        return enter(.command, now)
    }

    /// Stage 2 gave a partial of `[unk]` only (noise): it starts nothing (F2); counted and logged only.
    public func unkHeard(now: Int64) {
        guard phase == .wakeHeard || phase == .command else { return }
        counters.bump(.partialUnkOnly)
        recorder.mark("unk", now: now)
        recorder.update { if $0.speech == PartialSpeech.nothing.rawValue { $0.speech = PartialSpeech.unkOnly.rawValue } }
    }

    /// Stage 2 gave a final answer with words. `decision`: ReWake's reading of it (with `rewakes`);
    /// `restartSpokenAt`: for a re-wake, the epoch ms of the end of its last wake word.
    public func commandHeard(
        now: Int64, texts: [String], decision: ReWake.Decision, restartSpokenAt: Int64? = nil
    ) -> [MachineEffect] {
        guard phase == .wakeHeard || phase == .command else { return [] }
        recorder.update { $0.heard = texts }
        switch decision {
        case .rewake(let candidate):
            rewakes += 1
            counters.bump(.rewake)
            counters.bump(.stage2Began)
            recorder.mark("rewake", now: now)
            recorder.update {
                $0.rewakes += 1
                $0.speech = PartialSpeech.nothing.rawValue
            }
            spokenAt = restartSpokenAt ?? spokenAt
            return [.restartCommand(fromGlobal: candidate.restartGlobal)] + beginWake(now)
        case .nothingHeard:
            counters.bump(.nothingHeard)
            recorder.mark("result", now: now)
            recorder.update { $0.result = "nothing" }
            recorder.outcome("nothing_heard")
            return listen(now)
        case .command:
            recorder.mark("result", now: now)
            recorder.update { $0.result = texts.isEmpty ? "empty" : "text" }
            counters.bump(texts.isEmpty ? .resultEmpty : .resultText)
            guard !texts.isEmpty else { return listen(now) }
            guard !listenOnly else {
                counters.bump(.listenOnly)
                recorder.outcome("listen_only")
                return listen(now)
            }
            let utterance = Utterance(id: newId().lowercased(), spokenAt: spokenAt, alternatives: texts)
            currentId = utterance.id
            deadline = now + Self.decideMs
            return [.mute, .decide(utterance)] + enter(.waitingPage, now)
        }
    }

    /// Stage 2 ended with nothing (forced to end, or stopped).
    public func commandEnded(now: Int64) -> [MachineEffect] {
        guard phase == .wakeHeard || phase == .command else { return [] }
        counters.bump(.resultEmpty)
        recorder.mark("empty", now: now)
        recorder.update { $0.result = "empty" }
        return listen(now)
    }

    // MARK: - The core's answer

    /// The core's answer for `id` (nil: a core error, an unreadable or unexpected answer). `label`: the core's short
    /// label of a write or a question (`CoreCalls.label`), for the Live Activity only.
    public func decided(now: Int64, id: String, decision: CoreDecision?, label: String? = nil) -> [MachineEffect] {
        guard phase == .waitingPage, currentId == id else { return [] }
        record(decision, now: now)
        if let label { commandLabel = label }
        guard let decision else {
            recorder.outcome("core_error", code: "unreadable")
            return refuse(now, settings.openApp)
        }
        switch decision {
        case .ignored:
            recorder.outcome("ignored")
            return listen(now)
        case .info(let code, let speech):
            guard allowed(speech, asking: false) else { return sentenceRefused(now, code) }
            recorder.outcome("info", code: code)
            // An answer is not shown on the lock screen: back to "listening".
            note(nil, now)
            return respond(now, speech, toneBefore: nil, toneAfter: nil, next: .listen)
        case .refused(let code, let speech):
            recorder.outcome("refused", code: code)
            return refuse(now, allowed(speech, asking: false) ? speech : settings.openApp)
        case .control(let pause, let speech):
            recorder.outcome("control", code: pause ? "pause" : "stop")
            note(nil, now)
            let said = allowed(speech, asking: false) ? speech : nil
            return respond(now, said, toneBefore: nil, toneAfter: nil, next: pause ? .pause : .stop(.voice))
        case .append(_, let entry, let speech):
            let code = CycleDecision(decision).code ?? ""
            return write(now, speech, effect: .append(id: id, entry: entry), outcome: ("queued", code))
        case .remove(_, let target, let speech):
            let code = CycleDecision(decision).code ?? ""
            // Only `confirm` returns a removal (an undo is always asked first).
            guard confirmed else {
                recorder.outcome("core_error", code: "unexpected")
                return refuse(now, settings.openApp)
            }
            return write(now, speech, effect: .remove(id: id, target: target), outcome: ("removed", code))
        case .ask(let code, let speech, let pending):
            // One question per command; never after a "yes".
            guard !confirmed else {
                recorder.outcome("core_error", code: "unexpected")
                return refuse(now, settings.openApp)
            }
            // A question nobody can hear is never asked (night, no offline voice): nothing is appended. At night the
            // notification says that nothing was logged (design 51 section 18).
            guard !night, voice else {
                counters.bump(.questionUnheard)
                recorder.update { $0.question = "unheard" }
                recorder.outcome("question_unheard", code: night ? "night" : "no_voice")
                note(night ? .notLogged(sentence: settings.notLoggedNight ?? settings.openApp) : .noVoice, now)
                let effects = respond(now, nil, toneBefore: .refusal, toneAfter: nil, next: .listen)
                return night && !listenOnly ? notified(effects, settings.notLoggedNight) : effects
            }
            guard allowed(speech, asking: true) else { return sentenceRefused(now, code) }
            recorder.mark("question", now: now)
            note(.asking(label: commandLabel), now)
            return respond(now, speech, toneBefore: nil, toneAfter: nil, next: .confirm(id: id, pending: pending))
        }
    }

    /// The core's answer in the counters and the cycle (the first one, or the one after a "yes").
    private func record(_ decision: CoreDecision?, now: Int64) {
        let read = CycleDecision(decision)
        let afterYes = confirmed
        recorder.mark(afterYes ? "confirm_decided" : "decided", now: now)
        recorder.update {
            if afterYes { $0.confirmDecide = read } else { $0.decide = read }
        }
        switch decision {
        case .none: counters.bump(.decideUnreadable)
        case .some(.ignored): counters.bump(.decideIgnored)
        case .some(.info): counters.bump(.decideInfo)
        case .some(.refused): counters.bump(.decideRefused)
        case .some(.control): counters.bump(.decideControl)
        case .some(.append), .some(.remove): counters.bump(.decideWrite)
        case .some(.ask): counters.bump(.decideAsk)
        }
    }

    /// Native's own check refused the core's sentence: "open the app".
    private func sentenceRefused(_ now: Int64, _ code: String) -> [MachineEffect] {
        recorder.outcome("sentence_refused", code: code)
        return refuse(now, settings.openApp)
    }

    private func write(
        _ now: Int64, _ speech: String, effect: MachineEffect, outcome: (outcome: String, code: String)
    ) -> [MachineEffect] {
        // The sentence is checked before anything is written: a write is never followed by silence about it.
        guard allowed(speech, asking: false) else { return sentenceRefused(now, outcome.code) }
        writeSpeech = speech
        writeOutcome = outcome
        deadline = now + Self.writeMs
        recorder.mark("write", now: now)
        return [effect] + enter(.writing, now)
    }

    /// The queue change for `id` went `result`.
    public func applied(now: Int64, id: String, result: ApplyResult) -> [MachineEffect] {
        guard phase == .writing, currentId == id else { return [] }
        recorder.mark("written", now: now)
        switch result {
        case .done:
            counters.bump(.queued)
            recorder.outcome(writeOutcome?.outcome ?? "queued", code: writeOutcome?.code)
            note(
                writeOutcome?.outcome == "removed"
                    ? .removed(label: commandLabel) : .queued(id: id, label: commandLabel),
                now)
            return respond(now, writeSpeech, toneBefore: nil, toneAfter: .success, next: .listen)
        case .drained:
            recorder.outcome("drained", code: writeOutcome?.code)
            return refuse(now, settings.checkInApp, outcome: .check(sentence: settings.checkInApp))
        case .failed:
            counters.bump(.writeFailed)
            recorder.outcome("write_failed", code: writeOutcome?.code)
            return refuse(now, settings.openApp)
        }
    }

    // MARK: - Speaking and the yes/no stage

    /// The last `say` ended; `spoke`: its text was spoken to its end by a voice. A question that was not never opens the
    /// yes/no stage (nothing can be confirmed unheard): the refusal tone, nothing appended.
    public func speakingDone(now: Int64, spoke: Bool) -> [MachineEffect] {
        guard phase == .answering else { return [] }
        recorder.mark(spoke ? "said" : "not_said", now: now)
        switch after {
        case .listen:
            return listen(now)
        case .confirm:
            guard spoke else {
                counters.bump(.questionCut)
                recorder.update { $0.question = "cut" }
                recorder.outcome("question_cut")
                note(.questionCut, now)
                return respond(now, nil, toneBefore: .refusal, toneAfter: nil, next: .listen)
            }
            counters.bump(.questionSpoken)
            recorder.update { $0.question = "spoken" }
            confirmAt = now
            return [.beginConfirm] + enter(.confirming, now)
        case .pause:
            return pause(now: now)
        case .stop(let reason):
            return stop(now: now, reason: reason)
        }
    }

    /// The yes/no stage ended with `answer` (after the overlap rule and the core's `confirmation`). Only a yes goes on:
    /// the core plans again on the files as they are now (`confirm`).
    public func confirmHeard(now: Int64, answer: ConfirmAnswer) -> [MachineEffect] {
        guard phase == .confirming, case .confirm(let id, let pending) = after else { return [] }
        switch answer {
        case .yes: counters.bump(.answerYes)
        case .no: counters.bump(.answerNo)
        case .nothing: counters.bump(.answerNone)
        }
        recorder.mark("answer_read", now: now)
        recorder.update {
            var heard = $0.answer
                ?? CycleAnswer(text: "", reading: nil, afterOpenMs: nil, early: nil, windowOpened: false)
            heard.reading = answer.rawValue
            $0.answer = heard
        }
        guard answer == .yes else {
            counters.bump(.notConfirmed)
            recorder.outcome("not_confirmed", code: answer.rawValue)
            return refuse(now, settings.notConfirmed, outcome: .notConfirmed)
        }
        currentId = id
        confirmed = true
        deadline = now + Self.decideMs
        after = .listen
        return [.mute, .confirm(id: id, pending: pending)] + enter(.waitingPage, now)
    }

    /// The "answer now" cue was played back (`played`), or could not be played.
    public func cuePlayed(now: Int64, played: Bool) {
        guard phase == .confirming else { return }
        counters.bump(played ? .cuePlayed : .cueFailed)
        recorder.mark(played ? "cue" : "cue_failed", now: now)
        recorder.update { $0.cue = played ? "played" : "failed" }
    }

    /// What the yes/no recogniser heard, before the core reads it (the cycle log only; `confirmHeard` follows).
    public func answerHeard(now: Int64, text: String, afterOpenMs: Int?, early: String, windowOpened: Bool) {
        guard phase == .confirming else { return }
        recorder.mark("answer", now: now)
        recorder.update {
            $0.answer = CycleAnswer(
                text: text, reading: nil, afterOpenMs: afterOpenMs, early: early.isEmpty ? nil : early,
                windowOpened: windowOpened)
        }
    }

    /// The cycles that ended since the last call (the service saves them on the phone). Never an effect.
    public func takeEndedCycles() -> [WakeCycle] {
        let ended = endedCycles
        endedCycles = []
        return ended
    }

    /// The longest the yes/no stage may take before it counts as none: the sequence (echo guard, cue, its guard, the
    /// window) on a wireless output, the core's `confirmation` call and a grace.
    public var confirmTimeoutMs: Int64 {
        Int64(AnswerCue.sequenceMaxMs(listenMs: settings.confirmListenMs)) + Self.confirmGraceMs
    }

    // MARK: - Time

    /// Every 250 ms. `appActive`: the app is in front (a person's pause may end only then: iOS suspends the app while
    /// the microphone is closed, D8).
    public func tick(now: Int64, appActive: Bool) -> [MachineEffect] {
        if isRunning, let end = sessionEndsAt, now >= end { return stop(now: now, reason: .limit) }
        switch phase {
        case .paused:
            if pauseReason == .user, let until = pausedUntil, now >= until, appActive { return acquire() }
            return []
        case .wakeHeard:
            return wakeTick(now)
        case .command:
            return commandTick(now)
        case .waitingPage:
            guard now >= deadline else { return [] }
            counters.bump(.coreTimeout)
            recorder.outcome("core_timeout")
            return refuse(now, settings.openApp)
        case .writing:
            // It may have been written: "check in the app".
            guard now >= deadline else { return [] }
            recorder.outcome("write_timeout", code: writeOutcome?.code)
            return refuse(now, settings.checkInApp, outcome: .check(sentence: settings.checkInApp))
        case .confirming:
            guard now - confirmAt > confirmTimeoutMs else { return [] }
            recorder.mark("confirm_timeout", now: now)
            return confirmHeard(now: now, answer: .nothing)
        case .answering:
            guard now - since > Self.answerMaxMs else { return [] }
            return speakingDone(now: now, spoke: false)
        default:
            return []
        }
    }

    private func wakeTick(_ now: Int64) -> [MachineEffect] {
        if let asked = endAskedAt {
            return now - asked > Self.commandGraceMs ? listen(now) : []
        }
        if let tone = toneAt {
            return now - tone > Int64(settings.afterToneWindowMs) ? endStage2(now) : []
        }
        if listenOnly {
            return now - wakeAt > Int64(settings.commandStartWindowMs) ? endStage2(now) : []
        }
        guard now - wakeAt >= Int64(settings.toneAfterSilenceMs) else { return [] }
        // Nothing yet: the wake tone, then the window after it (stage 2 keeps listening). Without the tone (a Live
        // Activity shows "go ahead", design 51 T11) the window is the same, timed from the same moment, and nothing
        // was played, so no echo guard is owed for it.
        toneAt = now
        guard wakeTone else {
            counters.bump(.wakeToneSilent)
            recorder.mark("tone_silent", now: now)
            return [.stateChanged]
        }
        soundSinceSpot = true
        counters.bump(.wakeTone)
        recorder.mark("tone", now: now)
        recorder.update { $0.tone = true }
        return [.playTone(.wake), .stateChanged]
    }

    private func commandTick(_ now: Int64) -> [MachineEffect] {
        if let asked = endAskedAt {
            return now - asked > Self.commandGraceMs ? listen(now) : []
        }
        let start = speechAt ?? wakeAt
        guard now - start >= Int64(settings.commandMaxMs) else { return [] }
        endAskedAt = now
        return [.endCommand]
    }

    /// No command started in time: stage 2 gives what it has (usually nothing), else listening after a grace.
    private func endStage2(_ now: Int64) -> [MachineEffect] {
        endAskedAt = now
        return [.endCommand]
    }

    // MARK: - Pauses and interruptions

    /// The person's pause (the app, or by voice): the microphone closes for `pauseMinutes`. Honoured in any running
    /// phase, the start included (D8): a session paused while it starts opens the microphone only at Resume.
    public func pause(now: Int64) -> [MachineEffect] {
        guard isRunning else { return [] }
        if phase == .paused && pauseReason == .user { return [] }
        closeCycle(now, fallback: "paused")
        currentId = nil
        after = .listen
        acquiring = false
        note(nil, now)
        pauseReason = .user
        pausedUntil = now + Int64(settings.pauseMinutes) * SessionRules.minuteMs
        resumeTries = 0
        return [.releaseMicrophone] + enter(.paused, now, keepPause: true)
    }

    /// Resume tapped (the app is in front): the microphone is asked for; `audioResumed` or `resumeFailed` follows.
    public func resume(now: Int64) -> [MachineEffect] {
        guard phase == .paused, pauseReason == .user else { return [] }
        return acquire()
    }

    private func acquire() -> [MachineEffect] {
        guard !acquiring else { return [] }
        acquiring = true
        return [.acquireMicrophone]
    }

    /// A call, Siri, an alarm or another app took the audio: everything in progress is dropped (nothing appended).
    public func interrupted(now: Int64) -> [MachineEffect] {
        guard isRunning, phase != .starting, phase != .paused else { return [] }
        if recorder.isOpen { counters.bump(.interrupted) }
        closeCycle(now, fallback: "interrupted")
        currentId = nil
        after = .listen
        note(nil, now)
        pauseReason = .interrupted
        pausedUntil = nil
        resumeTries = 0
        acquiring = false
        // The engine stops: nothing of ours plays into the next listening.
        soundSinceSpot = false
        return [.mute] + enter(.paused, now, keepPause: true)
    }

    /// The audio session and the engine run again: after an interruption, or after the person's pause.
    public func audioResumed(now: Int64) -> [MachineEffect] {
        guard phase == .paused else { return [] }
        acquiring = false
        return listen(now)
    }

    /// A try to resume failed (another app holds the audio; `!int` in the background is common): the session stays
    /// paused (D8), as interrupted, with the tries counted in the status; the next trigger (the app active, a route
    /// change, an interruption's end, Resume) tries again. Never a stop.
    public func resumeFailed() -> [MachineEffect] {
        guard phase == .paused else { return [] }
        acquiring = false
        pauseReason = .interrupted
        pausedUntil = nil
        resumeTries += 1
        return [.stateChanged]
    }

    // MARK: - Helpers

    private func allowed(_ speech: String, asking: Bool) -> Bool {
        SpeechRules.allowed(speech, asking: asking, selfWake: settings.selfWake, confirmWords: settings.confirmWords)
    }

    /// The refusal tone, then `sentence`; the Live Activity shows `outcome` (by default: not logged, with `sentence`).
    private func refuse(_ now: Int64, _ sentence: String, outcome: ActivityOutcome? = nil) -> [MachineEffect] {
        note(outcome ?? .notLogged(sentence: sentence), now)
        return respond(now, sentence, toneBefore: .refusal, toneAfter: nil, next: .listen)
    }

    private func note(_ outcome: ActivityOutcome?, _ now: Int64) {
        activity = outcome
        activityAt = now
    }

    /// The page reported these queue entries written (`wakeAckQueue` with `written`): a "queued" result of one of them
    /// becomes "logged". True when the result changed.
    @discardableResult
    public func written(ids: [String]) -> Bool {
        guard case .queued(let id, let label) = activity, ids.contains(where: { $0.lowercased() == id }) else {
            return false
        }
        // The result keeps its time: it still leaves the screen 30 s after the command.
        activity = .logged(label: label)
        return true
    }

    /// Speak (night and tones only keep only the tones), then `next`.
    private func respond(
        _ now: Int64, _ text: String?, toneBefore: Tone?, toneAfter: Tone?, next: After
    ) -> [MachineEffect] {
        currentId = nil
        writeSpeech = nil
        after = next
        if listenOnly {
            switch next {
            case .listen, .confirm: return listen(now)
            case .pause: return pause(now: now)
            case .stop(let reason): return stop(now: now, reason: reason)
            }
        }
        let trimmed = text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let spoken = night || !voice || trimmed.isEmpty ? nil : text
        soundSinceSpot = true
        let effects: [MachineEffect] =
            [.mute, .say(text: spoken, toneBefore: toneBefore, toneAfter: toneAfter)] + enter(.answering, now)
        // Night mode: what was not said is shown instead (an answer, a refusal, a write, a control).
        return night ? notified(effects, trimmed.isEmpty ? nil : trimmed) : effects
    }

    /// `effects` with the night notification of `text` right after the `say` (nothing when `text` is nil or empty).
    private func notified(_ effects: [MachineEffect], _ text: String?) -> [MachineEffect] {
        guard let text, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return effects }
        guard let at = effects.firstIndex(where: { if case .say = $0 { return true } else { return false } }) else {
            return effects
        }
        var out = effects
        out.insert(.notify(text: text), at: at + 1)
        return out
    }

    private func listen(_ now: Int64) -> [MachineEffect] {
        if recorder.isOpen, recorder.current?.outcome.isEmpty == true { counters.bump(.silentReturn) }
        closeCycle(now, fallback: "silent_return")
        currentId = nil
        writeSpeech = nil
        writeOutcome = nil
        commandLabel = nil
        toneAt = nil
        speechAt = nil
        endAskedAt = nil
        confirmed = false
        after = .listen
        let echo = soundSinceSpot
        soundSinceSpot = false
        return [.spot(echoGuard: echo)] + enter(.listening, now)
    }

    /// Ends the cycle in progress (if any) into the list `takeEndedCycles` hands out.
    private func closeCycle(_ now: Int64, fallback: String, code: String? = nil) {
        if let cycle = recorder.end(now: now, fallback: fallback, code: code) { endedCycles.append(cycle) }
    }

    private func enter(_ next: Phase, _ now: Int64, keepPause: Bool = false) -> [MachineEffect] {
        if !keepPause {
            pauseReason = nil
            pausedUntil = nil
        }
        phase = next
        since = now
        return [.stateChanged]
    }
}
