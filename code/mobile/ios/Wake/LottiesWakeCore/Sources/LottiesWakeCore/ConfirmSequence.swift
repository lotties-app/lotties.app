import Foundation

// The yes/no stage on iOS (docs/design/51-wake-word.md D7 as changed on 2026-12-01 after the 63.3 probe): after a
// question was spoken to its end, the audio is discarded for the echo guard (400 ms, 1,200 ms on a wireless output);
// then native plays a short "answer now" cue through the same engine and discards the audio until the cue was reported
// played back plus `AnswerCue.guardMs`; only then the yes/no window opens for `confirm.listenMs`. A result whose first
// word starts within `ConfirmWindow.overlapSeconds` (150 ms) of the opening counts as none: nobody reacts to the cue that
// fast, so it is leftover audio. No sound level is used (the probe's fixed -40 dBFS marked every window loud, words or
// not, and refused two real "yes"). The cue and its guard are never fed to the yes/no recogniser nor to the spotter, so
// the cue can neither be taken for an answer nor wake the phone. All on the audio clock (ms of audio received). Pure.

/// The "answer now" cue: when it is played and how long the window waits after it.
public enum AnswerCue {
    /// After the cue was reported played back (`.dataPlayedBack`), this much more audio is discarded before the window
    /// opens: the cue's tail through the speaker and the microphone's own latency. Small on purpose: the person answers
    /// after hearing the cue, and the overlap rule takes care of anything left.
    public static let guardMs = 150
    /// A wireless output plays the cue later than "played back" (A2DP is commonly 150-300 ms).
    public static let wirelessExtraMs = 300
    /// The cue must be reported played back within its length plus this, else no window opens (answer none).
    public static let playbackMarginMs = 1_500

    public static func guardMs(wirelessOutput: Bool) -> Int {
        guardMs + (wirelessOutput ? wirelessExtraMs : 0)
    }

    /// The longest the whole sequence can take before the window ends: the echo guard, the cue and its margin, the
    /// cue's guard and the window itself (on a wireless output). The machine's confirming timeout adds its grace to it.
    public static func sequenceMaxMs(listenMs: Int) -> Int {
        EchoGuard.maxMs + Tones.durationMs(.answerCue) + playbackMarginMs + guardMs(wirelessOutput: true) + listenMs
    }
}

/// The overlap rule of the yes/no window.
public enum ConfirmWindow {
    public static let overlapSeconds = 0.15

    /// Whether a result may count: not when its first word starts within `overlapSeconds` of the opening
    /// (`windowStartSeconds` on the yes/no recogniser's clock). No words: nothing to refuse.
    public static func accepts(_ words: [HeardWord], windowStartSeconds: Double) -> Bool {
        guard let first = words.first else { return true }
        return first.start >= windowStartSeconds + overlapSeconds
    }
}

/// The steps of one yes/no stage on the audio clock.
public struct ConfirmSequence: Equatable {
    public enum Stage: Equatable {
        case idle
        /// The echo guard after the question.
        case echoGuard(untilMs: Int)
        /// The cue was asked for at `sinceMs`; waiting for its playback report.
        case cue(sinceMs: Int)
        /// The cue was played back; its guard runs until `untilMs`.
        case cueGuard(untilMs: Int)
        /// The window is open since `atMs`.
        case open(atMs: Int)
        case ended
    }

    public enum Step: Equatable {
        /// Drop this audio (it never reaches a recogniser).
        case discard
        /// Drop this audio and play the cue now (once).
        case playCue
        /// Feed this audio to the yes/no recogniser; `opening`: the first chunk of the window.
        case feed(opening: Bool)
        /// The window is over: ask the recogniser for its final answer.
        case end
        /// The cue was never reported played back in time: no window (the answer is none).
        case cueFailed
    }

    public let echoGuardMs: Int
    public let cueGuardMs: Int
    public let listenMs: Int
    public let cueMaxMs: Int
    public private(set) var stage: Stage = .idle

    public init(echoGuardMs: Int, cueGuardMs: Int, listenMs: Int, cueMaxMs: Int) {
        self.echoGuardMs = max(0, echoGuardMs)
        self.cueGuardMs = max(0, cueGuardMs)
        self.listenMs = max(0, listenMs)
        self.cueMaxMs = max(0, cueMaxMs)
    }

    /// The question was spoken to its end at `nowMs` (audio clock).
    public mutating func begin(nowMs: Int) {
        stage = .echoGuard(untilMs: nowMs + echoGuardMs)
    }

    /// One chunk of audio received at `nowMs`.
    public mutating func frame(nowMs: Int) -> Step {
        switch stage {
        case .idle, .ended:
            return .discard
        case .echoGuard(let until):
            guard nowMs >= until else { return .discard }
            stage = .cue(sinceMs: nowMs)
            return .playCue
        case .cue(let since):
            guard nowMs - since > cueMaxMs else { return .discard }
            stage = .ended
            return .cueFailed
        case .cueGuard(let until):
            guard nowMs >= until else { return .discard }
            stage = .open(atMs: nowMs)
            return .feed(opening: true)
        case .open(let at):
            guard nowMs - at >= listenMs else { return .feed(opening: false) }
            stage = .ended
            return .end
        }
    }

    /// The cue was reported played back (the player node's `.dataPlayedBack`). Ignored outside the cue step.
    public mutating func cuePlayedBack(nowMs: Int) {
        guard case .cue = stage else { return }
        stage = .cueGuard(untilMs: nowMs + cueGuardMs)
    }

    /// The cue could not be played (no engine, no player): no window.
    public mutating func cueNotPlayed() -> Bool {
        guard case .cue = stage else { return false }
        stage = .ended
        return true
    }

    /// The stage ended early (a result with words, an interruption).
    public mutating func finish() {
        stage = .ended
    }

    public var isOpen: Bool {
        if case .open = stage { return true }
        return false
    }
}
