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

    public init(
        commandStartWindowMs: Int, toneAfterSilenceMs: Int, afterToneWindowMs: Int, commandMaxMs: Int, pauseMinutes: Int,
        confirmListenMs: Int, selfWake: [String], confirmWords: [String], notConfirmed: String, openApp: String,
        checkInApp: String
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
    }

    public init(_ data: CoreWakeData) {
        self.init(
            commandStartWindowMs: data.commandStartWindowMs, toneAfterSilenceMs: data.toneAfterSilenceMs,
            afterToneWindowMs: data.afterToneWindowMs, commandMaxMs: data.commandMaxMs,
            pauseMinutes: data.pauseMinutes, confirmListenMs: data.listenMs, selfWake: data.selfWake,
            confirmWords: data.confirmWords, notConfirmed: data.notConfirmed, openApp: data.openApp,
            checkInApp: data.checkInApp)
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
    /// Tones only: no sentence, every question becomes the refusal tone.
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

    /// Stage 2's partial answer holds something: the command started.
    public func speechStarted(now: Int64) -> [MachineEffect] {
        guard phase == .wakeHeard else { return [] }
        speechAt = now
        return enter(.command, now)
    }

    /// Stage 2 gave a final answer with words. `decision`: ReWake's reading of it (with `rewakes`);
    /// `restartSpokenAt`: for a re-wake, the epoch ms of the end of its last wake word.
    public func commandHeard(
        now: Int64, texts: [String], decision: ReWake.Decision, restartSpokenAt: Int64? = nil
    ) -> [MachineEffect] {
        guard phase == .wakeHeard || phase == .command else { return [] }
        switch decision {
        case .rewake(let candidate):
            rewakes += 1
            spokenAt = restartSpokenAt ?? spokenAt
            return [.restartCommand(fromGlobal: candidate.restartGlobal)] + beginWake(now)
        case .nothingHeard:
            return listen(now)
        case .command:
            guard !texts.isEmpty, !listenOnly else { return listen(now) }
            let utterance = Utterance(id: newId().lowercased(), spokenAt: spokenAt, alternatives: texts)
            currentId = utterance.id
            deadline = now + Self.decideMs
            return [.mute, .decide(utterance)] + enter(.waitingPage, now)
        }
    }

    /// Stage 2 ended with nothing (forced to end, or stopped).
    public func commandEnded(now: Int64) -> [MachineEffect] {
        guard phase == .wakeHeard || phase == .command else { return [] }
        return listen(now)
    }

    // MARK: - The core's answer

    /// The core's answer for `id` (nil: a core error, an unreadable or unexpected answer).
    public func decided(now: Int64, id: String, decision: CoreDecision?) -> [MachineEffect] {
        guard phase == .waitingPage, currentId == id else { return [] }
        guard let decision else { return refuse(now, settings.openApp) }
        switch decision {
        case .ignored:
            return listen(now)
        case .info(_, let speech):
            guard allowed(speech, asking: false) else { return refuse(now, settings.openApp) }
            return respond(now, speech, toneBefore: nil, toneAfter: nil, next: .listen)
        case .refused(_, let speech):
            return refuse(now, allowed(speech, asking: false) ? speech : settings.openApp)
        case .control(let pause, let speech):
            let said = allowed(speech, asking: false) ? speech : nil
            return respond(now, said, toneBefore: nil, toneAfter: nil, next: pause ? .pause : .stop(.voice))
        case .append(_, let entry, let speech):
            return write(now, speech, effect: .append(id: id, entry: entry))
        case .remove(_, let target, let speech):
            // Only `confirm` returns a removal (an undo is always asked first).
            guard confirmed else { return refuse(now, settings.openApp) }
            return write(now, speech, effect: .remove(id: id, target: target))
        case .ask(_, let speech, let pending):
            // One question per command; never after a "yes".
            guard !confirmed else { return refuse(now, settings.openApp) }
            // A question nobody can hear is never asked (night, no offline voice): nothing is appended.
            guard !night, voice else { return respond(now, nil, toneBefore: .refusal, toneAfter: nil, next: .listen) }
            guard allowed(speech, asking: true) else { return refuse(now, settings.openApp) }
            return respond(now, speech, toneBefore: nil, toneAfter: nil, next: .confirm(id: id, pending: pending))
        }
    }

    private func write(_ now: Int64, _ speech: String, effect: MachineEffect) -> [MachineEffect] {
        // The sentence is checked before anything is written: a write is never followed by silence about it.
        guard allowed(speech, asking: false) else { return refuse(now, settings.openApp) }
        writeSpeech = speech
        deadline = now + Self.writeMs
        return [effect] + enter(.writing, now)
    }

    /// The queue change for `id` went `result`.
    public func applied(now: Int64, id: String, result: ApplyResult) -> [MachineEffect] {
        guard phase == .writing, currentId == id else { return [] }
        switch result {
        case .done:
            return respond(now, writeSpeech, toneBefore: nil, toneAfter: .success, next: .listen)
        case .drained:
            return refuse(now, settings.checkInApp)
        case .failed:
            return refuse(now, settings.openApp)
        }
    }

    // MARK: - Speaking and the yes/no stage

    /// The last `say` ended; `spoke`: its text was spoken to its end by a voice. A question that was not never opens the
    /// yes/no stage (nothing can be confirmed unheard): the refusal tone, nothing appended.
    public func speakingDone(now: Int64, spoke: Bool) -> [MachineEffect] {
        guard phase == .answering else { return [] }
        switch after {
        case .listen:
            return listen(now)
        case .confirm:
            guard spoke else { return respond(now, nil, toneBefore: .refusal, toneAfter: nil, next: .listen) }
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
        guard answer == .yes else { return refuse(now, settings.notConfirmed) }
        currentId = id
        confirmed = true
        deadline = now + Self.decideMs
        after = .listen
        return [.mute, .confirm(id: id, pending: pending)] + enter(.waitingPage, now)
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
            return refuse(now, settings.openApp)
        case .writing:
            // It may have been written: "check in the app".
            guard now >= deadline else { return [] }
            return refuse(now, settings.checkInApp)
        case .confirming:
            guard now - confirmAt > confirmTimeoutMs else { return [] }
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
        // Nothing yet: the wake tone, then the window after it (stage 2 keeps listening).
        toneAt = now
        soundSinceSpot = true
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
        currentId = nil
        after = .listen
        acquiring = false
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
        currentId = nil
        after = .listen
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

    /// The refusal tone, then `sentence`.
    private func refuse(_ now: Int64, _ sentence: String) -> [MachineEffect] {
        respond(now, sentence, toneBefore: .refusal, toneAfter: nil, next: .listen)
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
        return [.mute, .say(text: spoken, toneBefore: toneBefore, toneAfter: toneAfter)] + enter(.answering, now)
    }

    private func listen(_ now: Int64) -> [MachineEffect] {
        currentId = nil
        writeSpeech = nil
        toneAt = nil
        speechAt = nil
        endAskedAt = nil
        confirmed = false
        after = .listen
        let echo = soundSinceSpot
        soundSinceSpot = false
        return [.spot(echoGuard: echo)] + enter(.listening, now)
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
