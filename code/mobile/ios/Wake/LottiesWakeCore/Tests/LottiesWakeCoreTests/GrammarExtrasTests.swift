import Foundation
import XCTest
@testable import LottiesWakeCore

/// The voice phrases on the locked iPhone, native's side (docs/design/53-voice-synonym-catalog.md 5.3 and 5.4, task V7):
/// the snapshot's `phrases` member goes to `wakeData`, `commandGrammar.extra` is read leniently (anything else is no
/// extra, never a reason to stop), an extra phrase with a word the model lacks is dropped and counted while the
/// committed grammar still fails closed (`VoskStages.load`), and the status reports the count only when there was an
/// extra. UNVERIFIED: written without a Swift toolchain; it runs in `ios-wake.yml` (job `core`).
final class GrammarExtrasTests: XCTestCase {
    /// The pt-BR `wakeData` answer with `extra` (its raw JSON text) added to `commandGrammar`.
    static func answer(extra: String) throws -> String {
        let plain = try CoreCallsTests.wakeDataAnswer("pt-BR")
        let grammar = try XCTUnwrap(RawJSON.member(plain, path: ["value", "commandGrammar"]))
        XCTAssertTrue(grammar.hasSuffix("}"))
        let withExtra = String(grammar.dropLast()) + #","extra":"# + extra + "}"
        return plain.replacingOccurrences(of: grammar, with: withExtra)
    }

    func testReadsTheExtraBesideTheCommittedGrammar() throws {
        let plain = try CoreCallsTests.wakeData("pt-BR")
        XCTAssertNil(plain.extraPhrasesVersion)
        XCTAssertEqual(plain.extraPhrases, [])
        let text = try Self.answer(extra: #"{"phrasesVersion":7,"phrases":["fralda de caca","nanou"]}"#)
        let data = try XCTUnwrap(CoreCalls.wakeData(text, language: .ptBR))
        XCTAssertEqual(data.extraPhrasesVersion, 7)
        XCTAssertEqual(data.extraPhrases, ["fralda de caca", "nanou"])
        // The committed grammar is read as before (native's fail-closed check still covers it alone).
        XCTAssertEqual(data.grammarPhrases, plain.grammarPhrases)
        XCTAssertEqual(data.grammarVersion, plain.grammarVersion)
    }

    func testAnExtraThatIsNotOneIsNoExtraNeverAFailure() throws {
        let plain = try CoreCallsTests.wakeData("pt-BR")
        let committed = try XCTUnwrap(plain.grammarPhrases.first(where: { $0 != "[unk]" }))
        for extra in [
            "null", "1", #""x""#, "[]", "{}",
            #"{"phrasesVersion":0,"phrases":["nanou"]}"#,
            #"{"phrasesVersion":-2,"phrases":["nanou"]}"#,
            #"{"phrasesVersion":1.5,"phrases":["nanou"]}"#,
            #"{"phrasesVersion":"7","phrases":["nanou"]}"#,
            #"{"phrasesVersion":true,"phrases":["nanou"]}"#,
            #"{"phrasesVersion":7,"phrases":"nanou"}"#,
            #"{"phrasesVersion":7,"phrases":[]}"#,
            #"{"phrasesVersion":7,"phrases":["[unk]","",1]}"#,
            #"{"phrasesVersion":7,"phrases":[\#(JSONText.string(committed))]}"#,
        ] {
            let data = try XCTUnwrap(CoreCalls.wakeData(try Self.answer(extra: extra), language: .ptBR), extra)
            XCTAssertNil(data.extraPhrasesVersion, extra)
            XCTAssertEqual(data.extraPhrases, [], extra)
            XCTAssertEqual(data.grammarPhrases, plain.grammarPhrases, extra)
        }
        // A repeat, `[unk]` and a committed phrase are left out; the rest stays, in order.
        let mixed = try XCTUnwrap(CoreCalls.wakeData(
            try Self.answer(extra: #"{"phrasesVersion":3,"phrases":["b a","[unk]","b a",\#(JSONText.string(committed)),"c"]}"#),
            language: .ptBR))
        XCTAssertEqual(mixed.extraPhrases, ["b a", "c"])
    }

    func testDropsEachExtraPhraseWithAWordTheModelLacks() {
        var asked: [String] = []
        let model: Set<String> = ["fralda", "de", "caca", "nanou", "mamá", "cento", "e", "vinte"]
        let result = GrammarExtras.keep(
            ["fralda de caca", "fralda de cocozão", "nanou", "mamá de cento e vinte", "capotou"]
        ) { word in
            asked.append(word)
            return model.contains(word)
        }
        XCTAssertEqual(result.kept, ["fralda de caca", "nanou", "mamá de cento e vinte"])
        XCTAssertEqual(result.dropped, 2)
        // Each word is asked of the model once.
        XCTAssertEqual(asked.count, Set(asked).count)
        XCTAssertEqual(GrammarExtras.keep([]) { _ in false }.dropped, 0)
        let none = GrammarExtras.keep(["a b"]) { _ in false }
        XCTAssertEqual(none.kept, [])
        XCTAssertEqual(none.dropped, 1)
    }

    func testAPageGrammarWithAnExtraStartsAsBefore() throws {
        let pt = try CoreCallsTests.wakeData("pt-BR")
        let options: [String: Any] = [
            "language": "pt-BR", "locale": "pt-BR", "accountKey": CoreCallsTests.key, "limitHours": 2,
            "night": false, "listenOnly": false, "commandEngine": "auto",
            "commandGrammar": [
                "version": pt.grammarVersion, "model": pt.grammarModel, "language": "pt-BR",
                "phrases": ["lotes", "[unk]"],
                "extra": ["phrasesVersion": 4, "phrases": ["fralda de caca"]] as [String: Any],
            ] as [String: Any],
        ]
        // Native uses the core's grammar (its `wakeData` with the snapshot's phrases); the page's extra changes nothing.
        XCTAssertNotNil(StartOptions.read(options, data: pt))
    }

    func testTheWakeDataInputCarriesTheSnapshotPhrasesOnly() {
        XCTAssertEqual(CoreCalls.wakeDataInput(.ptBR), #"{"language":"pt-BR"}"#)
        XCTAssertEqual(CoreCalls.wakeDataInput(.en, snapshot: nil), #"{"language":"en"}"#)
        let member = #"{"version":7,"bundle":"abc","entries":{"pt-BR":[]}}"#
        let snapshot = #"{"format":"lotties-wake-snapshot","version":1,"slice":null,"phrases":"# + member + "}"
        XCTAssertEqual(
            CoreCalls.wakeDataInput(.ptBR, snapshot: snapshot),
            #"{"language":"pt-BR","phrases":"# + member + "}")
        // No member, a snapshot that is not one value, or not JSON: the input without phrases.
        for other in [
            #"{"format":"lotties-wake-snapshot","version":1}"#,
            #"{"phrases":1}, "language":"en""#,
            "not json",
        ] {
            XCTAssertFalse(CoreCalls.wakeDataInput(.ptBR, snapshot: other).contains(#""language":"en""#))
            XCTAssertEqual(RawJSON.member(CoreCalls.wakeDataInput(.ptBR, snapshot: other), path: ["language"]),
                           JSONText.string("pt-BR"))
        }
        XCTAssertEqual(
            CoreCalls.wakeDataInput(.ptBR, snapshot: #"{"format":"lotties-wake-snapshot","version":1}"#),
            #"{"language":"pt-BR"}"#)
    }

    func testTheStatusReportsTheDropsOnlyWithAnExtra() {
        var facts = StatusFacts()
        XCTAssertNil(WakeWire.status(facts)["extraDropped"])
        facts.extraDropped = 0
        XCTAssertEqual((WakeWire.status(facts)["extraDropped"] as? NSNumber)?.intValue, 0)
        facts.extraDropped = 3
        XCTAssertEqual((WakeWire.status(facts)["extraDropped"] as? NSNumber)?.intValue, 3)
    }
}
