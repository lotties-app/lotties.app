import Foundation

/// The on-device log of the prototype: times and codes only, so the owner can read after a night what happened while
/// the screen was locked. Allowed fields: a time, a code we define, the language, a wake spelling taken from the
/// configured wake list (never what was heard), a confidence, a yes/no, a numeric or system code (`detail`: an OSStatus,
/// a notification name, a reason number), the battery level, the app state. Never recognised text, never audio.
/// File: Application Support/LottiesWakeSpike/log.jsonl, readable while locked after the first unlock
/// (`completeUntilFirstUserAuthentication`), excluded from backup, at most `maxEntries`; "Clear log" deletes it.
final class WakeLog {
    struct Entry: Codable, Identifiable {
        var id: UUID = UUID()
        let at: Date
        let code: String
        var lang: String?
        var phrase: String?
        var conf: Double?
        var ok: Bool?
        var detail: String?
        var battery: Int?
        var app: String?
    }

    static let maxEntries = 5_000

    private let queue = DispatchQueue(label: "app.lotties.wake-spike.log")
    private let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .millisecondsSince1970
        return encoder
    }()
    private let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .millisecondsSince1970
        return decoder
    }()
    private(set) var entries: [Entry] = []

    private var fileURL: URL? {
        guard let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else {
            return nil
        }
        return base.appendingPathComponent("LottiesWakeSpike", isDirectory: true).appendingPathComponent("log.jsonl")
    }

    init() {
        entries = queue.sync { readAll() }
    }

    /// Appends one entry (memory and file). The phrase must be one of `allowedPhrases` (the configured wake list).
    @discardableResult
    func add(_ entry: Entry, allowedPhrases: [String] = []) -> Entry {
        var safe = entry
        if let phrase = safe.phrase, !allowedPhrases.contains(phrase) { safe.phrase = nil }
        entries.append(safe)
        if entries.count > Self.maxEntries { entries.removeFirst(entries.count - Self.maxEntries) }
        let snapshot = entries
        let trimmed = snapshot.count == Self.maxEntries
        queue.async { [weak self] in
            guard let self else { return }
            if trimmed { self.rewrite(snapshot) } else { self.append(safe) }
        }
        return safe
    }

    func clear() {
        entries = []
        queue.async { [weak self] in
            guard let self, let url = self.fileURL else { return }
            try? FileManager.default.removeItem(at: url)
        }
    }

    private func readAll() -> [Entry] {
        guard let url = fileURL, let data = try? Data(contentsOf: url) else { return [] }
        return String(decoding: data, as: UTF8.self)
            .split(separator: "\n")
            .compactMap { try? decoder.decode(Entry.self, from: Data($0.utf8)) }
            .suffix(Self.maxEntries)
            .map { $0 }
    }

    private func append(_ entry: Entry) {
        guard let url = prepareFile(), let line = try? encoder.encode(entry) else { return }
        guard let handle = try? FileHandle(forWritingTo: url) else { return }
        defer { try? handle.close() }
        do {
            try handle.seekToEnd()
            try handle.write(contentsOf: line + Data("\n".utf8))
        } catch {
            // A failed write loses one line of a diagnostic log; nothing else depends on it.
        }
    }

    private func rewrite(_ all: [Entry]) {
        guard let url = prepareFile() else { return }
        var data = Data()
        for entry in all {
            guard let line = try? encoder.encode(entry) else { continue }
            data.append(line)
            data.append(Data("\n".utf8))
        }
        try? data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        excludeFromBackup(url)
    }

    private func prepareFile() -> URL? {
        guard let url = fileURL else { return nil }
        let manager = FileManager.default
        let directory = url.deletingLastPathComponent()
        if !manager.fileExists(atPath: directory.path) {
            try? manager.createDirectory(at: directory, withIntermediateDirectories: true)
            excludeFromBackup(directory)
        }
        if !manager.fileExists(atPath: url.path) {
            let created = manager.createFile(
                atPath: url.path, contents: nil,
                attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
            guard created else { return nil }
            excludeFromBackup(url)
        }
        return url
    }

    private func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }
}
