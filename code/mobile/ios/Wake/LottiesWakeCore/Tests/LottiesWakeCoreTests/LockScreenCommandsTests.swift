import Foundation
import XCTest
@testable import LottiesWakeCore

/// The lock screen widget "Comandos" (docs/design/51-wake-word.md section 18.11, T13): its rules, and guards over the
/// widget's source (Wake/Widget/LottiesCommandsWidget.swift, compiled only by the wake variant's widget extension).
/// Unverified on a phone: these are the pure rules and the source only.
final class LockScreenCommandsTests: XCTestCase {
    func testSignedOutOrWithoutABabyItOnlyOpensTheApp() {
        XCTAssertEqual(LockScreenCommands.layout(signedIn: false, hasBaby: true, sleepState: "asleep"), .openApp)
        XCTAssertEqual(LockScreenCommands.layout(signedIn: true, hasBaby: false, sleepState: nil), .openApp)
        XCTAssertFalse(LockScreenCommands.opensSpeak(.openApp))
    }

    func testTheSleepButtonFollowsTheSnapshot() {
        XCTAssertEqual(
            LockScreenCommands.layout(signedIn: true, hasBaby: true, sleepState: "asleep"),
            .buttons([.speak, .diaper, .wokeUp]))
        XCTAssertEqual(
            LockScreenCommands.layout(signedIn: true, hasBaby: true, sleepState: "awake"),
            .buttons([.speak, .diaper, .fellAsleep]))
        // Nothing known about sleep: the start, as the home screen widgets do.
        XCTAssertEqual(
            LockScreenCommands.layout(signedIn: true, hasBaby: true, sleepState: nil),
            .buttons([.speak, .diaper, .fellAsleep]))
        XCTAssertTrue(LockScreenCommands.opensSpeak(.buttons([.speak, .diaper, .fellAsleep])))
    }

    func testEveryCommandHasBothLanguagesAndAPicture() {
        for command in LockScreenCommands.Command.allCases {
            let text = LockScreenCommands.text(command)
            XCTAssertFalse(text.pt.isEmpty, command.rawValue)
            XCTAssertFalse(text.en.isEmpty, command.rawValue)
        }
        XCTAssertEqual(LockScreenCommands.text(.speak), CommandText(pt: "Falar", en: "Speak"))
        XCTAssertEqual(LockScreenCommands.text(.diaper), CommandText(pt: "Fralda", en: "Diaper"))
        XCTAssertEqual(LockScreenCommands.text(.fellAsleep), CommandText(pt: "Dormiu", en: "Asleep"))
        XCTAssertEqual(LockScreenCommands.text(.wokeUp), CommandText(pt: "Acordou", en: "Woke up"))
        XCTAssertEqual(LockScreenCommands.symbol(.speak), .system("mic.fill"))
        XCTAssertEqual(LockScreenCommands.symbol(.diaper), .tabler("diaper"))
    }

    /// The Tabler icons the widget names are in the widget's asset catalog.
    func testTheIconsAreInTheWidgetAssets() {
        let assets = RepoData.wake.appendingPathComponent("../App/LottiesWidgets/Assets.xcassets").standardizedFileURL
        var names = LockScreenCommands.Command.allCases.map { LockScreenCommands.symbol($0) }
        names.append(LockScreenCommands.openAppSymbol)
        for case .tabler(let asset) in names {
            let folder = assets.appendingPathComponent("tabler-\(asset).imageset")
            XCTAssertTrue(FileManager.default.fileExists(atPath: folder.path), asset)
        }
    }

    /// Only fixed words: no name, no medicine, no amount, nothing that was heard.
    func testTheTextsHoldNoNameOrMedicine() {
        var texts = LockScreenCommands.Command.allCases.map { LockScreenCommands.text($0) }
        texts += [LockScreenCommands.title, LockScreenCommands.description, LockScreenCommands.openApp]
        for text in texts {
            for value in [text.pt, text.en] {
                XCTAssertNil(value.range(of: #"(?i)rem[eé]dio|medic|dose|\bml\b|\{|\}|%@"#, options: .regularExpression), value)
            }
        }
    }

    // MARK: - The widget's source

    private func widgetSource() throws -> String {
        let url = RepoData.wake.appendingPathComponent("Widget/LottiesCommandsWidget.swift")
        let text = try String(contentsOf: url, encoding: .utf8)
        // The code without its comments (they may name what the code must not do).
        return text.split(separator: "\n", omittingEmptySubsequences: false)
            .map { line -> Substring in
                guard let range = line.range(of: "//") else { return line }
                return line[..<range.lowerBound]
            }
            .joined(separator: "\n")
    }

    private func matches(_ pattern: String, _ text: String) -> [String] {
        guard let regex = try? NSRegularExpression(pattern: pattern) else { return ["bad pattern"] }
        return regex.matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap {
            Range($0.range, in: text).map { String(text[$0]) }
        }
    }

    func testTheWidgetRunsOnlyTheExistingIntents() throws {
        let code = try widgetSource()
        let intents = Set(matches(#"\b[A-Z][A-Za-z]*Intent\b"#, code))
        XCTAssertEqual(
            intents,
            ["LogActivityIntent", "BabyFellAsleepIntent", "BabyWokeUpIntent", "LockedDiaperIntent", "LockedFellAsleepIntent",
             "LockedWokeUpIntent", "AppIntent"])
        // The buttons run only the wrappers that need the phone unlocked, each delegating to an existing intent.
        XCTAssertEqual(matches(#"authenticationPolicy: IntentAuthenticationPolicy \{ \.requiresAuthentication \}"#, code).count, 3)
        XCTAssertEqual(matches(#"Button\(intent:"#, code).count, 3)
        XCTAssertEqual(matches(#"intent\.activity = \.diaper\b"#, code).count, 1)
        // No other write path, no network, no defaults, no log.
        XCTAssertEqual(
            matches(#"LottiesLogger|appendOutbox|OutboxEntry|URLSession|UserDefaults|\bprint\(|NSLog|\bLogger\b"#, code), [])
    }

    func testTheWidgetShowsNoNameMedicineOrFreeText() throws {
        let code = try widgetSource()
        XCTAssertEqual(matches(#"\.name\b|hideNamesOnLockScreen|(?i)medic|rem[eé]dio|dose"#, code), [])
        // Every word shown comes from the rules (LockScreenCommands): no string literal is put in a Text.
        XCTAssertEqual(matches(#"Text\(\s*""#, code), [])
        XCTAssertEqual(matches(#"LottiesText\.t\(\s*""#, code), [])
    }

    func testTheOnlyLinkIsSpeakAndTheWebFollowsTheSameText() throws {
        let code = try widgetSource()
        XCTAssertEqual(matches(#"\bwidgetURL\("#, code).count, 1)
        XCTAssertEqual(matches(#"\bLink\("#, code), [])
        XCTAssertEqual(matches(#"URL\(string: LockScreenCommands\.speakLink\)"#, code).count, 1)
        XCTAssertEqual(matches(#"app\.lotties\.app://"#, code), [])
        let web = try String(
            contentsOf: RepoData.wake.appendingPathComponent("../../../web/src/platform/handsFreeSpeakLink.ts")
                .standardizedFileURL,
            encoding: .utf8)
        XCTAssertTrue(
            web.contains("export const HANDS_FREE_SPEAK_LINK = '\(LockScreenCommands.speakLink)';"),
            "handsFreeSpeakLink.ts must follow \(LockScreenCommands.speakLink)")
    }

    func testThePrepareScriptAddsTheWidgetToTheWakeVariantOnly() throws {
        let script = try String(
            contentsOf: RepoData.wake.appendingPathComponent("scripts/prepare_wake_variant.py"), encoding: .utf8)
        XCTAssertTrue(script.contains("\"../Wake/Widget/LottiesCommandsWidget.swift\""))
        XCTAssertTrue(script.contains("\"../Wake/LottiesWakeCore/Sources/LottiesWakeCore/LockScreenCommands.swift\""))
        XCTAssertTrue(script.contains("WAKE_WIDGETS = (\"LottiesWakeActivityWidget\", \"LottiesCommandsWidget\")"))
        // The normal widget bundle never names it.
        let bundle = try String(
            contentsOf: RepoData.wake.appendingPathComponent("../App/LottiesWidgets/LottiesWidgets.swift").standardizedFileURL,
            encoding: .utf8)
        XCTAssertFalse(bundle.contains("LottiesCommandsWidget"))
        XCTAssertFalse(bundle.contains("LockScreenCommands"))
    }
}
