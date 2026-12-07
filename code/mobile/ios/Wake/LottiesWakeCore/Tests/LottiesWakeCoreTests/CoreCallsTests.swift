import Foundation
import XCTest
@testable import LottiesWakeCore

/// The core's inputs and answers (17.3.3, 17.6): inputs built as text with the files embedded byte for byte, answers
/// read strictly, `wakeData` read from a fixture made the way wakeCore.ts makes it from the repository's data.
final class CoreCallsTests: XCTestCase {
    static let key = QueueStoreTests.key
    static let utterance = QueueStoreTests.id(7)

    /// `call('wakeData', ...)` as wakeCore.ts `wakeData` builds it (the sentences from the catalogs).
    static func wakeDataAnswer(_ code: String) throws -> String {
        let language = try RepoData.language(code)
        let configName = code == "en" ? "wakeConfig.en.json" : "wakeConfig.json"
        let config = try XCTUnwrap(JSONValue.object(String(decoding: try Data(contentsOf: RepoData.handsFree(configName)), as: UTF8.self)))
        let wake = try XCTUnwrap(config["wake"] as? [String: Any])
        let command = try XCTUnwrap(config["command"] as? [String: Any])
        let session = try XCTUnwrap(config["session"] as? [String: Any])
        let confirm = try XCTUnwrap(config["confirm"] as? [String: Any])
        let grammar = String(decoding: try Data(contentsOf: RepoData.handsFree(
            code == "en" ? "commandGrammar.en.json" : "commandGrammar.json")), as: UTF8.self)
        let pinText = String(decoding: try Data(contentsOf: RepoData.handsFree(
            code == "en" ? "wakeModel.en.json" : "wakeModel.json")), as: UTF8.self)
        let pin = try XCTUnwrap(JSONValue.object(pinText))
        func int(_ value: Any?) throws -> String { JSONText.int(try XCTUnwrap(JSONValue.int64(value))) }
        let choices = try XCTUnwrap(session["limitChoicesHours"] as? [Any]).compactMap { JSONValue.int64($0) }
        let untilStopped = try XCTUnwrap(RawJSON.member(
            String(decoding: try Data(contentsOf: RepoData.handsFree(configName)), as: UTF8.self),
            path: ["session", "allowUntilStopped"]))
        let value = JSONText.object([
            ("language", JSONText.string(code)),
            ("locale", JSONText.string(code == "en" ? "en-US" : "pt-BR")),
            ("wake", JSONText.object([
                ("phrases", JSONText.strings(language.phrases)),
                ("distractors", JSONText.strings(language.distractors)),
                ("unk", JSONText.string("[unk]")),
                ("confidenceMin", JSONText.double(try XCTUnwrap(JSONValue.double(wake["confidenceMin"])))),
            ])),
            ("confirm", JSONText.object([
                ("yes", JSONText.strings(language.yes)),
                ("no", JSONText.strings(language.no)),
                ("listenMs", try int(confirm["listenMs"])),
            ])),
            ("selfWake", JSONText.strings(language.selfWake)),
            ("timings", JSONText.object([
                ("commandStartWindowMs", try int(wake["commandStartWindowMs"])),
                ("toneAfterSilenceMs", try int(wake["toneAfterSilenceMs"])),
                ("afterToneWindowMs", try int(wake["afterToneWindowMs"])),
                ("commandMaxMs", try int(command["maxMs"])),
                ("pauseMinutes", try int(session["pauseMinutes"])),
            ])),
            ("session", JSONText.object([
                ("limitChoicesHours", JSONText.array(choices.map(JSONText.int))),
                ("allowUntilStopped", untilStopped),
                ("stopBelowBatteryPercent", try int(session["stopBelowBatteryPercent"])),
            ])),
            ("commandGrammar", grammar.trimmingCharacters(in: .whitespacesAndNewlines)),
            ("modelPin", JSONText.object([
                ("name", JSONText.string(try XCTUnwrap(pin["name"] as? String))),
                ("sha256", JSONText.string(try XCTUnwrap(pin["sha256"] as? String))),
                ("bytes", try int(pin["bytes"])),
            ])),
            ("sentences", JSONText.object([
                ("notConfirmed", JSONText.string(code == "en" ? "Okay, I didn't log it." : "Não anotei.")),
                ("openApp", JSONText.string(code == "en"
                    ? "Sorry, I couldn't log that right now. Please open the app."
                    : "Não consegui anotar agora. Abra o aplicativo.")),
                ("checkInApp", JSONText.string(code == "en"
                    ? "Please check the app to see if it was logged." : "Confira no aplicativo se foi anotado.")),
                ("notLoggedNight", JSONText.string(code == "en"
                    ? "Nothing logged: in night mode I can't ask you to confirm. Please log it in the app."
                    : "Nada anotado: no modo noturno não posso pedir confirmação. Anote no aplicativo.")),
            ])),
        ])
        return JSONText.object([("ok", "true"), ("value", value)])
    }

    static func wakeData(_ code: String) throws -> CoreWakeData {
        let language = try XCTUnwrap(WakeLanguageCode(rawValue: code))
        return try XCTUnwrap(CoreCalls.wakeData(try wakeDataAnswer(code), language: language))
    }

    func testReadsWakeDataOfBothLanguages() throws {
        let pt = try Self.wakeData("pt-BR")
        XCTAssertEqual(pt.wakePhrases.first, "lotes")
        XCTAssertEqual(pt.yes, ["sim", "pode", "confirmo"])
        XCTAssertEqual(pt.confirmGrammar.prefix(4), ["sim", "pode", "confirmo", "não"])
        XCTAssertTrue(pt.confirmGrammar.contains("[unk]"))
        XCTAssertEqual(pt.grammarModel, "vosk-model-small-pt-0.3")
        XCTAssertEqual(pt.listenMs, 4_000)
        XCTAssertTrue(pt.grammarPhrases.contains("[unk]"))
        let en = try Self.wakeData("en")
        XCTAssertEqual(en.wakeGrammar.prefix(5), ["lottie", "lot ease", "hey lottie", "ask lottie", "[unk]"])
        XCTAssertTrue(en.allowUntilStopped)
        XCTAssertEqual(pt.notLoggedNight, "Nada anotado: no modo noturno não posso pedir confirmação. Anote no aplicativo.")
        XCTAssertEqual(MachineSettings(pt).notLoggedNight, pt.notLoggedNight)
        // Another language's answer is not this one's.
        XCTAssertNil(CoreCalls.wakeData(try Self.wakeDataAnswer("en"), language: .ptBR))
        XCTAssertNil(CoreCalls.wakeData(#"{"ok":true,"value":{"language":"en"}}"#, language: .en))
    }

    func testTheDecideInputEmbedsTheFilesAsTheyAre() throws {
        let snapshot = #"{"format":"lotties-wake-snapshot","version":1,"n":38.50}"#
        let input = CoreCalls.decideInput(
            language: .ptBR, nowMs: 1_764_561_001_000, accountKey: Self.key,
            utteranceId: Self.utterance.uppercased(), spokenAt: 1_764_561_000_000,
            alternatives: ["acaba de dormir", "a \"b\""], snapshot: snapshot, queue: nil, inFlight: [Self.utterance])
        XCTAssertTrue(RawJSON.isSingleValue(input))
        XCTAssertEqual(RawJSON.member(input, path: ["snapshot"]), snapshot)
        XCTAssertEqual(RawJSON.member(input, path: ["queue"]), "null")
        XCTAssertEqual(RawJSON.member(input, path: ["utterance", "id"]), JSONText.string(Self.utterance))
        XCTAssertEqual(RawJSON.member(input, path: ["utterance", "confidences"]), "[null,null]")
        let parsed = try XCTUnwrap(JSONValue.object(input))
        XCTAssertEqual((parsed["utterance"] as? [String: Any])?["alternatives"] as? [String], ["acaba de dormir", "a \"b\""])
        XCTAssertEqual(parsed["inFlight"] as? [String], [Self.utterance])
        // A snapshot that is not one value cannot add members: it goes in as null.
        let smuggled = CoreCalls.decideInput(
            language: .en, nowMs: 1, accountKey: Self.key, utteranceId: Self.utterance, spokenAt: 1,
            alternatives: ["x"], snapshot: #"1, "accountKey":"other""#, queue: nil, inFlight: [])
        XCTAssertEqual(RawJSON.member(smuggled, path: ["snapshot"]), "null")
        XCTAssertEqual(RawJSON.member(smuggled, path: ["accountKey"]), JSONText.string(Self.key))
    }

    func testTheConfirmationInput() {
        XCTAssertEqual(
            CoreCalls.confirmationInput(language: .ptBR, rawText: "sim [unk]", lowestConfidence: 0.76),
            #"{"language":"pt-BR","alternatives":["sim [unk]"],"confidences":[0.76]}"#)
        XCTAssertEqual(
            CoreCalls.confirmationInput(language: .en, rawText: "", lowestConfidence: nil),
            #"{"language":"en","alternatives":[],"confidences":[]}"#)
        XCTAssertNil(CoreCalls.confirmInput(
            language: .en, nowMs: 1, accountKey: Self.key, pending: "{", snapshot: nil, queue: nil, inFlight: []))
    }

    func testReadsAnswers() {
        XCTAssertEqual(CoreCalls.answer(#"{"ok":false,"error":"bad_input"}"#), .failed("bad_input"))
        XCTAssertEqual(CoreCalls.answer(#"{"ok":false,"error":"something else"}"#), .failed("unreadable"))
        XCTAssertEqual(CoreCalls.answer("undefined"), .failed("unreadable"))
        XCTAssertEqual(CoreCalls.answer(#"{"ok":true,"value":{"a":1}}"#), .value(#"{"a":1}"#))
        XCTAssertTrue(CoreCalls.selfCheckPassed(#"{"ok":true,"value":{"ok":true,"problems":[]}}"#))
        XCTAssertFalse(CoreCalls.selfCheckPassed(#"{"ok":true,"value":{"ok":false,"problems":["time"]}}"#))
        XCTAssertTrue(CoreCalls.versionMatches(
            #"{"ok":true,"value":{"core":1,"snapshotFormat":1,"queueFormat":1,"bundle":"abc"}}"#))
        XCTAssertFalse(CoreCalls.versionMatches(
            #"{"ok":true,"value":{"core":2,"snapshotFormat":1,"queueFormat":1,"bundle":"abc"}}"#))
        XCTAssertEqual(CoreCalls.confirmation(#"{"ok":true,"value":{"answer":"yes"}}"#), .yes)
        XCTAssertEqual(CoreCalls.confirmation(#"{"ok":true,"value":{"answer":"none"}}"#), .nothing)
        XCTAssertNil(CoreCalls.confirmation(#"{"ok":true,"value":{"answer":"maybe"}}"#))
    }

    private func write(_ entry: String) -> String {
        #"{"ok":true,"value":{"kind":"write","code":"sleep_started","apply":{"op":"append","entry":\#(entry)},"speech":"Anotado."}}"#
    }

    func testReadsDecisions() throws {
        let entry = QueueStoreTests.entry(7)
        XCTAssertEqual(
            CoreCalls.decision(write(entry), utteranceId: Self.utterance.uppercased(), accountKey: Self.key),
            .append(code: "sleep_started", entry: entry, speech: "Anotado."))
        // Another utterance's or another account's entry is a core error.
        XCTAssertNil(CoreCalls.decision(write(QueueStoreTests.entry(8)), utteranceId: Self.utterance, accountKey: Self.key))
        XCTAssertNil(CoreCalls.decision(
            write(QueueStoreTests.entry(7, account: QueueStoreTests.other)), utteranceId: Self.utterance,
            accountKey: Self.key))
        XCTAssertEqual(
            CoreCalls.decision(#"{"ok":true,"value":{"kind":"ignored"}}"#, utteranceId: Self.utterance, accountKey: Self.key),
            .ignored)
        XCTAssertEqual(
            CoreCalls.decision(
                #"{"ok":true,"value":{"kind":"refused","code":"no_snapshot","speech":"Abra o aplicativo."}}"#,
                utteranceId: Self.utterance, accountKey: Self.key),
            .refused(code: "no_snapshot", speech: "Abra o aplicativo."))
        XCTAssertEqual(
            CoreCalls.decision(
                #"{"ok":true,"value":{"kind":"control","control":"pause","speech":"Pausada."}}"#,
                utteranceId: Self.utterance, accountKey: Self.key),
            .control(pause: true, speech: "Pausada."))
        let pending = #"{"v":1,"id":"\#(Self.utterance)","language":"pt-BR","spokenAt":1764561000000,"babyId":"b1","command":{"kind":"sleep_start"},"plan":{"writes":[],"outcome":{}},"asked":["always_ask"],"undoQueued":null}"#
        let ask = #"{"ok":true,"value":{"kind":"ask","code":"sleep_started","speech":"Diga sim para anotar.","pending":\#(pending)}}"#
        XCTAssertEqual(
            CoreCalls.decision(ask, utteranceId: Self.utterance, accountKey: Self.key),
            .ask(code: "sleep_started", speech: "Diga sim para anotar.", pending: pending))
        XCTAssertNil(CoreCalls.decision(ask, utteranceId: QueueStoreTests.id(8), accountKey: Self.key))
        XCTAssertNil(CoreCalls.decision(ask, utteranceId: Self.utterance, accountKey: Self.key, fromConfirm: true))
        let remove = #"{"ok":true,"value":{"kind":"write","code":"undone","apply":{"op":"remove","id":"\#(QueueStoreTests.id(3))"},"speech":"Desfeito."}}"#
        XCTAssertEqual(
            CoreCalls.decision(remove, utteranceId: Self.utterance, accountKey: Self.key, fromConfirm: true),
            .remove(code: "undone", id: QueueStoreTests.id(3), speech: "Desfeito."))
        XCTAssertNil(
            CoreCalls.decision(remove, utteranceId: Self.utterance, accountKey: Self.key),
            "decide never removes: only a confirmed undo does")
        XCTAssertNil(CoreCalls.decision(#"{"ok":false,"error":"exception"}"#, utteranceId: Self.utterance, accountKey: Self.key))
        XCTAssertNil(CoreCalls.decision(#"{"ok":true,"value":{"kind":"info"}}"#, utteranceId: Self.utterance, accountKey: Self.key))
    }

    func testStartOptions() throws {
        let pt = try Self.wakeData("pt-BR")
        let en = try Self.wakeData("en")
        let base: [String: Any] = [
            "language": "pt-BR", "locale": "pt-BR", "accountKey": Self.key, "limitHours": 2, "night": false,
            "listenOnly": false, "commandEngine": "auto", "commandGrammar": NSNull(),
        ]
        XCTAssertEqual(StartOptions.language(of: base), .ptBR)
        let read = try XCTUnwrap(StartOptions.read(base, data: pt))
        XCTAssertEqual(read.limit, .until(ms: 7_200_000))
        XCTAssertEqual(read.locale, "pt-BR")
        func with(_ key: String, _ value: Any) -> [String: Any] {
            var copy = base
            copy[key] = value
            return copy
        }
        XCTAssertEqual(StartOptions.read(with("limitHours", NSNull()), data: pt)?.limit, .untilStopped)
        XCTAssertNil(StartOptions.read(with("limitHours", 3), data: pt))
        XCTAssertNil(StartOptions.read(with("commandEngine", "system"), data: pt), "no system recogniser on iOS")
        XCTAssertNotNil(StartOptions.read(with("commandEngine", "vosk"), data: pt))
        XCTAssertNil(StartOptions.read(with("locale", "pt-PT"), data: pt))
        XCTAssertNil(StartOptions.read(with("accountKey", "me@example.com"), data: pt))
        XCTAssertNil(StartOptions.read(base, data: en), "the options' language must be the data's")
        let grammar: [String: Any] = [
            "version": pt.grammarVersion, "model": pt.grammarModel, "language": "pt-BR", "phrases": ["lotes", "[unk]"],
        ]
        XCTAssertNotNil(StartOptions.read(with("commandGrammar", grammar), data: pt))
        var older = grammar
        older["version"] = pt.grammarVersion - 1
        XCTAssertNil(StartOptions.read(with("commandGrammar", older), data: pt), "another grammar version is invalid")
        var english = base
        english["language"] = "en"
        english["locale"] = "en-gb"
        XCTAssertEqual(StartOptions.read(english, data: en)?.locale, "en-GB")
        english["locale"] = "en"
        XCTAssertNil(StartOptions.read(english, data: en), "bare en is invalid")
    }

    func testLanguageTags() {
        XCTAssertEqual(LanguageTags.sessionLocale(language: .ptBR, locale: "pt_br"), "pt-BR")
        XCTAssertNil(LanguageTags.sessionLocale(language: .ptBR, locale: "pt"))
        XCTAssertEqual(LanguageTags.sessionLocale(language: .en, locale: "en-001"), "en-001")
        XCTAssertNil(LanguageTags.sessionLocale(language: .en, locale: "pt-BR"))
        XCTAssertNil(LanguageTags.sessionLocale(language: .en, locale: "en-USA"))
    }

    func testTheStatusCarriesCodesTimesAndTheQueue() {
        var facts = StatusFacts()
        facts.sessionId = "s"
        facts.accountKey = Self.key
        facts.language = .en
        facts.phase = .paused
        facts.pauseReason = .interrupted
        facts.pausedUntil = 5
        facts.voice = false
        facts.models = [.en: ModelStatus(ready: true, bytes: 41_205_931)]
        facts.queueCount = 2
        facts.queueOldestSpokenAt = 1_764_561_000_000
        facts.lastWake = WakeMoment(phrase: "lottie", confidence: 0.9, partial: false, at: 7, screenLocked: true)
        let status = WakeWire.status(facts)
        XCTAssertEqual(status["available"] as? Bool, true)
        XCTAssertEqual(status["phase"] as? String, "paused")
        XCTAssertEqual(status["reason"] as? String, "interrupted")
        XCTAssertEqual(status["speech"] as? String, "tones_only")
        XCTAssertEqual(status["commandEngine"] as? String, "vosk")
        XCTAssertEqual(status["noisy"] as? Bool, false)
        let models = status["models"] as? [String: Any]
        XCTAssertEqual((models?["en"] as? [String: Any])?["state"] as? String, "ready")
        XCTAssertEqual((models?["en"] as? [String: Any])?["source"] as? String, "bundled")
        XCTAssertEqual((models?["pt-BR"] as? [String: Any])?["state"] as? String, "absent")
        let queue = status["queue"] as? [String: Any]
        XCTAssertEqual((queue?["count"] as? NSNumber)?.intValue, 2)
        XCTAssertTrue(status["meters"] is NSNull)
        facts.phase = .stopped
        facts.stopReason = .coreProblem
        let stopped = WakeWire.status(facts)
        XCTAssertEqual(stopped["reason"] as? String, "core_problem")
        XCTAssertTrue(stopped["pausedUntil"] is NSNull)
        XCTAssertTrue(stopped["commandEngine"] is NSNull)
        XCTAssertTrue(WakeWire.lastStop(nil) is NSNull)
        XCTAssertEqual((WakeWire.lastStop((5, "killed")) as? [String: Any])?["reason"] as? String, "killed")
    }
}
