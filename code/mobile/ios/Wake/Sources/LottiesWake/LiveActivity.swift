import ActivityKit
import Foundation
import LottiesWakeCore
import UIKit

/// The session's Live Activity on the lock screen and in the Dynamic Island (docs/design/51-wake-word.md T11): one per
/// session, requested at the session's start (a tap, the app in front: iOS allows a request only then), updated while
/// listening (the app runs in the background with its audio), ended at the stop, and any left from an earlier run ended
/// when the bridge starts. iOS 16.2 and later; before that, with Live Activities turned off for Lotties or when the
/// request fails, there is none and the wake tone plays (`WakeTone`). No alert, sound or vibration is ever attached to
/// it, and it has no buttons. What it shows comes from LottiesWakeCore `WakeActivity.view` (the core's texts). Main
/// thread.
final class LiveActivity {
    /// The heartbeat that moves the stale date while listening.
    static let refreshMs: Int64 = 60_000

    private(set) var state: LiveActivityState = .unsupported
    private var startedAt: Int64?
    private var shown: ActivityView?
    private var lastRefresh: Int64 = 0
    private var staleTitle = ""
    private var staleDetail = ""
    /// The `Activity` (iOS 16.2): a stored property cannot carry an availability, so it is kept untyped.
    private var handle: Any?

    /// Whether an activity shows now (the wake tone rule): ended, dismissed or past Apple's 8 hours counts as none.
    func showing(now: Int64) -> Bool {
        refresh(now)
        return state == .showing
    }

    /// Starts the session's activity with `view`. Without the core's texts there is none (`failed`).
    func start(view: ActivityView?, texts: ActivityTexts?, now: Int64) {
        guard #available(iOS 16.2, *) else {
            state = .unsupported
            return
        }
        guard let view, let texts else {
            state = .failed
            return
        }
        guard ActivityAuthorizationInfo().areActivitiesEnabled else {
            state = .disabled
            return
        }
        staleTitle = texts.staleTitle
        staleDetail = texts.staleDetail
        let content = ActivityContent(state: contentState(view), staleDate: staleDate(view, now))
        do {
            let activity = try Activity<LottiesWakeActivityAttributes>.request(
                attributes: LottiesWakeActivityAttributes(), content: content, pushType: nil)
            handle = activity
            startedAt = now
            shown = view
            lastRefresh = now
            state = .showing
        } catch {
            state = .failed
        }
    }

    /// Shows `view` when it differs from what is shown; while listening, moves the stale date at every heartbeat.
    func update(view: ActivityView, now: Int64) {
        guard #available(iOS 16.2, *) else { return }
        guard state == .showing, let activity = handle as? Activity<LottiesWakeActivityAttributes> else { return }
        let refreshDue = view.running && now - lastRefresh >= Self.refreshMs
        guard view != shown || refreshDue else { return }
        shown = view
        lastRefresh = now
        let content = ActivityContent(state: contentState(view), staleDate: staleDate(view, now))
        Self.inBackground { await activity.update(content) }
    }

    /// Ends the activity: at once, or showing `view` ("listening stopped") until the system or the person removes it.
    func end(view: ActivityView?, atOnce: Bool) {
        guard #available(iOS 16.2, *) else { return }
        guard let activity = handle as? Activity<LottiesWakeActivityAttributes> else { return }
        handle = nil
        shown = nil
        if state == .showing { state = .ended }
        let content: ActivityContent<LottiesWakeActivityAttributes.ContentState>? =
            atOnce ? nil : view.map { ActivityContent(state: contentState($0), staleDate: nil) }
        let policy: ActivityUIDismissalPolicy = atOnce ? .immediate : .default
        Self.inBackground { await activity.end(content, dismissalPolicy: policy) }
    }

    /// Ends every wake activity this app has (one left by a run that was killed): called when the bridge starts, before
    /// any session can exist.
    static func endAll() {
        guard #available(iOS 16.2, *) else { return }
        for activity in Activity<LottiesWakeActivityAttributes>.activities {
            inBackground { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }

    // MARK: - Helpers

    private func refresh(_ now: Int64) {
        guard #available(iOS 16.2, *) else { return }
        guard state == .showing else { return }
        guard let activity = handle as? Activity<LottiesWakeActivityAttributes> else {
            state = .ended
            return
        }
        let text: String
        switch activity.activityState {
        case .active: text = "active"
        case .stale: text = "stale"
        case .ended: text = "ended"
        case .dismissed: text = "dismissed"
        @unknown default: text = "ended"
        }
        if !WakeActivity.showing(state: text, startedAt: startedAt, now: now) { state = .ended }
    }

    @available(iOS 16.1, *)
    private func contentState(_ view: ActivityView) -> LottiesWakeActivityAttributes.ContentState {
        LottiesWakeActivityAttributes.ContentState(
            symbol: view.symbol.rawValue, title: view.title, detail: view.detail, staleTitle: staleTitle,
            staleDetail: staleDetail)
    }

    /// While listening, a few minutes ahead (moved at every heartbeat): if the app is killed the activity turns stale
    /// and says it may not be listening. Paused or stopped: none (nothing to refresh, iOS suspends the app).
    private func staleDate(_ view: ActivityView, _ now: Int64) -> Date? {
        guard view.running else { return nil }
        return Date(timeIntervalSince1970: Double(now + WakeActivity.staleAfterMs) / 1000)
    }

    /// Runs `work` inside a background task, so an update or an end sent just before iOS suspends the app completes.
    private static func inBackground(_ work: @escaping () async -> Void) {
        let box = BackgroundTask()
        box.id = UIApplication.shared.beginBackgroundTask(withName: "app.lotties.wake.activity") { box.finish() }
        Task { @MainActor in
            await work()
            box.finish()
        }
    }

    private final class BackgroundTask {
        var id: UIBackgroundTaskIdentifier = .invalid

        func finish() {
            guard id != .invalid else { return }
            UIApplication.shared.endBackgroundTask(id)
            id = .invalid
        }
    }
}
