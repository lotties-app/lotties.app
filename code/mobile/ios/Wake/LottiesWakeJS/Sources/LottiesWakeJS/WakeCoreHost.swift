import Foundation
import JavaScriptCore

/// The host of the TypeScript wake core (docs/design/51-wake-word.md D3 and 17.3.3): the bundle
/// `lotties-wake-core.js` (built by `npm --prefix code/web run build:wake-core`) is evaluated once in a fresh
/// JSVirtualMachine and JSContext, on this host's own serial queue, and then called only through
/// `LottiesWakeCore.call(name, inputJson)`: strings in, a string out, no object bridging, no state kept here. The host
/// defines nothing in the context and deletes JavaScriptCore's own `console` before the bundle runs (D3). An exception
/// that escapes the core (its `call` never throws by contract), an answer that is not a string, or a call longer than
/// `callTimeout` makes the host broken: the session
/// stops with `core_problem` (public API cannot interrupt a running script, so a broken host is never used again).
/// Inputs, outputs and exception messages are never logged or kept.
public final class WakeCoreHost {
    public enum Failure: Error, Equatable {
        /// `load` did not run, or failed.
        case notLoaded
        /// The script did not define `LottiesWakeCore.call` or threw while loading.
        case noCore
        /// An exception escaped `call`.
        case threw
        /// `call` answered something that is not a string.
        case notAString
        /// The call took longer than `callTimeout`.
        case timedOut
        /// An earlier call failed or hung: this host is not used again.
        case broken
    }

    public static let callTimeout: TimeInterval = 2

    private let queue = DispatchQueue(label: "app.lotties.wake.core", qos: .userInitiated)
    // Touched only on `queue`.
    private var context: JSContext?
    private var core: JSValue?
    private var threw = false
    // Touched only on the main thread.
    private var brokenOnMain = false
    // Set on `queue`, read on `queue`.
    private var brokenOnQueue = false

    public init() {}

    // MARK: - Synchronous (on the caller's thread through the queue; tests and the async calls below)

    /// Evaluates the bundle and checks that it defined `LottiesWakeCore.call`.
    public func loadSync(script: String) -> Bool {
        queue.sync { load(script) }
    }

    /// One call, waiting for its answer (no time limit: the tests and `call` below).
    public func callSync(_ name: String, _ input: String) -> Result<String, Failure> {
        queue.sync { invoke(name, input) }
    }

    // MARK: - Asynchronous, with the time limit (the session)

    /// Loads on the host's queue; `done` runs on the main thread.
    public func load(script: String, done: @escaping (Bool) -> Void) {
        queue.async { [weak self] in
            let ok = self?.load(script) ?? false
            DispatchQueue.main.async { done(ok) }
        }
    }

    /// Calls the core on the host's queue; `done` runs once on the main thread, with the answer or a failure
    /// (`timedOut` after `callTimeout`, then the host is broken). Call from the main thread.
    public func call(_ name: String, _ input: String, done: @escaping (Result<String, Failure>) -> Void) {
        guard !brokenOnMain else {
            done(.failure(.broken))
            return
        }
        var finished = false
        let finish: (Result<String, Failure>) -> Void = { [weak self] result in
            guard !finished else { return }
            finished = true
            if case .failure = result { self?.brokenOnMain = true }
            done(result)
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.callTimeout) {
            finish(.failure(.timedOut))
        }
        queue.async { [weak self] in
            let result = self?.invoke(name, input) ?? .failure(.notLoaded)
            DispatchQueue.main.async { finish(result) }
        }
    }

    // MARK: - On the queue

    private func load(_ script: String) -> Bool {
        guard context == nil else { return false }
        // Typed optionals: the JavaScriptCore initialisers are imported without nullability.
        let createdMachine: JSVirtualMachine? = JSVirtualMachine()
        guard let machine = createdMachine else { return false }
        let created: JSContext? = JSContext(virtualMachine: machine)
        guard let fresh = created else { return false }
        threw = false
        // The exception's value is never read, kept or logged.
        fresh.exceptionHandler = { [weak self] _, _ in self?.threw = true }
        // D3: no `console` in the core's context. JavaScriptCore defines one on every global object; it is deleted
        // before the bundle runs, and when it cannot be deleted the core is not loaded (fail closed). The host removes
        // nothing else and defines nothing: what the core may not use is checked on the bundle in CI (the scan and the
        // node vm guard of wakeCore.bundle.test.ts), not here.
        guard Self.removeConsole(fresh), !threw else {
            brokenOnQueue = true
            return false
        }
        fresh.evaluateScript(script)
        guard !threw,
              let candidate = fresh.objectForKeyedSubscript("LottiesWakeCore"), candidate.isObject,
              let function = candidate.objectForKeyedSubscript("call"), function.isObject
        else {
            brokenOnQueue = true
            return false
        }
        context = fresh
        core = candidate
        return true
    }

    /// Deletes `console` from the global object; true only when it is gone afterwards.
    static let removeConsoleScript = "delete globalThis.console; typeof globalThis.console"

    private static func removeConsole(_ context: JSContext) -> Bool {
        let checked: JSValue? = context.evaluateScript(removeConsoleScript)
        guard let answer = checked, answer.isString, let text = answer.toString() else { return false }
        return text == "undefined"
    }

    private func invoke(_ name: String, _ input: String) -> Result<String, Failure> {
        guard !brokenOnQueue else { return .failure(.broken) }
        guard let core, context != nil else { return .failure(.notLoaded) }
        threw = false
        let returned: JSValue? = core.invokeMethod("call", withArguments: [name, input])
        if threw {
            brokenOnQueue = true
            return .failure(.threw)
        }
        guard let answer = returned, answer.isString, let text = answer.toString() else {
            brokenOnQueue = true
            return .failure(.notAString)
        }
        return .success(text)
    }
}
