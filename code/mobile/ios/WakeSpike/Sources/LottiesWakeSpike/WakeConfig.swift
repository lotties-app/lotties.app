import Foundation
import LottiesWakeSpikeCore

/// One language of the prototype, read from the bundle that scripts/prepare_variant.py assembles from the repository's
/// wake data (code/web/src/handsFree/wakeConfig*.json, commandGrammar*.json) and the checked models.
struct WakeLanguage {
    let code: String
    let modelName: String
    let modelURL: URL
    /// The engine spellings of the wake word (wake.phrases), never what the person said.
    let wakePhrases: [String]
    let garbageWord: String?
    let distractors: [String]
    let confidenceMin: Double
    /// Stage 2: the command grammar's phrases, or nil for the model's free-form recogniser.
    let commandGrammar: [String]?
    let commandMaxMs: Int
    let ringBufferMs: Int
    let configSource: String
    /// For the T10 probe (design 51 section 17.4, P0): the spoken wake word and every spelling a sentence must never
    /// say, and the yes/no stage's words and window.
    let spokenWakeWord: String
    let recognizedSpellings: [String]
    let yesWords: [String]
    let noWords: [String]
    let confirmListenMs: Int

    /// Every word of the wake grammar: each must be in the model's vocabulary, else the prototype refuses to listen
    /// (Vosk silently drops a missing word from a grammar).
    var wakeWords: [String] { GrammarWords.of(wakeGrammar) }

    /// Every word of the command grammar; when one is missing, stage 2 uses the free-form recogniser instead (and says
    /// so), since stage 2 only shows text here.
    var commandWords: [String] { GrammarWords.of(commandGrammar ?? []) }

    var wakeGrammar: [String] { wakePhrases + distractors + [garbageWord].compactMap { $0 } }

    /// The probe's yes/no grammar, as Android's (yes, no, then `[unk]` and the distractors).
    var confirmGrammar: [String] { yesWords + noWords + [garbageWord].compactMap { $0 } + distractors }

    /// Every word of the yes/no grammar: the probe opens no window when one is missing from the model.
    var confirmWords: [String] { GrammarWords.of(confirmGrammar) }
}

enum WakeBundle {
    static var root: URL? { Bundle.module.url(forResource: "Bundle", withExtension: nil) }

    static let languageCodes = ["pt-BR", "en"]

    static func language(_ code: String) -> WakeLanguage? {
        guard let root, let wake = json(root.appendingPathComponent("\(code)/wake.json")) else { return nil }
        let wakeSection = wake["wake"] as? [String: Any] ?? [:]
        let garbage = wake["garbage"] as? [String: Any] ?? [:]
        let command = wake["command"] as? [String: Any] ?? [:]
        let audio = wake["audio"] as? [String: Any] ?? [:]
        let confirm = wake["confirm"] as? [String: Any] ?? [:]
        let recognized = wake["recognized"] as? [String: Any] ?? [:]
        let grammar = json(root.appendingPathComponent("\(code)/grammar.json"))?["phrases"] as? [String]
        let info = json(root.appendingPathComponent("build.json"))
        let languages = info?["languages"] as? [String: Any]
        let source = (languages?[code] as? [String: Any])?["wakeConfig"] as? String ?? "?"
        return WakeLanguage(
            code: code,
            modelName: wake["model"] as? String ?? "?",
            modelURL: root.appendingPathComponent("\(code)/model", isDirectory: true),
            wakePhrases: wakeSection["phrases"] as? [String] ?? [],
            garbageWord: garbage["word"] as? String,
            distractors: garbage["distractors"] as? [String] ?? [],
            confidenceMin: wakeSection["confidenceMin"] as? Double ?? 0.8,
            commandGrammar: grammar,
            commandMaxMs: command["maxMs"] as? Int ?? 8000,
            // At least 10 s: a whole "lótis, marque ..." breath must still be in memory when its final result arrives.
            ringBufferMs: max(audio["ringBufferMs"] as? Int ?? 3000, 10_000),
            configSource: source,
            spokenWakeWord: wake["spokenWakeWord"] as? String ?? "",
            recognizedSpellings: recognized["spellings"] as? [String] ?? [],
            yesWords: confirm["yes"] as? [String] ?? [],
            noWords: confirm["no"] as? [String] ?? [],
            confirmListenMs: confirm["listenMs"] as? Int ?? 4000
        )
    }

    /// What the report and the screen show about this build (pins, sizes, checksums; no personal data).
    static var buildLines: [String] {
        guard let root, let info = json(root.appendingPathComponent("build.json")) else { return ["build.json missing"] }
        var lines: [String] = []
        if let commit = info["repoCommit"] as? String { lines.append("lotties \(commit)") }
        if let vosk = info["vosk"] as? [String: Any] {
            if let sources = vosk["sources"] as? [String: Any] {
                for name in ["vosk-api", "kaldi", "openfst"] {
                    if let source = sources[name] as? [String: Any], let commit = source["commit"] as? String {
                        lines.append("\(name) \(commit.prefix(12))")
                    }
                }
            }
            if let sdk = vosk["sdk"] as? String { lines.append("libvosk built with \(sdk)") }
            if let bytes = vosk["bytes"] as? Int { lines.append("libvosk.a \(bytes) bytes") }
        }
        if let languages = info["languages"] as? [String: Any] {
            for code in languageCodes {
                guard let language = languages[code] as? [String: Any] else { continue }
                let model = language["model"] as? String ?? "?"
                let sha = (language["sha256"] as? String)?.prefix(12) ?? "?"
                let wake = language["wakeConfig"] as? String ?? "?"
                let grammar = language["commandGrammar"] as? String ?? "free-form"
                lines.append("\(code): \(model) sha256 \(sha)…, wake \(wake), command \(grammar)")
            }
        }
        return lines
    }

    static var notices: String {
        guard let root, let data = try? Data(contentsOf: root.appendingPathComponent("NOTICES.txt")) else {
            return "NOTICES.txt missing"
        }
        return String(decoding: data, as: UTF8.self)
    }

    private static func json(_ url: URL) -> [String: Any]? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }
}
