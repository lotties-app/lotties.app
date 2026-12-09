import Foundation

// The Live Activity of a wake session on the lock screen and in the Dynamic Island (docs/design/51-wake-word.md T11,
// section 18.10): one per session, a symbol, a bold state line and one detail line, in the session language; no button,
// no sound. What it may say is limited as the night notification is (18.4, 18.7): the core's own sentences and labels,
// never a baby's or a person's name, free text, words that were heard, or a medicine's name, amount, unit or interval.
// Pure: the service feeds it the machine's phase and last result and shows what `WakeActivity.view` returns.

/// The fixed texts of the activity, from the core's `wakeData` (`activity`) in the session language.
public struct ActivityTexts: Equatable {
    public let listening: String
    public let sayWake: String
    public let goAhead: String
    public let sayCommand: String
    public let answerYesNo: String
    public let askFallback: String
    public let queued: String
    public let logged: String
    public let removed: String
    public let check: String
    public let notLogged: String
    public let notConfirmed: String
    public let questionCut: String
    public let noVoice: String
    public let paused: String
    public let pausedUser: String
    public let pausedInterrupted: String
    public let stopped: String
    public let stoppedDetail: String
    public let staleTitle: String
    public let staleDetail: String

    static let keys = [
        "listening", "sayWake", "goAhead", "sayCommand", "answerYesNo", "askFallback", "queued", "logged", "removed",
        "check", "notLogged", "notConfirmed", "questionCut", "noVoice", "paused", "pausedUser", "pausedInterrupted", "stopped",
        "stoppedDetail", "staleTitle", "staleDetail",
    ]

    /// Reads `wakeData.activity`; nil when it is absent or any text is missing or empty (no activity then: the wake tone
    /// always plays).
    public static func read(_ any: Any?) -> ActivityTexts? {
        guard let object = any as? [String: Any] else { return nil }
        var texts: [String: String] = [:]
        for key in keys {
            guard let text = object[key] as? String, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                  text.count <= ActivityView.maxLength
            else { return nil }
            texts[key] = text
        }
        func t(_ key: String) -> String { texts[key] ?? "" }
        return ActivityTexts(
            listening: t("listening"), sayWake: t("sayWake"), goAhead: t("goAhead"), sayCommand: t("sayCommand"),
            answerYesNo: t("answerYesNo"), askFallback: t("askFallback"), queued: t("queued"), logged: t("logged"),
            removed: t("removed"), check: t("check"), notLogged: t("notLogged"), notConfirmed: t("notConfirmed"),
            questionCut: t("questionCut"),
            noVoice: t("noVoice"), paused: t("paused"), pausedUser: t("pausedUser"),
            pausedInterrupted: t("pausedInterrupted"), stopped: t("stopped"), stoppedDetail: t("stoppedDetail"),
            staleTitle: t("staleTitle"), staleDetail: t("staleDetail"))
    }
}

/// The last thing a command did, as the activity shows it (set by the machine; codes and the core's own texts only).
public enum ActivityOutcome: Equatable {
    /// A question is asked about the command (`label`: the core's short label of it, nil without one).
    case asking(label: String?)
    /// Appended to the phone's queue: it waits for Lotties to be open (the activity says "queued", never "logged").
    case queued(id: String, label: String?)
    /// The page reported that entry written (`wakeAckQueue` with `written`).
    case logged(label: String?)
    /// A queued, unwritten entry was removed (a confirmed undo).
    case removed(label: String?)
    /// It may or may not have been written: the core's "check in the app" sentence.
    case check(sentence: String)
    /// Nothing was logged: the core's sentence (a refusal, "not confirmed", "open the app", night's notice).
    case notLogged(sentence: String)
    /// Nothing was logged: no clear "yes" came after the question.
    case notConfirmed
    /// Nothing was logged: the question could not be heard to its end.
    case questionCut
    /// Nothing was logged: no offline voice to ask the question.
    case noVoice

    /// A result that stays on screen for `WakeActivity.resultMs` (a question is shown only while it is asked).
    var isResult: Bool {
        if case .asking = self { return false }
        return true
    }
}

/// What the activity shows: an SF Symbol, the bold state line and the detail line (empty: none).
public struct ActivityView: Equatable {
    /// The most characters a line may hold (the core's sentences are far shorter).
    public static let maxLength = 240

    public enum Symbol: String {
        case mic
        case waveform
        case micSlash = "mic.slash"
    }

    public let symbol: Symbol
    public let title: String
    public let detail: String
    /// Whether listening goes on (the service refreshes the stale date only then).
    public let running: Bool

    public init(symbol: Symbol, title: String, detail: String, running: Bool) {
        self.symbol = symbol
        self.title = String(title.prefix(Self.maxLength))
        self.detail = String(detail.prefix(Self.maxLength))
        self.running = running
    }
}

public enum WakeActivity {
    /// A result stays this long, unless the next wake comes first.
    public static let resultMs: Int64 = 30_000
    /// Apple ends a Live Activity after 8 hours; after that none is showing.
    public static let systemLimitMs: Int64 = 8 * 3_600_000
    /// While listening, the stale date is this far ahead and moved at every heartbeat: an activity left by an app that
    /// was killed turns to "may not be listening".
    public static let staleAfterMs: Int64 = 3 * 60_000

    public static func view(
        phase: Phase, pauseReason: PauseReason?, outcome: ActivityOutcome?, outcomeAt: Int64, now: Int64,
        texts: ActivityTexts
    ) -> ActivityView {
        switch phase {
        case .stopped, .off:
            return ActivityView(symbol: .micSlash, title: texts.stopped, detail: texts.stoppedDetail, running: false)
        case .paused:
            let detail = pauseReason == .interrupted ? texts.pausedInterrupted : texts.pausedUser
            return ActivityView(symbol: .micSlash, title: texts.paused, detail: detail, running: false)
        case .wakeHeard, .command:
            return ActivityView(symbol: .waveform, title: texts.goAhead, detail: texts.sayCommand, running: true)
        case .waitingPage, .writing, .answering, .confirming:
            if let outcome { return result(outcome, texts) }
            return ActivityView(symbol: .waveform, title: texts.goAhead, detail: texts.sayCommand, running: true)
        case .starting, .listening:
            if let outcome, outcome.isResult, now - outcomeAt < resultMs { return result(outcome, texts) }
            return idle(texts)
        }
    }

    public static func idle(_ texts: ActivityTexts) -> ActivityView {
        ActivityView(symbol: .mic, title: texts.listening, detail: texts.sayWake, running: true)
    }

    static func result(_ outcome: ActivityOutcome, _ texts: ActivityTexts) -> ActivityView {
        switch outcome {
        case .asking(let label):
            let title = label.map { "\($0)?" } ?? texts.askFallback
            return ActivityView(symbol: .waveform, title: title, detail: texts.answerYesNo, running: true)
        case .queued(_, let label):
            return ActivityView(symbol: .mic, title: texts.queued, detail: label ?? "", running: true)
        case .logged(let label):
            return ActivityView(symbol: .mic, title: texts.logged, detail: label ?? "", running: true)
        case .removed(let label):
            return ActivityView(symbol: .mic, title: texts.removed, detail: label ?? "", running: true)
        case .check(let sentence):
            return ActivityView(symbol: .mic, title: texts.check, detail: sentence, running: true)
        case .notLogged(let sentence):
            return ActivityView(symbol: .mic, title: texts.notLogged, detail: sentence, running: true)
        case .notConfirmed:
            return ActivityView(symbol: .mic, title: texts.notLogged, detail: texts.notConfirmed, running: true)
        case .questionCut:
            return ActivityView(symbol: .mic, title: texts.notLogged, detail: texts.questionCut, running: true)
        case .noVoice:
            return ActivityView(symbol: .mic, title: texts.notLogged, detail: texts.noVoice, running: true)
        }
    }

    /// Stops the person (or the page for the person) asked for end the activity at once; the others (the limit, the
    /// battery, an error) leave "listening stopped, open the app" on the lock screen until the system or the person
    /// removes it.
    public static func endsAtOnce(_ reason: StopReason) -> Bool {
        [.user, .voice, .signedOut, .accountSwitch, .optedOut, .consentRequired, .roleCannotLog].contains(reason)
    }

    /// Whether an activity is on screen for the tone rule: started, not ended or dismissed by the system or the person,
    /// and younger than Apple's 8 hours. `state`: `ActivityState` as text ("active", "stale", "ended", "dismissed").
    public static func showing(state: String?, startedAt: Int64?, now: Int64) -> Bool {
        guard let state, let startedAt else { return false }
        guard state == "active" || state == "stale" else { return false }
        return now - startedAt < systemLimitMs
    }
}

/// When the wake tone plays (design 51 T11): when the person turned on "Beep when listening", or whenever no Live
/// Activity is showing (an iOS without them, activities turned off, a start that failed, one ended or dismissed, Apple's
/// 8 hours). The yes/no cue and the spoken answers never depend on it.
public enum WakeTone {
    public static func plays(beepOnWake: Bool, activityShowing: Bool) -> Bool {
        beepOnWake || !activityShowing
    }
}
