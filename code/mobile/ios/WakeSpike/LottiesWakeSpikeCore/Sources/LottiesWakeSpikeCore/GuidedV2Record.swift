import Foundation

// What the guided test v2 keeps of each attempt, on the phone, one JSON file per attempt (plus its WAV clip): what was
// asked, what the phone said and whether it played to the end, whether the screen was locked, the wake (spelling,
// confidence, final or partial, time since the beep), what stage 2 understood (best text, its words with confidence and
// times, up to three alternatives, the partial answers with times, every segment and why the stage ended), the yes/no
// round (the words heard with confidence and times, the reading, accepted or not and why), the clip, and the person's
// own review of what she really said. Unlike the first guided test, this one ALWAYS keeps the recognised text: the
// start screen says so. Pure and Foundation only (Codable, so the Linux job tests the files' round trip).

public struct V2Word: Codable, Equatable {
    public let word: String
    public let startMs: Int
    public let endMs: Int
    public let conf: Double

    public init(word: String, startMs: Int, endMs: Int, conf: Double) {
        self.word = word
        self.startMs = startMs
        self.endMs = endMs
        self.conf = conf
    }
}

/// What the phone reported about one sentence it spoke (ProbeSpeaker: `write` into the recording engine).
public struct V2Spoken: Codable, Equatable {
    /// full, cut, failed or no_voice.
    public let outcome: String
    public let reason: String
    public let totalMs: Int

    public init(outcome: String, reason: String, totalMs: Int) {
        self.outcome = outcome
        self.reason = reason
        self.totalMs = totalMs
    }

    public var full: Bool { outcome == SpeechProbeOutcome.full.rawValue }
}

public struct V2Wake: Codable, Equatable {
    /// The configured engine spelling that fired (from the wake list).
    public let spelling: String
    public let conf: Double
    public let partial: Bool
    /// From the beep's playback report to the wake (audio clock), the beep's guard included.
    public let msFromBeep: Int?
    public let locked: Bool?
    public let app: String?

    public init(spelling: String, conf: Double, partial: Bool, msFromBeep: Int?, locked: Bool?, app: String?) {
        self.spelling = spelling
        self.conf = conf
        self.partial = partial
        self.msFromBeep = msFromBeep
        self.locked = locked
        self.app = app
    }
}

public struct V2Alternative: Codable, Equatable {
    /// Without `[unk]`.
    public let text: String
    /// As Vosk gave it.
    public let raw: String
    /// Vosk's path score (larger is better; not a 0-1 confidence).
    public let score: Double
}

public struct V2Partial: Codable, Equatable {
    /// Audio fed to stage 2 when the partial answer changed.
    public let ms: Int
    public let source: String
    public let text: String
}

public struct V2Segment: Codable, Equatable {
    public let offsetMs: Int
    public let source: String
    /// endpoint or max_time.
    public let end: String
    public let endedStage: Bool
    public let unk: Int
    public let other: Int
    public let raw: String?
    public let words: [V2Word]?
}

/// Stage 2 after the wake.
public struct V2Command: Codable, Equatable {
    /// final, timeout, timeout_empty or interrupted.
    public let reason: String
    public let durationMs: Int
    /// The best text (`[unk]` removed), as the app would read it.
    public let text: String
    /// The segment that ended the stage, as Vosk gave it (`[unk]` kept), and its words (times from the start of stage
    /// 2, confidence each).
    public let raw: String?
    public let words: [V2Word]
    /// The lowest confidence of `words` that are not `[unk]`; nil with none.
    public let conf: Double?
    /// Up to three, best first, from a second recogniser fed the same audio (empty when it gave nothing).
    public let alternatives: [V2Alternative]
    public let partials: [V2Partial]
    public let partialsDropped: Int
    public let segments: [V2Segment]
    public let segmentCount: Int
    public let endpointMode: String?
    public let replayMs: Int?
    public let audioMs: Int?

    public static let maxAlternatives = 3

    public static func make(
        reason: String, durationMs: Int, text: String, diagnostics: CommandDiagnostics?,
        alternatives: [VoskAlternative]
    ) -> V2Command {
        let segments = diagnostics?.segments ?? []
        let deciding = segments.last(where: { $0.endedStage }) ?? segments.last
        let words = (deciding?.words ?? []).map(word)
        let sure = words.filter { $0.word != VoskResults.unk }.map(\.conf)
        let kept = alternatives.filter { !$0.raw.isEmpty }.prefix(maxAlternatives)
        return V2Command(
            reason: reason, durationMs: durationMs, text: text, raw: deciding?.raw, words: words, conf: sure.min(),
            alternatives: kept.map { V2Alternative(text: $0.text, raw: $0.raw, score: $0.score) },
            partials: (diagnostics?.partials ?? []).map {
                V2Partial(ms: $0.offsetMs, source: $0.source.rawValue, text: $0.text)
            },
            partialsDropped: diagnostics?.partialsDropped ?? 0,
            segments: segments.map { segment in
                V2Segment(
                    offsetMs: segment.offsetMs, source: segment.source.rawValue, end: segment.end.rawValue,
                    endedStage: segment.endedStage, unk: segment.unkTokens, other: segment.otherTokens,
                    raw: segment.raw, words: segment.words.map { $0.map(word) })
            },
            segmentCount: diagnostics?.segmentCount ?? 0,
            endpointMode: diagnostics?.endpointMode.rawValue,
            replayMs: diagnostics?.replayMs,
            audioMs: diagnostics?.audioMs)
    }

    private static func word(_ word: CommandWord) -> V2Word {
        V2Word(word: word.word, startMs: word.startMs, endMs: word.endMs, conf: word.conf)
    }
}

/// How the yes/no window was read, with the T10 rule (docs/design/51-wake-word.md D7 as changed on 2026-12-01): a
/// result whose first word starts within 150 ms of the window's opening counts as nothing (leftover audio; no sound
/// level is used), then the reading of the Android service (a no word wins; a yes counts only alone and at least 0.6
/// sure).
public enum V2ConfirmCheck {
    public static let overlapSeconds = 0.15

    public struct Reading: Equatable {
        public let answer: ConfirmAnswer
        public let raw: ConfirmAnswer
        /// no_words, overlap, yes, no_word, unk_only, other_words, yes_low_confidence, yes_with_unk,
        /// yes_with_other_words.
        public let why: String
    }

    public static func read(
        _ words: [HeardWord], yes: [String], no: [String], windowStartSeconds: Double?
    ) -> Reading {
        let raw = ConfirmRules.classify(words, yes: yes, no: no)
        guard let first = words.first else { return Reading(answer: .nothing, raw: raw, why: "no_words") }
        if let start = windowStartSeconds, first.start < start + overlapSeconds {
            return Reading(answer: .nothing, raw: raw, why: "overlap")
        }
        switch raw {
        case .no: return Reading(answer: .no, raw: raw, why: "no_word")
        case .yes: return Reading(answer: .yes, raw: raw, why: "yes")
        case .nothing: return Reading(answer: .nothing, raw: raw, why: whyNothing(words, yes: yes))
        }
    }

    static func whyNothing(_ words: [HeardWord], yes: [String]) -> String {
        if words.allSatisfy({ $0.word == VoskResults.unk }) { return "unk_only" }
        let yesWords = Set(yes.flatMap { $0.split(separator: " ").map(String.init) })
        let said = words.filter { yesWords.contains($0.word) }
        if said.isEmpty { return "other_words" }
        if said.contains(where: { $0.conf < ConfirmRules.yesMinConfidence }) { return "yes_low_confidence" }
        let others = words.filter { !yesWords.contains($0.word) }
        return others.allSatisfy({ $0.word == VoskResults.unk }) ? "yes_with_unk" : "yes_with_other_words"
    }
}

/// The yes/no round of an attempt.
public struct V2Confirm: Codable, Equatable {
    public let expected: V2Answer
    /// The question, as the phone reported it.
    public let question: V2Spoken?
    /// Whether the answer-now beep was reported played back.
    public let beepPlayed: Bool?
    /// yes, no or none: the reading with the T10 rule (`V2ConfirmCheck`), and before the overlap rule.
    public let answer: String
    public let raw: String
    /// A yes or a no was taken (the answer is not none).
    public let accepted: Bool
    /// Why (V2ConfirmCheck), or why no window opened (not_spoken, not_held, words_missing, interrupted, ...).
    public let why: String
    /// What the probe's rule (a fixed -40 dBFS level at the opening) would have answered, for comparison.
    public let levelRuleAnswer: String
    /// The words heard, times from the window's opening.
    public let words: [V2Word]
    /// endpoint, window_end, or why no window opened.
    public let reason: String
    public let guardMs: Int
    public let listenMs: Int
    public let firstWordMs: Int?
    public let openDb: Double?

    public var matchesExpected: Bool { answer == expected.rawValue }

    public static func make(
        _ outcome: ConfirmOutcome, expected: V2Answer, question: V2Spoken?, beepPlayed: Bool?, yes: [String],
        no: [String]
    ) -> V2Confirm {
        let opened = outcome.reason == "endpoint" || outcome.reason == "window_end"
        let reading = opened
            ? V2ConfirmCheck.read(outcome.heard, yes: yes, no: no, windowStartSeconds: outcome.windowStartSeconds)
            : V2ConfirmCheck.Reading(answer: .nothing, raw: .nothing, why: outcome.reason)
        let start = outcome.windowStartSeconds ?? 0
        let words = outcome.heard.map { word in
            V2Word(
                word: word.word, startMs: Int(((word.start - start) * 1000).rounded()),
                endMs: Int(((word.end - start) * 1000).rounded()), conf: word.conf)
        }
        return V2Confirm(
            expected: expected, question: question, beepPlayed: beepPlayed, answer: reading.answer.rawValue,
            raw: reading.raw.rawValue, accepted: reading.answer != .nothing, why: reading.why,
            levelRuleAnswer: outcome.answer.rawValue, words: words, reason: outcome.reason, guardMs: outcome.guardMs,
            listenMs: outcome.listenMs, firstWordMs: outcome.firstWordMs, openDb: outcome.openDb)
    }

    /// No window: the question was not spoken to its end, or the round could not start.
    public static func skipped(
        _ reason: String, expected: V2Answer, question: V2Spoken?, beepPlayed: Bool?, guardMs: Int, listenMs: Int
    ) -> V2Confirm {
        make(
            ConfirmOutcome.skipped(reason, guardMs: guardMs, listenMs: listenMs), expected: expected,
            question: question, beepPlayed: beepPlayed, yes: [], no: [])
    }
}

/// The attempt's clip (the person's voice only), next to its JSON.
public struct V2Clip: Codable, Equatable {
    public let file: String
    public let ms: Int
    /// The listening part's length; the rest is the answer window.
    public let listenMs: Int
    /// Audio beyond the clip's limit, not kept.
    public let droppedMs: Int

    public init(file: String, ms: Int, listenMs: Int, droppedMs: Int) {
        self.file = file
        self.ms = ms
        self.listenMs = listenMs
        self.droppedMs = droppedMs
    }
}

public enum V2Mark: String, Codable, CaseIterable, Equatable {
    case unreviewed
    /// "I said that."
    case asked
    /// "I said something else" (and what).
    case other
    /// "I did not say anything."
    case notSaid = "not_said"
}

/// The person's own review of an attempt: what she really said.
public struct V2Review: Codable, Equatable {
    public static let maxTextLength = 300

    public let mark: V2Mark
    /// What she really said (only with `other`).
    public let text: String?
    public let at: Date?

    public init(mark: V2Mark, text: String? = nil, at: Date? = nil) {
        self.mark = mark
        let trimmed = text.map { String($0.prefix(Self.maxTextLength)) }
        self.text = mark == .other ? (trimmed?.isEmpty == true ? nil : trimmed) : nil
        self.at = mark == .unreviewed ? nil : at
    }

    public static let notReviewed = V2Review(mark: .unreviewed)
}

/// One attempt at one prompt.
public struct V2Attempt: Codable, Equatable {
    public let seq: Int
    public let promptId: String
    /// The prompt's place among the prompts (1-based), as the phone said it ("Frase 4").
    public let number: Int
    public let block: V2Block
    public let kind: V2Kind
    public let attempt: Int
    /// What the person was asked to say, as the screen showed it.
    public let asked: String
    /// The command as the grammar writes it; nil for the wake word alone and the negative phrases.
    public let expected: String?
    public let answerExpected: V2Answer?
    public let startedAt: Date
    public var endedAt: Date?
    /// What the phone said before the beep, and how that went.
    public var cueText: String?
    public var cue: V2Spoken?
    public var beepPlayed: Bool?
    public var lockedAtCue: Bool?
    public var appAtCue: String?
    /// The output port at the cue (system port type, never its name) and whether it is wireless.
    public var output: String?
    public var wireless: Bool?
    /// How the listening ended: wake, timeout, interrupted, stopped or watchdog.
    public var listenEnd: String?
    public var wake: V2Wake?
    public var command: V2Command?
    public var confirm: V2Confirm?
    public var clip: V2Clip?
    /// Why there is no clip: empty, cap_reached, write_failed.
    public var clipNote: String?
    public var review: V2Review

    public init(
        seq: Int, prompt: V2Prompt, number: Int, attempt: Int, startedAt: Date
    ) {
        self.seq = seq
        promptId = prompt.id
        self.number = number
        block = prompt.block
        kind = prompt.kind
        self.attempt = attempt
        asked = prompt.say
        expected = prompt.expected
        answerExpected = prompt.answer
        self.startedAt = startedAt
        review = .notReviewed
    }

    public var woke: Bool { wake != nil }

    /// The files of this attempt.
    public var fileBase: String {
        V2Files.base(seq: seq, block: block, promptId: promptId, attempt: attempt)
    }

    /// What the person said, as she reviewed it: the text compared with what was understood (nil: not said, or not
    /// reviewed and then the asked text is assumed).
    public var saidText: String? {
        switch review.mark {
        case .unreviewed, .asked: return asked
        case .other: return review.text
        case .notSaid: return nil
        }
    }
}

/// A wait between blocks, as it went.
public struct V2PauseRecord: Codable, Equatable {
    public let pause: V2Pause
    public let startedAt: Date
    public var spoken: V2Spoken?
    public var endedAt: Date?
    /// iOS reported the protected data unavailable at the end of the wait (locked with a passcode).
    public var lockedAtEnd: Bool?

    public init(pause: V2Pause, startedAt: Date) {
        self.pause = pause
        self.startedAt = startedAt
    }
}

/// One use of "Share the audio": when, how many clips, and whether the share sheet reported it done.
public struct V2Share: Codable, Equatable {
    public let at: Date
    public let clips: Int
    public let completed: Bool

    public init(at: Date, clips: Int, completed: Bool) {
        self.at = at
        self.clips = clips
        self.completed = completed
    }
}

/// The test as a whole (`test.json`).
public struct V2Test: Codable, Equatable {
    public static let formatName = "lotties-wake-guided-v2"
    public static let formatVersion = 1

    public var format: String = V2Test.formatName
    public var version: Int = V2Test.formatVersion
    public let language: String
    public let startedAt: Date
    public let scriptVersion: Int
    /// Stage 2's endpointer during the test (always patient, as T10).
    public let endpointMode: String
    public var endedAt: Date?
    /// completed, stopped, or nil (still running, or the app ended during the test).
    public var end: String?
    public var pauses: [V2PauseRecord] = []
    public var shares: [V2Share] = []

    public init(language: String, startedAt: Date, endpointMode: String) {
        self.language = language
        self.startedAt = startedAt
        scriptVersion = V2Script.version
        self.endpointMode = endpointMode
    }

    /// Whether the clips were handed to the share sheet and it reported the share done at least once.
    public var audioShared: Bool { shares.contains(where: \.completed) }
}

/// The score of an attempt, from what was asked or, after the review, from what the person says she said.
public enum V2Verdict {
    /// exact, contains, differs, nothing (stage 2 understood nothing).
    public static func commandMatch(understood: String, target: String) -> String {
        let heard = SpokenWords.of(understood, keepApostrophe: true)
        let wanted = SpokenWords.of(target, keepApostrophe: true)
        guard !heard.isEmpty else { return "nothing" }
        guard !wanted.isEmpty else { return "differs" }
        if heard == wanted { return "exact" }
        if wanted.count < heard.count {
            for start in 0...(heard.count - wanted.count) where Array(heard[start..<(start + wanted.count)]) == wanted {
                return "contains"
            }
        }
        return "differs"
    }

    public static func of(_ attempt: V2Attempt) -> String {
        var parts: [String] = []
        let ended = attempt.listenEnd ?? "-"
        if attempt.review.mark == .notSaid {
            parts.append(attempt.woke ? "not said, woke" : "not said")
        } else if attempt.kind == .negative {
            parts.append(attempt.woke ? "false wake" : (ended == "timeout" ? "quiet" : ended))
        } else if !attempt.woke {
            parts.append(ended == "timeout" ? "miss" : ended)
        } else {
            parts.append("hit")
            if attempt.kind == .command {
                let target = attempt.review.mark == .other ? (attempt.review.text ?? "") : (attempt.expected ?? attempt.asked)
                let understood = attempt.command?.text ?? ""
                parts.append("command " + commandMatch(understood: understood, target: target))
            }
        }
        if let confirm = attempt.confirm {
            if confirm.answer == ConfirmAnswer.nothing.rawValue {
                parts.append("no answer taken")
            } else {
                parts.append(confirm.matchesExpected ? "answer right" : "answer wrong")
            }
        }
        return parts.joined(separator: "; ")
    }
}

/// The files' JSON: dates as milliseconds (an attempt's clock), sorted keys.
public enum GuidedV2Codec {
    public static func encode<T: Encodable>(_ value: T) throws -> Data {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        encoder.outputFormatting = [.sortedKeys]
        return try encoder.encode(value)
    }

    public static func decode<T: Decodable>(_ type: T.Type, from data: Data) -> T? {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return try? decoder.decode(type, from: data)
    }
}
