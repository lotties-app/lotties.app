import Foundation
import JavaScriptCore
import LottiesWakeSpikeCore

/// The T10 probe's JavaScriptCore check (docs/design/51-wake-word.md section 17.4, P0 item c): at every heartbeat a
/// fresh JSContext, on its own serial queue, runs a fixed script (a loop and a JSON round trip, `JSProbe.script`); the
/// result is its time and whether the answer is exactly the one Swift computes. Nothing goes in or out but that fixed
/// script; no console, no exception text is kept. A script that does not answer within `ProbeTimings.jsTimeoutMs` is
/// reported as a timeout, and no new one starts while it still runs (public API cannot stop a running script).
/// `run` and its answer: main thread.
final class JSProbeRunner {
    private let queue = DispatchQueue(label: "app.lotties.wake-spike.js", qos: .utility)
    private var running = false
    private var token = UUID()

    func run(_ done: @escaping (_ ms: Int, _ ok: Bool, _ reason: String) -> Void) {
        guard !running else {
            done(0, false, "busy")
            return
        }
        running = true
        let id = UUID()
        token = id
        let started = Date()
        DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(ProbeTimings.jsTimeoutMs)) { [weak self] in
            guard let self, self.token == id else { return }
            // The late answer, if it ever comes, is dropped; `running` stays true until the script returns.
            self.token = UUID()
            done(Int(Date().timeIntervalSince(started) * 1000), false, "timeout")
        }
        queue.async { [weak self] in
            let (ok, reason) = JSProbeRunner.evaluate()
            let ms = Int(Date().timeIntervalSince(started) * 1000)
            DispatchQueue.main.async {
                guard let self else { return }
                self.running = false
                guard self.token == id else { return }
                self.token = UUID()
                done(ms, ok, reason)
            }
        }
    }

    private static func evaluate() -> (Bool, String) {
        guard let context = JSContext() else { return (false, "no_context") }
        var threw = false
        context.exceptionHandler = { _, _ in threw = true }
        let value = context.evaluateScript(JSProbe.script)
        if threw { return (false, "exception") }
        guard let value, value.isString, let text = value.toString() else { return (false, "not_a_string") }
        return JSProbe.check(text) ? (true, "ok") : (false, "wrong_answer")
    }
}
