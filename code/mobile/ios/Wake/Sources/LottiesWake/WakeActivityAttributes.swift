import ActivityKit
import Foundation

/// The Live Activity of a wake session (docs/design/51-wake-word.md T11). This one file is compiled twice: into the
/// LottiesWake package (the app starts, updates and ends the activity) and, in the wake variant only, into the widget
/// extension, which draws it (`prepare_wake_variant.py` adds it there, from this path). ActivityKit matches the two by
/// the type's name, so both copies are the same text; the normal app and its widget never contain it.
///
/// Everything shown is in `ContentState`, already in the session's language (the core's texts, LottiesWakeCore
/// `WakeActivity.view`): the widget holds no strings of its own and nothing about the baby or the family.
@available(iOS 16.1, *)
struct LottiesWakeActivityAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        /// An SF Symbol name: "mic", "waveform" or "mic.slash".
        var symbol: String
        /// The bold state line ("Ouvindo", "Pode falar", "Mamadeira 120 ml?", "Na fila", "Não anotei").
        var title: String
        /// The detail line (empty: none).
        var detail: String
        /// Shown instead when the activity went stale (the app stopped updating it while listening).
        var staleTitle: String
        var staleDetail: String
    }
}
