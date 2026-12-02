import Foundation

/// How much audio the wake recogniser (stage 1, the spotter) was fed in a session (docs/design/51-wake-word.md 17.10,
/// package N1): the 63.4 iPhone test had a recogniser that seemed deaf after a call and nothing counted what reached
/// it. Numbers only, never a word, a sound or a text. Pure: the caller (VoskStages) passes the sample counts and the
/// times, ms on one monotonic clock that starts with the session.
///
/// - `spotterFedMs`: audio fed to the spotter, in ms (only while the stage was in spot mode; a held stage, a guard
///   after a sentence, stage 2 and stage 3 feed it nothing).
/// - `lastSpotFeedAtMs`: when the last chunk went to the spotter (nil: none yet).
/// - `spotArms`: how many times the stage was set to spot mode (the guard counted: only once it ended).
/// - `audioFedMs`: all audio that reached the stages, whatever the mode (to compare with `spotterFedMs`).
/// - `stalled`: the session should be spotting and audio arrives, yet nothing went to the spotter for `stallMs`.
public struct SpotterCounter: Equatable {
    /// No spotter feed for this long while listening and with audio arriving is a stall.
    public static let stallMs = 5_000
    /// Audio counts as arriving when the last chunk is at most this old.
    public static let audioFreshMs = 2_000

    public let sampleRate: Int
    public private(set) var spotArms = 0
    public private(set) var lastSpotFeedAtMs: Int?
    public private(set) var lastAudioAtMs: Int?
    private var spotterFedSamples: Int64 = 0
    private var audioFedSamples: Int64 = 0
    private var firstAudioAtMs: Int?
    private var lastSpotRequestAtMs: Int?

    public init(sampleRate: Int = 16_000) {
        self.sampleRate = max(1, sampleRate)
    }

    /// Audio fed to the spotter, ms.
    public var spotterFedMs: Int { Int(spotterFedSamples * 1000 / Int64(sampleRate)) }

    /// All audio that reached the stages, ms.
    public var audioFedMs: Int { Int(audioFedSamples * 1000 / Int64(sampleRate)) }

    /// A chunk reached the stages (any mode).
    public mutating func audio(samples: Int, atMs: Int) {
        guard samples > 0 else { return }
        audioFedSamples += Int64(samples)
        lastAudioAtMs = atMs
        if firstAudioAtMs == nil { firstAudioAtMs = atMs }
    }

    /// The main thread asked for stage 1 again (it may begin after an echo guard).
    public mutating func spotRequested(atMs: Int) {
        lastSpotRequestAtMs = atMs
    }

    /// The stage is now in spot mode (after its guard, if any).
    public mutating func armed() {
        spotArms += 1
    }

    /// A chunk went to the spotter.
    public mutating func spotFed(samples: Int, atMs: Int) {
        guard samples > 0 else { return }
        spotterFedSamples += Int64(samples)
        lastSpotFeedAtMs = atMs
    }

    /// `listening`: the session's machine says it should be spotting now (phase listening). The clock for the wait
    /// starts at the latest of the last spotter feed, the last request for stage 1 and the first audio.
    public func stalled(nowMs: Int, listening: Bool) -> Bool {
        guard listening, let lastAudio = lastAudioAtMs, nowMs - lastAudio <= Self.audioFreshMs else { return false }
        let since = [lastSpotFeedAtMs, lastSpotRequestAtMs, firstAudioAtMs].compactMap { $0 }.max() ?? lastAudio
        return nowMs - since >= Self.stallMs
    }
}

/// The audio session's mode of a wake build, a build-time test option (N1): `default` (the normal behaviour) or
/// `measurement` (iOS then switches its input processing off). Read from the app's Info.plist key
/// `LottiesWakeAudioMode` (written by scripts/prepare_wake_variant.py); anything else is `default`.
public enum AudioModeOption: String, Equatable {
    case standard = "default"
    case measurement

    public static let infoKey = "LottiesWakeAudioMode"

    public static func read(_ raw: Any?) -> AudioModeOption {
        guard let text = raw as? String else { return .standard }
        return AudioModeOption(rawValue: text) ?? .standard
    }
}

/// `WakeStatus.diagnostic` (additive): the spotter's counters, the audio mode and the stall flag. Numbers and codes
/// only.
public struct SpotterDiagnostic: Equatable {
    public let spotterFedMs: Int
    public let lastSpotFeedAtMs: Int?
    public let spotArms: Int
    public let audioFedMs: Int
    public let stalled: Bool
    public let audioMode: AudioModeOption

    public init(counter: SpotterCounter, nowMs: Int, listening: Bool, audioMode: AudioModeOption) {
        spotterFedMs = counter.spotterFedMs
        lastSpotFeedAtMs = counter.lastSpotFeedAtMs
        spotArms = counter.spotArms
        audioFedMs = counter.audioFedMs
        stalled = counter.stalled(nowMs: nowMs, listening: listening)
        self.audioMode = audioMode
    }
}
