import Foundation
import XCTest
@testable import LottiesWakeCore

/// The voice pick, the Live Activity and the wake tone rule (docs/design/51-wake-word.md D7 and T11). Unverified on a
/// phone: these are the pure rules only.
final class LiveActivityTests: XCTestCase {
    private let t0: Int64 = 1_764_561_000_000

    // MARK: - The voice

    private func voice(_ id: String, _ language: String, _ quality: Int, novelty: Bool = false) -> VoiceOption {
        VoiceOption(identifier: id, language: language, quality: quality, noveltyOrPersonal: novelty)
    }

    func testTheBestInstalledVoiceOfTheLanguageSpeaks() {
        let voices = [
            voice("com.apple.voice.compact.pt-BR.Luciana", "pt-BR", 1),
            voice("com.apple.voice.enhanced.pt-BR.Luciana", "pt-BR", 2),
            voice("com.apple.voice.premium.pt-BR.Felipe", "pt-BR", 3),
            voice("com.apple.voice.premium.pt-PT.Joana", "pt-PT", 3),
        ]
        let pick = VoicePick.choose(voices, language: "pt-BR", locale: "pt-BR", region: "BR") { _ in
            "com.apple.voice.compact.pt-BR.Luciana"
        }
        XCTAssertEqual(pick?.identifier, "com.apple.voice.premium.pt-BR.Felipe")
        XCTAssertEqual(VoiceQuality(rawQuality: pick?.quality ?? 0), .premium)
        // Enhanced beats the default when no premium voice is installed.
        let enhanced = VoicePick.choose(Array(voices.prefix(2)), language: "pt-BR", locale: "pt-BR", region: nil) { _ in nil }
        XCTAssertEqual(enhanced?.identifier, "com.apple.voice.enhanced.pt-BR.Luciana")
    }

    func testPortugueseNeverFallsBackToAnotherPortuguese() {
        let voices = [voice("com.apple.voice.premium.pt-PT.Joana", "pt-PT", 3)]
        XCTAssertNil(VoicePick.choose(voices, language: "pt-BR", locale: "pt-BR", region: "PT") { _ in nil })
    }

    func testNoveltyEloquenceAndPersonalVoicesAreNeverUsed() {
        let voices = [
            voice("com.apple.eloquence.pt-BR.Eddy", "pt-BR", 2),
            voice("com.apple.speech.synthesis.voice.Albert", "pt-BR", 3),
            voice("personal", "pt-BR", 3, novelty: true),
            voice("com.apple.voice.compact.pt-BR.Luciana", "pt-BR", 1),
        ]
        let pick = VoicePick.choose(voices, language: "pt-BR", locale: "pt-BR", region: nil) { _ in
            "com.apple.eloquence.pt-BR.Eddy"
        }
        XCTAssertEqual(pick?.identifier, "com.apple.voice.compact.pt-BR.Luciana")
        XCTAssertNil(VoicePick.choose(Array(voices.prefix(3)), language: "pt-BR", locale: "pt-BR", region: nil) { _ in nil })
    }

    func testForEqualQualityTheSystemsOwnVoiceThenAStableOrder() {
        let voices = [
            voice("com.apple.voice.compact.en-US.Zoe", "en-US", 1),
            voice("com.apple.voice.compact.en-US.Samantha", "en-US", 1),
            voice("com.apple.voice.compact.en-US.Aaron", "en-US", 1),
        ]
        let system = VoicePick.choose(voices, language: "en", locale: "en-US", region: "US") { tag in
            tag == "en-US" ? "com.apple.voice.compact.en-US.Samantha" : nil
        }
        XCTAssertEqual(system?.identifier, "com.apple.voice.compact.en-US.Samantha")
        let stable = VoicePick.choose(voices, language: "en", locale: "en-US", region: "US") { _ in nil }
        XCTAssertEqual(stable?.identifier, "com.apple.voice.compact.en-US.Aaron")
    }

    /// English keeps its tag order (the locale, the region, US, GB): quality is chosen inside the first tag that has one.
    func testEnglishKeepsItsTagOrderThenAnyEnglishVoice() {
        let voices = [
            voice("com.apple.voice.premium.en-GB.Serena", "en-GB", 3),
            voice("com.apple.voice.compact.en-US.Samantha", "en-US", 1),
            voice("com.apple.voice.enhanced.en-AU.Karen", "en-AU", 2),
        ]
        let us = VoicePick.choose(voices, language: "en", locale: "en-US", region: "US") { _ in nil }
        XCTAssertEqual(us?.identifier, "com.apple.voice.compact.en-US.Samantha")
        let australia = VoicePick.choose(voices, language: "en", locale: "en-AU", region: "AU") { _ in nil }
        XCTAssertEqual(australia?.identifier, "com.apple.voice.enhanced.en-AU.Karen")
        let other = VoicePick.choose(
            [voice("com.apple.voice.enhanced.en-IE.Moira", "en-IE", 2), voice("com.apple.voice.compact.en-ZA.Tessa", "en_ZA", 1)],
            language: "en", locale: "en-US", region: "US") { _ in nil }
        XCTAssertEqual(other?.identifier, "com.apple.voice.enhanced.en-IE.Moira")
    }

    func testVoiceQualityCodes() {
        XCTAssertEqual(VoiceQuality(rawQuality: 1).rawValue, "default")
        XCTAssertEqual(VoiceQuality(rawQuality: 2).rawValue, "enhanced")
        XCTAssertEqual(VoiceQuality(rawQuality: 3).rawValue, "premium")
        XCTAssertEqual(VoiceQuality(rawQuality: 0), .basic)
    }

    // MARK: - The texts

    /// The catalogs of the repository hold every text native reads (`wakeData.activity`), in both languages.
    func testTheCatalogsHoldEveryActivityText() throws {
        for code in ["en", "pt-BR"] {
            let url = RepoData.wake
                .appendingPathComponent("../../../web/src/i18n/locales/\(code)/wakeCore.json").standardizedFileURL
            let catalog = try XCTUnwrap(
                JSONSerialization.jsonObject(with: try Data(contentsOf: url)) as? [String: Any])
            let core = try XCTUnwrap(catalog["wakeCore"] as? [String: Any])
            let texts = try XCTUnwrap(ActivityTexts.read(core["activity"]), code)
            XCTAssertEqual(code == "en" ? texts.listening : texts.goAhead, code == "en" ? "Listening" : "Pode falar")
        }
        XCTAssertNil(ActivityTexts.read(["listening": "Ouvindo"]), "every text is required")
    }

    static let texts = ActivityTexts.read(Dictionary(uniqueKeysWithValues: ActivityTexts.keys.map { ($0, "<\($0)>") }))!

    // MARK: - The activity

    private func view(_ phase: Phase, pause: PauseReason? = nil, _ outcome: ActivityOutcome? = nil, at: Int64 = 0, now: Int64 = 0) -> ActivityView {
        WakeActivity.view(
            phase: phase, pauseReason: pause, outcome: outcome, outcomeAt: at, now: now, texts: Self.texts)
    }

    func testWhatEachPhaseShows() {
        XCTAssertEqual(view(.listening), ActivityView(symbol: .mic, title: "<listening>", detail: "<sayWake>", running: true))
        XCTAssertEqual(view(.starting).title, "<listening>")
        XCTAssertEqual(view(.wakeHeard), ActivityView(symbol: .waveform, title: "<goAhead>", detail: "<sayCommand>", running: true))
        XCTAssertEqual(view(.command).title, "<goAhead>")
        XCTAssertEqual(view(.waitingPage).title, "<goAhead>", "deciding the first answer")
        XCTAssertEqual(
            view(.paused, pause: .user), ActivityView(symbol: .micSlash, title: "<paused>", detail: "<pausedUser>", running: false))
        XCTAssertEqual(view(.paused, pause: .interrupted).detail, "<pausedInterrupted>")
        XCTAssertEqual(
            view(.stopped), ActivityView(symbol: .micSlash, title: "<stopped>", detail: "<stoppedDetail>", running: false))
    }

    func testAQuestionThenItsResultForThirtySeconds() {
        let asking = view(.confirming, .asking(label: "Mamadeira 120 ml"))
        XCTAssertEqual(asking, ActivityView(symbol: .waveform, title: "Mamadeira 120 ml?", detail: "<answerYesNo>", running: true))
        XCTAssertEqual(view(.answering, .asking(label: nil)).title, "<askFallback>")
        XCTAssertEqual(view(.listening, .asking(label: "x"), at: t0, now: t0).title, "<listening>", "a question is not a result")
        let queued = ActivityOutcome.queued(id: "a", label: "Fralda de xixi")
        XCTAssertEqual(view(.answering, queued).title, "<queued>")
        XCTAssertEqual(view(.listening, queued, at: t0, now: t0 + 29_999).detail, "Fralda de xixi")
        XCTAssertEqual(view(.listening, queued, at: t0, now: t0 + 30_000).title, "<listening>")
        XCTAssertEqual(view(.listening, .logged(label: "Soneca"), at: t0, now: t0).title, "<logged>")
        XCTAssertEqual(view(.listening, .removed(label: nil), at: t0, now: t0).detail, "")
        XCTAssertEqual(view(.listening, .check(sentence: "Confira."), at: t0, now: t0).title, "<check>")
        let refused = view(.listening, .notLogged(sentence: "Não anotei: diga a quantidade."), at: t0, now: t0)
        XCTAssertEqual(refused.title, "<notLogged>")
        XCTAssertEqual(refused.detail, "Não anotei: diga a quantidade.")
        XCTAssertEqual(view(.listening, .notConfirmed, at: t0, now: t0).detail, "<notConfirmed>")
        XCTAssertEqual(view(.listening, .questionCut, at: t0, now: t0).detail, "<questionCut>")
        XCTAssertEqual(view(.listening, .noVoice, at: t0, now: t0).detail, "<noVoice>")
        // A pause or a stop wins over any result.
        XCTAssertEqual(view(.paused, pause: .user, queued, at: t0, now: t0).title, "<paused>")
    }

    func testShowingAndTheEndRules() {
        XCTAssertTrue(WakeActivity.showing(state: "active", startedAt: t0, now: t0 + 1))
        XCTAssertTrue(WakeActivity.showing(state: "stale", startedAt: t0, now: t0 + 1))
        XCTAssertFalse(WakeActivity.showing(state: "ended", startedAt: t0, now: t0 + 1))
        XCTAssertFalse(WakeActivity.showing(state: "dismissed", startedAt: t0, now: t0 + 1))
        XCTAssertFalse(WakeActivity.showing(state: nil, startedAt: nil, now: t0))
        XCTAssertTrue(WakeActivity.showing(state: "active", startedAt: t0, now: t0 + WakeActivity.systemLimitMs - 1))
        XCTAssertFalse(WakeActivity.showing(state: "active", startedAt: t0, now: t0 + WakeActivity.systemLimitMs), "Apple's 8 hours")
        for reason in [StopReason.user, .voice, .signedOut, .accountSwitch, .optedOut, .consentRequired, .roleCannotLog] {
            XCTAssertTrue(WakeActivity.endsAtOnce(reason), reason.rawValue)
        }
        for reason in [StopReason.limit, .battery, .audioError, .modelProblem, .coreProblem, .error] {
            XCTAssertFalse(WakeActivity.endsAtOnce(reason), reason.rawValue)
        }
    }

    func testTheWakeToneRule() {
        XCTAssertFalse(WakeTone.plays(beepOnWake: false, activityShowing: true))
        XCTAssertTrue(WakeTone.plays(beepOnWake: true, activityShowing: true))
        XCTAssertTrue(WakeTone.plays(beepOnWake: false, activityShowing: false))
        XCTAssertTrue(WakeTone.plays(beepOnWake: true, activityShowing: false))
    }

    // MARK: - The machine

    private func machine(night: Bool = false) -> WakeMachine {
        var made = 0
        let m = WakeMachine(
            settings: WakeMachineTests.settings, listenOnly: false, night: night, voice: true,
            newId: {
                made += 1
                return QueueStoreTests.id(made).uppercased()
            })
        _ = m.start(now: t0, limit: .untilStopped)
        _ = m.ready(now: t0)
        return m
    }

    private func moment(_ at: Int64) -> WakeMoment {
        WakeMoment(phrase: "lotes", confidence: 0.9, partial: false, at: at, screenLocked: true)
    }

    /// Without the tone the window after the silence is the same, timed from the same moment, and no echo guard is owed.
    func testWithoutTheWakeToneTheWindowIsTheSame() {
        let m = machine()
        m.wakeTone = false
        _ = m.wake(now: t0, moment: moment(t0))
        XCTAssertEqual(m.tick(now: t0 + 999, appActive: false), [])
        XCTAssertEqual(m.tick(now: t0 + 1_000, appActive: false), [.stateChanged], "no tone")
        XCTAssertEqual(m.counters.value(.wakeToneSilent), 1)
        XCTAssertEqual(m.counters.value(.wakeTone), 0)
        XCTAssertEqual(m.tick(now: t0 + 6_000, appActive: false), [])
        XCTAssertEqual(m.tick(now: t0 + 6_001, appActive: false), [.endCommand])
        XCTAssertEqual(m.commandEnded(now: t0 + 6_100), [.spot(echoGuard: false), .stateChanged], "nothing was played")
        // A command said in the silent window goes on as usual.
        _ = m.wake(now: t0 + 10_000, moment: moment(t0 + 10_000))
        _ = m.tick(now: t0 + 11_000, appActive: false)
        XCTAssertEqual(m.speechStarted(now: t0 + 11_500), [.stateChanged])
        XCTAssertEqual(m.phase, .command)
    }

    func testTheMachineNotesWhatTheActivityShows() {
        let id = QueueStoreTests.id(1)
        let entry = QueueStoreTests.entry(1)
        let m = machine()
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        XCTAssertNil(m.activity)
        _ = m.commandHeard(now: t0 + 3_000, texts: ["mamadeira de cento e vinte"], decision: .command)
        _ = m.decided(
            now: t0 + 3_100, id: id, decision: .ask(code: "bottle_logged", speech: "Diga sim para anotar.", pending: "{}"),
            label: "Mamadeira 120 ml")
        XCTAssertEqual(m.activity, .asking(label: "Mamadeira 120 ml"))
        _ = m.speakingDone(now: t0 + 5_000, spoke: true)
        _ = m.confirmHeard(now: t0 + 8_000, answer: .yes)
        _ = m.decided(now: t0 + 8_100, id: id, decision: .append(code: "bottle_logged", entry: entry, speech: "Anotei."))
        XCTAssertEqual(m.activity, .asking(label: "Mamadeira 120 ml"), "nothing written yet")
        _ = m.applied(now: t0 + 8_200, id: id, result: .done)
        XCTAssertEqual(m.activity, .queued(id: id, label: "Mamadeira 120 ml"))
        XCTAssertEqual(m.activityAt, t0 + 8_200)
        XCTAssertFalse(m.written(ids: [QueueStoreTests.id(2)]))
        XCTAssertTrue(m.written(ids: [id.uppercased()]))
        XCTAssertEqual(m.activity, .logged(label: "Mamadeira 120 ml"))
        // The next wake clears it.
        _ = m.speakingDone(now: t0 + 9_000, spoke: true)
        _ = m.wake(now: t0 + 20_000, moment: moment(t0 + 20_000))
        XCTAssertNil(m.activity)
    }

    func testRefusalsAndUnansweredQuestionsAreNotLogged() {
        let m = machine()
        let id = QueueStoreTests.id(1)
        _ = m.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = m.commandHeard(now: t0 + 3_000, texts: ["mamadeira"], decision: .command)
        _ = m.decided(now: t0 + 3_100, id: id, decision: .refused(code: "needs_amount", speech: "Não anotei: diga a quantidade."))
        XCTAssertEqual(m.activity, .notLogged(sentence: "Não anotei: diga a quantidade."))
        _ = m.speakingDone(now: t0 + 4_000, spoke: true)
        let id2 = QueueStoreTests.id(2)
        _ = m.wake(now: t0 + 10_000, moment: moment(t0 + 10_000))
        _ = m.commandHeard(now: t0 + 12_000, texts: ["dormiu"], decision: .command)
        _ = m.decided(now: t0 + 12_100, id: id2, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        _ = m.speakingDone(now: t0 + 13_000, spoke: true)
        _ = m.confirmHeard(now: t0 + 16_000, answer: .no)
        XCTAssertEqual(m.activity, .notConfirmed)
        // An answer to a question is not shown.
        _ = m.speakingDone(now: t0 + 17_000, spoke: true)
        let id3 = QueueStoreTests.id(3)
        _ = m.wake(now: t0 + 20_000, moment: moment(t0 + 20_000))
        _ = m.commandHeard(now: t0 + 22_000, texts: ["quanto leite hoje"], decision: .command)
        _ = m.decided(now: t0 + 22_100, id: id3, decision: .info(code: "milk_today", speech: "Hoje: 300 mililitros."))
        XCTAssertNil(m.activity)
        // At night a question that cannot be asked shows night's sentence.
        let night = machine(night: true)
        _ = night.wake(now: t0 + 1_000, moment: moment(t0 + 900))
        _ = night.commandHeard(now: t0 + 3_000, texts: ["dormiu"], decision: .command)
        _ = night.decided(now: t0 + 3_100, id: id, decision: .ask(code: "c", speech: "Diga sim para anotar.", pending: "{}"))
        XCTAssertEqual(night.activity, .notLogged(sentence: WakeMachineTests.settings.openApp), "no night sentence in these settings")
    }

    // MARK: - The wire

    func testTheStartOptionsReadTheBeepSetting() throws {
        let pt = try CoreCallsTests.wakeData("pt-BR")
        var base: [String: Any] = [
            "language": "pt-BR", "locale": "pt-BR", "accountKey": CoreCallsTests.key, "limitHours": 2,
        ]
        XCTAssertEqual(StartOptions.read(base, data: pt)?.beepOnWake, false, "off by default")
        base["beepOnWake"] = true
        XCTAssertEqual(StartOptions.read(base, data: pt)?.beepOnWake, true)
        base["beepOnWake"] = "yes"
        XCTAssertNil(StartOptions.read(base, data: pt))
    }

    func testTheCoreLabelIsReadStrictly() {
        func output(_ value: String) -> String { "{\"ok\":true,\"value\":\(value)}" }
        XCTAssertEqual(CoreCalls.label(output(#"{"kind":"write","label":"Fralda de xixi"}"#)), "Fralda de xixi")
        XCTAssertEqual(CoreCalls.label(output(#"{"kind":"ask","label":" Soneca "}"#)), "Soneca")
        XCTAssertNil(CoreCalls.label(output(#"{"kind":"refused","label":"x"}"#)))
        XCTAssertNil(CoreCalls.label(output(#"{"kind":"write","label":"a\nb"}"#)))
        XCTAssertNil(CoreCalls.label(output(#"{"kind":"write","label":""}"#)))
        XCTAssertNil(CoreCalls.label(output(#"{"kind":"write"}"#)))
        XCTAssertNil(CoreCalls.label(#"{"ok":false,"error":"exception"}"#))
    }

    func testTheStatusAddsTheVoiceTheBeepAndTheActivity() {
        var facts = StatusFacts()
        let none = WakeWire.status(facts)
        XCTAssertNil(none["voiceQuality"])
        XCTAssertNil(none["beepOnWake"])
        XCTAssertNil(none["liveActivity"])
        facts.voiceQuality = .enhanced
        facts.beepOnWake = false
        facts.liveActivity = .showing
        let status = WakeWire.status(facts)
        XCTAssertEqual(status["voiceQuality"] as? String, "enhanced")
        XCTAssertEqual(status["beepOnWake"] as? Bool, false)
        XCTAssertEqual(status["liveActivity"] as? String, "showing")
    }

    func testTheSavedDiagnosticKeepsTheVoiceQualityAndTheActivity() throws {
        let saved = SavedDiagnostic(
            savedAt: t0, sessionId: "s", language: "pt-BR", running: true, stopReason: nil, listenOnly: false,
            night: false, counters: CycleCounters(), spotter: nil, audioMode: .standard, lastWake: nil,
            voiceQuality: .premium, liveActivity: .disabled)
        let data = try JSONEncoder().encode(saved)
        let back = try JSONDecoder().decode(SavedDiagnostic.self, from: data)
        XCTAssertEqual(back.voiceQuality, "premium")
        XCTAssertEqual(back.liveActivity, "disabled")
        // An older file without them still reads.
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        object.removeValue(forKey: "voiceQuality")
        object.removeValue(forKey: "liveActivity")
        let older = try JSONDecoder().decode(SavedDiagnostic.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(older.voiceQuality)
    }
}
