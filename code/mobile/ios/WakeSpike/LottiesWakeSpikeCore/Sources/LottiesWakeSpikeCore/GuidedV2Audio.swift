import Foundation

// The audio side of the guided test v2: the clip of one attempt (the samples the recognisers were fed: the person's
// voice, never the phone's own speech or beeps), its WAV file, and the names of the files an attempt leaves on the
// phone. Pure and Foundation only.

/// One attempt's audio in memory, 16 kHz mono 16-bit: the listening part (from the end of the beep's guard to the end
/// of stage 2, or to the end of the wait for the wake word), then, for a yes/no round, the answer window. Holds at most
/// `maxSamples`; anything beyond is counted, not kept.
public struct ClipBuffer: Equatable {
    public let maxSamples: Int
    public private(set) var samples: [Int16] = []
    public private(set) var droppedSamples = 0
    /// Where the listening part ended (samples), once the stage 2 after a wake ended; nil before.
    public private(set) var commandEnd: Int?

    public init(maxSamples: Int) {
        self.maxSamples = max(0, maxSamples)
    }

    public var isEmpty: Bool { samples.isEmpty }

    public mutating func append(_ chunk: [Int16]) {
        let room = maxSamples - samples.count
        guard room > 0 else {
            droppedSamples += chunk.count
            return
        }
        if chunk.count <= room {
            samples.append(contentsOf: chunk)
        } else {
            samples.append(contentsOf: chunk.prefix(room))
            droppedSamples += chunk.count - room
        }
    }

    /// The listening part ended here (the first call counts).
    public mutating func markCommandEnd() {
        if commandEnd == nil { commandEnd = samples.count }
    }

    public mutating func reset() {
        samples = []
        droppedSamples = 0
        commandEnd = nil
    }

    public static func ms(samples: Int, sampleRate: Int) -> Int {
        sampleRate > 0 ? Int((Int64(samples) * 1000) / Int64(sampleRate)) : 0
    }
}

/// A minimal WAV (RIFF) writer and reader for 16-bit PCM mono, little-endian: a 44-byte header, then the samples.
public enum WavFile {
    public static let headerBytes = 44

    public static func data(_ samples: [Int16], sampleRate: Int) -> Data {
        let dataBytes = samples.count * 2
        var bytes: [UInt8] = []
        bytes.reserveCapacity(headerBytes + dataBytes)
        bytes += Array("RIFF".utf8)
        bytes += le32(UInt32(truncatingIfNeeded: 36 + dataBytes))
        bytes += Array("WAVE".utf8)
        bytes += Array("fmt ".utf8)
        bytes += le32(16)
        bytes += le16(1) // PCM
        bytes += le16(1) // mono
        bytes += le32(UInt32(truncatingIfNeeded: sampleRate))
        bytes += le32(UInt32(truncatingIfNeeded: sampleRate * 2)) // byte rate
        bytes += le16(2) // block align
        bytes += le16(16) // bits per sample
        bytes += Array("data".utf8)
        bytes += le32(UInt32(truncatingIfNeeded: dataBytes))
        for sample in samples {
            let value = UInt16(bitPattern: sample)
            bytes.append(UInt8(value & 0xFF))
            bytes.append(UInt8(value >> 8))
        }
        return Data(bytes)
    }

    /// Reads a 16-bit PCM mono WAV (as `data` writes it; chunks before `data` are skipped): its rate and samples.
    public static func read(_ data: Data) -> (sampleRate: Int, samples: [Int16])? {
        let bytes = [UInt8](data)
        guard bytes.count >= headerBytes, Array(bytes[0..<4]) == Array("RIFF".utf8),
              Array(bytes[8..<12]) == Array("WAVE".utf8)
        else { return nil }
        var offset = 12
        var sampleRate: Int?
        var format: (pcm: Bool, channels: Int, bits: Int)?
        while offset + 8 <= bytes.count {
            let id = Array(bytes[offset..<(offset + 4)])
            let size = Int(u32(bytes, offset + 4))
            let body = offset + 8
            guard size >= 0, body + size <= bytes.count else { return nil }
            if id == Array("fmt ".utf8), size >= 16 {
                format = (
                    pcm: u16(bytes, body) == 1, channels: Int(u16(bytes, body + 2)), bits: Int(u16(bytes, body + 14)))
                sampleRate = Int(u32(bytes, body + 4))
            } else if id == Array("data".utf8) {
                guard let format, format.pcm, format.channels == 1, format.bits == 16, let sampleRate else { return nil }
                var samples: [Int16] = []
                samples.reserveCapacity(size / 2)
                var index = body
                while index + 1 < body + size {
                    samples.append(Int16(bitPattern: u16(bytes, index)))
                    index += 2
                }
                return (sampleRate: sampleRate, samples: samples)
            }
            offset = body + size + (size % 2)
        }
        return nil
    }

    private static func le16(_ value: UInt16) -> [UInt8] {
        [UInt8(value & 0xFF), UInt8(value >> 8)]
    }

    private static func le32(_ value: UInt32) -> [UInt8] {
        [UInt8(value & 0xFF), UInt8((value >> 8) & 0xFF), UInt8((value >> 16) & 0xFF), UInt8(value >> 24)]
    }

    private static func u16(_ bytes: [UInt8], _ at: Int) -> UInt16 {
        UInt16(bytes[at]) | (UInt16(bytes[at + 1]) << 8)
    }

    private static func u32(_ bytes: [UInt8], _ at: Int) -> UInt32 {
        UInt32(bytes[at]) | (UInt32(bytes[at + 1]) << 8) | (UInt32(bytes[at + 2]) << 16) | (UInt32(bytes[at + 3]) << 24)
    }
}

/// The names of the files of a guided test v2 (all in one folder of the app): `test.json`, and per attempt
/// `a<seq>-<block>-<prompt>-<attempt>.json` and `.wav` (for example `a007-B-b3-1.wav`). Only these names are read back
/// or shared.
public enum V2Files {
    public static let testFile = "test.json"

    public static func base(seq: Int, block: V2Block, promptId: String, attempt: Int) -> String {
        let number = String(max(0, seq))
        let padded = String(repeating: "0", count: max(0, 3 - number.count)) + number
        return "a\(padded)-\(block.rawValue)-\(safe(promptId))-\(max(0, attempt))"
    }

    public static func json(_ base: String) -> String { base + ".json" }
    public static func wav(_ base: String) -> String { base + ".wav" }

    /// Whether a name is an attempt file of this test (its JSON, or its clip with `wav: true`).
    public static func isAttempt(_ name: String, wav: Bool = false) -> Bool {
        let suffix = wav ? ".wav" : ".json"
        guard name.hasSuffix(suffix) else { return false }
        let stem = String(name.dropLast(suffix.count))
        let parts = stem.split(separator: "-", omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, parts[0].count >= 4, parts[0].hasPrefix("a"),
              parts[0].dropFirst().allSatisfy({ $0.isASCII && $0.isNumber }),
              V2Block(rawValue: parts[1]) != nil, !parts[2].isEmpty, safe(parts[2]) == parts[2],
              !parts[3].isEmpty, parts[3].allSatisfy({ $0.isASCII && $0.isNumber })
        else { return false }
        return true
    }

    /// A prompt id as a file name part: ASCII letters and digits only.
    static func safe(_ id: String) -> String {
        String(id.unicodeScalars.filter { $0.isASCII && CharacterSet.alphanumerics.contains($0) }.map(Character.init))
    }
}
