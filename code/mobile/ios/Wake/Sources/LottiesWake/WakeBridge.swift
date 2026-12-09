import Foundation
import LottiesWakeCore
import UIKit
import WebKit

/// The page's way into the iOS wake service (docs/design/51-wake-word.md 17.3.2): the app's WebKit message handler
/// `lotties` (LottiesBridgeViewController) hands every `wake*` method here when the build has this package; a build
/// without it answers `unavailable: ...` itself. Replies are values or an error text that starts with a
/// `WakeErrorCode` and ": ". Events go to the page as `window` `CustomEvent('lotties:wake', {detail})`, sent with
/// `callAsyncJavaScript(_:arguments:in:in:)` (no string building): `{type: 'state', status}` and
/// `{type: 'queue', accountKey, count}`; the page drops other accounts' statuses itself. No reply or event holds
/// recognised text or a sentence, except `wakeCycles`: the wake test build's cycle log (design 51 17.11, owner decision
/// 2026-12-04), read only when the person opens the wake report, never in an event.
public final class LottiesWakeBridge {
    public static let shared = LottiesWakeBridge()

    private let service = WakeService.shared
    private weak var webView: WKWebView?

    private init() {
        // No session exists yet: a Live Activity left by a run that was killed is ended now (design 51 T11).
        LiveActivity.endAll()
        // Called on the main thread; the events go out from the main actor.
        service.onState = { status in
            let detail: [String: Any] = ["type": "state", "status": status]
            Task { @MainActor in LottiesWakeBridge.shared.send(detail) }
        }
        service.onQueue = { accountKey, count in
            let detail: [String: Any] = ["type": "queue", "accountKey": accountKey, "count": NSNumber(value: count)]
            Task { @MainActor in LottiesWakeBridge.shared.send(detail) }
        }
    }

    // MARK: - Calls

    /// One `wake*` call of the page. Main thread.
    @MainActor
    public func handle(_ method: String, _ body: [String: Any], webView: WKWebView?) async -> (Any?, String?) {
        if let webView { self.webView = webView }
        switch method {
        case "wakeStatus":
            return (service.status(), nil)
        case "wakePermissions":
            return (WakeWire.permissions(microphone: AudioPipeline.microphonePermission), nil)
        case "wakeRequestPermissions":
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                AudioPipeline.requestMicrophone { _ in continuation.resume() }
            }
            return (WakeWire.permissions(microphone: AudioPipeline.microphonePermission), nil)
        case "wakePrepareModel":
            guard let language = (body["language"] as? String).flatMap(WakeLanguageCode.init(rawValue:)) else {
                return Self.refuse("invalid", "language")
            }
            return (WakeWire.model(WakeBundle.status(language)), nil)
        case "wakeDeleteModel":
            var language: WakeLanguageCode?
            if let value = body["language"], !(value is NSNull) {
                guard let code = (value as? String).flatMap(WakeLanguageCode.init(rawValue:)) else {
                    return Self.refuse("invalid", "language")
                }
                language = code
            }
            service.deleteModel(language)
            return ("ok", nil)
        case "wakeStart":
            let result = await withCheckedContinuation {
                (continuation: CheckedContinuation<Result<[String: Any], WakeFailure>, Never>) in
                service.start(body) { continuation.resume(returning: $0) }
            }
            switch result {
            case .success(let status): return (status, nil)
            case .failure(let failure): return (nil, failure.text)
            }
        case "wakeStop":
            guard let reason = (body["reason"] as? String).flatMap(StopReason.init(rawValue:)),
                  StopReason.fromPage.contains(reason)
            else { return Self.refuse("invalid", "reason") }
            service.stop(reason)
            return (service.status(), nil)
        case "wakePause":
            service.pause()
            return (service.status(), nil)
        case "wakeResume":
            service.resume()
            return (service.status(), nil)
        case "wakeLastStop":
            let stop = await withCheckedContinuation { (continuation: CheckedContinuation<Any, Never>) in
                service.lastStop { continuation.resume(returning: $0) }
            }
            return (stop, nil)
        case "wakeClearLastStop":
            service.clearLastStop()
            return ("ok", nil)
        case "wakeClearCycles":
            let files = service.files
            await onFiles { files.deleteAllCycles() }
            return ("ok", nil)
        case "wakeWriteSnapshot", "wakeReadQueue", "wakeAckQueue", "wakeClearAccount", "wakeClearOthers", "wakeCycles":
            guard let accountKey = body["accountKey"] as? String, AccountKey.isValid(accountKey) else {
                return Self.refuse("invalid", "accountKey")
            }
            service.pageAccountKey = accountKey
            return await account(method, accountKey, body)
        default:
            return Self.refuse("invalid", "unknown method")
        }
    }

    /// The calls about one account's files.
    @MainActor
    private func account(_ method: String, _ accountKey: String, _ body: [String: Any]) async -> (Any?, String?) {
        let files = service.files
        let queue = service.queue
        switch method {
        case "wakeWriteSnapshot":
            if let running = service.runningAccountKey, running != accountKey {
                return Self.refuse("invalid", "another account is listening")
            }
            guard let text = body["json"] as? String, SnapshotText.isSnapshot(text, of: accountKey) else {
                return Self.refuse("invalid", "not a snapshot of this account")
            }
            let written = await onFiles { () -> Bool in
                (try? files.writeSnapshot(accountKey: accountKey, data: Data(text.utf8))) != nil
            }
            guard written else { return Self.refuse("error", "the snapshot could not be written") }
            return ("ok", nil)
        case "wakeReadQueue":
            let read = await onFiles { queue.readForPage(accountKey: accountKey) }
            guard let text = read else { return Self.refuse("error", "the queue could not be read") }
            return (text, nil)
        case "wakeAckQueue":
            let ids = (body["ids"] as? [Any] ?? []).compactMap { $0 as? String }
            // The ids the page wrote to the log (design 51 T11, optional): the Live Activity may then say "logged".
            let written = (body["written"] as? [Any] ?? []).compactMap { $0 as? String }.filter { ids.contains($0) }
            let acknowledged = await onFiles { queue.acknowledge(accountKey: accountKey, ids: ids) }
            guard let remaining = acknowledged else {
                return Self.refuse("error", "the queue could not be read or written")
            }
            service.entriesWritten(accountKey, ids: written)
            service.queueChanged(accountKey, count: remaining)
            return (NSNumber(value: remaining), nil)
        case "wakeClearAccount":
            service.stop(accountKey: accountKey, reason: .signedOut)
            await onFiles {
                files.deleteAccount(accountKey)
                queue.forget(accountKey: accountKey)
            }
            service.queueChanged(accountKey, count: 0)
            return ("ok", nil)
        case "wakeCycles":
            let text = await withCheckedContinuation { (continuation: CheckedContinuation<String, Never>) in
                service.cycles(accountKey: accountKey) { continuation.resume(returning: $0) }
            }
            return (text, nil)
        case "wakeClearOthers":
            service.stopOthers(than: accountKey)
            await onFiles {
                files.deleteOtherAccounts(than: accountKey)
                queue.forgetOthers(than: accountKey)
            }
            return ("ok", nil)
        default:
            return Self.refuse("invalid", "unknown method")
        }
    }

    /// File work on the service's file queue, in order with the queue's own changes.
    private func onFiles<T>(_ work: @escaping () -> T) async -> T {
        await withCheckedContinuation { (continuation: CheckedContinuation<T, Never>) in
            service.fileQueue.async { continuation.resume(returning: work()) }
        }
    }

    private static func refuse(_ code: String, _ reason: String) -> (Any?, String?) {
        (nil, WakeFailure(code: code, reason: reason).text)
    }

    // MARK: - Events

    @MainActor
    func send(_ detail: [String: Any]) {
        guard let webView else { return }
        webView.callAsyncJavaScript(
            "window.dispatchEvent(new CustomEvent('lotties:wake', { detail: detail }));",
            arguments: ["detail": detail], in: nil, in: .page, completionHandler: nil)
    }
}
