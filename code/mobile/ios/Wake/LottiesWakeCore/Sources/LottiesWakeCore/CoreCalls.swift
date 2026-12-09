import Foundation

// The calls native makes to the TypeScript core in JavaScriptCore (docs/design/51-wake-word.md 17.3.3 and 17.6):
// `globalThis.LottiesWakeCore.call(name, inputJson)` -> `{"ok":true,"value":...}` or `{"ok":false,"error":...}`.
// The inputs are built here as text (the snapshot, the queue and the pending question go in byte for byte, checked to be
// one JSON value each), and the answers are read here strictly: native appends only an entry the core returned whose id
// is the utterance's, removes only a lower-case id, and treats anything else as a core error (fail closed). Native never
// interprets a command. Nothing here logs; recognised text and sentences stay in memory. Pure.

/// A session language of the core.
public enum WakeLanguageCode: String, CaseIterable, Equatable {
    case ptBR = "pt-BR"
    case en
}

/// `call('wakeData', {language})`: everything native needs of a language, from the committed data.
public struct CoreWakeData: Equatable {
    public let language: WakeLanguageCode
    public let locale: String
    public let wakePhrases: [String]
    public let distractors: [String]
    public let unk: String
    public let confidenceMin: Double
    public let yes: [String]
    public let no: [String]
    public let listenMs: Int
    public let selfWake: [String]
    public let commandStartWindowMs: Int
    public let toneAfterSilenceMs: Int
    public let afterToneWindowMs: Int
    public let commandMaxMs: Int
    public let pauseMinutes: Int
    public let limitChoicesHours: [Int]
    public let allowUntilStopped: Bool
    public let stopBelowBatteryPercent: Int
    public let grammarVersion: Int
    public let grammarModel: String
    public let grammarPhrases: [String]
    public let modelName: String
    public let modelSha256: String?
    public let modelBytes: Int64
    public let notConfirmed: String
    public let openApp: String
    public let checkInApp: String
    /// Night mode's notification when a question could not be asked; nil when the core has none (an older core).
    public let notLoggedNight: String?
    /// The voice phrases' grammar (`commandGrammar.extra`, docs/design/53-voice-synonym-catalog.md 5.3): their version,
    /// nil without any. An `extra` that is not one is ignored (never a reason to stop: the committed grammar serves).
    public var extraPhrasesVersion: Int? = nil
    /// Its phrases, none without any. `VoskStages` drops each one with a word the model lacks (`GrammarExtras`).
    public var extraPhrases: [String] = []
    /// The Live Activity's fixed texts (design 51 T11); nil from an older core (no activity: the wake tone plays).
    public var activity: ActivityTexts? = nil

    /// The spotter's grammar: the wake phrases, `[unk]` and the distractors.
    public var wakeGrammar: [String] { wakePhrases + [unk] + distractors }

    /// The yes/no grammar (Android's): the yes and no words, `[unk]` and the distractors.
    public var confirmGrammar: [String] { yes + no + [unk] + distractors }

    public var confirmWords: [String] { yes + no }

    /// Reads the `value` of a `wakeData` answer (its raw text); nil when anything is missing or of the wrong type.
    public static func read(_ raw: String) -> CoreWakeData? {
        guard let value = JSONValue.object(raw) else { return nil }
        func strings(_ any: Any?) -> [String]? {
            guard let list = any as? [Any] else { return nil }
            let texts = list.compactMap { $0 as? String }
            return texts.count == list.count ? texts : nil
        }
        func int(_ any: Any?) -> Int? { JSONValue.int64(any).map { Int($0) } }
        func ints(_ any: Any?) -> [Int]? {
            guard let list = any as? [Any] else { return nil }
            let numbers = list.compactMap { int($0) }
            return numbers.count == list.count ? numbers : nil
        }
        guard let languageText = value["language"] as? String, let language = WakeLanguageCode(rawValue: languageText),
              let locale = value["locale"] as? String,
              let wake = value["wake"] as? [String: Any],
              let phrases = strings(wake["phrases"]), !phrases.isEmpty,
              let distractors = strings(wake["distractors"]),
              let unk = wake["unk"] as? String, unk == VoskResults.unk,
              let confidenceMin = JSONValue.double(wake["confidenceMin"]), confidenceMin > 0, confidenceMin <= 1,
              let confirm = value["confirm"] as? [String: Any],
              let yes = strings(confirm["yes"]), !yes.isEmpty, let no = strings(confirm["no"]), !no.isEmpty,
              let listenMs = int(confirm["listenMs"]), listenMs > 0,
              let selfWake = strings(value["selfWake"]), !selfWake.isEmpty,
              let timings = value["timings"] as? [String: Any],
              let startWindow = int(timings["commandStartWindowMs"]),
              let toneAfter = int(timings["toneAfterSilenceMs"]),
              let afterTone = int(timings["afterToneWindowMs"]),
              let commandMax = int(timings["commandMaxMs"]), commandMax > 0,
              let pauseMinutes = int(timings["pauseMinutes"]), pauseMinutes > 0,
              let session = value["session"] as? [String: Any],
              let choices = ints(session["limitChoicesHours"]),
              let untilStopped = RawJSON.bool(RawJSON.member(raw, path: ["session", "allowUntilStopped"])),
              let floor = int(session["stopBelowBatteryPercent"]),
              let grammar = value["commandGrammar"] as? [String: Any],
              let grammarVersion = int(grammar["version"]),
              let grammarModel = grammar["model"] as? String,
              grammar["language"] as? String == languageText,
              let grammarPhrases = strings(grammar["phrases"]), grammarPhrases.contains(unk),
              let pin = value["modelPin"] as? [String: Any],
              let modelName = pin["name"] as? String, modelName == grammarModel,
              let modelBytes = JSONValue.int64(pin["bytes"]),
              let sentences = value["sentences"] as? [String: Any],
              let notConfirmed = sentences["notConfirmed"] as? String,
              let openApp = sentences["openApp"] as? String,
              let checkInApp = sentences["checkInApp"] as? String
        else { return nil }
        var data = CoreWakeData(
            language: language, locale: locale, wakePhrases: phrases, distractors: distractors, unk: unk,
            confidenceMin: confidenceMin, yes: yes, no: no, listenMs: listenMs, selfWake: selfWake,
            commandStartWindowMs: startWindow, toneAfterSilenceMs: toneAfter, afterToneWindowMs: afterTone,
            commandMaxMs: commandMax, pauseMinutes: pauseMinutes, limitChoicesHours: choices,
            allowUntilStopped: untilStopped, stopBelowBatteryPercent: floor, grammarVersion: grammarVersion,
            grammarModel: grammarModel, grammarPhrases: grammarPhrases, modelName: modelName,
            modelSha256: pin["sha256"] as? String, modelBytes: modelBytes, notConfirmed: notConfirmed,
            openApp: openApp, checkInApp: checkInApp, notLoggedNight: sentences["notLoggedNight"] as? String)
        if let extra = GrammarExtras.read(grammar["extra"], base: grammarPhrases, unk: unk) {
            data.extraPhrasesVersion = extra.version
            data.extraPhrases = extra.phrases
        }
        data.activity = ActivityTexts.read(value["activity"])
        return data
    }
}

/// What the core decided (17.3.3), as native needs it.
public enum CoreDecision: Equatable {
    case ignored
    case info(code: String, speech: String)
    case refused(code: String, speech: String)
    case control(pause: Bool, speech: String)
    /// A tier A write (from `decide`) or a confirmed one (from `confirm`): append this entry (its raw text).
    case append(code: String, entry: String, speech: String)
    /// An undo of a queued, unwritten entry, confirmed: remove that id.
    case remove(code: String, id: String, speech: String)
    /// Tier B: speak the question; `pending` (raw text) goes back to `confirm` after a yes.
    case ask(code: String, speech: String, pending: String)
}

/// Building the inputs and reading the answers.
public enum CoreCalls {
    /// The value of an answer: `.value(raw text)`, or `.failed(code)` (`bad_input`, `unknown_entry`, `exception`, or
    /// `unreadable` when the answer is not one).
    public enum Answer: Equatable {
        case value(String)
        case failed(String)
    }

    public static func answer(_ output: String) -> Answer {
        guard let members = RawJSON.members(output) else { return .failed("unreadable") }
        let values = Dictionary(members.map { ($0.key, $0.raw) }, uniquingKeysWith: { first, _ in first })
        if values["ok"] == "true", members.count == 2, let value = values["value"] { return .value(value) }
        if values["ok"] == "false", let error = values["error"], let code = RawJSON.JSONScanner.decodeString(error),
           ["bad_input", "unknown_entry", "exception"].contains(code) {
            return .failed(code)
        }
        return .failed("unreadable")
    }

    /// A snapshot or queue file's text as an input member: the text itself when it is exactly one JSON value, else
    /// null (the core then answers `no_snapshot`; an unreadable queue never reaches here).
    static func embedded(_ text: String?) -> String {
        guard let text, RawJSON.isSingleValue(text) else { return JSONText.null }
        return text.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// `decide`: the utterance's alternatives (memory only), its id (lower case) and spoken moment, the two files and
    /// the ids in flight.
    public static func decideInput(
        language: WakeLanguageCode, nowMs: Int64, accountKey: String, utteranceId: String, spokenAt: Int64,
        alternatives: [String], snapshot: String?, queue: String?, inFlight: [String]
    ) -> String {
        let texts = Array(alternatives.prefix(10))
        let utterance = JSONText.object([
            ("id", JSONText.string(utteranceId.lowercased())),
            ("spokenAt", JSONText.int(spokenAt)),
            ("alternatives", JSONText.strings(texts)),
            // Vosk n-best scores are not probabilities: none is reported (as Android).
            ("confidences", JSONText.array(texts.map { _ in JSONText.null })),
        ])
        return JSONText.object([
            ("language", JSONText.string(language.rawValue)),
            ("nowMs", JSONText.int(nowMs)),
            ("accountKey", JSONText.string(accountKey)),
            ("utterance", utterance),
            ("snapshot", embedded(snapshot)),
            ("queue", embedded(queue)),
            ("inFlight", JSONText.strings(inFlight.map { $0.lowercased() })),
        ])
    }

    /// `confirmation`: the yes/no stage's text as Vosk gave it (`[unk]` kept) and its lowest word confidence; no words
    /// at all is an empty list (`none`).
    public static func confirmationInput(language: WakeLanguageCode, rawText: String, lowestConfidence: Double?) -> String {
        let text = rawText.trimmingCharacters(in: .whitespaces)
        let alternatives = text.isEmpty ? [] : [text]
        let confidences = text.isEmpty ? [] : [lowestConfidence.map(JSONText.double) ?? JSONText.null]
        return JSONText.object([
            ("language", JSONText.string(language.rawValue)),
            ("alternatives", JSONText.strings(alternatives)),
            ("confidences", JSONText.array(confidences)),
        ])
    }

    /// `confirm`, only after a yes: the pending question as the core returned it, the files as they are now.
    public static func confirmInput(
        language: WakeLanguageCode, nowMs: Int64, accountKey: String, pending: String, snapshot: String?,
        queue: String?, inFlight: [String]
    ) -> String? {
        guard RawJSON.isSingleValue(pending) else { return nil }
        return JSONText.object([
            ("language", JSONText.string(language.rawValue)),
            ("nowMs", JSONText.int(nowMs)),
            ("accountKey", JSONText.string(accountKey)),
            ("pending", pending.trimmingCharacters(in: .whitespacesAndNewlines)),
            ("snapshot", embedded(snapshot)),
            ("queue", embedded(queue)),
            ("inFlight", JSONText.strings(inFlight.map { $0.lowercased() })),
        ])
    }

    /// `wakeData`: the language, and the snapshot's voice phrases member (design 53 5.3) when the snapshot has one that
    /// is exactly one JSON value; the core checks it (shape, its own build) and ignores anything else.
    public static func wakeDataInput(_ language: WakeLanguageCode, snapshot: String? = nil) -> String {
        var members = [("language", JSONText.string(language.rawValue))]
        if let snapshot, let phrases = RawJSON.member(snapshot, path: ["phrases"]), RawJSON.isSingleValue(phrases) {
            members.append(("phrases", phrases.trimmingCharacters(in: .whitespacesAndNewlines)))
        }
        return JSONText.object(members)
    }

    /// A `decide` or `confirm` answer, checked: an `append` must carry an entry of this utterance and account, an `ask`
    /// a pending question of this utterance, a `remove` a lower-case id. `fromConfirm`: only `write` and `refused` are
    /// expected. Nil: a core error (the refusal tone and `openApp`).
    public static func decision(
        _ output: String, utteranceId: String, accountKey: String, fromConfirm: Bool = false
    ) -> CoreDecision? {
        guard case .value(let raw) = answer(output), let value = JSONValue.object(raw),
              let kind = value["kind"] as? String
        else { return nil }
        let id = utteranceId.lowercased()
        let code = value["code"] as? String ?? ""
        let speech = value["speech"] as? String
        switch kind {
        case "ignored":
            return fromConfirm ? nil : .ignored
        case "info":
            guard !fromConfirm, let speech else { return nil }
            return .info(code: code, speech: speech)
        case "refused":
            guard let speech else { return nil }
            return .refused(code: code, speech: speech)
        case "control":
            guard !fromConfirm, let speech, let control = value["control"] as? String,
                  control == "pause" || control == "stop"
            else { return nil }
            return .control(pause: control == "pause", speech: speech)
        case "write":
            guard let speech, let apply = value["apply"] as? [String: Any], let op = apply["op"] as? String else {
                return nil
            }
            if op == "append" {
                guard let entry = RawJSON.member(raw, path: ["apply", "entry"]),
                      let parsed = QueueEntryText(raw: entry), parsed.id == id, parsed.account == accountKey
                else { return nil }
                return .append(code: code, entry: parsed.raw, speech: speech)
            }
            if op == "remove" {
                guard fromConfirm, let target = apply["id"] as? String, JSONValue.isLowerUUID(target) else {
                    return nil
                }
                return .remove(code: code, id: target, speech: speech)
            }
            return nil
        case "ask":
            guard !fromConfirm, let speech, let pending = RawJSON.member(raw, path: ["pending"]),
                  let pendingObject = JSONValue.object(pending), pendingObject["id"] as? String == id
            else { return nil }
            return .ask(code: code, speech: speech, pending: pending)
        default:
            return nil
        }
    }

    /// The short label a `write` or `ask` answer may carry for the Live Activity (design 51 T11, e.g. "Mamadeira 120 ml"):
    /// one line of the core's own text, never what was heard. Nil when absent, empty, too long or on several lines.
    public static func label(_ output: String) -> String? {
        guard case .value(let raw) = answer(output), let value = JSONValue.object(raw),
              let kind = value["kind"] as? String, kind == "write" || kind == "ask",
              let label = value["label"] as? String
        else { return nil }
        let line = label.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !line.isEmpty, line.count <= 80, !line.contains(where: { $0.isNewline }) else { return nil }
        return line
    }

    /// A `confirmation` answer.
    public static func confirmation(_ output: String) -> ConfirmAnswer? {
        guard case .value(let raw) = answer(output), let value = JSONValue.object(raw),
              let text = value["answer"] as? String
        else { return nil }
        return ConfirmAnswer(rawValue: text)
    }

    /// A `selfCheck` answer: true only for `{ok: true, problems: []}`.
    public static func selfCheckPassed(_ output: String) -> Bool {
        guard case .value(let raw) = answer(output) else { return false }
        return RawJSON.bool(RawJSON.member(raw, path: ["ok"])) == true
            && RawJSON.member(raw, path: ["problems"]).flatMap(RawJSON.elements)?.isEmpty == true
    }

    /// A `version` answer: the formats native writes and reads must be version 1.
    public static func versionMatches(_ output: String) -> Bool {
        guard case .value(let raw) = answer(output), let value = JSONValue.object(raw) else { return false }
        return JSONValue.int64(value["core"]) == 1 && JSONValue.int64(value["snapshotFormat"]) == 1
            && JSONValue.int64(value["queueFormat"]) == 1
    }

    /// A `wakeData` answer for `language`.
    public static func wakeData(_ output: String, language: WakeLanguageCode) -> CoreWakeData? {
        guard case .value(let raw) = answer(output), let data = CoreWakeData.read(raw), data.language == language
        else { return nil }
        return data
    }
}

/// The answer of the yes/no stage.
public enum ConfirmAnswer: String, Equatable {
    case yes, no
    /// Not a clear yes or no (silence, a weak yes, a yes with other words). Not named `none`, which reads as nil.
    case nothing = "none"
}
