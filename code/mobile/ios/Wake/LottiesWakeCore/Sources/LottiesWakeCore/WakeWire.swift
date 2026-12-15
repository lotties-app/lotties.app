import Foundation

// The JSON of the iOS bridge (docs/design/51-wake-word.md 17.3.1 and 17.3.2; the page's types in
// code/web/src/platform/wakeWordTypes.ts): the start options read from a WebKit message body, and the status, model,
// last stop and permission values handed back to the page (Foundation property-list types, NSNull for null). Codes,
// times and engine spellings only: never recognised text, never a sentence. Pure.

/// `WakeStartOptions` as iOS accepts them (17.3.1): `commandEngine` `auto` or `vosk` (`system` is `invalid`), and a
/// `commandGrammar` whose version or model differs from the core's is `invalid` (native always uses the core's grammar).
public struct StartOptions: Equatable {
    public let language: WakeLanguageCode
    public let locale: String
    public let accountKey: String
    public let limit: SessionRules.Limit
    public let night: Bool
    public let listenOnly: Bool
    /// "Beep when listening" (design 51 T11): the wake tone plays even while the Live Activity shows; off by default.
    public var beepOnWake: Bool = false

    /// The session language named by the options (read first: its data checks the rest); nil when unknown.
    public static func language(of options: [String: Any]) -> WakeLanguageCode? {
        (options["language"] as? String).flatMap(WakeLanguageCode.init(rawValue:))
    }

    /// The options checked against that language's data; nil means `invalid`.
    public static func read(_ options: [String: Any], data: CoreWakeData) -> StartOptions? {
        guard language(of: options) == data.language,
              let localeText = options["locale"] as? String,
              let locale = LanguageTags.sessionLocale(language: data.language, locale: localeText),
              let accountKey = options["accountKey"] as? String, AccountKey.isValid(accountKey)
        else { return nil }
        let hours: Int?
        if options["limitHours"] == nil || options["limitHours"] is NSNull {
            hours = nil
        } else {
            guard let value = JSONValue.int64(options["limitHours"]), JSONValue.bool(options["limitHours"]) == nil else {
                return nil
            }
            hours = Int(value)
        }
        guard let limit = SessionRules.limit(
            hours, choices: data.limitChoicesHours, allowUntilStopped: data.allowUntilStopped)
        else { return nil }
        let nightFlag: Bool? = options["night"] == nil ? false : JSONValue.bool(options["night"])
        let listenOnlyFlag: Bool? = options["listenOnly"] == nil ? false : JSONValue.bool(options["listenOnly"])
        let beepFlag: Bool? = options["beepOnWake"] == nil ? false : JSONValue.bool(options["beepOnWake"])
        guard let night = nightFlag, let listenOnly = listenOnlyFlag, let beepOnWake = beepFlag else { return nil }
        let engine = options["commandEngine"] as? String ?? "auto"
        guard engine == "auto" || engine == "vosk" else { return nil }
        if let grammar = options["commandGrammar"], !(grammar is NSNull) {
            guard let object = grammar as? [String: Any],
                  JSONValue.int64(object["version"]) == Int64(data.grammarVersion),
                  object["model"] as? String == data.grammarModel,
                  object["language"] as? String == data.language.rawValue
            else { return nil }
        }
        return StartOptions(
            language: data.language, locale: locale, accountKey: accountKey, limit: limit, night: night,
            listenOnly: listenOnly, beepOnWake: beepOnWake)
    }
}

/// The session's locale (Android's LanguageTags.sessionLocale): pt-BR sessions use exactly `pt-BR`; English sessions an
/// English tag with a region (`en-US`, `en-GB`, `en-001`), never bare `en`. Display form.
public enum LanguageTags {
    public static func sessionLocale(language: WakeLanguageCode, locale: String) -> String? {
        let normal = locale.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "_", with: "-").lowercased()
        switch language {
        case .ptBR:
            return normal == "pt-br" ? "pt-BR" : nil
        case .en:
            let parts = normal.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
            guard parts.count == 2, parts[0] == "en" else { return nil }
            let region = parts[1]
            let letters = region.count == 2 && region.unicodeScalars.allSatisfy { $0.value >= 97 && $0.value <= 122 }
            let digits = region.count == 3 && region.unicodeScalars.allSatisfy { $0.value >= 48 && $0.value <= 57 }
            guard letters || digits else { return nil }
            return "en-\(region.uppercased())"
        }
    }
}

/// The session phases (`WakeStatus.phase`), as the page names them.
public enum Phase: String, Equatable {
    case off, starting, listening
    case wakeHeard = "wake_heard"
    case command
    case waitingPage = "waiting_page"
    case writing, answering, confirming, paused, stopped
}

public enum PauseReason: String, Equatable {
    /// The person's pause (the app, or "pausa a escuta" by voice).
    case user
    /// A call, Siri, an alarm, another app's audio (no reliable cause before the iOS 27 API, D8).
    case interrupted
}

public enum StopReason: String, Equatable, CaseIterable {
    case user, voice, limit, battery
    case signedOut = "signed_out"
    case accountSwitch = "account_switch"
    case consentRequired = "consent_required"
    case roleCannotLog = "role_cannot_log"
    case optedOut = "opted_out"
    case modelProblem = "model_problem"
    case microphoneDenied = "microphone_denied"
    case audioError = "audio_error"
    /// The core did not load, failed `selfCheck`, threw or hung (D3).
    case coreProblem = "core_problem"
    case error

    /// The reasons the page may give to `stop`.
    public static let fromPage: Set<StopReason> = [
        .user, .signedOut, .accountSwitch, .consentRequired, .roleCannotLog, .optedOut,
    ]
}

/// The session's last wake (`WakeStatus.lastWake`): the engine spelling, never speech.
public struct WakeMoment: Equatable {
    public let phrase: String
    public let confidence: Double
    public let partial: Bool
    /// Epoch ms of the end of the wake word.
    public let at: Int64
    public let screenLocked: Bool?

    public init(phrase: String, confidence: Double, partial: Bool, at: Int64, screenLocked: Bool?) {
        self.phrase = phrase
        self.confidence = confidence
        self.partial = partial
        self.at = at
        self.screenLocked = screenLocked
    }
}

/// `WakeStatus.meters`.
public struct Meters: Equatable {
    public let cpuMs: Int64?
    public let batteryPercent: Int?
    public let charging: Bool?
    public let rejectedWakes: Int?

    public init(cpuMs: Int64?, batteryPercent: Int?, charging: Bool?, rejectedWakes: Int?) {
        self.cpuMs = cpuMs
        self.batteryPercent = batteryPercent
        self.charging = charging
        self.rejectedWakes = rejectedWakes
    }
}

/// A bundled model's state (`WakeModelStatus` with `source: 'bundled'`).
public struct ModelStatus: Equatable {
    public let ready: Bool
    public let bytes: Int64

    public init(ready: Bool, bytes: Int64) {
        self.ready = ready
        self.bytes = bytes
    }
}

/// Everything `WakeStatus` carries on iOS.
public struct StatusFacts: Equatable {
    public var sessionId: String?
    public var accountKey: String?
    public var language: WakeLanguageCode?
    public var phase: Phase = .off
    public var pauseReason: PauseReason?
    public var stopReason: StopReason?
    public var since: Int64?
    public var sessionEndsAt: Int64?
    public var pausedUntil: Int64?
    public var listenOnly = false
    public var night = false
    public var running: Bool { phase != .off && phase != .stopped }
    public var missingWords: [String] = []
    /// Extra voice phrases dropped for a word the model lacks (design 53 5.3); nil when the session had no extra.
    public var extraDropped: Int?
    public var models: [WakeLanguageCode: ModelStatus] = [:]
    /// An offline voice of the session's language (`offline_voice`), tones only, or unknown (no session).
    public var voice: Bool?
    public var lastWake: WakeMoment?
    public var meters: Meters?
    /// The queue of the session's account (or of the page's, when no session runs).
    public var queueCount: Int?
    public var queueOldestSpokenAt: Int64?
    /// Tries to resume after an interruption, in this pause.
    public var resumeTries = 0
    /// The spotter's counters of the running session (N1), none with no session.
    public var diagnostic: SpotterDiagnostic?
    /// Stage 2, decision and confirmation counters of the running session (F1), sent inside `diagnostic` as `cycles`.
    public var cycleCounters: CycleCounters?
    /// The quality of the session's voice (never its name); nil with tones only or no session.
    public var voiceQuality: VoiceQuality?
    /// The session's "Beep when listening"; nil with no session.
    public var beepOnWake: Bool?
    /// The session's Live Activity (`LiveActivityState`); nil with no session.
    public var liveActivity: LiveActivityState?

    public init() {}
}

/// Where the session's Live Activity stands (design 51 T11), for the status and the report: codes only.
public enum LiveActivityState: String, Equatable {
    /// On the lock screen (the wake tone plays only with "Beep when listening").
    case showing
    /// iOS before 16.2: no activity, the wake tone plays.
    case unsupported
    /// Live Activities are turned off for Lotties in the phone's settings.
    case disabled
    /// The request failed (or the core gave no texts for it).
    case failed
    /// It was ended or dismissed, or reached Apple's 8 hours.
    case ended
}

public enum WakeWire {
    static func orNull<T>(_ value: T?) -> Any { value.map { $0 as Any } ?? NSNull() }

    public static func model(_ status: ModelStatus) -> [String: Any] {
        [
            "state": status.ready ? "ready" : "absent",
            "problem": NSNull(),
            "receivedBytes": NSNumber(value: status.ready ? status.bytes : 0),
            "totalBytes": NSNumber(value: status.bytes),
            "source": "bundled",
        ]
    }

    public static func status(_ facts: StatusFacts) -> [String: Any] {
        let reason: Any
        switch facts.phase {
        case .paused: reason = facts.pauseReason?.rawValue ?? "user"
        case .stopped: reason = facts.stopReason?.rawValue ?? "error"
        default: reason = NSNull()
        }
        var models: [String: Any] = [:]
        for language in WakeLanguageCode.allCases {
            models[language.rawValue] = model(facts.models[language] ?? ModelStatus(ready: false, bytes: 0))
        }
        let speech: String
        switch facts.voice {
        case .some(true): speech = "offline_voice"
        case .some(false): speech = "tones_only"
        case .none: speech = "unknown"
        }
        var queue: Any = NSNull()
        if let count = facts.queueCount {
            queue = [
                "count": NSNumber(value: count),
                "oldestSpokenAt": orNull(facts.queueOldestSpokenAt.map { NSNumber(value: $0) }),
            ] as [String: Any]
        }
        var fields: [String: Any] = [
            "available": true,
            "sessionId": orNull(facts.sessionId),
            "accountKey": orNull(facts.accountKey),
            "language": orNull(facts.language?.rawValue),
            "phase": facts.phase.rawValue,
            "reason": reason,
            "since": orNull(facts.since.map { NSNumber(value: $0) }),
            "sessionEndsAt": orNull(facts.sessionEndsAt.map { NSNumber(value: $0) }),
            "pausedUntil": orNull(facts.phase == .paused ? facts.pausedUntil.map { NSNumber(value: $0) } : nil),
            "listenOnly": facts.listenOnly,
            "night": facts.night,
            "commandEngine": facts.running ? "vosk" as Any : NSNull(),
            "noisy": false,
            "missingWords": facts.missingWords,
            "models": models,
            "speech": speech,
            "lastWake": facts.lastWake.map(wakeMoment) ?? NSNull(),
            "meters": facts.meters.map(meters) ?? NSNull(),
            "queue": queue,
            "resumeTries": NSNumber(value: facts.resumeTries),
            "diagnostic": facts.diagnostic.map { diagnostic($0, cycles: facts.cycleCounters) } ?? NSNull(),
        ]
        // Additive (design 53): only a session that had extra voice phrases reports it.
        if let dropped = facts.extraDropped { fields["extraDropped"] = NSNumber(value: dropped) }
        // Additive (design 51 T11): the voice's quality, the beep setting and the Live Activity of a session.
        if let quality = facts.voiceQuality { fields["voiceQuality"] = quality.rawValue }
        if let beep = facts.beepOnWake { fields["beepOnWake"] = beep }
        if let activity = facts.liveActivity { fields["liveActivity"] = activity.rawValue }
        return fields
    }

    /// `WakeStatus.diagnostic` (N1): counters in ms and counts, the input level in whole dBFS (null: no audio in the
    /// last 5 s), the stall flag and the audio session mode. Numbers and codes only.
    static func diagnostic(_ value: SpotterDiagnostic, cycles: CycleCounters? = nil) -> Any {
        var fields: [String: Any] = [
            "sessionMs": NSNumber(value: value.sessionMs),
            "spotterFedMs": NSNumber(value: value.spotterFedMs),
            "lastSpotFeedAtMs": orNull(value.lastSpotFeedAtMs.map { NSNumber(value: $0) }),
            "spotArms": NSNumber(value: value.spotArms),
            "audioFedMs": NSNumber(value: value.audioFedMs),
            "audioChunks": NSNumber(value: value.audioChunks),
            "silentChunks": NSNumber(value: value.silentChunks),
            "inputPeakDb": orNull(value.inputPeakDb.map { NSNumber(value: $0) }),
            "inputRmsDb": orNull(value.inputRmsDb.map { NSNumber(value: $0) }),
            "spotterPartials": NSNumber(value: value.spotterPartials),
            "spotterFinals": NSNumber(value: value.spotterFinals),
            "rejectedWakes": NSNumber(value: value.rejectedWakes),
            "stalled": value.stalled,
            "audioMode": value.audioMode.rawValue,
        ]
        // F1 (additive): codes and counts of stage 2, the core's decisions and the yes/no stage.
        if let cycles {
            fields["cycles"] = cycles.dictionary.mapValues { NSNumber(value: $0) }
        }
        return fields
    }

    static func wakeMoment(_ moment: WakeMoment) -> Any {
        [
            "phrase": moment.phrase,
            "confidence": NSNumber(value: moment.confidence),
            "partial": moment.partial,
            "at": NSNumber(value: moment.at),
            "screenLocked": orNull(moment.screenLocked),
        ] as [String: Any]
    }

    static func meters(_ meters: Meters) -> Any {
        [
            "cpuMs": orNull(meters.cpuMs.map { NSNumber(value: $0) }),
            "batteryPercent": orNull(meters.batteryPercent.map { NSNumber(value: $0) }),
            "charging": orNull(meters.charging),
            "rejectedWakes": orNull(meters.rejectedWakes.map { NSNumber(value: $0) }),
        ] as [String: Any]
    }

    /// `WakeLastStop`, or NSNull.
    public static func lastStop(_ stop: (stoppedAt: Int64, reason: String)?) -> Any {
        guard let stop else { return NSNull() }
        return ["stoppedAt": NSNumber(value: stop.stoppedAt), "reason": stop.reason] as [String: Any]
    }

    /// `WakePermissions`: the microphone's state; notifications are not used on iOS (`granted`).
    public static func permissions(microphone: String) -> [String: Any] {
        ["microphone": microphone, "notifications": "granted"]
    }
}

/// `wakeWriteSnapshot` (17.3.2): native stores the page's text as it is, but only a snapshot of that account key, so a
/// wrong or foreign file never reaches the core under this account's name. The core reads it strictly
/// (`wakeSnapshotOf`); this is the envelope check: one JSON object, `format` `lotties-wake-snapshot`, `version` 1,
/// `accountKey` the call's.
public enum SnapshotText {
    public static let format = "lotties-wake-snapshot"

    public static func isSnapshot(_ text: String, of accountKey: String) -> Bool {
        guard AccountKey.isValid(accountKey), let members = RawJSON.members(text) else { return false }
        var values: [String: String] = [:]
        for member in members { values[member.key] = member.raw }
        guard values["format"] == JSONText.string(format), values["version"] == "1",
              let key = values["accountKey"], RawJSON.JSONScanner.decodeString(key) == accountKey
        else { return false }
        return true
    }
}
