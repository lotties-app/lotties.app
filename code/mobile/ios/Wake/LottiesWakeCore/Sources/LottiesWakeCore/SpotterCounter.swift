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
/// - The input level (peak and RMS in whole dBFS over the last `levelWindowMs`) and the chunks whose peak was below
///   `silentPeak`: told apart from "fed but deaf" (silent input after a call, a wrong gain) by numbers alone.
/// - `spotterPartials` / `spotterFinals`: how many non-empty partial and final results the spotter produced (the words
///   are never kept, only the counts): a recogniser that hears noise gives `[unk]` results, one that is deaf gives none.
public struct SpotterCounter: Equatable {
    /// No spotter feed for this long while listening and with audio arriving is a stall.
    public static let stallMs = 5_000
    /// Audio counts as arriving when the last chunk is at most this old.
    public static let audioFreshMs = 2_000

    /// The input level is taken over this much audio.
    public static let levelWindowMs = 5_000
    /// A chunk whose peak is below this (|sample| of 16-bit audio, about -60 dBFS) is silent.
    public static let silentPeak = 33
    /// Levels are whole dBFS, never below this.
    public static let floorDb = -90

    public let sampleRate: Int
    public private(set) var spotArms = 0
    public private(set) var audioChunks = 0
    public private(set) var silentChunks = 0
    public private(set) var spotterPartials = 0
    public private(set) var spotterFinals = 0
    public private(set) var lastSpotFeedAtMs: Int?
    public private(set) var lastAudioAtMs: Int?
    private var spotterFedSamples: Int64 = 0
    private var audioFedSamples: Int64 = 0
    private var firstAudioAtMs: Int?
    private var lastSpotRequestAtMs: Int?
    private var recent: [Timed] = []

    private struct Timed: Equatable {
        let atMs: Int
        let level: ChunkLevel
    }

    public init(sampleRate: Int = 16_000) {
        self.sampleRate = max(1, sampleRate)
    }

    /// Audio fed to the spotter, ms.
    public var spotterFedMs: Int { Int(spotterFedSamples * 1000 / Int64(sampleRate)) }

    /// All audio that reached the stages, ms.
    public var audioFedMs: Int { Int(audioFedSamples * 1000 / Int64(sampleRate)) }

    /// A chunk reached the stages (any mode); `level` is its measure (`ChunkLevel.measure`), when taken.
    public mutating func audio(samples: Int, atMs: Int, level: ChunkLevel? = nil) {
        guard samples > 0 else { return }
        audioFedSamples += Int64(samples)
        audioChunks += 1
        lastAudioAtMs = atMs
        if firstAudioAtMs == nil { firstAudioAtMs = atMs }
        guard let level else { return }
        if level.peak < Self.silentPeak { silentChunks += 1 }
        recent.append(Timed(atMs: atMs, level: level))
        let cutoff = atMs - Self.levelWindowMs
        var old = 0
        while old < recent.count, recent[old].atMs <= cutoff { old += 1 }
        if old > 0 { recent.removeFirst(old) }
    }

    /// The spotter produced a non-empty partial result.
    public mutating func spotterPartial() {
        spotterPartials += 1
    }

    /// The spotter produced a non-empty final result.
    public mutating func spotterFinal() {
        spotterFinals += 1
    }

    /// Peak and RMS in whole dBFS of the chunks of the last `levelWindowMs` before `nowMs`; nil when none arrived.
    public func inputLevel(nowMs: Int) -> InputLevel? {
        let cutoff = nowMs - Self.levelWindowMs
        var peak = 0
        var sumSquares: Int64 = 0
        var samples: Int64 = 0
        for item in recent where item.atMs > cutoff {
            peak = max(peak, item.level.peak)
            sumSquares += item.level.sumSquares
            samples += Int64(item.level.samples)
        }
        guard samples > 0 else { return nil }
        let rms = (Double(sumSquares) / Double(samples)).squareRoot()
        return InputLevel(peakDb: Self.db(Double(peak)), rmsDb: Self.db(rms))
    }

    /// Whole dBFS of a 16-bit amplitude, clamped to `floorDb`...0.
    public static func db(_ amplitude: Double) -> Int {
        guard amplitude > 0 else { return floorDb }
        let value = 20 * log10(amplitude / 32_768)
        return Int(max(Double(floorDb), min(0, value)).rounded())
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

/// `WakeStatus.diagnostic` (additive): the spotter's counters, the input level, the audio mode and the stall flag.
/// Numbers and codes only. `sessionMs` is the age of the session when it was read, so a shared snapshot shows how old
/// `lastSpotFeedAtMs` is.
public struct SpotterDiagnostic: Equatable {
    public let sessionMs: Int
    public let spotterFedMs: Int
    public let lastSpotFeedAtMs: Int?
    public let spotArms: Int
    public let audioFedMs: Int
    public let audioChunks: Int
    public let silentChunks: Int
    public let inputPeakDb: Int?
    public let inputRmsDb: Int?
    public let spotterPartials: Int
    public let spotterFinals: Int
    public let rejectedWakes: Int
    public let stalled: Bool
    public let audioMode: AudioModeOption

    public init(
        counter: SpotterCounter, nowMs: Int, listening: Bool, audioMode: AudioModeOption, rejectedWakes: Int = 0
    ) {
        let level = counter.inputLevel(nowMs: nowMs)
        sessionMs = nowMs
        spotterFedMs = counter.spotterFedMs
        lastSpotFeedAtMs = counter.lastSpotFeedAtMs
        spotArms = counter.spotArms
        audioFedMs = counter.audioFedMs
        audioChunks = counter.audioChunks
        silentChunks = counter.silentChunks
        inputPeakDb = level?.peakDb
        inputRmsDb = level?.rmsDb
        spotterPartials = counter.spotterPartials
        spotterFinals = counter.spotterFinals
        self.rejectedWakes = rejectedWakes
        stalled = counter.stalled(nowMs: nowMs, listening: listening)
        self.audioMode = audioMode
    }
}

/// What one chunk of 16-bit audio measures: its peak (largest |sample|), the sum of its squares and its length.
public struct ChunkLevel: Equatable {
    public let peak: Int
    public let sumSquares: Int64
    public let samples: Int

    public init(peak: Int, sumSquares: Int64, samples: Int) {
        self.peak = peak
        self.sumSquares = sumSquares
        self.samples = samples
    }

    /// One pass over the chunk, no allocation (the audio path calls it on the stages' queue).
    public static func measure(_ chunk: [Int16]) -> ChunkLevel {
        var peak = 0
        var sumSquares: Int64 = 0
        for sample in chunk {
            let value = Int(sample)
            let magnitude = value < 0 ? -value : value
            if magnitude > peak { peak = magnitude }
            sumSquares += Int64(value * value)
        }
        return ChunkLevel(peak: peak, sumSquares: sumSquares, samples: chunk.count)
    }
}

/// Peak and RMS of the input over a window, whole dBFS (0 is full scale, `SpotterCounter.floorDb` is silence).
public struct InputLevel: Equatable {
    public let peakDb: Int
    public let rmsDb: Int

    public init(peakDb: Int, rmsDb: Int) {
        self.peakDb = peakDb
        self.rmsDb = rmsDb
    }
}
