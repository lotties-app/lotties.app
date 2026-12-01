import CryptoKit
import Foundation
import XCTest
@testable import LottiesWakeJS

/// The wake core through the real JavaScriptCore (docs/design/51-wake-word.md D3, 17.3.5): the vector file the
/// TypeScript bundle test writes in CI (`WRITE_WAKE_CORE_VECTORS=<path> npx vitest run
/// src/wakeWord/core/wakeCore.bundle.test.ts`) is run case by case through this host on macOS (`swift test`) and on an
/// iOS simulator (`xcodebuild test`), in UTC and in America/Sao_Paulo; every answer must be byte-equal to node's. The
/// files come from the environment: LOTTIES_WAKE_CORE_BUNDLE (lotties-wake-core.js), LOTTIES_WAKE_CORE_VECTORS (the
/// vector file); with LOTTIES_WAKE_CORE_REQUIRED=1 (CI) their absence fails instead of skipping. Under xcodebuild they are
/// passed with the TEST_RUNNER_ prefix.
final class WakeCoreHostTests: XCTestCase {
    private struct Files {
        let script: String
        let sha256: String
        let vectors: URL
    }

    private func loadFiles() throws -> Files {
        let env = ProcessInfo.processInfo.environment
        guard let bundle = env["LOTTIES_WAKE_CORE_BUNDLE"], let vectors = env["LOTTIES_WAKE_CORE_VECTORS"] else {
            if env["LOTTIES_WAKE_CORE_REQUIRED"] == "1" {
                XCTFail("LOTTIES_WAKE_CORE_BUNDLE and LOTTIES_WAKE_CORE_VECTORS are required")
            }
            throw XCTSkip("no wake core bundle or vector file in the environment")
        }
        let data = try Data(contentsOf: URL(fileURLWithPath: bundle))
        let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        return Files(script: String(decoding: data, as: UTF8.self), sha256: sha, vectors: URL(fileURLWithPath: vectors))
    }

    func testEveryVectorGivesTheSameAnswerAsNode() throws {
        let files = try loadFiles()
        let data = try Data(contentsOf: files.vectors)
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(root["format"] as? String, "lotties-wake-core-vectors")
        XCTAssertEqual((root["version"] as? NSNumber)?.intValue, 1)
        // The vectors belong to the bundle this test loads, else nothing they say holds.
        XCTAssertEqual(root["bundleSha256"] as? String, files.sha256, "the vector file is of another bundle")
        let cases = try XCTUnwrap(root["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 5_000)

        let host = WakeCoreHost()
        XCTAssertTrue(host.loadSync(script: files.script))
        var mismatches = 0
        var shown: [String] = []
        for (index, item) in cases.enumerated() {
            let name = try XCTUnwrap(item["name"] as? String)
            let input = try XCTUnwrap(item["input"] as? String)
            let expected = try XCTUnwrap(item["output"] as? String)
            let answer = host.callSync(name, input)
            guard case .success(let output) = answer, output == expected else {
                mismatches += 1
                if shown.count < 3 {
                    shown.append("#\(index) \(name): \(String(describing: answer).prefix(300)) expected \(expected.prefix(300))")
                }
                continue
            }
        }
        XCTAssertEqual(mismatches, 0, shown.joined(separator: "\n"))
    }

    func testTheBundlePassesItsSelfCheck() throws {
        let files = try loadFiles()
        let host = WakeCoreHost()
        XCTAssertTrue(host.loadSync(script: files.script))
        XCTAssertEqual(try host.callSync("selfCheck", "{}").get(), #"{"ok":true,"value":{"ok":true,"problems":[]}}"#)
        XCTAssertEqual(try host.callSync("nothing", "{}").get(), #"{"ok":false,"error":"unknown_entry"}"#)
    }

    // MARK: - The host itself (no bundle needed)

    func testAScriptWithoutTheCoreDoesNotLoad() {
        XCTAssertFalse(WakeCoreHost().loadSync(script: "var x = 1;"))
        XCTAssertFalse(WakeCoreHost().loadSync(script: "throw new Error('boom');"))
        let unloaded = WakeCoreHost()
        XCTAssertEqual(unloaded.callSync("version", "{}"), .failure(.notLoaded))
    }

    /// D3: JavaScriptCore defines `console` on every global object; the host deletes it before the bundle runs, so the
    /// bundle never sees it, at load or at a call. Only what the host itself does is asserted here: which other globals
    /// JavaScriptCore has is not the host's business (the bundle is checked for what it may not use in CI, by the scan
    /// and the node vm guard of wakeCore.bundle.test.ts). Strings go in and come out unchanged.
    func testTheHostDeletesConsoleBeforeTheBundleRuns() throws {
        let host = WakeCoreHost()
        XCTAssertTrue(host.loadSync(script: """
            var seenAtLoad = typeof console;
            globalThis.LottiesWakeCore = { version: 1, call: function (name, input) {
              return JSON.stringify([seenAtLoad, typeof console, typeof globalThis.console, name, input]);
            } };
            """))
        XCTAssertEqual(
            try host.callSync("a", #"{"é":"\u2028"}"#).get(),
            #"["undefined","undefined","undefined","a","{\"é\":\"\\u2028\"}"]"#)
        XCTAssertEqual(WakeCoreHost.removeConsoleScript, "delete globalThis.console; typeof globalThis.console")
    }

    func testAnEscapedExceptionOrANonStringBreaksTheHost() {
        let throwing = WakeCoreHost()
        XCTAssertTrue(throwing.loadSync(script: "globalThis.LottiesWakeCore = { version: 1, call: function () { throw new Error('secret text'); } };"))
        XCTAssertEqual(throwing.callSync("version", "{}"), .failure(.threw))
        XCTAssertEqual(throwing.callSync("version", "{}"), .failure(.broken))
        let numeric = WakeCoreHost()
        XCTAssertTrue(numeric.loadSync(script: "globalThis.LottiesWakeCore = { version: 1, call: function () { return 42; } };"))
        XCTAssertEqual(numeric.callSync("version", "{}"), .failure(.notAString))
    }

    func testACallLongerThanTheLimitTimesOutAndBreaksTheHost() {
        let host = WakeCoreHost()
        // About 3 s of work, then an answer that comes too late.
        XCTAssertTrue(host.loadSync(script: """
            globalThis.LottiesWakeCore = { version: 1, call: function () {
              var end = Date.now() + 3000; while (Date.now() < end) {} return "late";
            } };
            """))
        let answered = expectation(description: "answered")
        var result: Result<String, WakeCoreHost.Failure>?
        let started = Date()
        host.call("version", "{}") { value in
            result = value
            answered.fulfill()
        }
        wait(for: [answered], timeout: 10)
        XCTAssertEqual(result, .failure(.timedOut))
        XCTAssertLessThan(Date().timeIntervalSince(started), 2.9)
        let again = expectation(description: "again")
        host.call("version", "{}") { value in
            XCTAssertEqual(value, .failure(.broken))
            again.fulfill()
        }
        wait(for: [again], timeout: 10)
    }

    func testAnAsyncCallAnswersOnTheMainThread() {
        let host = WakeCoreHost()
        let loaded = expectation(description: "loaded")
        host.load(script: "globalThis.LottiesWakeCore = { version: 1, call: function (n, i) { return n + i; } };") { ok in
            XCTAssertTrue(ok)
            XCTAssertTrue(Thread.isMainThread)
            loaded.fulfill()
        }
        wait(for: [loaded], timeout: 10)
        let answered = expectation(description: "answered")
        host.call("a", "b") { value in
            XCTAssertTrue(Thread.isMainThread)
            XCTAssertEqual(value, .success("ab"))
            answered.fulfill()
        }
        wait(for: [answered], timeout: 10)
    }
}
