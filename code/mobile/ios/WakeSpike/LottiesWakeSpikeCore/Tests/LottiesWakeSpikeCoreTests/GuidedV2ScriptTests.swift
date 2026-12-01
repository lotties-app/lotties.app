import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

/// The guided test v2's script and sentences against the wake data the prototype bundles: the phone never says the wake
/// word or a spelling of it, never ends a sentence with a yes or no word, asks for every phrase in a way the person can
/// follow with the screen locked, and runs the prompts in order with at most one retry.
final class GuidedV2ScriptTests: XCTestCase {
    private static let spike = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    private func wakeWords(_ url: URL) throws -> V2WakeWords {
        let data = try Data(contentsOf: url)
        let config = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let wake = try XCTUnwrap(config["wake"] as? [String: Any])
        let recognized = try XCTUnwrap(config["recognized"] as? [String: Any])
        let confirm = try XCTUnwrap(config["confirm"] as? [String: Any])
        let spellings = try XCTUnwrap(recognized["spellings"] as? [String])
        let spoken = try XCTUnwrap(config["spokenWakeWord"] as? String)
        let phrases = try XCTUnwrap(wake["phrases"] as? [String])
        let yes = try XCTUnwrap(confirm["yes"] as? [String])
        let no = try XCTUnwrap(confirm["no"] as? [String])
        return V2WakeWords(spellings: spellings, spokenWakeWord: spoken, wakePhrases: phrases, confirmWords: yes + no)
    }

    /// Every language with the wake data the prototype may bundle (the repository's files and the English copy).
    private func languages() throws -> [(String, V2WakeWords)] {
        let portuguese = try wakeWords(Self.spike
            .appendingPathComponent("../../../web/src/handsFree/wakeConfig.json").standardizedFileURL)
        var list: [(String, V2WakeWords)] = [("pt-BR", portuguese)]
        let english = [
            Self.spike.appendingPathComponent("../../../web/src/handsFree/wakeConfig.en.json").standardizedFileURL,
            Self.spike.appendingPathComponent("data/wakeConfig.en.json"),
        ].filter { FileManager.default.fileExists(atPath: $0.path) }
        XCTAssertFalse(english.isEmpty)
        for url in english {
            let words = try wakeWords(url)
            list.append(("en", words))
        }
        return list
    }

    func testTheScriptHasTheThreeBlocksInOrder() {
        for language in ["pt-BR", "en"] {
            let items = V2Script.items(language)
            let prompts = V2Script.prompts(language)
            XCTAssertEqual(Set(prompts.map(\.id)).count, prompts.count, "ids are unique")
            XCTAssertEqual(prompts.count, 18)
            // A, the lock pause, B, the unlock pause, C.
            let shape: [String] = items.map { item in
                switch item {
                case .prompt(let prompt): return prompt.block.rawValue
                case .pause(let pause): return pause.rawValue
                }
            }
            var expectedShape = [String](repeating: "A", count: 9)
            expectedShape.append("lock")
            expectedShape.append(contentsOf: [String](repeating: "B", count: 5))
            expectedShape.append("unlock")
            expectedShape.append(contentsOf: [String](repeating: "C", count: 4))
            XCTAssertEqual(shape, expectedShape)
            let blockA = prompts.filter { $0.block == .a }
            XCTAssertEqual(blockA.filter { $0.kind == .wake }.count, 3)
            XCTAssertEqual(blockA.filter { $0.kind == .command }.count, 6)
            XCTAssertEqual(blockA.compactMap(\.answer), [.yes, .no], "one yes and one no round with the screen open")
            let blockB = prompts.filter { $0.block == .b }
            XCTAssertTrue(blockB.contains { $0.kind == .wake })
            XCTAssertEqual(blockB.compactMap(\.answer), [.yes, .no])
            XCTAssertTrue(prompts.filter { $0.block == .c }.allSatisfy { $0.kind == .negative && $0.answer == nil })
            XCTAssertTrue(prompts.filter { $0.block != .c }.allSatisfy { $0.kind.shouldWake })
            // About one prompt in three asks a yes/no question.
            let commands = prompts.filter { $0.kind == .command }
            XCTAssertEqual(commands.filter { $0.answer != nil }.count, 4)
            XCTAssertEqual(commands.count, 10)
        }
        XCTAssertEqual(V2Pause.lock.seconds, 120)
        XCTAssertEqual(V2Pause.unlock.seconds, 30)
    }

    func testThePromptsAreTheOnesAsked() {
        let portuguese = V2Script.prompts("pt-BR")
        XCTAssertEqual(portuguese.first { $0.id == "a7" }?.say, "lótis, acaba de dormir")
        XCTAssertEqual(portuguese.first { $0.id == "a6" }?.expected, "mamadeira de cento e vinte mililitros")
        XCTAssertEqual(
            portuguese.filter { $0.block == .c }.map(\.say),
            ["lotes de terreno", "loteria", "olha o pote", "a flor de lótus"])
        let english = V2Script.prompts("en")
        XCTAssertEqual(english.first { $0.id == "a7" }?.say, "Lotties, she just fell asleep")
        XCTAssertEqual(english.filter { $0.block == .c }.count, 4)
        for language in ["pt-BR", "en"] {
            for prompt in V2Script.prompts(language) {
                switch prompt.kind {
                case .wake:
                    XCTAssertNil(prompt.spoken)
                    XCTAssertNil(prompt.expected)
                case .command:
                    // The screen shows the wake word and then exactly what the phone asks for.
                    let spoken = prompt.spoken
                    XCTAssertNotNil(spoken)
                    XCTAssertNotNil(prompt.expected)
                    let wakeWord = language == "en" ? "lotties" : "lótis"
                    XCTAssertEqual(
                        SpokenWords.of(prompt.say, keepApostrophe: true),
                        [wakeWord] + SpokenWords.of(spoken ?? "", keepApostrophe: true), prompt.id)
                case .negative:
                    XCTAssertEqual(prompt.spoken, prompt.say)
                    XCTAssertNil(prompt.expected)
                }
            }
        }
    }

    func testThePhoneNeverSaysTheWakeWordNorEndsWithAnAnswer() throws {
        for (language, words) in try languages() {
            let sentences = V2Speech.all(language, words: words)
            XCTAssertGreaterThan(sentences.count, 36)
            for sentence in sentences {
                XCTAssertTrue(words.allows(sentence), "\(language): \(sentence)")
                XCTAssertFalse(
                    EchoGuard.endsWithConfirmWord(sentence, confirmPhrases: words.confirmWords),
                    "\(language): \(sentence)")
            }
        }
    }

    func testANegativePhraseNamingASpellingIsReadFromTheScreen() throws {
        for (language, words) in try languages() {
            let prompts = V2Script.prompts(language)
            for (index, prompt) in prompts.enumerated() where prompt.kind == .negative {
                let cue = V2Speech.cue(prompt, number: index + 1, retry: false, language: language, words: words)
                let phrase = try XCTUnwrap(prompt.spoken)
                if words.allows(phrase) {
                    XCTAssertTrue(cue.hasSuffix(phrase + "."), cue)
                } else {
                    XCTAssertTrue(cue.contains(language == "en" ? "read the phrase on the screen" : "leia a frase da tela"), cue)
                }
            }
        }
        let (_, pt) = try XCTUnwrap(languages().first)
        let negatives = V2Script.prompts("pt-BR").filter { $0.kind == .negative }
        XCTAssertEqual(negatives.map { V2Speech.sayable($0, words: pt) }, [false, true, true, false])
    }

    func testTheCuesAndQuestions() throws {
        let words = V2WakeWords(spellings: ["lótis", "lotes"], spokenWakeWord: "lótis", wakePhrases: ["lotes"], confirmWords: ["sim", "não"])
        let prompts = V2Script.prompts("pt-BR")
        let wake = try XCTUnwrap(prompts.first)
        XCTAssertEqual(
            V2Speech.cue(wake, number: 1, retry: false, language: "pt-BR", words: words),
            "Frase 1. Depois do bipe, diga só o nome do app.")
        let diaper = try XCTUnwrap(prompts.first { $0.id == "a4" })
        XCTAssertEqual(
            V2Speech.cue(diaper, number: 4, retry: true, language: "pt-BR", words: words),
            "Mais uma vez. Frase 4. Depois do bipe, diga o nome do app e: fralda de xixi. Depois vem uma pergunta.")
        let english = try XCTUnwrap(V2Script.prompts("en").first { $0.id == "a5" })
        XCTAssertEqual(
            V2Speech.cue(english, number: 5, retry: false, language: "en", words: words),
            "Phrase 5. After the beep, say the app's name and: dirty diaper.")
        XCTAssertEqual(V2Speech.question(.no, "pt-BR"), "Pergunta de teste. Responda não depois do bipe.")
        XCTAssertEqual(V2Speech.question(.yes, "en"), "Test question. Answer yes after the beep.")
        XCTAssertEqual(V2Speech.pause(.lock, "pt-BR"), "Bloqueie a tela agora. O teste continua em 2 minutos.")
        // The question says which answer to give.
        XCTAssertTrue(SpokenWords.of(V2Speech.question(.yes, "pt-BR"), keepApostrophe: false).contains("sim"))
        XCTAssertTrue(SpokenWords.of(V2Speech.question(.no, "en"), keepApostrophe: false).contains("no"))
    }

    func testThePlanRunsEveryItemAndRetriesOnce() throws {
        var plan = V2Plan(items: V2Script.items("pt-BR"))
        XCTAssertEqual(plan.promptCount, 18)
        var numbers: [Int] = []
        var pauses: [V2Pause] = []
        var seqs: [Int] = []
        var last: Bool?
        loop: for _ in 0..<100 {
            switch plan.next(lastWoke: last) {
            case .prompt(let prompt, let number, let attempt, let seq):
                XCTAssertEqual(attempt, 1)
                numbers.append(number)
                seqs.append(seq)
                last = prompt.kind.shouldWake
            case .pause(let pause):
                pauses.append(pause)
                last = nil
            case .done:
                break loop
            }
        }
        XCTAssertEqual(numbers, Array(1...18))
        XCTAssertEqual(seqs, Array(1...18))
        XCTAssertEqual(pauses, [.lock, .unlock])
        XCTAssertTrue(plan.finished)
        XCTAssertEqual(plan.next(lastWoke: nil), .done)
    }

    func testAMissIsTriedOnceMoreAndANegativeNever() throws {
        let prompts = V2Script.prompts("pt-BR")
        let wake = try XCTUnwrap(prompts.first)
        let negative = try XCTUnwrap(prompts.last)
        var plan = V2Plan(items: [.prompt(wake), .prompt(negative)])
        XCTAssertEqual(plan.next(lastWoke: nil), .prompt(wake, number: 1, attempt: 1, seq: 1))
        XCTAssertEqual(plan.next(lastWoke: false), .prompt(wake, number: 1, attempt: 2, seq: 2))
        XCTAssertEqual(plan.next(lastWoke: false), .prompt(negative, number: 2, attempt: 1, seq: 3), "one retry only")
        XCTAssertEqual(plan.next(lastWoke: false), .done, "quiet is the right answer for a negative")
        var woke = V2Plan(items: [.prompt(wake), .prompt(negative)])
        _ = woke.next(lastWoke: nil)
        XCTAssertEqual(woke.next(lastWoke: true), .prompt(negative, number: 2, attempt: 1, seq: 2))
        XCTAssertEqual(woke.next(lastWoke: true), .done, "a false wake is never retried")
        XCTAssertEqual(V2Plan(items: []).promptCount, 0)
    }

    func testTimings() {
        XCTAssertEqual(V2Timings.beepGuardMs(wireless: false), 150)
        XCTAssertEqual(V2Timings.beepGuardMs(wireless: true), 450)
        XCTAssertEqual(V2Timings.listenWatchdogMs(commandMaxMs: 8_000, guardMs: 150), 150 + 7_000 + 8_000 + 5_000)
        XCTAssertEqual(V2Timings.answerWatchdogMs(guardMs: 450, listenMs: 4_000), 7_450)
        // Enough room for every attempt of the script, each tried twice.
        XCTAssertGreaterThanOrEqual(V2Timings.maxClips, V2Script.prompts("pt-BR").count * V2Timings.maxAttempts)
    }
}
