import Foundation

// The wake cycle log of the iPhone wake test build (docs/design/51-wake-word.md 17.11, owner decision 2026-12-04): after
// each wake, one record of what happened and what the recognisers heard, so a "lótis" followed by silence can be
// explained. It holds TEXT the recognisers heard (stage 2's n-best and the yes/no answer), never audio and never a
// sentence the phone said. It exists only in the wake test build (the package is added on a CI runner only), stays on
// the phone (Application Support/LottiesWake/<accountKey>/cycles.json, deleted with the account's folder at sign-out,
// account switch and opt-out), keeps the last 20 cycles and nothing older than 24 h, and leaves the phone only when the
// person shares the wake report. Before any store build or a merge to main the privacy policy must name it. Pure.

/// One step of a cycle's trail: its code and the ms since the wake was reported.
public struct CycleStep: Codable, Equatable {
    public let step: String
    public let ms: Int

    public init(step: String, ms: Int) {
        self.step = step
        self.ms = ms
    }
}

/// What the core decided: the answer's kind (`ignored`, `info`, `refused`, `control`, `append`, `remove`, `ask`, or
/// `unreadable` for no answer) and its code.
public struct CycleDecision: Codable, Equatable {
    public let kind: String
    public let code: String?

    public init(kind: String, code: String?) {
        self.kind = kind
        self.code = code
    }

    public init(_ decision: CoreDecision?) {
        switch decision {
        case .none: self.init(kind: "unreadable", code: nil)
        case .some(.ignored): self.init(kind: "ignored", code: nil)
        case .some(.info(let code, _)): self.init(kind: "info", code: code)
        case .some(.refused(let code, _)): self.init(kind: "refused", code: code)
        case .some(.control(let pause, _)): self.init(kind: "control", code: pause ? "pause" : "stop")
        case .some(.append(let code, _, _)): self.init(kind: "append", code: code)
        case .some(.remove(let code, _, _)): self.init(kind: "remove", code: code)
        case .some(.ask(let code, _, _)): self.init(kind: "ask", code: code)
        }
    }
}

/// The yes/no stage of a cycle.
public struct CycleAnswer: Codable, Equatable {
    /// As the yes/no recogniser gave it (`[unk]` kept); empty when nothing counted.
    public var text: String
    /// The core's reading: `yes`, `no`, `none` (nil until read).
    public var reading: String?
    /// The first counted word began this long after the answer window opened (150 ms after the cue ended).
    public var afterOpenMs: Int?
    /// Words heard too soon after the cue (the overlap rule dropped them); nil when none.
    public var early: String?
    /// The window opened (the cue was played back).
    public var windowOpened: Bool

    public init(text: String, reading: String?, afterOpenMs: Int?, early: String?, windowOpened: Bool) {
        self.text = text
        self.reading = reading
        self.afterOpenMs = afterOpenMs
        self.early = early
        self.windowOpened = windowOpened
    }
}

/// One wake and what followed it.
public struct WakeCycle: Codable, Equatable {
    /// Epoch ms of the end of the wake word (the spoken moment).
    public var wakeAt: Int64
    /// Epoch ms when the wake was reported (the trail's zero).
    public var heardAt: Int64
    public var phrase: String
    public var confidence: Double
    public var partial: Bool
    public var screenLocked: Bool?
    public var listenOnly: Bool
    public var night: Bool
    /// An offline voice of the session language exists.
    public var voice: Bool
    public var steps: [CycleStep]
    /// The wake tone played (1 s with no speech).
    public var tone: Bool
    /// Stage 2's start: `none`, `unk_only` (noise only) or `words`.
    public var speech: String
    /// Stage 2's last final answer, n-best, `[unk]` removed (text, memory then this file only).
    public var heard: [String]
    /// Stage 2's end: `text`, `empty` (it ended with nothing) or `nothing` (only wake words, re-wakes used up).
    public var result: String?
    public var rewakes: Int
    public var decide: CycleDecision?
    /// The core's answer after a "yes" (`confirm`).
    public var confirmDecide: CycleDecision?
    /// `spoken` (to its end), `cut`, `unheard` (night or no offline voice: never asked).
    public var question: String?
    /// The "answer now" cue: `played` or `failed`.
    public var cue: String?
    public var answer: CycleAnswer?
    /// How the cycle ended (see `CycleRecorder`); `code` details it.
    public var outcome: String
    public var code: String?
    public var endedAt: Int64

    public init(
        wakeAt: Int64, heardAt: Int64, phrase: String, confidence: Double, partial: Bool, screenLocked: Bool?,
        listenOnly: Bool, night: Bool, voice: Bool
    ) {
        self.wakeAt = wakeAt
        self.heardAt = heardAt
        self.phrase = phrase
        self.confidence = confidence
        self.partial = partial
        self.screenLocked = screenLocked
        self.listenOnly = listenOnly
        self.night = night
        self.voice = voice
        steps = []
        tone = false
        speech = PartialSpeech.nothing.rawValue
        heard = []
        result = nil
        rewakes = 0
        decide = nil
        confirmDecide = nil
        question = nil
        cue = nil
        answer = nil
        outcome = ""
        code = nil
        endedAt = heardAt
    }
}

/// The cycle in progress. Outcomes (`WakeCycle.outcome`, `code` in brackets):
/// `queued` / `removed` (the write code), `refused` (the core's code), `ignored`, `info` (code), `control` (pause or
/// stop), `not_confirmed` (the reading), `question_cut`, `question_unheard` (`night` or `no_voice`), `sentence_refused`
/// (native's own sentence check), `nothing_heard`, `silent_return` (stage 2 ended with nothing), `listen_only`,
/// `core_error` (`unreadable` or `unexpected`), `core_timeout`, `write_failed`, `write_timeout`, `drained`,
/// `interrupted`, `paused`, `stopped` (the stop reason, e.g. `core_problem`).
public struct CycleRecorder: Equatable {
    public static let maxSteps = 40

    public private(set) var current: WakeCycle?

    public init() {}

    public var isOpen: Bool { current != nil }

    public mutating func begin(_ cycle: WakeCycle) {
        current = cycle
        mark("wake", now: cycle.heardAt)
    }

    public mutating func mark(_ step: String, now: Int64) {
        guard var cycle = current, cycle.steps.count < Self.maxSteps else { return }
        let ms = Int(max(0, min(Int64(Int32.max), now - cycle.heardAt)))
        cycle.steps.append(CycleStep(step: step, ms: ms))
        current = cycle
    }

    public mutating func update(_ change: (inout WakeCycle) -> Void) {
        guard var cycle = current else { return }
        change(&cycle)
        current = cycle
    }

    public mutating func outcome(_ outcome: String, code: String? = nil) {
        update {
            $0.outcome = outcome
            $0.code = code
        }
    }

    /// Ends the cycle; `fallback` (and its code) when no outcome was set. Nil when none was open.
    public mutating func end(now: Int64, fallback: String, code: String? = nil) -> WakeCycle? {
        guard var cycle = current else { return nil }
        current = nil
        if cycle.outcome.isEmpty {
            cycle.outcome = fallback
            cycle.code = code
        }
        cycle.endedAt = now
        if cycle.steps.count < Self.maxSteps {
            cycle.steps.append(CycleStep(step: "end", ms: Int(max(0, min(Int64(Int32.max), now - cycle.heardAt)))))
        }
        return cycle
    }
}

/// The stage 2, decision and confirmation counters of a session (F1): codes and counts only.
public struct CycleCounters: Equatable {
    public enum Key: String, CaseIterable {
        case wakes
        case stage2Began = "stage2_began"
        case wakeTone = "wake_tone"
        /// The window after a wake opened without the tone (a Live Activity showed, design 51 T11).
        case wakeToneSilent = "wake_tone_silent"
        case speechWords = "speech_words"
        case partialUnkOnly = "partial_unk_only"
        case resultText = "result_text"
        case resultEmpty = "result_empty"
        case rewake
        case nothingHeard = "nothing_heard"
        case listenOnly = "listen_only"
        case decideIgnored = "decide_ignored"
        case decideInfo = "decide_info"
        case decideRefused = "decide_refused"
        case decideControl = "decide_control"
        case decideWrite = "decide_write"
        case decideAsk = "decide_ask"
        case decideUnreadable = "decide_unreadable"
        case coreTimeout = "core_timeout"
        case coreFailure = "core_failure"
        case questionSpoken = "question_spoken"
        case questionCut = "question_cut"
        case questionUnheard = "question_unheard"
        case cuePlayed = "cue_played"
        case cueFailed = "cue_failed"
        case answerYes = "answer_yes"
        case answerNo = "answer_no"
        case answerNone = "answer_none"
        case queued
        case notConfirmed = "not_confirmed"
        case writeFailed = "write_failed"
        case silentReturn = "silent_return"
        case interrupted
    }

    public private(set) var counts: [Key: Int] = [:]

    public init() {}

    public mutating func bump(_ key: Key) {
        counts[key, default: 0] += 1
    }

    public func value(_ key: Key) -> Int {
        counts[key] ?? 0
    }

    /// Every key, zeros included (the status and the saved snapshot).
    public var dictionary: [String: Int] {
        Dictionary(uniqueKeysWithValues: Key.allCases.map { ($0.rawValue, value($0)) })
    }
}

/// The last wake as saved with the snapshot.
public struct SavedWake: Codable, Equatable {
    public let phrase: String
    public let confidence: Double
    public let partial: Bool
    public let at: Int64
    public let screenLocked: Bool?

    public init(_ moment: WakeMoment) {
        phrase = moment.phrase
        confidence = moment.confidence
        partial = moment.partial
        at = moment.at
        screenLocked = moment.screenLocked
    }
}

/// The session's diagnostic as last saved (at every cycle's end, every 60 s and at the stop), so the report has it while
/// no session runs. Numbers and codes only.
public struct SavedDiagnostic: Codable, Equatable {
    public var savedAt: Int64
    public var sessionId: String
    public var language: String
    public var running: Bool
    public var stopReason: String?
    public var listenOnly: Bool
    public var night: Bool
    public var counters: [String: Int]
    /// The spotter's counters (`SpotterDiagnostic`, the members that have a value); empty before the stages loaded.
    public var spotter: [String: Int]
    public var stalled: Bool
    public var audioMode: String
    public var lastWake: SavedWake?
    /// The quality of the session's voice (`VoiceQuality`, never its name); nil with tones only or from an older build.
    public var voiceQuality: String?
    /// The session's Live Activity (`LiveActivityState`); nil from an older build.
    public var liveActivity: String?

    public init(
        savedAt: Int64, sessionId: String, language: String, running: Bool, stopReason: String?, listenOnly: Bool,
        night: Bool, counters: CycleCounters, spotter: SpotterDiagnostic?, audioMode: AudioModeOption,
        lastWake: WakeMoment?, voiceQuality: VoiceQuality? = nil, liveActivity: LiveActivityState? = nil
    ) {
        self.savedAt = savedAt
        self.sessionId = sessionId
        self.language = language
        self.running = running
        self.stopReason = stopReason
        self.listenOnly = listenOnly
        self.night = night
        self.counters = counters.dictionary
        var numbers: [String: Int] = [:]
        if let d = spotter {
            numbers["sessionMs"] = d.sessionMs
            numbers["spotterFedMs"] = d.spotterFedMs
            numbers["spotArms"] = d.spotArms
            numbers["audioFedMs"] = d.audioFedMs
            numbers["audioChunks"] = d.audioChunks
            numbers["silentChunks"] = d.silentChunks
            numbers["spotterPartials"] = d.spotterPartials
            numbers["spotterFinals"] = d.spotterFinals
            numbers["rejectedWakes"] = d.rejectedWakes
            if let value = d.lastSpotFeedAtMs { numbers["lastSpotFeedAtMs"] = value }
            if let value = d.inputPeakDb { numbers["inputPeakDb"] = value }
            if let value = d.inputRmsDb { numbers["inputRmsDb"] = value }
        }
        self.spotter = numbers
        stalled = spotter?.stalled ?? false
        self.audioMode = audioMode.rawValue
        self.lastWake = lastWake.map(SavedWake.init)
        self.voiceQuality = voiceQuality?.rawValue
        self.liveActivity = liveActivity?.rawValue
    }
}

/// `cycles.json`: `{format, version, accountKey, cycles, diagnostic}`.
public struct CycleLogFile: Codable, Equatable {
    public var format: String
    public var version: Int
    public var accountKey: String
    public var cycles: [WakeCycle]
    public var diagnostic: SavedDiagnostic?

    public init(accountKey: String, cycles: [WakeCycle] = [], diagnostic: SavedDiagnostic? = nil) {
        format = CycleLog.format
        version = CycleLog.version
        self.accountKey = accountKey
        self.cycles = cycles
        self.diagnostic = diagnostic
    }
}

/// Reading, pruning and writing the cycle log file.
public enum CycleLog {
    public static let format = "lotties-wake-cycles"
    public static let version = 1
    public static let maxCycles = 20
    public static let maxAgeMs: Int64 = 24 * 3_600_000

    /// The file of `accountKey`, or nil for a missing, damaged or foreign one.
    public static func decode(_ text: String?, accountKey: String) -> CycleLogFile? {
        guard let text, let data = text.data(using: .utf8),
              let file = try? JSONDecoder().decode(CycleLogFile.self, from: data),
              file.format == format, file.version == version, file.accountKey == accountKey
        else { return nil }
        return file
    }

    public static func encode(_ file: CycleLogFile) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard let data = try? encoder.encode(file) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    /// Only the last `maxCycles` cycles, none that ended more than 24 h before `now` (nor in the future: a clock moved
    /// back), and a diagnostic only when saved in those 24 h.
    public static func pruned(_ file: CycleLogFile, now: Int64) -> CycleLogFile {
        var copy = file
        let fresh = file.cycles.filter { now - $0.endedAt <= maxAgeMs && $0.heardAt <= now + 60_000 }
        copy.cycles = Array(fresh.suffix(maxCycles))
        if let diagnostic = file.diagnostic, now - diagnostic.savedAt > maxAgeMs { copy.diagnostic = nil }
        return copy
    }

    /// The file's next text: `cycles` appended (oldest first), the diagnostic replaced when one is given, pruned.
    public static func appending(
        _ cycles: [WakeCycle], diagnostic: SavedDiagnostic?, to text: String?, accountKey: String, now: Int64
    ) -> String {
        var file = decode(text, accountKey: accountKey) ?? CycleLogFile(accountKey: accountKey)
        file.cycles.append(contentsOf: cycles)
        if let diagnostic { file.diagnostic = diagnostic }
        return encode(pruned(file, now: now))
    }

    /// What `wakeCycles` hands the page: the pruned file, or an empty one of this account.
    public static func read(_ text: String?, accountKey: String, now: Int64) -> String {
        let file = decode(text, accountKey: accountKey) ?? CycleLogFile(accountKey: accountKey)
        return encode(pruned(file, now: now))
    }
}
