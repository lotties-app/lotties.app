import UIKit
import Capacitor
// The iPhone wake word prototype exists only in the prototype build, which adds the LottiesWakeSpike package
// (code/mobile/ios/WakeSpike, docs/design/51-wake-word.md section 15); a normal build compiles none of it.
#if canImport(LottiesWakeSpike)
import LottiesWakeSpike
// The prototype workflow checks the build log for this line (proof that the entry below is compiled in).
#warning("Wake word prototype build: SceneDelegate opens the wake word test")
#endif

class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options connectionOptions: UIScene.ConnectionOptions) {
        guard let windowScene = scene as? UIWindowScene else { return }

        window = UIWindow(windowScene: windowScene)
        window?.rootViewController = LottiesBridgeViewController()
        window?.makeKeyAndVisible()

        #if canImport(LottiesWakeSpike)
        WakeSpikeEntry.sceneConnected(window: window, shortcut: connectionOptions.shortcutItem)
        #endif

        SceneDelegateProxy.shared.scene(scene, willConnectTo: session, options: connectionOptions)
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        SceneDelegateProxy.shared.scene(scene, openURLContexts: URLContexts)
    }

    func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
        SceneDelegateProxy.shared.scene(scene, continue: userActivity)
    }

    #if canImport(LottiesWakeSpike)
    func windowScene(_ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
                     completionHandler: @escaping (Bool) -> Void) {
        completionHandler(WakeSpikeEntry.handle(shortcutItem, window: window))
    }
    #endif
}
