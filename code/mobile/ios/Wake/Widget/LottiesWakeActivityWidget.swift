import ActivityKit
import SwiftUI
import WidgetKit

/// The wake session's Live Activity as drawn on the lock screen and in the Dynamic Island (docs/design/51-wake-word.md
/// T11). Only in the wake variant: `prepare_wake_variant.py` adds this file and WakeActivityAttributes.swift to
/// the widget extension and this widget to its bundle; the normal widget never has it. A symbol, the bold state line
/// and one detail line, all from the app (`ContentState`, in the session's language); the same in the compact,
/// minimal and expanded Dynamic Island. No button, no link, no sound.
struct LottiesWakeActivityWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: LottiesWakeActivityAttributes.self) { context in
            WakeActivityLockScreen(shown: WakeActivityShown(context))
        } dynamicIsland: { context in
            let shown = WakeActivityShown(context)
            return DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    WakeActivitySymbol(name: shown.symbol)
                        .font(.title2)
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(shown.title)
                        .font(.headline)
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if !shown.detail.isEmpty {
                        Text(shown.detail)
                            .font(.subheadline)
                            .lineLimit(2)
                    }
                }
            } compactLeading: {
                WakeActivitySymbol(name: shown.symbol)
            } compactTrailing: {
                Text(shown.title)
                    .font(.caption)
                    .bold()
                    .lineLimit(1)
                    .frame(maxWidth: 80)
            } minimal: {
                WakeActivitySymbol(name: shown.symbol)
            }
        }
    }
}

/// What a context shows: its state, or the stale texts once the app stopped updating it while listening.
struct WakeActivityShown {
    let symbol: String
    let title: String
    let detail: String

    init(_ context: ActivityViewContext<LottiesWakeActivityAttributes>) {
        let state = context.state
        if context.isStale {
            symbol = "mic.slash"
            title = state.staleTitle
            detail = state.staleDetail
        } else {
            symbol = state.symbol
            title = state.title
            detail = state.detail
        }
    }
}

struct WakeActivitySymbol: View {
    let name: String

    var body: some View {
        Image(systemName: name)
            .accessibilityHidden(true)
    }
}

struct WakeActivityLockScreen: View {
    let shown: WakeActivityShown

    var body: some View {
        HStack(spacing: 12) {
            WakeActivitySymbol(name: shown.symbol)
                .font(.title2)
            VStack(alignment: .leading, spacing: 2) {
                Text(shown.title)
                    .font(.headline)
                    .lineLimit(1)
                if !shown.detail.isEmpty {
                    Text(shown.detail)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .combine)
        .padding()
    }
}
