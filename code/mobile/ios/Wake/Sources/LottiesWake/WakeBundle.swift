import Foundation
import LottiesWakeCore

/// What the wake variant bundles (docs/design/51-wake-word.md D9), assembled on the CI runner by
/// scripts/prepare_wake_variant.py into this target's `Bundle` folder (gitignored): the core
/// (`lotties-wake-core.js` and its SHA-256), both checked models (`<language>/model`), `build.json` (the commit, the
/// Vosk pins, each model's name, size and SHA-256) and `NOTICES.txt`. Read only.
enum WakeBundle {
    static var root: URL? { Bundle.module.url(forResource: "Bundle", withExtension: nil) }

    /// The core bundle's text.
    static var coreScript: String? {
        guard let url = root?.appendingPathComponent("lotties-wake-core.js"),
              let data = try? Data(contentsOf: url)
        else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    static func modelURL(_ language: WakeLanguageCode) -> URL? {
        root?.appendingPathComponent("\(language.rawValue)/model", isDirectory: true)
    }

    /// The bundled model of a language as `build.json` describes it.
    struct Model {
        let name: String
        let bytes: Int64
        let sha256: String
    }

    static func model(_ language: WakeLanguageCode) -> Model? {
        guard let url = root?.appendingPathComponent("build.json"), let data = try? Data(contentsOf: url),
              let build = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              let languages = build["languages"] as? [String: Any],
              let entry = languages[language.rawValue] as? [String: Any],
              let name = entry["model"] as? String, let sha256 = entry["sha256"] as? String,
              let bytes = JSONValue.int64(entry["bytes"]),
              let folder = modelURL(language),
              (try? folder.checkResourceIsReachable()) == true
        else { return nil }
        return Model(name: name, bytes: bytes, sha256: sha256)
    }

    /// `ready` with `source: 'bundled'` when the model is in the app, else `absent` (D9).
    static func status(_ language: WakeLanguageCode) -> ModelStatus {
        if let model = model(language) { return ModelStatus(ready: true, bytes: model.bytes) }
        return ModelStatus(ready: false, bytes: 0)
    }

    static func statuses() -> [WakeLanguageCode: ModelStatus] {
        var all: [WakeLanguageCode: ModelStatus] = [:]
        for language in WakeLanguageCode.allCases { all[language] = status(language) }
        return all
    }
}
