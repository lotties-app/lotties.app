import AppIntents
import SwiftUI
import WidgetKit

/// The lock screen widget "Comandos" / "Commands" (docs/design/51-wake-word.md section 18.11, T13). Only in the wake
/// variant: `prepare_wake_variant.py` adds this file and LottiesWakeCore's LockScreenCommands.swift (the rules, tested
/// on Linux) to the widget extension and this widget to its bundle; the normal widget never has it.
///
/// Speak has no button: a tap outside the buttons follows the widget's link (`LockScreenCommands.speakLink`), iOS asks
/// to unlock, the app opens on the hands-free page and listens once. Diaper and Asleep / Woke up are buttons that run the
/// intents the home screen widgets run (LogActivityIntent with `.diaper`, BabyFellAsleepIntent, BabyWokeUpIntent): the
/// App Group outbox, drained by the app, with the snapshot and every widget refreshed. Nothing else: no name (of the baby
/// or anyone), no medicine, no free text, no setting. The extension's deployment target is iOS 17, so `Button(intent:)`
/// and `containerBackground` are always there. Unverified on a phone.
struct LottiesCommandsWidget: Widget {
    let kind = "LottiesCommandsWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: LottiesProvider()) { entry in
            CommandsView(entry: entry)
        }
        .configurationDisplayName(LottiesText.t(LockScreenCommands.title.pt, LockScreenCommands.title.en))
        .description(LottiesText.t(LockScreenCommands.description.pt, LockScreenCommands.description.en))
        .supportedFamilies([.accessoryRectangular, .accessoryCircular])
    }
}

/// The lock screen buttons run the same intents as the home screen widgets, but only after the phone is unlocked
/// (owner decision 2026-12-09): anyone holding a locked phone logs nothing. The home screen intents keep their policy.
struct LockedDiaperIntent: AppIntent {
    static var isDiscoverable: Bool { false }
    static var title: LocalizedStringResource = "Log a diaper"
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        var intent = LogActivityIntent()
        intent.activity = .diaper
        return try await intent.perform()
    }
}

struct LockedFellAsleepIntent: AppIntent {
    static var isDiscoverable: Bool { false }
    static var title: LocalizedStringResource = "Baby fell asleep"
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await BabyFellAsleepIntent().perform()
    }
}

struct LockedWokeUpIntent: AppIntent {
    static var isDiscoverable: Bool { false }
    static var title: LocalizedStringResource = "Baby woke up"
    static var authenticationPolicy: IntentAuthenticationPolicy { .requiresAuthentication }

    func perform() async throws -> some IntentResult & ProvidesDialog {
        try await BabyWokeUpIntent().perform()
    }
}

private func said(_ text: CommandText) -> String {
    LottiesText.t(text.pt, text.en)
}

/// The rules' layout for an entry (the snapshot the app keeps in the App Group container).
private func commandsLayout(_ entry: LottiesEntry) -> LockScreenCommands.Layout {
    let snapshot = entry.snapshot
    return LockScreenCommands.layout(
        signedIn: snapshot?.signedIn == true,
        hasBaby: snapshot?.selectedBaby != nil,
        sleepState: snapshot?.selectedBaby?.sleep?.state)
}

private struct CommandsView: View {
    @Environment(\.widgetFamily) private var family
    let entry: LottiesEntry

    var body: some View {
        let layout = commandsLayout(entry)
        content(layout)
            .widgetURL(LockScreenCommands.opensSpeak(layout) ? URL(string: LockScreenCommands.speakLink) : nil)
            .containerBackground(for: .widget) { Color.clear }
    }

    @ViewBuilder
    private func content(_ layout: LockScreenCommands.Layout) -> some View {
        switch layout {
        case .openApp:
            OpenAppHint(family: family)
        case .buttons(let commands):
            if family == .accessoryCircular {
                // Too small for three: Speak only (the whole circle is the link).
                ZStack {
                    AccessoryWidgetBackground()
                    CommandPicture(symbol: LockScreenCommands.symbol(.speak), size: 24)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(Text(said(LockScreenCommands.text(.speak))))
            } else {
                HStack(spacing: 4) {
                    ForEach(commands, id: \.rawValue) { command in
                        CommandButton(command: command)
                    }
                }
            }
        }
    }
}

/// One command of the rectangular widget: Speak is a plain cell (the widget's link), the others run their intent.
private struct CommandButton: View {
    let command: LockScreenCommands.Command

    var body: some View {
        switch command {
        case .speak:
            CommandCell(command: command)
        case .diaper:
            Button(intent: LockedDiaperIntent()) { CommandCell(command: command) }.buttonStyle(.plain)
        case .fellAsleep:
            Button(intent: LockedFellAsleepIntent()) { CommandCell(command: command) }.buttonStyle(.plain)
        case .wokeUp:
            Button(intent: LockedWokeUpIntent()) { CommandCell(command: command) }.buttonStyle(.plain)
        }
    }
}

private struct CommandCell: View {
    let command: LockScreenCommands.Command

    var body: some View {
        VStack(spacing: 2) {
            CommandPicture(symbol: LockScreenCommands.symbol(command), size: 18)
            Text(said(LockScreenCommands.text(command)))
                .font(.caption2)
                .bold()
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .contentShape(Rectangle())
    }
}

private struct CommandPicture: View {
    let symbol: CommandSymbol
    let size: CGFloat

    @ViewBuilder
    var body: some View {
        switch symbol {
        case .system(let systemName):
            Image(systemName: systemName)
                .font(.system(size: size * 0.9, weight: .semibold))
                .frame(width: size, height: size)
        case .tabler(let asset):
            Image("tabler-\(asset)")
                .renderingMode(.template)
                .resizable()
                .scaledToFit()
                .frame(width: size, height: size)
        }
    }
}

/// Signed out or no baby: the widget opens the app as it is (no link, no button).
private struct OpenAppHint: View {
    let family: WidgetFamily

    var body: some View {
        if family == .accessoryCircular {
            ZStack {
                AccessoryWidgetBackground()
                CommandPicture(symbol: LockScreenCommands.openAppSymbol, size: 22)
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(said(LockScreenCommands.openApp)))
        } else {
            VStack(spacing: 2) {
                CommandPicture(symbol: LockScreenCommands.openAppSymbol, size: 18)
                Text(said(LockScreenCommands.openApp)).font(.caption).bold()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
