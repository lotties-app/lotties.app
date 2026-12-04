import Foundation

/// The short tones of the wake word mode (docs/design/51-wake-word.md sections 4.2 and D7): a soft one after the wake
/// word when the person pauses, one after a write, a different one with a refusal (the same notes as Android's
/// Tones.kt), and on iOS the "answer now" cue that opens the yes/no window (D7 as changed on 2026-12-01). Synthesised
/// here (no audio file in the app), mono Float samples at any rate. Pitches, lengths and levels are placeholders: the
/// sound design is the orchestrator's decision. Pure.
public enum Tone: String, CaseIterable, Equatable {
    case wake, success, refusal
    /// "Answer now": two quick blips at the same high pitch, unlike the wake tone (one lower note), success (rising)
    /// and refusal (falling). Never fed to a recogniser (ConfirmSequence).
    case answerCue = "answer_cue"
}

public enum Tones {
    public struct Note: Equatable {
        public let hz: Double
        public let ms: Int
    }

    static let gapMs = 30
    static let cueGapMs = 50

    public static func notes(_ tone: Tone) -> [Note] {
        switch tone {
        case .wake: return [Note(hz: 880, ms: 120)]
        case .success: return [Note(hz: 660, ms: 90), Note(hz: 990, ms: 120)]
        case .refusal: return [Note(hz: 440, ms: 110), Note(hz: 330, ms: 150)]
        case .answerCue: return [Note(hz: 1_320, ms: 60), Note(hz: 1_320, ms: 60)]
        }
    }

    static func level(_ tone: Tone) -> Double {
        switch tone {
        case .wake: return 0.12
        case .answerCue: return 0.16
        case .success, .refusal: return 0.2
        }
    }

    private static func gap(_ tone: Tone) -> Int {
        tone == .answerCue ? cueGapMs : gapMs
    }

    /// The tone's length in ms (notes and the gaps between them).
    public static func durationMs(_ tone: Tone) -> Int {
        let parts = notes(tone)
        return parts.reduce(0) { $0 + $1.ms } + gap(tone) * max(0, parts.count - 1)
    }

    /// The tone as mono samples in [-1, 1] at `sampleRate`, each note faded in and out (no click).
    public static func samples(_ tone: Tone, sampleRate: Double) -> [Float] {
        let rate = sampleRate > 0 ? sampleRate : 44_100
        let parts = notes(tone)
        let gapSamples = Int(rate * Double(gap(tone)) / 1000)
        var out: [Float] = []
        for (index, note) in parts.enumerated() {
            let length = Int(rate * Double(note.ms) / 1000)
            let fade = max(1, min(length / 4, Int(rate * 0.01)))
            for i in 0..<length {
                let envelope: Double
                if i < fade {
                    envelope = Double(i) / Double(fade)
                } else if i >= length - fade {
                    envelope = Double(length - 1 - i) / Double(fade)
                } else {
                    envelope = 1
                }
                out.append(Float(sin(2 * Double.pi * note.hz * Double(i) / rate) * envelope * level(tone)))
            }
            if index < parts.count - 1 { out.append(contentsOf: [Float](repeating: 0, count: gapSamples)) }
        }
        return out
    }
}
