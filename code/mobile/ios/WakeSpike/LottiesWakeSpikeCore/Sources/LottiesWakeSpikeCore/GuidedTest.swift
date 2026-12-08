import Foundation

// The prototype's guided test (docs/design/51-wake-word.md section 15.3, "Guided test"): fixed prompts shown one at a
// time, each scored on whether the wake word fired, with the engine's spelling, confidence, latency and what stage 2
// did. Pure state: the controller feeds it wakes and command ends with their times. Nothing here stores or sends
// anything; the recognised text is kept (in memory, by the caller) only when the tester turned it on.

public enum GuidedKind: String, Codable {
    /// The wake word alone.
    case wake
    /// The wake word followed by a command.
    case command
    /// A phrase that must NOT wake.
    case negative
    /// A timed quiet or TV period that must not wake.
    case silence
}

public struct GuidedPrompt: Equatable {
    public let id: String
    public let kind: GuidedKind
    /// What the tester says, in the test's language (for a silence step, a short description).
    public let say: String
    /// The length of a timed step (silence or TV), else nil.
    public let seconds: Int?

    public init(id: String, kind: GuidedKind, say: String, seconds: Int? = nil) {
        self.id = id
        self.kind = kind
        self.say = say
        self.seconds = seconds
    }

    public var shouldWake: Bool { kind == .wake || kind == .command }
}

/// The fixed prompts per language. The tester says the wake word as a person would ("lótis", "Lotties"); the engine's
/// spellings (`lotes`, `lottie`, `lot ease`...) are data and show up in the results only.
public enum GuidedScript {
    public static let silenceSeconds = 60

    public static func prompts(_ language: String) -> [GuidedPrompt] {
        language == "en" ? english : portuguese
    }

    static let portuguese: [GuidedPrompt] = [
        GuidedPrompt(id: "w1", kind: .wake, say: "lótis"),
        GuidedPrompt(id: "w2", kind: .wake, say: "lótis"),
        GuidedPrompt(id: "w3", kind: .wake, say: "lótis"),
        GuidedPrompt(id: "w4", kind: .wake, say: "lótis"),
        GuidedPrompt(id: "w5", kind: .wake, say: "lótis"),
        GuidedPrompt(id: "w6", kind: .wake, say: "peça ao lótis"),
        GuidedPrompt(id: "c1", kind: .command, say: "lótis, fralda de xixi"),
        GuidedPrompt(id: "c2", kind: .command, say: "lótis, fralda suja"),
        GuidedPrompt(id: "c3", kind: .command, say: "lótis, mamadeira de 120 ml"),
        GuidedPrompt(id: "c4", kind: .command, say: "lótis, mamadeira de 4 onças"),
        GuidedPrompt(id: "c5", kind: .command, say: "lótis, ela dormiu"),
        GuidedPrompt(id: "c6", kind: .command, say: "lótis, ela acordou"),
        GuidedPrompt(id: "c7", kind: .command, say: "lótis, começou no peito esquerdo"),
        GuidedPrompt(id: "c8", kind: .command, say: "lótis, parou de mamar"),
        GuidedPrompt(id: "c9", kind: .command, say: "lótis, quando foi a última mamada?"),
        GuidedPrompt(id: "c10", kind: .command, say: "lótis, quanto leite hoje?"),
        GuidedPrompt(id: "n1", kind: .negative, say: "lotes de terreno"),
        GuidedPrompt(id: "n2", kind: .negative, say: "loteria"),
        GuidedPrompt(id: "n3", kind: .negative, say: "olha o pote"),
        GuidedPrompt(id: "n4", kind: .negative, say: "a flor de lótus"),
        GuidedPrompt(id: "n5", kind: .negative, say: "comprei um lote"),
        GuidedPrompt(id: "s1", kind: .silence, say: "silêncio ou TV", seconds: silenceSeconds),
    ]

    static let english: [GuidedPrompt] = [
        GuidedPrompt(id: "w1", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "w2", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "w3", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "w4", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "w5", kind: .wake, say: "Lotties"),
        GuidedPrompt(id: "w6", kind: .wake, say: "hey Lotties"),
        GuidedPrompt(id: "c1", kind: .command, say: "Lotties, wet diaper"),
        GuidedPrompt(id: "c2", kind: .command, say: "Lotties, dirty diaper"),
        GuidedPrompt(id: "c3", kind: .command, say: "Lotties, bottle of 120 milliliters"),
        GuidedPrompt(id: "c4", kind: .command, say: "Lotties, bottle of 4 ounces"),
        GuidedPrompt(id: "c5", kind: .command, say: "Lotties, she fell asleep"),
        GuidedPrompt(id: "c6", kind: .command, say: "Lotties, she woke up"),
        GuidedPrompt(id: "c7", kind: .command, say: "Lotties, start nursing"),
        GuidedPrompt(id: "c8", kind: .command, say: "Lotties, stop nursing"),
        GuidedPrompt(id: "c9", kind: .command, say: "hey Lotties, when was the last feed?"),
        GuidedPrompt(id: "c10", kind: .command, say: "ask Lotties how much milk today"),
        GuidedPrompt(id: "n1", kind: .negative, say: "lots of fun"),
        GuidedPrompt(id: "n2", kind: .negative, say: "that's a lot easier"),
        GuidedPrompt(id: "n3", kind: .negative, say: "a lottery ticket"),
        GuidedPrompt(id: "n4", kind: .negative, say: "the lot is full"),
        GuidedPrompt(id: "n5", kind: .negative, say: "a latte, please"),
        GuidedPrompt(id: "s1", kind: .silence, say: "silence or TV", seconds: silenceSeconds),
    ]
}

/// What the app knows when a step starts.
public struct GuidedContext: Equatable {
    /// grammar, free-form, or free-form (grammar words missing).
    public let commandMode: String
    /// The listening state (listening, command, paused...).
    public let listeningState: String
    /// True when iOS reports protected data unavailable (locked with a passcode); nil when not known.
    public let screenLocked: Bool?

    public init(commandMode: String, listeningState: String, screenLocked: Bool?) {
        self.commandMode = commandMode
        self.listeningState = listeningState
        self.screenLocked = screenLocked
    }
}

public struct GuidedWake: Equatable {
    public let at: Date
    /// The configured engine spelling that fired (from the wake list, never free text).
    public let phrase: String
    public let confidence: Double
    public let partial: Bool
    /// From the start of the step (the tester's reaction time included).
    public let latencyMs: Int
    public let screenLocked: Bool?
    public let appState: String?
}

public struct GuidedCommand: Equatable {
    /// final, timeout, timeout_empty or interrupted.
    public let reason: String
    public let durationMs: Int
    /// What stage 2 recognised: only when the tester turned "include recognised text" on.
    public internal(set) var text: String?
    /// The segments, counts and clocks of stage 2 (CommandDiagnostics); its raw text, words and partials only when the
    /// tester turned "include recognised text" on and the wake happened during a step.
    public internal(set) var diagnostics: CommandDiagnostics?

    /// Whether stage 2 recognised anything (known without the text).
    public var recognisedSomething: Bool { reason == "final" || reason == "timeout" }

    /// Drops every recognised text (the command text, and the diagnostics' raw text, words and partials).
    mutating func forgetText() {
        text = nil
        diagnostics?.forgetText()
    }
}

public enum GuidedOutcome: String, Codable {
    case hit, miss, falseWake = "false_wake", quiet, skipped
}

/// One attempt at one prompt.
public struct GuidedStep: Equatable {
    public let seq: Int
    public let promptId: String
    public let kind: GuidedKind
    public let expected: String
    public let shouldWake: Bool
    public let attempt: Int
    public let startedAt: Date
    public let context: GuidedContext
    public internal(set) var endedAt: Date?
    public internal(set) var skipped = false
    /// The first wake of the step.
    public internal(set) var wake: GuidedWake?
    /// Wakes after the first one during the same step.
    public internal(set) var extraWakes = 0
    /// Stage 2 after the first wake.
    public internal(set) var command: GuidedCommand?
    public internal(set) var note: String?

    public var woke: Bool { wake != nil }
    /// Still on the screen (not ended by Next, Repeat, Skip, a stop or the end of the test).
    public var running: Bool { endedAt == nil }

    /// The score of a finished step (a running one has none yet: see `running`).
    public var outcome: GuidedOutcome {
        if skipped { return .skipped }
        if shouldWake { return woke ? .hit : .miss }
        return woke ? .falseWake : .quiet
    }
}

/// A wake during a must-not-wake step, or while no step was running.
public struct GuidedFalseWake: Equatable {
    public let at: Date
    /// The step it happened in; nil between steps.
    public let promptId: String?
    public let phrase: String
    public let confidence: Double
    public let partial: Bool
    public internal(set) var command: GuidedCommand?
}

public struct GuidedSummary: Equatable {
    public let wakeSteps: Int
    public let hits: Int
    public let misses: Int
    public let negativeSteps: Int
    public let falseWakeSteps: Int
    public let falseWakes: Int
    public let skipped: Int
    /// Hits after which stage 2 recognised something.
    public let commandsRecognised: Int
    public let medianLatencyMs: Int?
}

/// One guided test in one language. Steps run one at a time: `begin` starts the prompt at `index`; `next`, `repeatStep`
/// and `skip` end the running step and start the following (or the same) prompt at once, so a step's clock starts when
/// its prompt is shown.
public struct GuidedSession: Equatable {
    public static let maxNoteLength = 500

    public let language: String
    public let prompts: [GuidedPrompt]
    public let startedAt: Date
    public private(set) var includeText: Bool
    /// Stage 2's endpointer during this test, fixed when it starts.
    public let endpointMode: CommandEndpointMode
    /// The prompt the running step shows, or the next one to start.
    public private(set) var index = 0
    public private(set) var current: GuidedStep?
    /// Finished steps, in order.
    public private(set) var steps: [GuidedStep] = []
    public private(set) var falseWakes: [GuidedFalseWake] = []
    public private(set) var endedAt: Date?
    public private(set) var endNote = ""

    private var nextSeq = 1
    private var attempts: [String: Int] = [:]
    /// Where the next command end goes: the step whose first wake started stage 2, and/or a false wake entry.
    private var commandStepSeq: Int?
    private var commandFalseWake: Int?

    public init(
        language: String, prompts: [GuidedPrompt], startedAt: Date, includeText: Bool,
        endpointMode: CommandEndpointMode = .current
    ) {
        self.language = language
        self.prompts = prompts
        self.startedAt = startedAt
        self.includeText = includeText
        self.endpointMode = endpointMode
    }

    public var currentPrompt: GuidedPrompt? { index < prompts.count ? prompts[index] : nil }
    public var ended: Bool { endedAt != nil }
    /// Nothing left to start (every prompt done) or ended by the tester.
    public var finished: Bool { ended || (current == nil && index >= prompts.count) }

    /// Starts the prompt at `index`. False when a step is running, the test ended or no prompt is left.
    @discardableResult
    public mutating func begin(_ context: GuidedContext, at date: Date) -> Bool {
        guard !ended, current == nil, let prompt = currentPrompt else { return false }
        let attempt = (attempts[prompt.id] ?? 0) + 1
        attempts[prompt.id] = attempt
        current = GuidedStep(
            seq: nextSeq, promptId: prompt.id, kind: prompt.kind, expected: prompt.say, shouldWake: prompt.shouldWake,
            attempt: attempt, startedAt: date, context: context)
        nextSeq += 1
        return true
    }

    /// Next: ends the running step and starts the following prompt.
    public mutating func next(_ context: GuidedContext, at date: Date) {
        guard current != nil else { return }
        finishCurrent(at: date, skipped: false)
        index += 1
        begin(context, at: date)
    }

    /// Repeat: ends the running step (it stays in the results) and starts the same prompt again.
    public mutating func repeatStep(_ context: GuidedContext, at date: Date) {
        guard current != nil else { return }
        finishCurrent(at: date, skipped: false)
        begin(context, at: date)
    }

    /// Skip: ends the running step as skipped and starts the following prompt.
    public mutating func skip(_ context: GuidedContext, at date: Date) {
        guard current != nil else { return }
        finishCurrent(at: date, skipped: true)
        index += 1
        begin(context, at: date)
    }

    /// Listening stopped: the running step ends as it is; `begin` continues with the following prompt.
    public mutating func pause(at date: Date) {
        guard current != nil else { return }
        finishCurrent(at: date, skipped: false)
        index += 1
    }

    /// The tester ended the test (or it was replaced by a new one).
    public mutating func end(at date: Date) {
        guard !ended else { return }
        pause(at: date)
        endedAt = date
    }

    public mutating func wake(
        at date: Date, phrase: String, confidence: Double, partial: Bool, screenLocked: Bool?, appState: String?
    ) {
        commandStepSeq = nil
        commandFalseWake = nil
        guard !ended else { return }
        guard var step = current else {
            falseWakes.append(GuidedFalseWake(
                at: date, promptId: nil, phrase: phrase, confidence: confidence, partial: partial))
            commandFalseWake = falseWakes.count - 1
            return
        }
        if step.wake == nil {
            step.wake = GuidedWake(
                at: date, phrase: phrase, confidence: confidence, partial: partial,
                latencyMs: max(0, Int((date.timeIntervalSince(step.startedAt) * 1000).rounded())),
                screenLocked: screenLocked, appState: appState)
            commandStepSeq = step.seq
        } else {
            step.extraWakes += 1
        }
        if !step.shouldWake {
            falseWakes.append(GuidedFalseWake(
                at: date, promptId: step.promptId, phrase: phrase, confidence: confidence, partial: partial))
            commandFalseWake = falseWakes.count - 1
        }
        current = step
    }

    /// The end of stage 2 after the last wake: goes to the step (and false wake) that wake belonged to, even when the
    /// tester already moved on. The text is kept only when `includeText` is on; the diagnostics' raw text, words and
    /// partials only when `includeText` is on and the wake happened during a step (never between steps).
    public mutating func commandEnded(
        reason: String, durationMs: Int, text: String, diagnostics: CommandDiagnostics? = nil
    ) {
        let kept: String? = includeText && !text.isEmpty ? text : nil
        let duringStep = commandStepSeq != nil
            || commandFalseWake.map { falseWakes.indices.contains($0) && falseWakes[$0].promptId != nil } == true
        var keptDiagnostics = diagnostics
        if !(includeText && duringStep) { keptDiagnostics?.forgetText() }
        let command = GuidedCommand(reason: reason, durationMs: durationMs, text: kept, diagnostics: keptDiagnostics)
        if let seq = commandStepSeq {
            if current?.seq == seq, current?.command == nil {
                current?.command = command
            } else if let found = steps.firstIndex(where: { $0.seq == seq }), steps[found].command == nil {
                steps[found].command = command
            }
        }
        if let index = commandFalseWake, falseWakes.indices.contains(index), falseWakes[index].command == nil {
            falseWakes[index].command = command
        }
        commandStepSeq = nil
        commandFalseWake = nil
    }

    /// The tester's note on the running step (trimmed to `maxNoteLength`).
    public mutating func setNote(_ note: String) {
        guard current != nil else { return }
        let trimmed = String(note.prefix(Self.maxNoteLength))
        current?.note = trimmed.isEmpty ? nil : trimmed
    }

    public mutating func setEndNote(_ note: String) {
        endNote = String(note.prefix(Self.maxNoteLength))
    }

    /// Turning it off forgets every recognised text this test kept: the command text and the diagnostics' raw text,
    /// words and partials. Turning it on never adds text to what was already kept.
    public mutating func setIncludeText(_ on: Bool) {
        includeText = on
        guard !on else { return }
        current?.command?.forgetText()
        for index in steps.indices { steps[index].command?.forgetText() }
        for index in falseWakes.indices { falseWakes[index].command?.forgetText() }
    }

    /// The finished steps and the running one.
    public var allSteps: [GuidedStep] { steps + (current.map { [$0] } ?? []) }

    /// Counts the finished steps only: a running step has no score yet.
    public var summary: GuidedSummary {
        let done = steps
        let wakeSteps = done.filter { $0.shouldWake && !$0.skipped }
        let hits = wakeSteps.filter(\.woke)
        let negatives = done.filter { !$0.shouldWake && !$0.skipped }
        let latencies = hits.compactMap { $0.wake?.latencyMs }.sorted()
        return GuidedSummary(
            wakeSteps: wakeSteps.count,
            hits: hits.count,
            misses: wakeSteps.count - hits.count,
            negativeSteps: negatives.count,
            falseWakeSteps: negatives.filter(\.woke).count,
            falseWakes: falseWakes.count,
            skipped: done.filter(\.skipped).count,
            commandsRecognised: hits.filter { $0.command?.recognisedSomething == true }.count,
            medianLatencyMs: latencies.isEmpty ? nil : latencies[latencies.count / 2])
    }

    private mutating func finishCurrent(at date: Date, skipped: Bool) {
        guard var step = current else { return }
        step.endedAt = date
        step.skipped = skipped
        steps.append(step)
        current = nil
    }
}

/// The guided part of the report: readable lines and a JSON block (format `lotties-wake-guided`, version 1).
public enum GuidedReport {
    public static func lines(_ runs: [GuidedSession], time: (Date) -> String) -> [String] {
        guard !runs.isEmpty else { return ["guided test: not run"] }
        var lines: [String] = []
        for run in runs {
            let summary = run.summary
            lines.append(
                "guided test \(run.language): started \(time(run.startedAt)), "
                    + (run.endedAt.map { "ended \(time($0))" } ?? "not ended")
                    + ", recognised text included: \(run.includeText ? "yes" : "no")"
                    + ", command endpoint mode \(run.endpointMode.rawValue)")
            let rate = summary.wakeSteps == 0 ? "" : " (\(summary.hits * 100 / summary.wakeSteps)%)"
            let latency = summary.medianLatencyMs.map { "; median latency from step start \($0) ms" } ?? ""
            lines.append(
                "  should wake \(summary.wakeSteps): hit \(summary.hits), miss \(summary.misses)\(rate)\(latency); "
                    + "stage 2 recognised something after \(summary.commandsRecognised) of \(summary.hits) hits")
            lines.append(
                "  must not wake \(summary.negativeSteps): woke on \(summary.falseWakeSteps); "
                    + "false wakes in all \(summary.falseWakes); skipped \(summary.skipped)")
            let misses = run.steps.filter { $0.outcome == .miss }.map { "\($0.promptId) \"\($0.expected)\"" }
            if !misses.isEmpty { lines.append("  misses: " + misses.joined(separator: ", ")) }
            lines.append("  steps (n id kind attempt: outcome | spelling conf final/partial latency | stage 2 | screen | note):")
            for step in run.allSteps {
                lines.append("  " + line(step))
                if let diagnostics = step.command?.diagnostics {
                    lines.append(contentsOf: diagnosticLines(diagnostics, indent: "      "))
                }
            }
            if !run.falseWakes.isEmpty {
                lines.append("  false wakes:")
                for wake in run.falseWakes {
                    var text = "  \(time(wake.at)) \(wake.promptId ?? "between steps") \(wake.phrase) "
                        + "\(format(wake.confidence)) \(wake.partial ? "partial" : "final")"
                    if let command = wake.command { text += " | " + describe(command) }
                    lines.append(text)
                    if let diagnostics = wake.command?.diagnostics {
                        lines.append(contentsOf: diagnosticLines(diagnostics, indent: "      "))
                    }
                }
            }
            if !run.endNote.isEmpty { lines.append("  note: \"\(run.endNote)\"") }
        }
        return lines
    }

    static func line(_ step: GuidedStep) -> String {
        var parts = ["\(step.seq) \(step.promptId) \(step.kind.rawValue) #\(step.attempt): \(outcome(step))"]
        if let wake = step.wake {
            parts.append(
                "\(wake.phrase) \(format(wake.confidence)) \(wake.partial ? "partial" : "final") \(wake.latencyMs) ms"
                    + (step.extraWakes > 0 ? " +\(step.extraWakes) more" : ""))
        } else {
            parts.append("no wake")
        }
        parts.append(step.command.map(describe) ?? "-")
        let locked = step.wake?.screenLocked ?? step.context.screenLocked
        let lockedText = locked.map { $0 ? "locked" : "unlocked" } ?? "lock unknown"
        parts.append("\(lockedText), \(step.wake?.appState ?? step.context.listeningState), \(step.context.commandMode)")
        parts.append(step.note.map { "\"\($0)\"" } ?? "-")
        return parts.joined(separator: " | ")
    }

    static func outcome(_ step: GuidedStep) -> String {
        step.running ? "running" : step.outcome.rawValue
    }

    static func describe(_ command: GuidedCommand) -> String {
        var text = "\(command.reason) \(command.durationMs) ms"
        if let heard = command.text { text += " \"\(heard)\"" }
        return text
    }

    static func format(_ value: Double) -> String {
        String(format: "%.2f", value)
    }

    /// Stage 2 in detail: the mode, the clocks of the wake (the replay should hold `fed - end`), every segment with its
    /// offset in the stage's audio, source and counts; the raw text, words and partials only when they were kept.
    static func diagnosticLines(_ diagnostics: CommandDiagnostics, indent: String) -> [String] {
        var lines = [
            indent + "stage 2 detail: mode \(diagnostics.endpointMode.rawValue), replay \(diagnostics.replayMs) ms, "
                + "wake end \(diagnostics.wakeEndMs) ms / stage 1 fed \(diagnostics.wakeFedMs) ms, "
                + "audio \(diagnostics.audioMs) ms, segments \(diagnostics.segmentCount) "
                + "([unk] \(diagnostics.unkTokens), other words \(diagnostics.otherTokens))"
        ]
        for (number, segment) in diagnostics.segments.enumerated() {
            let ended = segment.endedStage ? " (ended stage 2)" : ""
            var text = indent + "  segment \(number + 1): \(segment.offsetMs) ms \(segment.source.rawValue) "
                + "\(segment.end.rawValue)\(ended), [unk] \(segment.unkTokens), other \(segment.otherTokens)"
            if let raw = segment.raw { text += " \"\(raw)\"" }
            lines.append(text)
            if let words = segment.words, !words.isEmpty {
                let list: [String] = words.map { word in
                    "\(word.word) \(word.startMs)-\(word.endMs) ms \(format(word.conf))"
                }
                lines.append(indent + "    words: " + list.joined(separator: ", "))
            }
        }
        if diagnostics.segmentCount > diagnostics.segments.count {
            lines.append(indent + "  (\(diagnostics.segmentCount - diagnostics.segments.count) more segments not listed)")
        }
        if !diagnostics.partials.isEmpty {
            let list: [String] = diagnostics.partials.map { partial in
                "\(partial.offsetMs) ms \(partial.source.rawValue) \"\(partial.text)\""
            }
            let more = diagnostics.partialsDropped > 0 ? " (+\(diagnostics.partialsDropped) more)" : ""
            lines.append(indent + "  partials: " + list.joined(separator: ", ") + more)
        }
        return lines
    }

    /// The machine-readable copy: the runs, plus whatever the caller adds about the build, device and state.
    public static func json(_ runs: [GuidedSession], meta: [String: String], codes: [String]) -> String {
        let file = ExportFile(meta: meta, codes: codes, runs: runs.map(ExportRun.init))
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
        guard let data = try? encoder.encode(file) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }

    struct ExportFile: Encodable {
        let format = "lotties-wake-guided"
        let version = 1
        let meta: [String: String]
        let codes: [String]
        let runs: [ExportRun]
    }

    struct ExportRun: Encodable {
        let language: String
        let startedAt: Date
        let endedAt: Date?
        let includeText: Bool
        let endpointMode: String
        let endNote: String?
        let summary: ExportSummary
        let steps: [ExportStep]
        let falseWakes: [ExportFalseWake]

        init(_ run: GuidedSession) {
            language = run.language
            startedAt = run.startedAt
            endedAt = run.endedAt
            includeText = run.includeText
            endpointMode = run.endpointMode.rawValue
            endNote = run.endNote.isEmpty ? nil : run.endNote
            summary = ExportSummary(run.summary)
            steps = run.allSteps.map(ExportStep.init)
            falseWakes = run.falseWakes.map(ExportFalseWake.init)
        }
    }

    struct ExportSummary: Encodable {
        let wakeSteps, hits, misses, negativeSteps, falseWakeSteps, falseWakes, skipped, commandsRecognised: Int
        let medianLatencyMs: Int?

        init(_ summary: GuidedSummary) {
            wakeSteps = summary.wakeSteps
            hits = summary.hits
            misses = summary.misses
            negativeSteps = summary.negativeSteps
            falseWakeSteps = summary.falseWakeSteps
            falseWakes = summary.falseWakes
            skipped = summary.skipped
            commandsRecognised = summary.commandsRecognised
            medianLatencyMs = summary.medianLatencyMs
        }
    }

    struct ExportCommand: Encodable {
        let reason: String
        let durationMs: Int
        let recognisedSomething: Bool
        let text: String?
        let diagnostics: ExportDiagnostics?

        init(_ command: GuidedCommand) {
            reason = command.reason
            durationMs = command.durationMs
            recognisedSomething = command.recognisedSomething
            text = command.text
            diagnostics = command.diagnostics.map(ExportDiagnostics.init)
        }
    }

    /// Absent keys (`raw`, `words`, `partials`, `partialsDropped`) mean the text was not kept.
    struct ExportDiagnostics: Encodable {
        let endpointMode: String
        let replayMs, wakeEndMs, wakeFedMs, recogniserClockStartMs, audioMs: Int
        let segmentCount, unkTokens, otherTokens: Int
        let segments: [ExportSegment]
        let partials: [ExportPartial]?
        let partialsDropped: Int?

        init(_ diagnostics: CommandDiagnostics) {
            endpointMode = diagnostics.endpointMode.rawValue
            replayMs = diagnostics.replayMs
            wakeEndMs = diagnostics.wakeEndMs
            wakeFedMs = diagnostics.wakeFedMs
            recogniserClockStartMs = diagnostics.recogniserClockStartMs
            audioMs = diagnostics.audioMs
            segmentCount = diagnostics.segmentCount
            unkTokens = diagnostics.unkTokens
            otherTokens = diagnostics.otherTokens
            segments = diagnostics.segments.map(ExportSegment.init)
            partials = diagnostics.partials.isEmpty ? nil : diagnostics.partials.map(ExportPartial.init)
            partialsDropped = diagnostics.partialsDropped > 0 ? diagnostics.partialsDropped : nil
        }
    }

    struct ExportSegment: Encodable {
        let offsetMs: Int
        let source: String
        let end: String
        let endedStage: Bool
        let unkTokens, otherTokens: Int
        let raw: String?
        let words: [ExportWord]?

        init(_ segment: CommandSegment) {
            offsetMs = segment.offsetMs
            source = segment.source.rawValue
            end = segment.end.rawValue
            endedStage = segment.endedStage
            unkTokens = segment.unkTokens
            otherTokens = segment.otherTokens
            raw = segment.raw
            words = segment.words.map { $0.map(ExportWord.init) }
        }
    }

    struct ExportWord: Encodable {
        let word: String
        let startMs, endMs: Int
        let conf: Double

        init(_ word: CommandWord) {
            self.word = word.word
            startMs = word.startMs
            endMs = word.endMs
            conf = word.conf
        }
    }

    struct ExportPartial: Encodable {
        let offsetMs: Int
        let source: String
        let text: String

        init(_ partial: CommandPartial) {
            offsetMs = partial.offsetMs
            source = partial.source.rawValue
            text = partial.text
        }
    }

    struct ExportStep: Encodable {
        let seq: Int
        let promptId: String
        let kind: String
        let expected: String
        let shouldWake: Bool
        let attempt: Int
        let outcome: String
        let startedAt: Date
        let endedAt: Date?
        let woke: Bool
        let spelling: String?
        let confidence: Double?
        let partial: Bool?
        let latencyMs: Int?
        let extraWakes: Int
        let command: ExportCommand?
        let commandMode: String
        let listeningState: String
        let screenLocked: Bool?
        let appState: String?
        let note: String?

        init(_ step: GuidedStep) {
            seq = step.seq
            promptId = step.promptId
            kind = step.kind.rawValue
            expected = step.expected
            shouldWake = step.shouldWake
            attempt = step.attempt
            outcome = GuidedReport.outcome(step)
            startedAt = step.startedAt
            endedAt = step.endedAt
            woke = step.woke
            spelling = step.wake?.phrase
            confidence = step.wake?.confidence
            partial = step.wake?.partial
            latencyMs = step.wake?.latencyMs
            extraWakes = step.extraWakes
            command = step.command.map(ExportCommand.init)
            commandMode = step.context.commandMode
            listeningState = step.context.listeningState
            screenLocked = step.wake?.screenLocked ?? step.context.screenLocked
            appState = step.wake?.appState
            note = step.note
        }
    }

    struct ExportFalseWake: Encodable {
        let at: Date
        let promptId: String?
        let spelling: String
        let confidence: Double
        let partial: Bool
        let command: ExportCommand?

        init(_ wake: GuidedFalseWake) {
            at = wake.at
            promptId = wake.promptId
            spelling = wake.phrase
            confidence = wake.confidence
            partial = wake.partial
            command = wake.command.map(ExportCommand.init)
        }
    }
}
