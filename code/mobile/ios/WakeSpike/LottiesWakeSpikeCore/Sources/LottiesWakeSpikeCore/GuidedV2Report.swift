import Foundation

// The guided test v2 in the report: a readable table, one line per attempt (n, block, locked, asked, what the person
// says she said, the wake, what stage 2 understood, the yes/no round, the clip, the verdict) with its details below,
// then the same data as JSON (`lotties-wake-guided-v2`, version 1). The clips themselves are never in the report: it
// says how many stay on the phone and whether they were shared. Pure.

public struct V2Summary: Equatable {
    public let attempts: Int
    public let retries: Int
    /// Attempts at prompts that should wake (not marked "not said").
    public let shouldWake: Int
    public let woke: Int
    /// Command attempts that woke, by how the understood command matches: exact, contains, differs, nothing.
    public let commandsWoke: Int
    public let commandMatches: [String: Int]
    public let negatives: Int
    public let falseWakes: Int
    public let rounds: Int
    public let answersRight: Int
    public let answersWrong: Int
    public let answersNone: Int
    public let reviewed: Int
    public let reviewedAsAsked: Int
    public let reviewedOther: Int
    public let reviewedNotSaid: Int

    public init(_ attempts: [V2Attempt]) {
        self.attempts = attempts.count
        retries = attempts.filter { $0.attempt > 1 }.count
        let said = attempts.filter { $0.review.mark != .notSaid }
        let wakeAttempts = said.filter { $0.kind.shouldWake }
        shouldWake = wakeAttempts.count
        woke = wakeAttempts.filter(\.woke).count
        let commands = wakeAttempts.filter { $0.kind == .command && $0.woke }
        commandsWoke = commands.count
        var matches: [String: Int] = [:]
        for attempt in commands {
            let target = attempt.review.mark == .other ? (attempt.review.text ?? "") : (attempt.expected ?? attempt.asked)
            matches[V2Verdict.commandMatch(understood: attempt.command?.text ?? "", target: target), default: 0] += 1
        }
        commandMatches = matches
        let negative = said.filter { $0.kind == .negative }
        negatives = negative.count
        falseWakes = negative.filter(\.woke).count
        let confirms = attempts.compactMap(\.confirm)
        rounds = confirms.count
        answersNone = confirms.filter { !$0.accepted }.count
        answersRight = confirms.filter { $0.accepted && $0.matchesExpected }.count
        answersWrong = confirms.filter { $0.accepted && !$0.matchesExpected }.count
        reviewed = attempts.filter { $0.review.mark != .unreviewed }.count
        reviewedAsAsked = attempts.filter { $0.review.mark == .asked }.count
        reviewedOther = attempts.filter { $0.review.mark == .other }.count
        reviewedNotSaid = attempts.filter { $0.review.mark == .notSaid }.count
    }
}

public enum GuidedV2Report {
    public static func lines(_ test: V2Test?, _ attempts: [V2Attempt], time: (Date) -> String) -> [String] {
        guard let test else {
            if attempts.isEmpty { return ["guided test v2: not run"] }
            var lines = ["guided test v2: test file missing"]
            for attempt in attempts { lines.append("  " + line(attempt)) }
            return lines
        }
        var lines: [String] = []
        let ended = test.endedAt.map { "ended \(time($0)) (\(test.end ?? "?"))" }
            ?? "not ended (still running, or the app ended during the test)"
        lines.append(
            "guided test v2 \(test.language): started \(time(test.startedAt)), \(ended); script \(test.scriptVersion), "
                + "command endpoint \(test.endpointMode), recognised text always kept")
        lines.append("  " + audioLine(test, attempts, time: time))
        for pause in test.pauses {
            var text = "  pause \(pause.pause.rawValue) \(pause.pause.seconds) s: spoken \(spoken(pause.spoken))"
            if pause.pause == .lock {
                text += ", screen locked at its end " + (pause.lockedAtEnd.map { $0 ? "yes" : "no (or no passcode)" } ?? "?")
            }
            if pause.endedAt == nil { text += ", not finished" }
            lines.append(text)
        }
        lines.append("  " + summaryLine(V2Summary(attempts)))
        lines.append(
            "  attempts (n | block | locked | asked | said by the owner | wake heard: spelling conf ms from the beep | "
                + "command understood: reason ms \"best\" conf | yes/no | clip | verdict):")
        for attempt in attempts {
            lines.append("  " + line(attempt))
            lines.append(contentsOf: details(attempt).map { "      " + $0 })
        }
        return lines
    }

    /// Whether audio exists on the phone and whether it was shared.
    static func audioLine(_ test: V2Test, _ attempts: [V2Attempt], time: (Date) -> String) -> String {
        let clips = attempts.filter { $0.clip != nil }.count
        var text = "audio: \(clips) clip\(clips == 1 ? "" : "s") on this iPhone (not in this report)"
        let done = test.shares.filter(\.completed)
        if let last = done.last {
            text += "; shared with \"Share the audio\" \(done.count) time\(done.count == 1 ? "" : "s"), last \(time(last.at))"
        } else if !test.shares.isEmpty {
            text += "; share sheet opened \(test.shares.count) time\(test.shares.count == 1 ? "" : "s"), never reported done"
        } else {
            text += "; not shared"
        }
        return text
    }

    static func summaryLine(_ summary: V2Summary) -> String {
        let matches = ["exact", "contains", "differs", "nothing"]
            .map { "\($0) \(summary.commandMatches[$0] ?? 0)" }.joined(separator: ", ")
        return "summary: \(summary.attempts) attempts (retries \(summary.retries)); should wake \(summary.shouldWake): "
            + "woke \(summary.woke), missed \(summary.shouldWake - summary.woke); commands that woke \(summary.commandsWoke): "
            + "\(matches); must not wake \(summary.negatives): woke on \(summary.falseWakes); yes/no rounds "
            + "\(summary.rounds): right \(summary.answersRight), wrong \(summary.answersWrong), none \(summary.answersNone); "
            + "reviewed \(summary.reviewed) of \(summary.attempts) (as asked \(summary.reviewedAsAsked), other "
            + "\(summary.reviewedOther), not said \(summary.reviewedNotSaid))"
    }

    /// The attempt's row of the table.
    static func line(_ attempt: V2Attempt) -> String {
        let locked = (attempt.wake?.locked ?? attempt.lockedAtCue).map { $0 ? "locked" : "unlocked" } ?? "lock unknown"
        var parts = [
            "\(attempt.seq)", attempt.block.rawValue, locked,
            "\(attempt.promptId)#\(attempt.attempt) \"\(attempt.asked)\"", said(attempt),
        ]
        if let wake = attempt.wake {
            parts.append(
                "\(wake.spelling) \(format(wake.conf)) \(wake.partial ? "partial" : "final") "
                    + (wake.msFromBeep.map { "\($0) ms" } ?? "? ms"))
        } else {
            parts.append("no wake (\(attempt.listenEnd ?? "-"))")
        }
        if let command = attempt.command {
            parts.append(
                "\(command.reason) \(command.durationMs) ms \"\(command.text)\" "
                    + (command.conf.map(format) ?? "-")
                    + (command.alternatives.isEmpty ? "" : " (+\(command.alternatives.count) alt)"))
        } else {
            parts.append("-")
        }
        if let confirm = attempt.confirm {
            let heard = confirm.words.map(\.word).joined(separator: " ")
            parts.append(
                "\"\(heard)\" \(confirm.accepted ? "accepted" : "rejected") \(confirm.answer) (\(confirm.why)), "
                    + "expected \(confirm.expected.rawValue)")
        } else if let answer = attempt.answerExpected {
            parts.append("not asked (expected \(answer.rawValue))")
        } else {
            parts.append("-")
        }
        if let clip = attempt.clip {
            parts.append("\(clip.file) \(seconds(clip.ms)) s")
        } else {
            parts.append("no clip" + (attempt.clipNote.map { " (\($0))" } ?? ""))
        }
        parts.append(V2Verdict.of(attempt))
        return parts.joined(separator: " | ")
    }

    /// What the person says she said.
    static func said(_ attempt: V2Attempt) -> String {
        switch attempt.review.mark {
        case .unreviewed: return "not reviewed"
        case .asked: return "= asked"
        case .other: return "said \"\(attempt.review.text ?? "")\""
        case .notSaid: return "not said"
        }
    }

    /// The lines under an attempt's row.
    static func details(_ attempt: V2Attempt) -> [String] {
        var lines: [String] = []
        var cue = "cue: \"\(attempt.cueText ?? "")\" \(spoken(attempt.cue)); beep "
            + (attempt.beepPlayed.map { $0 ? "played" : "not reported played" } ?? "-")
        if let output = attempt.output { cue += "; out \(output)\(attempt.wireless == true ? " (wireless)" : "")" }
        if let app = attempt.appAtCue { cue += "; app \(app)" }
        lines.append(cue)
        if let command = attempt.command {
            if !command.words.isEmpty {
                lines.append("words: " + command.words.map(describe).joined(separator: ", "))
            }
            if !command.alternatives.isEmpty {
                lines.append(
                    "alternatives: "
                        + command.alternatives.map { "\"\($0.raw)\" \(String(format: "%.1f", $0.score))" }
                        .joined(separator: ", "))
            }
            if !command.partials.isEmpty {
                let more = command.partialsDropped > 0 ? " (+\(command.partialsDropped) more)" : ""
                lines.append(
                    "partials: " + command.partials.map { "\($0.ms) ms \"\($0.text)\"" }.joined(separator: ", ") + more)
            }
            var stage = "stage 2: mode \(command.endpointMode ?? "?"), replay \(command.replayMs.map(String.init) ?? "?") ms, "
                + "audio \(command.audioMs.map(String.init) ?? "?") ms, segments \(command.segmentCount)"
            if let raw = command.raw { stage += ", deciding \"\(raw)\"" }
            lines.append(stage)
            for (number, segment) in command.segments.enumerated() {
                lines.append(
                    "  segment \(number + 1): \(segment.offsetMs) ms \(segment.source) \(segment.end)"
                        + (segment.endedStage ? " (ended stage 2)" : "")
                        + ", [unk] \(segment.unk), other \(segment.other)"
                        + (segment.raw.map { " \"\($0)\"" } ?? ""))
            }
        }
        if let confirm = attempt.confirm {
            var text = "yes/no: question \(spoken(confirm.question)), beep "
                + (confirm.beepPlayed.map { $0 ? "played" : "not reported played" } ?? "-")
                + ", window \(confirm.reason), guard \(confirm.guardMs) ms, listen \(confirm.listenMs) ms"
            if let first = confirm.firstWordMs { text += ", first word \(first) ms" }
            text += "; answer \(confirm.answer) (raw \(confirm.raw), why \(confirm.why), level rule "
                + "\(confirm.levelRuleAnswer)), expected \(confirm.expected.rawValue)"
            lines.append(text)
            if !confirm.words.isEmpty {
                lines.append("yes/no words: " + confirm.words.map(describe).joined(separator: ", "))
            }
        }
        if let clip = attempt.clip {
            var text = "clip: \(clip.file), \(clip.ms) ms (listening \(clip.listenMs) ms"
            if clip.ms > clip.listenMs { text += ", answer from \(clip.listenMs) ms" }
            text += ")"
            if clip.droppedMs > 0 { text += ", \(clip.droppedMs) ms beyond the limit not kept" }
            lines.append(text)
        }
        return lines
    }

    static func describe(_ word: V2Word) -> String {
        "\(word.word) \(word.startMs)-\(word.endMs) ms \(format(word.conf))"
    }

    static func spoken(_ spoken: V2Spoken?) -> String {
        guard let spoken else { return "-" }
        return "\(spoken.outcome) \(spoken.reason) \(spoken.totalMs) ms"
    }

    static func format(_ value: Double) -> String {
        String(format: "%.2f", value)
    }

    static func seconds(_ ms: Int) -> String {
        String(format: "%.1f", Double(ms) / 1000)
    }

    /// The machine-readable copy: the test, every attempt with its verdict, plus what the caller adds about the build,
    /// device and state.
    public static func json(_ test: V2Test?, _ attempts: [V2Attempt], meta: [String: String]) -> String {
        let file = ExportFile(
            format: V2Test.formatName, version: V2Test.formatVersion, meta: meta, test: test,
            attempts: attempts.map { ExportAttempt(attempt: $0, verdict: V2Verdict.of($0), said: said($0)) })
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(file) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    struct ExportFile: Encodable {
        let format: String
        let version: Int
        let meta: [String: String]
        let test: V2Test?
        let attempts: [ExportAttempt]
    }

    struct ExportAttempt: Encodable {
        let attempt: V2Attempt
        let verdict: String
        let said: String
    }
}
