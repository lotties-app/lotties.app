import Foundation
import XCTest
@testable import LottiesWakeCore

/// N1: the counters of the audio fed to the wake recogniser (docs/design/51-wake-word.md 17.10), the stall flag, the
/// audio mode option and the status JSON that carries them. The stage's own rules are mirrored here the way
/// VoskStages applies them: a chunk is counted as audio in every mode and as spotter audio only in spot mode.
final class SpotterCounterTests: XCTestCase {
    /// VoskStages' per-mode rules over the counter, so the tests state what the stage must do.
    private enum Mode {
        case held
        case spot
        case guardThenSpot(untilMs: Int)
        case command
    }

    private struct Stage {
        var counter = SpotterCounter(sampleRate: 16_000)
        var mode = Mode.held
        var audioMs = 0

        /// 1,000 samples = 62.5 ms at 16 kHz; tests use 1,600 samples = 100 ms chunks.
        mutating func feed(samples: Int = 1_600, nowMs: Int) {
            audioMs += samples * 1000 / 16_000
            counter.audio(samples: samples, atMs: nowMs)
            switch mode {
            case .held, .command:
                return
            case .spot:
                counter.spotFed(samples: samples, atMs: nowMs)
            case .guardThenSpot(let until):
                if audioMs >= until { arm() }
            }
        }

        mutating func arm() {
            counter.armed()
            mode = .spot
        }

        mutating func spot(echoGuardMs: Int, nowMs: Int) {
            counter.spotRequested(atMs: nowMs)
            if echoGuardMs > 0 {
                mode = .guardThenSpot(untilMs: audioMs + echoGuardMs)
            } else {
                arm()
            }
        }
    }

    func testANewCounterIsEmpty() {
        let counter = SpotterCounter()
        XCTAssertEqual(counter.spotterFedMs, 0)
        XCTAssertEqual(counter.audioFedMs, 0)
        XCTAssertEqual(counter.spotArms, 0)
        XCTAssertNil(counter.lastSpotFeedAtMs)
        XCTAssertNil(counter.lastAudioAtMs)
        XCTAssertFalse(counter.stalled(nowMs: 60_000, listening: true))
    }

    func testSpotModeCountsTheAudioFedAndWhenTheLastChunkWent() {
        var stage = Stage()
        stage.spot(echoGuardMs: 0, nowMs: 0)
        for index in 1...10 { stage.feed(nowMs: index * 100) }
        XCTAssertEqual(stage.counter.spotterFedMs, 1_000)
        XCTAssertEqual(stage.counter.audioFedMs, 1_000)
        XCTAssertEqual(stage.counter.lastSpotFeedAtMs, 1_000)
        XCTAssertEqual(stage.counter.spotArms, 1)
    }

    func testHeldModeFeedsTheSpotterNothing() {
        var stage = Stage()
        for index in 1...20 { stage.feed(nowMs: index * 100) }
        XCTAssertEqual(stage.counter.audioFedMs, 2_000)
        XCTAssertEqual(stage.counter.spotterFedMs, 0)
        XCTAssertNil(stage.counter.lastSpotFeedAtMs)
        XCTAssertEqual(stage.counter.spotArms, 0)
    }

    func testStageTwoAudioIsNotSpotterAudio() {
        var stage = Stage()
        stage.mode = .command
        for index in 1...5 { stage.feed(nowMs: index * 100) }
        XCTAssertEqual(stage.counter.spotterFedMs, 0)
        XCTAssertEqual(stage.counter.audioFedMs, 500)
    }

    func testTheGuardIsCountedAfterItsEndAndNotBefore() {
        var stage = Stage()
        stage.spot(echoGuardMs: 400, nowMs: 0)
        XCTAssertEqual(stage.counter.spotArms, 0, "not armed while the guard runs")
        for index in 1...3 { stage.feed(nowMs: index * 100) }
        XCTAssertEqual(stage.counter.spotterFedMs, 0)
        XCTAssertEqual(stage.counter.spotArms, 0)
        // The chunk that reaches 400 ms arms the stage; its own audio is not fed (as VoskStages: the guard's last chunk).
        stage.feed(nowMs: 400)
        XCTAssertEqual(stage.counter.spotArms, 1)
        XCTAssertEqual(stage.counter.spotterFedMs, 0)
        stage.feed(nowMs: 500)
        XCTAssertEqual(stage.counter.spotterFedMs, 100)
        XCTAssertEqual(stage.counter.lastSpotFeedAtMs, 500)
    }

    func testEveryArmingIsCounted() {
        var stage = Stage()
        stage.spot(echoGuardMs: 0, nowMs: 0)
        stage.mode = .held
        stage.spot(echoGuardMs: 0, nowMs: 100)
        stage.mode = .held
        stage.spot(echoGuardMs: 400, nowMs: 200)
        for index in 1...5 { stage.feed(nowMs: 200 + index * 100) }
        XCTAssertEqual(stage.counter.spotArms, 3)
    }

    func testAnEmptyChunkCountsNothing() {
        var counter = SpotterCounter()
        counter.audio(samples: 0, atMs: 10)
        counter.spotFed(samples: 0, atMs: 10)
        XCTAssertEqual(counter.audioFedMs, 0)
        XCTAssertNil(counter.lastAudioAtMs)
        XCTAssertNil(counter.lastSpotFeedAtMs)
    }

    func testFractionsOfAMillisecondAddUp() {
        var counter = SpotterCounter(sampleRate: 16_000)
        // 1,000 samples = 62.5 ms: sixteen of them are exactly one second, not 16 x 62.
        for index in 1...16 { counter.spotFed(samples: 1_000, atMs: index * 62) }
        XCTAssertEqual(counter.spotterFedMs, 1_000)
    }

    // MARK: - Stalled

    func testSpottingWithFeedsIsNotStalled() {
        var stage = Stage()
        stage.spot(echoGuardMs: 0, nowMs: 0)
        for index in 1...100 { stage.feed(nowMs: index * 100) }
        XCTAssertFalse(stage.counter.stalled(nowMs: 10_000, listening: true))
    }

    func testAHeldStageWithAudioArrivingStallsAfterFiveSeconds() {
        var stage = Stage()
        // Listening was entered at once, but nothing set the stage to spot (the 63.4 suspicion).
        for index in 1...49 { stage.feed(nowMs: index * 100) }
        XCTAssertFalse(stage.counter.stalled(nowMs: 4_900, listening: true), "4.8 s since the first audio at 100 ms")
        stage.feed(nowMs: 5_100)
        XCTAssertTrue(stage.counter.stalled(nowMs: 5_100, listening: true))
        // Only the session's listening phase counts.
        XCTAssertFalse(stage.counter.stalled(nowMs: 5_100, listening: false))
    }

    func testNoAudioIsNotAStallOfTheSpotter() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100)
        // The last chunk is older than `audioFreshMs`: another problem (the engine), not this one.
        XCTAssertFalse(counter.stalled(nowMs: 6_000, listening: true))
        XCTAssertFalse(counter.stalled(nowMs: 100 + SpotterCounter.stallMs, listening: true))
    }

    func testAFreshRequestForStageOneRestartsTheWait() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100)
        counter.audio(samples: 1_600, atMs: 20_000)
        XCTAssertTrue(counter.stalled(nowMs: 20_000, listening: true))
        // Stage 1 asked for again (with a guard, say): the wait starts there, so a guard is never a stall.
        counter.spotRequested(atMs: 20_000)
        XCTAssertFalse(counter.stalled(nowMs: 20_000, listening: true))
        counter.audio(samples: 1_600, atMs: 24_900)
        XCTAssertFalse(counter.stalled(nowMs: 24_900, listening: true))
        counter.audio(samples: 1_600, atMs: 25_000)
        XCTAssertTrue(counter.stalled(nowMs: 25_000, listening: true))
    }

    func testTheFirstAudioStartsTheWaitWhenNothingWasEverFed() {
        var counter = SpotterCounter()
        // Model loading took 30 s before the engine opened: not a stall at the first chunk.
        counter.audio(samples: 1_600, atMs: 30_000)
        XCTAssertFalse(counter.stalled(nowMs: 30_000, listening: true))
        counter.audio(samples: 1_600, atMs: 34_900)
        XCTAssertFalse(counter.stalled(nowMs: 34_900, listening: true))
        counter.audio(samples: 1_600, atMs: 35_000)
        XCTAssertTrue(counter.stalled(nowMs: 35_000, listening: true))
    }

    // MARK: - The audio mode option

    func testOnlyTheWordMeasurementSelectsTheMeasurementMode() {
        XCTAssertEqual(AudioModeOption.read("measurement"), .measurement)
        XCTAssertEqual(AudioModeOption.read("default"), .standard)
        XCTAssertEqual(AudioModeOption.read(nil), .standard)
        XCTAssertEqual(AudioModeOption.read(""), .standard)
        XCTAssertEqual(AudioModeOption.read("Measurement"), .standard)
        XCTAssertEqual(AudioModeOption.read(3), .standard)
        XCTAssertEqual(AudioModeOption.standard.rawValue, "default")
        XCTAssertEqual(AudioModeOption.infoKey, "LottiesWakeAudioMode")
    }

    // MARK: - The status

    func testTheStatusCarriesTheDiagnosticAsNumbersAndCodes() {
        var stage = Stage()
        stage.spot(echoGuardMs: 0, nowMs: 0)
        for index in 1...10 { stage.feed(nowMs: index * 100) }
        var facts = StatusFacts()
        facts.phase = .listening
        XCTAssertTrue(WakeWire.status(facts)["diagnostic"] is NSNull, "none without a session")
        facts.diagnostic = SpotterDiagnostic(counter: stage.counter, nowMs: 1_100, listening: true, audioMode: .measurement)
        let diagnostic = WakeWire.status(facts)["diagnostic"] as? [String: Any]
        XCTAssertEqual((diagnostic?["spotterFedMs"] as? NSNumber)?.intValue, 1_000)
        XCTAssertEqual((diagnostic?["lastSpotFeedAtMs"] as? NSNumber)?.intValue, 1_000)
        XCTAssertEqual((diagnostic?["spotArms"] as? NSNumber)?.intValue, 1)
        XCTAssertEqual((diagnostic?["audioFedMs"] as? NSNumber)?.intValue, 1_000)
        XCTAssertEqual(diagnostic?["stalled"] as? Bool, false)
        XCTAssertEqual(diagnostic?["audioMode"] as? String, "measurement")
        let keys = Set((diagnostic ?? [:]).keys)
        let expected: Set<String> = [
            "sessionMs", "spotterFedMs", "lastSpotFeedAtMs", "spotArms", "audioFedMs", "audioChunks", "silentChunks",
            "inputPeakDb", "inputRmsDb", "spotterPartials", "spotterFinals", "rejectedWakes", "stalled", "audioMode",
        ]
        XCTAssertEqual(keys, expected)
        XCTAssertEqual((diagnostic?["sessionMs"] as? NSNumber)?.intValue, 1_100)
        XCTAssertTrue(diagnostic?["inputPeakDb"] is NSNull, "no level was measured in this test")
        XCTAssertEqual((diagnostic?["rejectedWakes"] as? NSNumber)?.intValue, 0)
    }

    func testTheLastFeedIsNullBeforeTheFirstOne() {
        var facts = StatusFacts()
        facts.phase = .listening
        facts.diagnostic = SpotterDiagnostic(counter: SpotterCounter(), nowMs: 0, listening: true, audioMode: .standard)
        let diagnostic = WakeWire.status(facts)["diagnostic"] as? [String: Any]
        XCTAssertTrue(diagnostic?["lastSpotFeedAtMs"] is NSNull)
        XCTAssertEqual(diagnostic?["audioMode"] as? String, "default")
    }

    // MARK: - The input level and the spotter's results

    private func chunk(_ value: Int16, count: Int = 1_600) -> [Int16] {
        [Int16](repeating: value, count: count)
    }

    func testSilenceMeasuresAtTheFloor() {
        let level = ChunkLevel.measure(chunk(0))
        XCTAssertEqual(level, ChunkLevel(peak: 0, sumSquares: 0, samples: 1_600))
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: level)
        XCTAssertEqual(counter.inputLevel(nowMs: 100), InputLevel(peakDb: -90, rmsDb: -90))
        XCTAssertEqual(counter.silentChunks, 1)
        XCTAssertEqual(counter.audioChunks, 1)
    }

    func testAFullScaleSquareWaveIsZeroDb() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: ChunkLevel.measure(chunk(Int16.max)))
        let level = counter.inputLevel(nowMs: 100)
        XCTAssertEqual(level?.peakDb, 0)
        XCTAssertEqual(level?.rmsDb, 0)
        XCTAssertEqual(counter.silentChunks, 0)
        let negative = ChunkLevel.measure([Int16.min, 0])
        XCTAssertEqual(negative.peak, 32_768, "the most negative sample does not overflow")
        XCTAssertEqual(SpotterCounter.db(32_768), 0)
    }

    func testAHalfScaleChunkIsAboutMinusSixDbAndALoudPeakWithQuietRmsDiffer() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: ChunkLevel.measure(chunk(16_384)))
        XCTAssertEqual(counter.inputLevel(nowMs: 100), InputLevel(peakDb: -6, rmsDb: -6))
        // One loud sample in a quiet chunk: the peak is loud, the RMS is far below it.
        var quiet = chunk(100)
        quiet[0] = 20_000
        var other = SpotterCounter()
        other.audio(samples: quiet.count, atMs: 100, level: ChunkLevel.measure(quiet))
        let level = other.inputLevel(nowMs: 100)
        XCTAssertEqual(level?.peakDb, -4)
        XCTAssertEqual(level?.rmsDb, -36)
    }

    func testTheSilentThresholdIsAboutMinusSixtyDb() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: ChunkLevel.measure(chunk(32)))
        counter.audio(samples: 1_600, atMs: 200, level: ChunkLevel.measure(chunk(33)))
        counter.audio(samples: 1_600, atMs: 300, level: ChunkLevel.measure(chunk(-32)))
        XCTAssertEqual(counter.silentChunks, 2)
        XCTAssertEqual(counter.audioChunks, 3)
    }

    func testTheLevelCoversTheLastFiveSecondsOnly() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: ChunkLevel.measure(chunk(Int16.max)))
        counter.audio(samples: 1_600, atMs: 5_000, level: ChunkLevel.measure(chunk(100)))
        // Still inside the window of 5,100 (100 is exactly 5,000 old: out), only the quiet chunk counts.
        XCTAssertEqual(counter.inputLevel(nowMs: 5_100), InputLevel(peakDb: -50, rmsDb: -50))
        // Both inside.
        XCTAssertEqual(counter.inputLevel(nowMs: 4_999)?.peakDb, 0)
        // All older than the window: no audio.
        XCTAssertNil(counter.inputLevel(nowMs: 10_001))
        // Appending prunes what rolled off, and the silent count is since the session start.
        counter.audio(samples: 1_600, atMs: 12_000, level: ChunkLevel.measure(chunk(0)))
        XCTAssertEqual(counter.inputLevel(nowMs: 12_000), InputLevel(peakDb: -90, rmsDb: -90))
        XCTAssertEqual(counter.silentChunks, 1)
        XCTAssertEqual(counter.audioChunks, 3)
    }

    func testAChunkWithoutAMeasureStillCountsAsAudio() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100)
        XCTAssertEqual(counter.audioChunks, 1)
        XCTAssertEqual(counter.silentChunks, 0)
        XCTAssertNil(counter.inputLevel(nowMs: 100))
    }

    func testTheSpottersResultsAreCountedWithoutTheirWords() {
        var counter = SpotterCounter()
        counter.spotterPartial()
        counter.spotterPartial()
        counter.spotterFinal()
        XCTAssertEqual(counter.spotterPartials, 2)
        XCTAssertEqual(counter.spotterFinals, 1)
    }

    func testTheDiagnosticCarriesTheLevelTheResultsTheRejectedWakesAndTheSessionAge() {
        var counter = SpotterCounter()
        counter.audio(samples: 1_600, atMs: 100, level: ChunkLevel.measure(chunk(16_384)))
        counter.spotterPartial()
        counter.spotterFinal()
        let diagnostic = SpotterDiagnostic(
            counter: counter, nowMs: 2_000, listening: true, audioMode: .standard, rejectedWakes: 4)
        XCTAssertEqual(diagnostic.sessionMs, 2_000)
        XCTAssertEqual(diagnostic.inputPeakDb, -6)
        XCTAssertEqual(diagnostic.inputRmsDb, -6)
        XCTAssertEqual(diagnostic.spotterPartials, 1)
        XCTAssertEqual(diagnostic.spotterFinals, 1)
        XCTAssertEqual(diagnostic.rejectedWakes, 4)
        var facts = StatusFacts()
        facts.phase = .listening
        facts.diagnostic = diagnostic
        let wire = WakeWire.status(facts)["diagnostic"] as? [String: Any]
        XCTAssertEqual((wire?["inputPeakDb"] as? NSNumber)?.intValue, -6)
        XCTAssertEqual((wire?["silentChunks"] as? NSNumber)?.intValue, 0)
        XCTAssertEqual((wire?["audioChunks"] as? NSNumber)?.intValue, 1)
        XCTAssertEqual((wire?["rejectedWakes"] as? NSNumber)?.intValue, 4)
    }
}
