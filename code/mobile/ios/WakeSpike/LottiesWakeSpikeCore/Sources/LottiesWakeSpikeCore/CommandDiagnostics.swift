import Foundation

// What stage 2 (the command recogniser) did after a wake, so a guided test can tell WHY a command came out cut or
// empty: every segment the recogniser closed (empty and all-[unk] ones included), where in the stage's audio it closed,
// whether that audio was replayed from the ring buffer or live, and the clocks of the wake. Numbers only, except the
// raw text, the word times and the partial answers, which are kept only when the tester turned "include recognised
// text" on, only for guided test steps, in memory (GuidedSession drops them otherwise and forgets them when the switch
// goes off). Pure: the engine feeds it Vosk's JSON answers.

/// How stage 2's endpointer is set during a guided test (the tester's choice). Free listening uses `patient` since the
/// T10 probe (docs/design/51-wake-word.md section 17.4, P0 item b).
public enum CommandEndpointMode: String, Codable, CaseIterable {
    /// The model's own endpointer (what free listening used before the T10 probe).
    case current
    /// The command recogniser's trailing silences times 4 (Vosk `VOSK_EP_ANSWER_VERY_LONG`); the stage still ends at
    /// its first non-empty final answer or the max time. The wake recogniser never changes.
    case patient
}

/// Where the audio of a segment or partial came from: the ring buffer replayed at the wake, or the microphone after it.
public enum CommandAudioSource: String, Codable {
    case replay, live
}

/// Why the recogniser closed a segment: its endpointer fired, or stage 2 reached its max time (`final_result`).
public enum CommandSegmentEnd: String, Codable {
    case endpoint
    case maxTime = "max_time"
}

/// One word of a segment, its times in ms from the start of stage 2 on the command recogniser's clock.
public struct CommandWord: Equatable {
    public let word: String
    public let startMs: Int
    public let endMs: Int
    public let conf: Double
}

/// One answer the command recogniser closed during stage 2.
public struct CommandSegment: Equatable {
    /// Audio fed to stage 2 (replayed plus live) when the segment closed.
    public let offsetMs: Int
    public let source: CommandAudioSource
    public let end: CommandSegmentEnd
    /// Whether this answer ended stage 2 (a non-empty final answer, or the max time).
    public let endedStage: Bool
    public let unkTokens: Int
    public let otherTokens: Int
    /// The recogniser's text with `[unk]` kept: only with "include recognised text" on.
    public internal(set) var raw: String?
    /// Only with "include recognised text" on.
    public internal(set) var words: [CommandWord]?
}

/// A change of the partial answer during stage 2 (only with "include recognised text" on).
public struct CommandPartial: Equatable {
    public let offsetMs: Int
    public let source: CommandAudioSource
    public let text: String
}

public struct CommandDiagnostics: Equatable {
    public static let maxSegments = 40
    public static let maxPartials = 40

    /// The endpointer mode stage 2 actually ran with.
    public let endpointMode: CommandEndpointMode
    /// Audio replayed from the ring buffer at the wake (from the wake word's end to the wake).
    public let replayMs: Int
    /// The end of the wake word on stage 1's clock (Vosk word time), and the audio fed to stage 1 when the wake fired:
    /// `wakeFedMs - wakeEndMs` is what the replay should hold, so a gap shows whether the clocks agree.
    public let wakeEndMs: Int
    public let wakeFedMs: Int
    /// The command recogniser's clock (audio fed to it since it was made) at the start of stage 2.
    public let recogniserClockStartMs: Int
    /// Audio fed to stage 2 in all (replayed plus live).
    public internal(set) var audioMs = 0
    /// Every segment closed, also beyond `maxSegments`.
    public internal(set) var segmentCount = 0
    public internal(set) var unkTokens = 0
    public internal(set) var otherTokens = 0
    /// The first `maxSegments` segments.
    public internal(set) var segments: [CommandSegment] = []
    /// Only with "include recognised text" on: the partial answer each time it changed (the first `maxPartials`).
    public internal(set) var partials: [CommandPartial] = []
    public internal(set) var partialsDropped = 0

    public init(
        endpointMode: CommandEndpointMode, replayMs: Int, wakeEndMs: Int, wakeFedMs: Int, recogniserClockStartMs: Int
    ) {
        self.endpointMode = endpointMode
        self.replayMs = replayMs
        self.wakeEndMs = wakeEndMs
        self.wakeFedMs = wakeFedMs
        self.recogniserClockStartMs = recogniserClockStartMs
    }

    /// Whether any recognised text (raw segment text, words, partials) is held.
    public var hasText: Bool {
        !partials.isEmpty || partialsDropped > 0 || segments.contains { $0.raw != nil || $0.words != nil }
    }

    /// Drops every recognised text: raw segments, words and partials. The numbers stay.
    public mutating func forgetText() {
        for index in segments.indices {
            segments[index].raw = nil
            segments[index].words = nil
        }
        partials = []
        partialsDropped = 0
    }
}

/// Builds the diagnostics of one stage 2 from Vosk's answers. `keepText` decides whether raw text, words and partials
/// are kept at all (the engine sets it only during a guided test step with "include recognised text" on).
public struct CommandRecorder {
    public private(set) var keepText: Bool
    public private(set) var diagnostics: CommandDiagnostics
    private var lastPartial = ""

    public init(diagnostics: CommandDiagnostics, keepText: Bool) {
        self.diagnostics = diagnostics
        self.keepText = keepText
    }

    /// The switch went off in the middle of a stage 2: what was kept goes, and nothing more is kept.
    public mutating func stopKeepingText() {
        keepText = false
        lastPartial = ""
        diagnostics.forgetText()
    }

    /// A closed segment: `json` is the answer of `vosk_recognizer_result` (endpoint) or `vosk_recognizer_final_result`
    /// (max time).
    public mutating func segment(_ json: String, offsetMs: Int, source: CommandAudioSource, end: CommandSegmentEnd) {
        let raw = VoskResults.rawText(json)
        let tokens = raw.split(separator: " ").map(String.init)
        let unk = tokens.filter { $0 == VoskResults.unk }.count
        let other = tokens.count - unk
        diagnostics.segmentCount += 1
        diagnostics.unkTokens += unk
        diagnostics.otherTokens += other
        lastPartial = ""
        guard diagnostics.segments.count < CommandDiagnostics.maxSegments else { return }
        var segment = CommandSegment(
            offsetMs: offsetMs, source: source, end: end, endedStage: end == .maxTime || other > 0,
            unkTokens: unk, otherTokens: other)
        if keepText {
            segment.raw = raw
            let start = Double(diagnostics.recogniserClockStartMs)
            segment.words = VoskResults.words(json).map { word in
                CommandWord(
                    word: word.word, startMs: Int((word.start * 1000 - start).rounded()),
                    endMs: Int((word.end * 1000 - start).rounded()), conf: word.conf)
            }
        }
        diagnostics.segments.append(segment)
    }

    /// A partial answer (`vosk_recognizer_partial_result`): kept only with text, only when it changed, never empty.
    public mutating func partial(_ json: String, offsetMs: Int, source: CommandAudioSource) {
        guard keepText else { return }
        let text = VoskResults.partialText(json)
        guard !text.isEmpty, text != lastPartial else { return }
        lastPartial = text
        if diagnostics.partials.count < CommandDiagnostics.maxPartials {
            diagnostics.partials.append(CommandPartial(offsetMs: offsetMs, source: source, text: text))
        } else {
            diagnostics.partialsDropped += 1
        }
    }

    /// The diagnostics at the end of stage 2, with the audio it got in all.
    public func finish(audioMs: Int) -> CommandDiagnostics {
        var result = diagnostics
        result.audioMs = audioMs
        if !keepText { result.forgetText() }
        return result
    }
}
