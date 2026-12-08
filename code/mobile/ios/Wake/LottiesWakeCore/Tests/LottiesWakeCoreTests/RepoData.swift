import Foundation
import XCTest

/// The repository's wake data (code/web/src/handsFree), read by the tests so a data change the native rules would get
/// wrong fails here. The core gives native the same values through `wakeData` (docs/design/51-wake-word.md 17.3.3).
enum RepoData {
    /// code/mobile/ios/Wake
    static let wake = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent()

    static func handsFree(_ name: String) -> URL {
        wake.appendingPathComponent("../../../web/src/handsFree/\(name)").standardizedFileURL
    }

    struct Language {
        let code: String
        let phrases: [String]
        let distractors: [String]
        let spellings: [String]
        let spoken: String
        let yes: [String]
        let no: [String]

        /// As the core's `wakeData.selfWake`: the spoken wake word, the spellings and the phrases, lower case, unique.
        var selfWake: [String] {
            var seen: [String] = []
            for entry in ([spoken] + spellings + phrases).map({ $0.lowercased() }) where !seen.contains(entry) {
                seen.append(entry)
            }
            return seen
        }
    }

    static func language(_ code: String) throws -> Language {
        let file = code == "en" ? "wakeConfig.en.json" : "wakeConfig.json"
        let data = try Data(contentsOf: handsFree(file))
        let config = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let wake = try XCTUnwrap(config["wake"] as? [String: Any])
        let garbage = try XCTUnwrap(config["garbage"] as? [String: Any])
        let recognized = try XCTUnwrap(config["recognized"] as? [String: Any])
        let confirm = try XCTUnwrap(config["confirm"] as? [String: Any])
        return Language(
            code: code,
            phrases: try XCTUnwrap(wake["phrases"] as? [String]),
            distractors: try XCTUnwrap(garbage["distractors"] as? [String]),
            spellings: try XCTUnwrap(recognized["spellings"] as? [String]),
            spoken: try XCTUnwrap(config["spokenWakeWord"] as? String),
            yes: try XCTUnwrap(confirm["yes"] as? [String]),
            no: try XCTUnwrap(confirm["no"] as? [String]))
    }

    static func both() throws -> [Language] {
        [try language("pt-BR"), try language("en")]
    }
}
