import Foundation
import XCTest
@testable import LottiesWakeSpikeCore

/// The guided test v2's clips: the buffer's limit and parts, the WAV bytes, and the file names.
final class GuidedV2AudioTests: XCTestCase {
    func testTheWavHeaderAndSamples() {
        let data = WavFile.data([1, -2], sampleRate: 16_000)
        XCTAssertEqual(data.count, WavFile.headerBytes + 4)
        var expected: [UInt8] = Array("RIFF".utf8)
        expected.append(contentsOf: [40, 0, 0, 0] as [UInt8])
        expected.append(contentsOf: Array("WAVE".utf8))
        expected.append(contentsOf: Array("fmt ".utf8))
        expected.append(contentsOf: [16, 0, 0, 0, 1, 0, 1, 0] as [UInt8])
        expected.append(contentsOf: [0x80, 0x3E, 0, 0] as [UInt8])
        expected.append(contentsOf: [0x00, 0x7D, 0, 0] as [UInt8])
        expected.append(contentsOf: [2, 0, 16, 0] as [UInt8])
        expected.append(contentsOf: Array("data".utf8))
        expected.append(contentsOf: [4, 0, 0, 0] as [UInt8])
        expected.append(contentsOf: [1, 0, 0xFE, 0xFF] as [UInt8])
        XCTAssertEqual([UInt8](data), expected)
        XCTAssertEqual(WavFile.data([], sampleRate: 16_000).count, WavFile.headerBytes)
    }

    func testAWavReadsBack() throws {
        let samples: [Int16] = [0, 1, -1, Int16.max, Int16.min, 1_234, -4_321]
        let read = try XCTUnwrap(WavFile.read(WavFile.data(samples, sampleRate: 16_000)))
        XCTAssertEqual(read.sampleRate, 16_000)
        XCTAssertEqual(read.samples, samples)
        XCTAssertNil(WavFile.read(Data("not a wav file at all, but long enough to have a header".utf8)))
        XCTAssertNil(WavFile.read(Data()))
        // Stereo or 8-bit is not what the clips are: refused.
        var stereo = [UInt8](WavFile.data([1, 2], sampleRate: 16_000))
        stereo[22] = 2
        XCTAssertNil(WavFile.read(Data(stereo)))
    }

    func testTheClipKeepsItsLimitAndItsParts() {
        var clip = ClipBuffer(maxSamples: 5)
        XCTAssertTrue(clip.isEmpty)
        clip.append([1, 2, 3])
        clip.markCommandEnd()
        clip.append([4, 5, 6, 7])
        clip.markCommandEnd()
        XCTAssertEqual(clip.samples, [1, 2, 3, 4, 5])
        XCTAssertEqual(clip.droppedSamples, 2)
        XCTAssertEqual(clip.commandEnd, 3, "the first mark counts")
        clip.append([8])
        XCTAssertEqual(clip.droppedSamples, 3)
        clip.reset()
        XCTAssertTrue(clip.isEmpty)
        XCTAssertEqual(clip.droppedSamples, 0)
        XCTAssertNil(clip.commandEnd)
        XCTAssertEqual(ClipBuffer(maxSamples: V2Timings.maxClipMs * 16).maxSamples, 320_000)
        XCTAssertEqual(ClipBuffer.ms(samples: 24_000, sampleRate: 16_000), 1_500)
        XCTAssertEqual(ClipBuffer.ms(samples: 10, sampleRate: 0), 0)
    }

    func testFileNames() {
        let base = V2Files.base(seq: 7, block: .b, promptId: "b3", attempt: 1)
        XCTAssertEqual(base, "a007-B-b3-1")
        XCTAssertEqual(V2Files.json(base), "a007-B-b3-1.json")
        XCTAssertEqual(V2Files.wav(base), "a007-B-b3-1.wav")
        XCTAssertEqual(V2Files.base(seq: 1234, block: .a, promptId: "a/../x", attempt: 2), "a1234-A-ax-2")
        XCTAssertTrue(V2Files.isAttempt("a007-B-b3-1.json"))
        XCTAssertTrue(V2Files.isAttempt("a007-B-b3-1.wav", wav: true))
        XCTAssertFalse(V2Files.isAttempt("a007-B-b3-1.wav"))
        XCTAssertFalse(V2Files.isAttempt(V2Files.testFile))
        XCTAssertFalse(V2Files.isAttempt("a7-B-b3-1.json"))
        XCTAssertFalse(V2Files.isAttempt("a007-D-b3-1.json"))
        XCTAssertFalse(V2Files.isAttempt("a007-B-b.3-1.json"))
        XCTAssertFalse(V2Files.isAttempt("../a007-B-b3-1.json"))
        XCTAssertFalse(V2Files.isAttempt("a007-B--1.json"))
    }
}
