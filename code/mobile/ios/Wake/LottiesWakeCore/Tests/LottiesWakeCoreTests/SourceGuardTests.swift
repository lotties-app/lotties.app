import Foundation
import XCTest

/// Guards over the whole wake package's Swift sources (docs/design/51-wake-word.md 17.4, P2): nothing logs, prints or
/// reaches the network; only WakeFiles touches the file system (writes, deletes, folders, listings); ids are made in
/// lower case; the core's write is the only way to the queue; sentences are rendered with `write`, never `speak()`.
final class SourceGuardTests: XCTestCase {
    private struct Source {
        let name: String
        let text: String
    }

    /// Every .swift file under Sources/ of the three packages (tests excluded).
    private func sources() throws -> [Source] {
        let roots = ["Sources", "LottiesWakeCore/Sources", "LottiesWakeJS/Sources"].map {
            RepoData.wake.appendingPathComponent($0)
        }
        var found: [Source] = []
        for root in roots {
            guard let walker = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil) else { continue }
            for case let url as URL in walker where url.pathExtension == "swift" {
                found.append(Source(name: url.lastPathComponent, text: try String(contentsOf: url, encoding: .utf8)))
            }
        }
        return found
    }

    /// The code without its comments (they may name what the code must not do).
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { line -> Substring in
                guard let range = line.range(of: "//") else { return line }
                return line[..<range.lowerBound]
            }
            .joined(separator: "\n")
    }

    private func matches(_ pattern: String, _ text: String) -> Int {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return -1 }
        return regex.numberOfMatches(in: text, range: NSRange(text.startIndex..., in: text))
    }

    func testTheSourcesAreThere() throws {
        let names = Set(try sources().map(\.name))
        for expected in [
            "WakeService.swift", "WakeBridge.swift", "WakeFiles.swift", "VoskStages.swift", "Speaker.swift",
            "AudioPipeline.swift", "Interruptions.swift", "WakeMachine.swift", "QueueStore.swift", "WakeCoreHost.swift",
            "LiveActivity.swift", "WakeActivityAttributes.swift", "WakeActivity.swift", "LockScreenCommands.swift",
        ] {
            XCTAssertTrue(names.contains(expected), expected)
        }
    }

    func testNothingLogsPrintsOrReachesTheNetwork() throws {
        let forbidden = [
            #"\bprint\("#, #"\bdebugPrint\("#, #"\bdump\("#, #"\bNSLog\b"#, #"\bos_log\b"#, #"\bLogger\b"#,
            #"\bimport os\b"#, #"\bimport OSLog\b"#, #"\bOSLog\b"#, #"\bURLSession\b"#, #"\bURLRequest\b"#,
            #"\bNWConnection\b"#, #"\bfputs\("#, #"FileHandle\.standard"#, #"\bUserDefaults\b"#,
            #"\bUIPasteboard\b"#, #"\bNSUbiquitousKeyValueStore\b"#,
        ]
        for source in try sources() {
            let text = code(source.text)
            for pattern in forbidden {
                XCTAssertEqual(matches(pattern, text), 0, "\(source.name): \(pattern)")
            }
        }
    }

    func testOnlyWakeFilesTouchesTheFileSystem() throws {
        let fileSystem = [
            #"\bFileManager\b"#, #"\.write\(to:"#, #"\bcreateFile\b"#, #"\bremoveItem\b"#, #"\bFileHandle\b"#,
            #"\bfopen\("#, #"\bcontentsOfDirectory\b"#, #"\bcreateDirectory\b"#, #"\bsetResourceValues\b"#,
        ]
        for source in try sources() where source.name != "WakeFiles.swift" {
            let text = code(source.text)
            for pattern in fileSystem {
                XCTAssertEqual(matches(pattern, text), 0, "\(source.name): \(pattern)")
            }
        }
    }

    /// Swift's uuidString is upper case: every id native makes is lower-cased before it reaches the core (17.6).
    func testIdsAreLowerCase() throws {
        for source in try sources() {
            let text = code(source.text)
            XCTAssertEqual(
                matches(#"uuidString"#, text), matches(#"uuidString\.lowercased\(\)"#, text), source.name)
        }
    }

    /// The queue changes only through the core's write: one place in the machine makes each effect, one place in the
    /// service carries it out.
    func testTheQueueChangesOnlyThroughACoreWrite() throws {
        let all = try sources()
        let machine = try XCTUnwrap(all.first { $0.name == "WakeMachine.swift" }).text
        XCTAssertEqual(matches(#"effect: \.append\("#, code(machine)), 1)
        XCTAssertEqual(matches(#"effect: \.remove\("#, code(machine)), 1)
        XCTAssertEqual(matches(#"case \.append\(_, let entry, let speech\)"#, code(machine)), 1)
        let service = try XCTUnwrap(all.first { $0.name == "WakeService.swift" }).text
        XCTAssertEqual(matches(#"\.append\(accountKey:"#, code(service)), 1)
        XCTAssertEqual(matches(#"\.remove\(accountKey:"#, code(service)), 1)
        for source in all where !["WakeService.swift", "QueueStore.swift"].contains(source.name) {
            XCTAssertEqual(matches(#"\.append\(accountKey:|\.remove\(accountKey:"#, code(source.text)), 0, source.name)
        }
    }

    /// D7: sentences are rendered with `write` into the recording engine, never `speak()` (it pauses at lock).
    func testSentencesAreNeverSpokenWithSpeak() throws {
        for source in try sources() {
            XCTAssertEqual(matches(#"\.speak\("#, code(source.text)), 0, source.name)
        }
    }
}

/// Night mode's notification (design 51 section 18): one file posts it, locally, quietly. Unverified on this machine.
extension SourceGuardTests {
    func testOnlyWakeNotificationsPostsAndItIsQuietAndLocal() throws {
        let all = try sources()
        for source in all where source.name != "WakeNotifications.swift" {
            XCTAssertEqual(matches(#"\bUNUserNotificationCenter\b|\bimport UserNotifications\b"#, code(source.text)), 0, source.name)
        }
        let notifications = code(try XCTUnwrap(all.first { $0.name == "WakeNotifications.swift" }).text)
        XCTAssertEqual(matches(#"\.sound\b|UNNotificationSound|registerForRemoteNotifications|\.timeSensitive|\.critical"#, notifications), 0)
        XCTAssertEqual(matches(#"trigger: nil"#, notifications), 1, "shown now, never scheduled")
        XCTAssertEqual(matches(#"\.passive"#, notifications), 1)
    }
}

/// The Live Activity (design 51 T11): one file requests, updates and ends it, locally (no push token), with no alert or
/// sound; the widget that draws it has no button, link or intent. Unverified on this machine.
extension SourceGuardTests {
    func testOnlyLiveActivityRequestsItLocallyAndQuietly() throws {
        let all = try sources()
        for source in all where !["LiveActivity.swift", "WakeActivityAttributes.swift"].contains(source.name) {
            XCTAssertEqual(matches(#"\bimport ActivityKit\b|\bActivity<"#, code(source.text)), 0, source.name)
        }
        let live = code(try XCTUnwrap(all.first { $0.name == "LiveActivity.swift" }).text)
        XCTAssertEqual(matches(#"\.request\("#, live), 1)
        XCTAssertEqual(matches(#"pushType: nil"#, live), 1, "never a push token")
        XCTAssertEqual(matches(#"pushType: \.token|pushTokenUpdates|AlertConfiguration|alertConfiguration"#, live), 0)
        let widget = code(
            try String(contentsOf: RepoData.wake.appendingPathComponent("Widget/LottiesWakeActivityWidget.swift"), encoding: .utf8))
        XCTAssertEqual(matches(#"\bButton\b|\bLink\b|AppIntent|widgetURL|\bprint\(|URLSession"#, widget), 0)
        XCTAssertGreaterThan(matches(#"ActivityConfiguration\(for: LottiesWakeActivityAttributes\.self\)"#, widget), 0)
    }
}
