import Foundation

// The guided test v2 of the prototype (build 63.4; docs/IPHONE-WAKE-TEST.md "Teste guiado v2"): the phone itself says
// each phrase to be said (never the wake word: the person is asked to say "the app's name"), plays a beep, listens,
// records what was heard and a clip of the attempt, and moves on by itself, so the whole test runs hands-free, a block
// of it with the screen locked. This file holds the script (the prompts per language, in blocks), the sentences the
// phone says and the order the runner follows (`V2Plan`, with at most one automatic retry of a prompt that should wake
// and did not). Pure and Foundation only, so the Linux job tests it against the wake data the prototype bundles.

/// A + screen open, B + screen locked, C + phrases that must not wake.
public enum V2Block: String, Codable, CaseIterable, Equatable {
    case a = "A"
    case b = "B"
    case c = "C"
}

public enum V2Kind: String, Codable, Equatable {
    /// The wake word alone.
    case wake
    /// The wake word and a command (or a question to the app).
    case command
    /// A phrase that must NOT wake.
    case negative

    public var shouldWake: Bool { self != .negative }
}

/// The answer the person gives in a yes/no round.
public enum V2Answer: String, Codable, Equatable {
    case yes, no
}

public struct V2Prompt: Equatable {
    /// Unique in the script (`a4`, `b3`, `c1`).
    public let id: String
    public let block: V2Block
    public let kind: V2Kind
    /// What the person says after the beep, as the screen shows it ("lótis, fralda de xixi").
    public let say: String
    /// What the phone asks for: the command said after the wake word, or the whole phrase of a negative prompt; nil for
    /// the wake word alone. Never the wake word (`V2Speech.sayable` decides whether a negative phrase can be said).
    public let spoken: String?
    /// The command as the command grammar writes it (numbers in words), compared with what stage 2 understood; nil for
    /// the wake word alone and the negative phrases.
    public let expected: String?
    /// A yes/no round after the command, and the answer the person is asked to give.
    public let answer: V2Answer?

    public init(
        id: String, block: V2Block, kind: V2Kind, say: String, spoken: String? = nil, expected: String? = nil,
        answer: V2Answer? = nil
    ) {
        self.id = id
        self.block = block
        self.kind = kind
        self.say = say
        self.spoken = spoken
        self.expected = expected
        self.answer = answer
    }
}

/// A wait between blocks: the phone says what to do, then waits `seconds` (counted from the end of the sentence).
public enum V2Pause: String, Codable, Equatable {
    /// Before block B: "lock the screen now".
    case lock
    /// Before block C: "you can unlock the phone and look at the screen" (two of its phrases cannot be said by the
    /// phone, see `V2Speech.cue`).
    case unlock

    public var seconds: Int {
        switch self {
        case .lock: return V2Timings.lockPauseSeconds
        case .unlock: return V2Timings.unlockPauseSeconds
        }
    }
}

public enum V2Item: Equatable {
    case prompt(V2Prompt)
    case pause(V2Pause)
}

/// The script per language: block A (screen open: the wake word alone three times, six commands, two of them followed by
/// a yes/no round, "sim" and "não"), the lock pause, block B (screen locked: five attempts of the same kinds, two
/// rounds), the unlock pause, block C (four phrases that must not wake). About 5 to 8 minutes.
public enum V2Script {
    /// Bumped whenever a prompt or sentence changes, so a report says which script it ran.
    public static let version = 1

    public static func items(_ language: String) -> [V2Item] {
        language == "en" ? english : portuguese
    }

    public static func prompts(_ language: String) -> [V2Prompt] {
        items(language).compactMap { item in
            if case .prompt(let prompt) = item { return prompt }
            return nil
        }
    }

    static let portuguese: [V2Item] = [
        .prompt(V2Prompt(id: "a1", block: .a, kind: .wake, say: "lótis")),
        .prompt(V2Prompt(id: "a2", block: .a, kind: .wake, say: "lótis")),
        .prompt(V2Prompt(id: "a3", block: .a, kind: .wake, say: "lótis")),
        .prompt(V2Prompt(
            id: "a4", block: .a, kind: .command, say: "lótis, fralda de xixi", spoken: "fralda de xixi",
            expected: "fralda de xixi", answer: .yes)),
        .prompt(V2Prompt(
            id: "a5", block: .a, kind: .command, say: "lótis, fralda suja", spoken: "fralda suja",
            expected: "fralda suja")),
        .prompt(V2Prompt(
            id: "a6", block: .a, kind: .command, say: "lótis, mamadeira de 120 mililitros",
            spoken: "mamadeira de 120 mililitros", expected: "mamadeira de cento e vinte mililitros", answer: .no)),
        .prompt(V2Prompt(
            id: "a7", block: .a, kind: .command, say: "lótis, acaba de dormir", spoken: "acaba de dormir",
            expected: "acaba de dormir")),
        .prompt(V2Prompt(
            id: "a8", block: .a, kind: .command, say: "lótis, acordou", spoken: "acordou", expected: "acordou")),
        .prompt(V2Prompt(
            id: "a9", block: .a, kind: .command, say: "lótis, quando foi a última mamada?",
            spoken: "quando foi a última mamada", expected: "quando foi a última mamada")),
        .pause(.lock),
        .prompt(V2Prompt(id: "b1", block: .b, kind: .wake, say: "lótis")),
        .prompt(V2Prompt(
            id: "b2", block: .b, kind: .command, say: "lótis, fralda de xixi", spoken: "fralda de xixi",
            expected: "fralda de xixi")),
        .prompt(V2Prompt(
            id: "b3", block: .b, kind: .command, say: "lótis, acaba de dormir", spoken: "acaba de dormir",
            expected: "acaba de dormir", answer: .yes)),
        .prompt(V2Prompt(
            id: "b4", block: .b, kind: .command, say: "lótis, mamadeira de 120 mililitros",
            spoken: "mamadeira de 120 mililitros", expected: "mamadeira de cento e vinte mililitros")),
        .prompt(V2Prompt(
            id: "b5", block: .b, kind: .command, say: "lótis, acordou", spoken: "acordou", expected: "acordou",
            answer: .no)),
        .pause(.unlock),
        .prompt(V2Prompt(id: "c1", block: .c, kind: .negative, say: "lotes de terreno", spoken: "lotes de terreno")),
        .prompt(V2Prompt(id: "c2", block: .c, kind: .negative, say: "loteria", spoken: "loteria")),
        .prompt(V2Prompt(id: "c3", block: .c, kind: .negative, say: "olha o pote", spoken: "olha o pote")),
        .prompt(V2Prompt(id: "c4", block: .c, kind: .negative, say: "a flor de lótus", spoken: "a flor de lótus")),
    ]

    static let english: [V2Item] = [
        .prompt(V2Prompt(id: "a1", block: .a, kind: .wake, say: "Lotties")),
        .prompt(V2Prompt(id: "a2", block: .a, kind: .wake, say: "Lotties")),
        .prompt(V2Prompt(id: "a3", block: .a, kind: .wake, say: "Lotties")),
        .prompt(V2Prompt(
            id: "a4", block: .a, kind: .command, say: "Lotties, wet diaper", spoken: "wet diaper",
            expected: "wet diaper", answer: .yes)),
        .prompt(V2Prompt(
            id: "a5", block: .a, kind: .command, say: "Lotties, dirty diaper", spoken: "dirty diaper",
            expected: "dirty diaper")),
        .prompt(V2Prompt(
            id: "a6", block: .a, kind: .command, say: "Lotties, bottle of 120 milliliters",
            spoken: "bottle of 120 milliliters", expected: "bottle of one hundred twenty milliliters", answer: .no)),
        .prompt(V2Prompt(
            id: "a7", block: .a, kind: .command, say: "Lotties, she just fell asleep", spoken: "she just fell asleep",
            expected: "she just fell asleep")),
        .prompt(V2Prompt(
            id: "a8", block: .a, kind: .command, say: "Lotties, she woke up", spoken: "she woke up",
            expected: "she woke up")),
        .prompt(V2Prompt(
            id: "a9", block: .a, kind: .command, say: "Lotties, when was the last feed?",
            spoken: "when was the last feed", expected: "when was the last feed")),
        .pause(.lock),
        .prompt(V2Prompt(id: "b1", block: .b, kind: .wake, say: "Lotties")),
        .prompt(V2Prompt(
            id: "b2", block: .b, kind: .command, say: "Lotties, wet diaper", spoken: "wet diaper",
            expected: "wet diaper")),
        .prompt(V2Prompt(
            id: "b3", block: .b, kind: .command, say: "Lotties, she just fell asleep", spoken: "she just fell asleep",
            expected: "she just fell asleep", answer: .yes)),
        .prompt(V2Prompt(
            id: "b4", block: .b, kind: .command, say: "Lotties, bottle of 120 milliliters",
            spoken: "bottle of 120 milliliters", expected: "bottle of one hundred twenty milliliters")),
        .prompt(V2Prompt(
            id: "b5", block: .b, kind: .command, say: "Lotties, she woke up", spoken: "she woke up",
            expected: "she woke up", answer: .no)),
        .pause(.unlock),
        .prompt(V2Prompt(id: "c1", block: .c, kind: .negative, say: "lots of fun", spoken: "lots of fun")),
        .prompt(V2Prompt(id: "c2", block: .c, kind: .negative, say: "a lottery ticket", spoken: "a lottery ticket")),
        .prompt(V2Prompt(id: "c3", block: .c, kind: .negative, say: "a latte, please", spoken: "a latte, please")),
        .prompt(V2Prompt(id: "c4", block: .c, kind: .negative, say: "a lotus flower", spoken: "a lotus flower")),
    ]
}

/// What a sentence the phone says must never contain: the configured wake phrases, the spoken wake word and every
/// recognised spelling (the data of the session's language).
public struct V2WakeWords: Equatable {
    public let spellings: [String]
    public let spokenWakeWord: String
    public let wakePhrases: [String]
    /// The yes/no stage's words: a question must not end with one (its echo would be the last sound before the window).
    public let confirmWords: [String]

    public init(spellings: [String], spokenWakeWord: String, wakePhrases: [String], confirmWords: [String]) {
        self.spellings = spellings
        self.spokenWakeWord = spokenWakeWord
        self.wakePhrases = wakePhrases
        self.confirmWords = confirmWords
    }

    /// Whether the phone may say this sentence: it names no wake phrase, spoken wake word or spelling (`SelfWake`).
    public func allows(_ sentence: String) -> Bool {
        !SelfWake.names(sentence, spellings: spellings, spokenWakeWord: spokenWakeWord, wakePhrases: wakePhrases)
    }
}

/// The sentences the phone says, per language. Each one is checked against the wake data (`V2WakeWords.allows`) by the
/// tests and again by the app before it speaks; a negative phrase that names a spelling ("lotes de terreno", "a flor de
/// lótus", "a lotus flower") is never said: the phone asks the person to read it from the screen instead, which is why
/// block C comes after the unlock pause.
public enum V2Speech {
    public static func intro(_ language: String) -> String {
        language == "en" ? "Starting the guided test." : "Começando o teste guiado."
    }

    public static func pause(_ pause: V2Pause, _ language: String) -> String {
        switch (pause, language == "en") {
        case (.lock, true): return "Lock the screen now. The test goes on in 2 minutes."
        case (.lock, false): return "Bloqueie a tela agora. O teste continua em 2 minutos."
        case (.unlock, true): return "You can unlock the phone and look at the screen. The test goes on in 30 seconds."
        case (.unlock, false): return "Pode desbloquear o celular e olhar a tela. O teste continua em 30 segundos."
        }
    }

    public static func end(_ language: String) -> String {
        language == "en" ? "End of the test. Open the screen to review it." : "Fim do teste. Abra a tela para revisar."
    }

    /// Whether the phone can say the phrase of a negative prompt itself.
    public static func sayable(_ prompt: V2Prompt, words: V2WakeWords) -> Bool {
        guard let spoken = prompt.spoken else { return true }
        return words.allows(spoken)
    }

    /// The instruction before the beep: the phrase number, then what to say, never the wake word ("the app's name").
    public static func cue(_ prompt: V2Prompt, number: Int, retry: Bool, language: String, words: V2WakeWords) -> String {
        let english = language == "en"
        var text = retry ? (english ? "Once more. " : "Mais uma vez. ") : ""
        text += english ? "Phrase \(number). After the beep, " : "Frase \(number). Depois do bipe, "
        switch prompt.kind {
        case .wake:
            text += english ? "say only the app's name." : "diga só o nome do app."
        case .command:
            let command = prompt.spoken ?? ""
            text += english ? "say the app's name and: \(command)." : "diga o nome do app e: \(command)."
            if prompt.answer != nil { text += english ? " Then a question comes." : " Depois vem uma pergunta." }
        case .negative:
            if let phrase = prompt.spoken, sayable(prompt, words: words) {
                text += english ? "say: \(phrase)." : "diga: \(phrase)."
            } else {
                text += english ? "read the phrase on the screen." : "leia a frase da tela."
            }
        }
        return text
    }

    /// The yes/no round's question: says which answer to give, and ends with "the beep" (never with a yes or no word).
    public static func question(_ answer: V2Answer, _ language: String) -> String {
        switch (answer, language == "en") {
        case (.yes, true): return "Test question. Answer yes after the beep."
        case (.no, true): return "Test question. Answer no after the beep."
        case (.yes, false): return "Pergunta de teste. Responda sim depois do bipe."
        case (.no, false): return "Pergunta de teste. Responda não depois do bipe."
        }
    }

    /// Every sentence the script can make the phone say in a language (tests).
    public static func all(_ language: String, words: V2WakeWords) -> [String] {
        var sentences = [intro(language), end(language)]
        sentences += [V2Pause.lock, V2Pause.unlock].map { pause($0, language) }
        sentences += [V2Answer.yes, V2Answer.no].map { question($0, language) }
        let prompts = V2Script.prompts(language)
        for (index, prompt) in prompts.enumerated() {
            for retry in [false, true] {
                sentences.append(cue(prompt, number: index + 1, retry: retry, language: language, words: words))
            }
        }
        return sentences
    }
}

/// The waits of the test. The beep guard and the answer window follow the T10 design (docs/design/51-wake-word.md
/// D7 as changed on 2026-12-01: a short cue guard, more on a wireless output); the other values are this test's.
public enum V2Timings {
    public static let lockPauseSeconds = 120
    public static let unlockPauseSeconds = 30
    /// After the beep was reported played back, this much audio is discarded before listening (the beep's tail);
    /// a wireless output plays it later than "played back".
    public static func beepGuardMs(wireless: Bool) -> Int { wireless ? 450 : 150 }
    /// How long the phone waits for the wake word once listening opened; then the attempt ends without a wake.
    public static let waitForWakeMs = 7_000
    /// The pause between two attempts (after the attempt was saved).
    public static let betweenAttemptsMs = 1_200
    /// The beep must be reported played back within this, else the attempt goes on without it.
    public static let beepWatchdogMs = 1_500
    /// The runner's own limit for one listening phase (the engine ends it sooner by itself: wait for the wake, then
    /// stage 2's own maximum), so an attempt can never hang.
    public static func listenWatchdogMs(commandMaxMs: Int, guardMs: Int) -> Int {
        guardMs + waitForWakeMs + max(0, commandMaxMs) + 5_000
    }
    /// The runner's own limit for a yes/no window.
    public static func answerWatchdogMs(guardMs: Int, listenMs: Int) -> Int {
        guardMs + max(0, listenMs) + 3_000
    }
    /// A clip holds at most this much audio (the listening part and the answer part together).
    public static let maxClipMs = 20_000
    /// At most this many clips per test (the script has 18 prompts, each tried at most twice).
    public static let maxClips = 60
    /// A prompt that should wake is tried at most this many times.
    public static let maxAttempts = 2
}

/// The order of the test: items one at a time; a prompt that should wake and heard no wake word is tried once more.
public struct V2Plan: Equatable {
    public enum Next: Equatable {
        case pause(V2Pause)
        /// `number`: the prompt's place among the prompts (1-based); `attempt`: 1, or 2 for the retry; `seq`: the
        /// attempt's number in the whole test (1-based).
        case prompt(V2Prompt, number: Int, attempt: Int, seq: Int)
        case done
    }

    public let items: [V2Item]
    public let promptCount: Int
    /// The item running (or that ran last); -1 before the first.
    public private(set) var index = -1
    /// The attempt of the current prompt (0 for a pause).
    public private(set) var attempt = 0
    /// Attempts started so far.
    public private(set) var seq = 0

    public init(items: [V2Item]) {
        self.items = items
        promptCount = items.filter { item in
            if case .prompt = item { return true }
            return false
        }.count
    }

    /// The place of the prompt at `index` among the prompts (1-based); 0 for a pause or out of range.
    public func number(at index: Int) -> Int {
        guard items.indices.contains(index), case .prompt = items[index] else { return 0 }
        return items[...index].filter { item in
            if case .prompt = item { return true }
            return false
        }.count
    }

    /// The next step after the current one ended. `lastWoke`: whether the attempt that just ended heard the wake word
    /// (nil after a pause or before the first item).
    public mutating func next(lastWoke: Bool?) -> Next {
        if items.indices.contains(index), case .prompt(let prompt) = items[index], prompt.kind.shouldWake,
           lastWoke == false, attempt < V2Timings.maxAttempts {
            attempt += 1
            seq += 1
            return .prompt(prompt, number: number(at: index), attempt: attempt, seq: seq)
        }
        index += 1
        guard items.indices.contains(index) else {
            index = items.count
            attempt = 0
            return .done
        }
        switch items[index] {
        case .pause(let pause):
            attempt = 0
            return .pause(pause)
        case .prompt(let prompt):
            attempt = 1
            seq += 1
            return .prompt(prompt, number: number(at: index), attempt: attempt, seq: seq)
        }
    }

    public var finished: Bool { index >= items.count }
}
