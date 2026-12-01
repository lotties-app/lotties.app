import Foundation
import XCTest
@testable import LottiesWakeCore

/// The echo guard, the self-wake check of every sentence native speaks, the voice tags (Android's GuardsTest and
/// SpokenStringsTest, against the repository's data and the core's own sentences).
final class GuardsTests: XCTestCase {
    func testAWirelessOutputGetsALongerGuard() {
        XCTAssertEqual(EchoGuard.guardMs(wirelessOutput: false), 400)
        XCTAssertEqual(EchoGuard.guardMs(wirelessOutput: true), 1_200)
        XCTAssertEqual(EchoGuard.maxMs, 1_200)
    }

    func testAQuestionEndingWithAConfirmWordIsRefused() throws {
        let pt = try RepoData.language("pt-BR")
        let en = try RepoData.language("en")
        let ptWords = pt.yes + pt.no
        let enWords = en.yes + en.no
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Anoto a fralda? Diga sim.", confirmPhrases: ptWords))
        XCTAssertTrue(EchoGuard.endsWithConfirmWord("Log a bottle? Say yes.", confirmPhrases: enWords))
        XCTAssertFalse(EchoGuard.endsWithConfirmWord(
            "Diga sim para anotar a temperatura de 38 vírgula 5 graus.", confirmPhrases: ptWords))
        XCTAssertFalse(EchoGuard.endsWithConfirmWord(
            "Say yes to log a temperature of 38.5 degrees.", confirmPhrases: enWords))
    }

    func testASentenceNamingTheWakeWordIsRefusedInBothLanguages() throws {
        let pt = try RepoData.language("pt-BR")
        let en = try RepoData.language("en")
        XCTAssertTrue(SelfWake.names("Abra o Lotties.", forbidden: pt.selfWake))
        XCTAssertTrue(SelfWake.names("Abra o lótis agora", forbidden: pt.selfWake))
        XCTAssertTrue(SelfWake.names("Peça ao lotes", forbidden: pt.selfWake))
        XCTAssertTrue(SelfWake.names("Open Lottie's page", forbidden: en.selfWake))
        XCTAssertTrue(SelfWake.names("Ask Lottie later", forbidden: en.selfWake))
        XCTAssertTrue(SelfWake.names("a lot ease", forbidden: en.selfWake))
        // A word of a longer phrase alone is not the phrase: "a lot", "ao" are said freely.
        XCTAssertFalse(SelfWake.names("That was a lot of milk.", forbidden: en.selfWake))
        XCTAssertFalse(SelfWake.names("Não consegui anotar agora. Abra o aplicativo.", forbidden: pt.selfWake))
        XCTAssertFalse(SelfWake.names("", forbidden: pt.selfWake))
    }

    /// The core's own sentences (code/web/src/i18n/locales/*/wakeCore.json) pass native's check in both languages.
    func testTheCoreSentencesNeverNameTheWakeWord() throws {
        for (code, file) in [("pt-BR", "pt-BR"), ("en", "en")] {
            let language = try RepoData.language(code)
            let url = RepoData.wake.appendingPathComponent("../../../web/src/i18n/locales/\(file)/wakeCore.json")
                .standardizedFileURL
            let root = try XCTUnwrap(
                JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
            let speech = try XCTUnwrap((root["wakeCore"] as? [String: Any])?["speech"] as? [String: String])
            XCTAssertGreaterThanOrEqual(speech.count, 5)
            for (key, sentence) in speech {
                XCTAssertTrue(
                    SpeechRules.allowed(sentence, asking: false, selfWake: language.selfWake,
                                        confirmWords: language.yes + language.no),
                    "\(code) \(key)")
            }
        }
    }

    func testSpeechRulesRefuseEmptyAndConfirmEndingQuestions() throws {
        let pt = try RepoData.language("pt-BR")
        let confirm = pt.yes + pt.no
        XCTAssertFalse(SpeechRules.allowed("  ", asking: false, selfWake: pt.selfWake, confirmWords: confirm))
        XCTAssertFalse(SpeechRules.allowed("Anoto? Diga sim.", asking: true, selfWake: pt.selfWake, confirmWords: confirm))
        XCTAssertTrue(SpeechRules.allowed("Anoto? Diga sim.", asking: false, selfWake: pt.selfWake, confirmWords: confirm))
        XCTAssertTrue(SpeechRules.allowed(
            "Diga sim para anotar a fralda.", asking: true, selfWake: pt.selfWake, confirmWords: confirm))
    }

    func testVoiceTags() {
        XCTAssertEqual(VoiceTags.candidates(language: "pt-BR", locale: "pt-BR", region: "US"), ["pt-BR"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", locale: "en-GB", region: "BR"), ["en-GB", "en-BR", "en-US"])
        XCTAssertEqual(VoiceTags.candidates(language: "en", locale: "en-US", region: nil), ["en-US", "en-GB"])
        XCTAssertTrue(VoiceTags.belongs(voiceLanguage: "en_AU", to: "en"))
        XCTAssertFalse(VoiceTags.belongs(voiceLanguage: "pt-PT", to: "pt-BR"))
        XCTAssertFalse(VoiceTags.allowsAnyVariant("pt-BR"))
    }
}
