import Foundation

/// A bare wake inside the command window is a new wake (docs/design/51-wake-word.md D2): when stage 2's best result holds
/// only wake phrases of the session language (one or more, nothing else, not even `[unk]`), the command is taken to
/// start after the last of them: a new utterance id, `spokenAt` = that word's end, stage 2 again from the ring buffer at
/// that point; the first wake writes and says nothing. Word times come from the result's words; when Vosk gives none in
/// n-best mode, stage 2 restarts at the end of the audio that produced the result. At most `maxPerWake` re-wakes per
/// wake, and the restart point must move forward at least `minAdvanceMs`, else nothing was heard. A result that starts
/// with a wake phrase and goes on is a command (the parser strips one leading wake form). Pure.
public enum ReWake {
    public static let maxPerWake = 2
    public static let minAdvanceMs = 200

    /// Where a re-wake would restart, on the global audio index (16 kHz samples since the session began).
    public struct Candidate: Equatable {
        public let restartGlobal: Int64
        /// How far the restart point is after the current stage 2's start, ms.
        public let advanceMs: Int

        public init(restartGlobal: Int64, advanceMs: Int) {
            self.restartGlobal = restartGlobal
            self.advanceMs = advanceMs
        }
    }

    public enum Decision: Equatable {
        /// Not only wake phrases: hand the alternatives to the core.
        case command
        /// Only wake phrases: stage 2 again from `restartGlobal`.
        case rewake(Candidate)
        /// Only wake phrases, but no re-wake is left or the point did not move: nothing was heard.
        case nothingHeard
    }

    /// Whether `tokens` are exactly a sequence of wake phrases (longest first at each position); the index of the last
    /// token of the last phrase, or nil when they are not.
    public static func onlyWakePhrases(_ tokens: [String], phrases: [String]) -> Int? {
        let split = phrases
            .map { $0.split(separator: " ").map(String.init) }
            .filter { !$0.isEmpty }
            .sorted { $0.count > $1.count }
        guard !tokens.isEmpty, !split.isEmpty else { return nil }
        var position = 0
        while position < tokens.count {
            guard let phrase = split.first(where: { phrase in
                position + phrase.count <= tokens.count
                    && Array(tokens[position..<(position + phrase.count)]) == phrase
            }) else { return nil }
            position += phrase.count
        }
        return tokens.count - 1
    }

    /// Decides one final result of stage 2. `rewakesSoFar` counts this wake's re-wakes; `stageStartGlobal` is where the
    /// current stage 2 began; `resultEndGlobal` is the audio fed when the result came; `toGlobal` maps a word time
    /// (seconds on the recogniser's clock) to the global index.
    public static func decide(
        _ result: CommandResult, phrases: [String], rewakesSoFar: Int, stageStartGlobal: Int64,
        resultEndGlobal: Int64, sampleRate: Int, toGlobal: (Double) -> Int64
    ) -> Decision {
        let words = result.bestWords
        let tokens = words.isEmpty ? result.bestTokens : words.map(\.word)
        guard let last = onlyWakePhrases(tokens, phrases: phrases) else { return .command }
        guard rewakesSoFar < maxPerWake else { return .nothingHeard }
        let restart = words.isEmpty ? resultEndGlobal : toGlobal(words[last].end)
        let advanceMs = Int((restart - stageStartGlobal) * 1000 / Int64(max(1, sampleRate)))
        guard advanceMs >= minAdvanceMs else { return .nothingHeard }
        return .rewake(Candidate(restartGlobal: restart, advanceMs: advanceMs))
    }
}
