import Foundation

// The lock screen widget "Comandos" / "Commands" of the iPhone wake build (docs/design/51-wake-word.md section 18.11,
// T13): three buttons that work without the wake word. Speak opens the app (a widget cannot use the microphone; iOS asks
// to unlock first), which listens once through tap and speak; Diaper and Asleep / Woke up run the App Intents the home
// screen widgets already run (the App Group outbox the app drains: no new write path). Pure: what the widget shows and
// runs, as data, so the rules are tested on Linux; Wake/Widget/LottiesCommandsWidget.swift draws it, in the wake variant
// only (`prepare_wake_variant.py` compiles this file into the widget extension too). Never a baby's or a person's name,
// never a medicine, no free text: only the fixed words below.

/// One fixed text of the widget in the app's two languages (the widget picks one with `LottiesText.t`).
public struct CommandText: Equatable {
    public let pt: String
    public let en: String
}

/// What a command shows as its picture: an SF Symbol, or one of the widget's own Tabler icons ("tabler-<name>").
public enum CommandSymbol: Equatable {
    case system(String)
    case tabler(String)
}

public enum LockScreenCommands {
    /// The link Speak opens the app with: the hands-free page, listening once. The web follows exactly this text
    /// (code/web/src/platform/handsFreeSpeakLink.ts `HANDS_FREE_SPEAK_LINK`; a source guard test compares them).
    public static let speakLink = "app.lotties.app://handsfree/speak"

    public enum Command: String, Equatable, CaseIterable {
        /// Opens the app, which listens for one command (tap and speak); the wake session, if any, pauses meanwhile.
        case speak
        /// Logs a wet diaper now, as the home screen widget's Diaper button (LogActivityIntent, `.diaper`).
        case diaper
        /// Starts a sleep now (BabyFellAsleepIntent): the baby is awake, or the snapshot says nothing.
        case fellAsleep
        /// Ends the running sleep now (BabyWokeUpIntent).
        case wokeUp
    }

    public enum Layout: Equatable {
        /// Signed out, or no baby yet: the widget only opens the app (no link, no button).
        case openApp
        /// The buttons, left to right.
        case buttons([Command])
    }

    /// What the widget shows for the snapshot: `sleepState` is the selected baby's `sleep.state` ("asleep", "awake"
    /// or nil). The sleep button follows it, as the home screen widgets' does.
    public static func layout(signedIn: Bool, hasBaby: Bool, sleepState: String?) -> Layout {
        guard signedIn, hasBaby else { return .openApp }
        return .buttons([.speak, .diaper, sleepState == "asleep" ? .wokeUp : .fellAsleep])
    }

    /// Whether a tap anywhere outside a button opens the Speak link (only when Speak is shown).
    public static func opensSpeak(_ layout: Layout) -> Bool {
        if case .buttons(let commands) = layout { return commands.contains(.speak) }
        return false
    }

    public static func text(_ command: Command) -> CommandText {
        switch command {
        case .speak: return CommandText(pt: "Falar", en: "Speak")
        case .diaper: return CommandText(pt: "Fralda", en: "Diaper")
        case .fellAsleep: return CommandText(pt: "Dormiu", en: "Asleep")
        case .wokeUp: return CommandText(pt: "Acordou", en: "Woke up")
        }
    }

    /// The app's Tabler icons have no microphone: Speak uses the system's.
    public static func symbol(_ command: Command) -> CommandSymbol {
        switch command {
        case .speak: return .system("mic.fill")
        case .diaper: return .tabler("diaper")
        case .fellAsleep: return .tabler("moon-stars")
        case .wokeUp: return .tabler("sun")
        }
    }

    /// The widget's name and description in the widget gallery.
    public static let title = CommandText(pt: "Comandos", en: "Commands")
    public static let description = CommandText(
        pt: "Falar um comando, registrar fralda ou sono, sem a palavra de ativação. Falar abre o app.",
        en: "Speak a command, log a diaper or sleep, without the wake word. Speak opens the app.")
    /// Shown when the widget only opens the app.
    public static let openApp = CommandText(pt: "Abra o Lotties", en: "Open Lotties")
    public static let openAppSymbol = CommandSymbol.tabler("moon-stars")
}
