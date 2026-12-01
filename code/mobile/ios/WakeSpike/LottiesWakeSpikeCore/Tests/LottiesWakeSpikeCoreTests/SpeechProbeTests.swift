import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

/// The rules of the T10 device probe (docs/design/51-wake-word.md section 17.4, P0): the echo guard and the yes/no
/// reading as the Android service has them, the fixed sentences against the wake data, how a speech attempt is
/// classified, the watchdogs, the JavaScriptCore probe and the log details.
final class SpeechProbeTests: XCTestCase {
    private static let spike = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private struct WakeData {
        let phrases: [String]
        let spellings: [String]
        let spoken: String
        let yes: [String]
        let no: [String]
    }

    private func wakeData(_ url: URL) throws -> WakeData {
        let data = try Data(contentsOf: url)
        let config = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let wake = try XCTUnwrap(config["wake"] as? [String: Any])
        let recognized = try XCTUnwrap(config["recognized"] as? [String: Any])
        let confirm = try XCTUnwrap(config["confirm"] as? [String: Any])
        let phrases = try XCTUnwrap(wake["phrases"] as? [String])
        let spellings = try XCTUnwrap(recognized["spellings"] as? [String])
        let spoken = try XCTUnwrap(config["spokenWakeWord"] as? String)
        let yes = try XCTUnwrap(confirm["yes"] as? [String])
        let no = try XCTUnwrap(confirm["no"] as? [String])
        return WakeData(phrases: phrases, spellings: spellings, spoken: spoken, yes: yes, no: no)
    }

    private var portuguese: URL {
        Self.spike.appendingPathComponent("../../../web/src/handsFree/wakeConfig.json").standardizedFileURL
    }

    /// The English data the prototype may bundle: the repository's file and the prototype's copy.
    private var englishFiles: [URL] {
        [
            Self.spike.appendingPathComponent("../../../web/src/handsFree/wakeConfig.en.json").standardizedFileURL,
            Self.spike.appendingPathComponent("data/wakeConfig.en.json"),
        ].filter { FileManager.default.fileExists(atPath: $0.path) }
    }

    private func heard(_ pairs: (String, Double)..., start: Double = 0) -> [HeardWord] {
        pairs.enumerated().map { item in
            let begin = start + Double(item.offset) * 0.4
            return HeardWord(word: item.element.0, start: begin, end: begin + 0.3, conf: item.element.1)
        }
    }

    // MARK: Echo guard and the confirm window (Android GuardsTest)

    func testAWirelessOutputGetsALongerGuard() {
        XCTAssertEqual(EchoGuard.guardMs(wirelessOutput: false), 400)
        XCTAssertEqual(EchoGuard.guardMs(wirelessOutput: true), 1_200)
        XCTAssertEqual(EchoGuard.maxMs, 1_200)
    }

    func testAQuestionMustNotEndWithAWordTheStageListensFor() {
        let confirmWords = ["sim", "pode", "confirmo", "não"]
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Temperatura de 38 vírgula 5 graus. Confirma? Diga sim.", confirmPhrases: confirmWords))
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Pode? SIM!", confirmPhrases: confirmWords))
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Anoto, sim ou não", confirmPhrases: confirmWords))
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Confirmo… sim", confirmPhrases: confirmWords))
        XCTAssertFalse(EchoGuard.endsWithConfirmWord("Diga sim para anotar a temperatura de 38 vírgula 5 graus.", confirmPhrases: confirmWords))
        XCTAssertFalse(EchoGuard.endsWithConfirmWord("Confirma?", confirmPhrases: confirmWords))
        XCTAssertFalse(EchoGuard.endsWithConfirmWord("", confirmPhrases: confirmWords))
    }

    func testTheWindowDiscardsPlaybackAndTheGuardThenListens() {
        var window = ConfirmWindow(guardMs: 400, listenMs: 4_000)
        window.begin(nowMs: 10_000)
        XCTAssertEqual(window.frame(nowMs: 10_000, loud: true), .discard)
        XCTAssertEqual(window.frame(nowMs: 10_399, loud: true), .discard)
        XCTAssertFalse(window.isOpen)
        XCTAssertEqual(window.frame(nowMs: 10_400, loud: false), .feed)
        XCTAssertTrue(window.isOpen)
        XCTAssertFalse(window.loudAtOpen)
        XCTAssertEqual(window.frame(nowMs: 14_399, loud: true), .feed)
        XCTAssertEqual(window.frame(nowMs: 14_400, loud: false), .end)
    }

    func testAResultThatOverlapsTheGuardIsRejected() {
        var crossing = ConfirmWindow(guardMs: 400, listenMs: 4_000)
        crossing.begin(nowMs: 0)
        _ = crossing.frame(nowMs: 400, loud: true)
        XCTAssertTrue(crossing.loudAtOpen)
        let sim = HeardWord(word: "sim", start: 12.1, end: 12.4, conf: 0.9)
        XCTAssertFalse(crossing.accepts([sim], windowStartSeconds: 12.0))
        XCTAssertTrue(crossing.accepts([HeardWord(word: "sim", start: 12.4, end: 12.7, conf: 0.9)], windowStartSeconds: 12.0))
        var quiet = ConfirmWindow(guardMs: 400, listenMs: 4_000)
        quiet.begin(nowMs: 0)
        _ = quiet.frame(nowMs: 400, loud: false)
        XCTAssertTrue(quiet.accepts([sim], windowStartSeconds: 12.0))
        XCTAssertTrue(crossing.accepts([], windowStartSeconds: 12.0))
    }

    // MARK: Yes/no (Android VoskResultsTest)

    func testOnlyAClearSureYesConfirms() {
        let yes = ["sim", "pode", "confirmo"]
        let no = ["não"]
        XCTAssertEqual(ConfirmRules.classify(heard(("sim", 0.9)), yes: yes, no: no), .yes)
        XCTAssertEqual(ConfirmRules.classify(heard(("sim", 0.9), ("pode", 0.7)), yes: yes, no: no), .yes)
        XCTAssertEqual(ConfirmRules.classify(heard(("sim", 0.4)), yes: yes, no: no), .nothing)
        XCTAssertEqual(ConfirmRules.classify(heard(("sim", 0.9), ("não", 0.5)), yes: yes, no: no), .no)
        XCTAssertEqual(ConfirmRules.classify(heard(("sim", 0.9), ("[unk]", 0.8)), yes: yes, no: no), .nothing)
        XCTAssertEqual(ConfirmRules.classify([], yes: yes, no: no), .nothing)
        XCTAssertEqual(ConfirmRules.classify(heard(("não", 0.9)), yes: yes, no: no), .no)
        let english = ["yes", "yeah", "confirm"]
        XCTAssertEqual(ConfirmRules.classify(heard(("yeah", 0.8)), yes: english, no: ["no", "nope"]), .yes)
        XCTAssertEqual(ConfirmRules.classify(heard(("yes", 0.9), ("lottery", 0.9)), yes: english, no: ["no", "nope"]), .nothing)
        XCTAssertEqual(ConfirmRules.classify(heard(("nope", 0.3)), yes: english, no: ["no", "nope"]), .no)
        XCTAssertEqual(ConfirmRules.lowestConfidence(heard(("sim", 0.9), ("pode", 0.7))), 0.7)
        XCTAssertNil(ConfirmRules.lowestConfidence([]))
    }

    func testTheOutcomeKeepsTheRawReadingAndOnlyNumbers() {
        var crossing = ConfirmWindow(guardMs: 400, listenMs: 4_000)
        crossing.begin(nowMs: 0)
        _ = crossing.frame(nowMs: 400, loud: true)
        let early = ConfirmOutcome.of(
            heard(("sim", 0.95), start: 2.05), yes: ["sim"], no: ["não"], window: crossing, windowStartSeconds: 2.0,
            openDb: -30.4, reason: "endpoint")
        XCTAssertEqual(early.answer, .nothing, "speech crossed the opening: our own voice")
        XCTAssertEqual(early.raw, .yes)
        XCTAssertEqual(early.firstWordMs, 50)
        XCTAssertEqual(early.words, 1)
        XCTAssertEqual(early.confidence, 0.95)
        XCTAssertTrue(early.loudAtOpen)
        let late = ConfirmOutcome.of(
            heard(("sim", 0.95), start: 2.6), yes: ["sim"], no: ["não"], window: crossing, windowStartSeconds: 2.0,
            openDb: -30, reason: "endpoint")
        XCTAssertEqual(late.answer, .yes)
        XCTAssertEqual(late.firstWordMs, 600)
        let skipped = ConfirmOutcome.skipped("not_spoken", guardMs: 1_200, listenMs: 4_000)
        XCTAssertEqual(skipped.answer, .nothing)
        XCTAssertEqual(skipped.words, 0)
        XCTAssertEqual(
            ProbeLog.confirm(late, locked: true),
            "yes raw yes endpoint guard 400 ms listen 4000 ms words 1 first 600 ms open -30 dB loud 1 locked 1")
        XCTAssertEqual(
            ProbeLog.confirm(skipped, locked: false),
            "none raw none not_spoken guard 1200 ms listen 4000 ms words 0 first - ms open - dB loud 0 locked 0")
    }

    func testTheLevelOfAChunk() {
        XCTAssertEqual(AudioLevel.dbfs([]), AudioLevel.silenceDb)
        XCTAssertEqual(AudioLevel.dbfs([0, 0, 0]), AudioLevel.silenceDb)
        XCTAssertEqual(AudioLevel.dbfs([16_384, -16_384]), -6.02, accuracy: 0.01)
        XCTAssertLessThan(AudioLevel.dbfs([30, -30, 25]), AudioLevel.loudDb)
        XCTAssertGreaterThan(AudioLevel.dbfs([3_000, -3_000]), AudioLevel.loudDb)
    }

    // MARK: Self-wake and the sentences

    func testASentenceNamingTheWakeWordIsCaughtInBothLanguages() throws {
        let pt = try wakeData(portuguese)
        func namesPt(_ text: String) -> Bool {
            SelfWake.names(text, spellings: pt.spellings, spokenWakeWord: pt.spoken, wakePhrases: pt.phrases)
        }
        for text in ["Abra o Lotties.", "Peça ao LÓTIS", "o lótus", "pede pro lotes anotar", "lote"] {
            XCTAssertTrue(namesPt(text), text)
        }
        for text in ["Não anotei.", "Abra o aplicativo.", "Mamadeira de 120 mililitros anotada", ""] {
            XCTAssertFalse(namesPt(text), text)
        }
        for url in englishFiles {
            let en = try wakeData(url)
            func namesEn(_ text: String) -> Bool {
                SelfWake.names(text, spellings: en.spellings, spokenWakeWord: en.spoken, wakePhrases: en.phrases)
            }
            for text in ["Open Lotties.", "Lottie's here", "ask lottie", "a LOT EASE", "lotty", "Lotus", "Lotties\u{2019} diaper"] {
                XCTAssertTrue(namesEn(text), text)
            }
            for text in ["I didn't log it.", "Please open the app.", "lots of milk", "a lot easier", "Bottle of 4 ounces logged."] {
                XCTAssertFalse(namesEn(text), text)
            }
        }
        XCTAssertFalse(englishFiles.isEmpty)
    }

    func testTheProbeSentencesNeverWakeThePhoneNorEndWithAnAnswer() throws {
        let pt = try wakeData(portuguese)
        var checked: [(String, WakeData)] = [("pt-BR", pt)]
        for url in englishFiles {
            let en = try wakeData(url)
            checked.append(("en", en))
        }
        for (language, data) in checked {
            let sentence = try XCTUnwrap(ProbeSentences.text(language))
            XCTAssertFalse(
                SelfWake.names(sentence, spellings: data.spellings, spokenWakeWord: data.spoken, wakePhrases: data.phrases),
                sentence)
            XCTAssertFalse(EchoGuard.endsWithConfirmWord(sentence, confirmPhrases: data.yes + data.no), sentence)
            // Instruction first: the yes word is said, then the sentence goes on.
            let words = SpokenWords.of(sentence, keepApostrophe: false)
            XCTAssertTrue(words.contains(data.yes[0]), sentence)
        }
        XCTAssertNil(ProbeSentences.text("es"))
    }

    func testSentenceWords() {
        XCTAssertEqual(SpokenWords.of("Diga SIM, por favor!", keepApostrophe: false), ["diga", "sim", "por", "favor"])
        XCTAssertEqual(SpokenWords.of("'Lottie\u{2019}s' bottle", keepApostrophe: true), ["lottie's", "bottle"])
        XCTAssertEqual(SpokenWords.of("Peça ao LÓTIS.", keepApostrophe: false), ["peça", "ao", "lótis"])
    }

    // MARK: Voices

    func testVoiceTags() {
        XCTAssertEqual(VoiceTags.candidates(language: "pt-BR", region: "US"), ["pt-BR"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", region: "au"), ["en-AU", "en-US", "en-GB"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", region: "BR"), ["en-BR", "en-US", "en-GB"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", region: "US"), ["en-US", "en-GB"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", region: nil), ["en-US", "en-GB"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", region: "419"), ["en-US", "en-GB"])
        XCTAssertTrue(VoiceTags.belongs(voiceLanguage: "pt-BR", to: "pt-BR"))
        XCTAssertFalse(VoiceTags.belongs(voiceLanguage: "pt-PT", to: "pt-BR"))
        XCTAssertTrue(VoiceTags.belongs(voiceLanguage: "en_GB", to: "en"))
        XCTAssertFalse(VoiceTags.belongs(voiceLanguage: "es-US", to: "en"))
        XCTAssertTrue(VoiceTags.allowsAnyVariant("en"))
        XCTAssertFalse(VoiceTags.allowsAnyVariant("pt-BR"))
        let count = VoiceCount(qualities: [1, 1, 2, 3, 9])
        XCTAssertEqual(count.total, 5)
        XCTAssertEqual(count.detail, "5 (default 2, enhanced 1, premium 1, other 1)")
        XCTAssertEqual(
            ProbeLog.voices(VoiceCount(qualities: [1, 2]), chosenLanguage: "pt-BR", chosenQuality: 2),
            "2 (default 1, enhanced 1, premium 0) chosen pt-BR q2")
        XCTAssertEqual(ProbeLog.voices(VoiceCount(qualities: []), chosenLanguage: nil, chosenQuality: nil),
                       "0 (default 0, enhanced 0, premium 0) chosen none")
    }

    // MARK: Classifying a speech attempt

    private func written(_ change: (inout SpeechProbeFacts) -> Void) -> SpeechProbeVerdict {
        var facts = SpeechProbeFacts(mode: .write)
        facts.buffersReceived = 12
        facts.framesReceived = 80_000
        facts.synthesisEnded = true
        facts.endedBy = "empty_buffer"
        facts.buffersScheduled = 8
        facts.buffersPlayedBack = 8
        facts.audioMs = 3_600
        facts.playMs = 3_700
        change(&facts)
        return SpeechProbeRules.classify(facts)
    }

    func testAWrittenSentenceIsFullOnlyWhenEveryBufferWasPlayedBack() {
        XCTAssertEqual(written { _ in }, SpeechProbeVerdict(.full, "played"))
        XCTAssertEqual(written { $0.voiceFound = false }, SpeechProbeVerdict(.noVoice, "no_voice"))
        XCTAssertEqual(written { $0.sentenceRefused = true }, SpeechProbeVerdict(.failed, "sentence_refused"))
        XCTAssertEqual(written {
            $0.buffersReceived = 0; $0.synthesisEnded = false; $0.buffersScheduled = 0; $0.buffersPlayedBack = 0
            $0.timedOut = true
        }, SpeechProbeVerdict(.failed, "synth_none"))
        XCTAssertEqual(written {
            $0.synthesisEnded = false; $0.buffersScheduled = 0; $0.buffersPlayedBack = 0; $0.timedOut = true
        }, SpeechProbeVerdict(.cut, "synth_partial"))
        XCTAssertEqual(written { $0.buffersPlayedBack = 0; $0.timedOut = true }, SpeechProbeVerdict(.failed, "player_silent"))
        XCTAssertEqual(written { $0.buffersPlayedBack = 5; $0.timedOut = true }, SpeechProbeVerdict(.cut, "player_partial"))
        XCTAssertEqual(written { $0.playMs = 900 }, SpeechProbeVerdict(.cut, "ended_early"))
        XCTAssertEqual(written { $0.engineRunning = false }, SpeechProbeVerdict(.cut, "engine_stopped"))
        XCTAssertEqual(written { $0.engineRestarted = true; $0.buffersPlayedBack = 0 }, SpeechProbeVerdict(.failed, "engine_stopped"))
        XCTAssertEqual(written { $0.formatError = true; $0.buffersScheduled = 0; $0.buffersPlayedBack = 0 },
                       SpeechProbeVerdict(.failed, "format"))
        XCTAssertEqual(written { $0.cancelled = "interrupted"; $0.buffersPlayedBack = 3 },
                       SpeechProbeVerdict(.cut, "cancelled_interrupted"))
        XCTAssertEqual(written { $0.cancelled = "stopped"; $0.buffersPlayedBack = 0 },
                       SpeechProbeVerdict(.failed, "cancelled_stopped"))
    }

    func testASpokenSentenceIsFullOnlyWhenItFinished() {
        func spoken(_ change: (inout SpeechProbeFacts) -> Void) -> SpeechProbeVerdict {
            var facts = SpeechProbeFacts(mode: .speak)
            change(&facts)
            return SpeechProbeRules.classify(facts)
        }
        XCTAssertEqual(spoken { $0.started = true; $0.finished = true }, SpeechProbeVerdict(.full, "finished"))
        XCTAssertEqual(spoken { $0.started = true; $0.paused = true; $0.finished = true },
                       SpeechProbeVerdict(.full, "finished_after_pause"))
        XCTAssertEqual(spoken { $0.started = true; $0.paused = true; $0.timedOut = true }, SpeechProbeVerdict(.cut, "paused"))
        XCTAssertEqual(spoken { $0.started = true; $0.timedOut = true }, SpeechProbeVerdict(.cut, "no_finish"))
        XCTAssertEqual(spoken { $0.timedOut = true }, SpeechProbeVerdict(.failed, "never_started"))
        XCTAssertEqual(spoken { $0.started = true; $0.systemCancelled = true }, SpeechProbeVerdict(.cut, "system_cancelled"))
        XCTAssertEqual(spoken { $0.started = true; $0.cancelled = "guided" }, SpeechProbeVerdict(.cut, "cancelled_guided"))
        XCTAssertEqual(spoken { $0.voiceFound = false }, SpeechProbeVerdict(.noVoice, "no_voice"))
    }

    func testTheWatchdogsNeverLeaveTheSpotterMuted() {
        // The engine's own limit lies beyond the longest attempt the app can make, so it only acts on a lost callback.
        XCTAssertGreaterThan(
            ProbeTimings.muteMaxMs, ProbeTimings.synthesisMs + ProbeTimings.playbackDeadlineMs(audioMs: 10_000))
        XCTAssertGreaterThan(ProbeTimings.muteMaxMs, ProbeTimings.speakMs)
        XCTAssertEqual(ProbeTimings.playbackDeadlineMs(audioMs: 3_000), 5_000)
        XCTAssertEqual(ProbeTimings.playbackDeadlineMs(audioMs: -5), ProbeTimings.playbackMarginMs)
    }

    // MARK: JavaScriptCore probe and log details

    func testTheJavaScriptProbeAnswer() {
        var sum = 0
        for index in 0..<JSProbe.iterations { sum = (sum + index * 7) % JSProbe.modulus }
        XCTAssertEqual(JSProbe.expected, sum)
        XCTAssertTrue(JSProbe.check("{\"n\":\(sum),\"count\":3,\"text\":\"sono às 10:00\"}"))
        XCTAssertFalse(JSProbe.check("{\"n\":\(sum + 1),\"count\":3,\"text\":\"sono às 10:00\"}"))
        XCTAssertFalse(JSProbe.check("{\"n\":\(sum),\"count\":3,\"text\":\"sono as 10:00\"}"))
        XCTAssertFalse(JSProbe.check("not json"))
        XCTAssertFalse(JSProbe.check(nil))
        XCTAssertTrue(JSProbe.script.contains("for (var i = 0; i < \(JSProbe.iterations); i++)"))
        XCTAssertEqual(ProbeLog.js(ms: 14, reason: "ok"), "14 ms ok")
    }

    func testTheSpeechDetailHoldsCodesAndNumbersOnly() {
        var facts = SpeechProbeFacts(mode: .write)
        facts.buffersReceived = 12
        facts.buffersScheduled = 8
        facts.buffersPlayedBack = 8
        facts.endedBy = "empty_buffer"
        facts.audioMs = 3_600
        facts.playMs = 3_700
        let detail = ProbeLog.speech(
            facts, SpeechProbeVerdict(.full, "played"), totalMs: 3_950, synthMs: 180, lockedAtStart: true,
            appAtStart: "background", wireless: false, output: "Speaker")
        XCTAssertEqual(
            detail,
            "write full played total 3950 ms synth 180 ms audio 3600 ms play 3700 ms buffers 12/8/8 end empty_buffer"
                + " locked 1 app background wireless 0 out Speaker")
        var spoken = SpeechProbeFacts(mode: .speak)
        spoken.started = true
        let speakDetail = ProbeLog.speech(
            spoken, SpeechProbeVerdict(.cut, "no_finish"), totalMs: 15_000, synthMs: nil, lockedAtStart: false,
            appAtStart: "active", wireless: true, output: "Bluetooth A2DP/x")
        XCTAssertEqual(
            speakDetail,
            "speak cut no_finish total 15000 ms started 1 paused 0 locked 0 app active wireless 1 out Bluetooth_A2DP_x")
        XCTAssertEqual(ProbeLog.token(""), "-")
        XCTAssertEqual(ProbeLog.token(String(repeating: "a", count: 50)).count, 40)
    }

    func testTheReportSummary() {
        let entries = [
            ProbeSummary.Entry(code: "probe_voices", lang: "pt-BR", ok: true, detail: "1 (default 1, enhanced 0, premium 0) chosen pt-BR q1"),
            ProbeSummary.Entry(code: "probe_speech", lang: "pt-BR", ok: true, detail: "write full played total 1 ms"),
            ProbeSummary.Entry(code: "probe_speech", lang: "pt-BR", ok: false, detail: "write failed synth_none total 8000 ms"),
            ProbeSummary.Entry(code: "probe_speech", lang: "pt-BR", ok: true, detail: "write full played total 2 ms"),
            ProbeSummary.Entry(code: "probe_confirm", lang: "pt-BR", ok: true, detail: "yes raw yes endpoint guard 400 ms"),
            ProbeSummary.Entry(code: "probe_confirm", lang: "pt-BR", ok: nil, detail: "none raw none not_spoken guard 400 ms"),
            ProbeSummary.Entry(code: "probe_js", lang: "pt-BR", ok: true, detail: "12 ms ok"),
            ProbeSummary.Entry(code: "probe_js", lang: "pt-BR", ok: false, detail: "5000 ms timeout"),
            ProbeSummary.Entry(code: "wake", lang: "pt-BR", ok: nil, detail: "final"),
        ]
        XCTAssertEqual(ProbeSummary.lines(entries), [
            "probe speech 3: write failed synth_none 1, write full played 2",
            "probe answers 2: none 1, yes 1",
            "probe answers after a window: yes 1",
            "probe js 2: ok 1, failed 1, slowest 5000 ms",
            "probe voices pt-BR: 1 (default 1, enhanced 0, premium 0) chosen pt-BR q1",
        ])
        XCTAssertEqual(ProbeSummary.lines([]), [])
    }
}
