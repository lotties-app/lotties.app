import SwiftUI
import UIKit

/// How the prototype build opens its screen: a Home Screen quick action (touch and hold the app icon, "Wake word
/// test"), which only the prototype build's Info.plist declares (scripts/prepare_variant.py). Called by SceneDelegate
/// inside `#if canImport(LottiesWakeSpike)`, so a default build has no trace of it.
public enum WakeSpikeEntry {
    public static let shortcutType = "app.lotties.app.wake-spike"

    private static weak var presented: UIViewController?

    /// The scene connected: log the launch (and an earlier session that ended without Stop); open the screen when the
    /// app was launched from the quick action.
    public static func sceneConnected(window: UIWindow?, shortcut: UIApplicationShortcutItem?) {
        WakeSpikeController.shared.appLaunched()
        guard shortcut?.type == shortcutType else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { present(on: window) }
    }

    /// The quick action while the app was running.
    public static func handle(_ shortcut: UIApplicationShortcutItem, window: UIWindow?) -> Bool {
        guard shortcut.type == shortcutType else { return false }
        present(on: window)
        return true
    }

    static func present(on window: UIWindow?) {
        guard presented == nil, let root = window?.rootViewController else { return }
        // The saved guided test v2 (its files may have been unreadable at launch, before the first unlock).
        WakeSpikeController.shared.guidedV2.reload()
        var top = root
        while let next = top.presentedViewController { top = next }
        let host = UIHostingController(rootView: AnyView(EmptyView()))
        host.rootView = AnyView(WakeSpikeScreen(controller: WakeSpikeController.shared) { [weak host] in
            WakeSpikeController.shared.stop()
            // What was heard (lists, guided tests, their text) is forgotten when the screen closes, as it promises.
            WakeSpikeController.shared.forgetScreen()
            host?.dismiss(animated: true)
        })
        host.modalPresentationStyle = .fullScreen
        host.isModalInPresentation = true
        presented = host
        top.present(host, animated: true)
    }
}
