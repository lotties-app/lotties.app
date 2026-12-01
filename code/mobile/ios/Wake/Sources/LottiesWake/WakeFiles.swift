import Foundation
import LottiesWakeCore

/// The only place the wake package touches the file system (docs/design/51-wake-word.md D4; a source test checks that
/// no other file of the package writes, deletes or lists files). Everything lives under
/// `Application Support/LottiesWake/`: `<accountKey>/snapshot.json` (written by the page), `<accountKey>/queue.json`
/// (written by native only) and `last-state.json` (times and codes). The app container, never the widgets' App Group;
/// every write is atomic (a temporary file, then a rename) with `completeUntilFirstUserAuthentication` protection, so
/// the files can be read and written while the phone is locked after its first unlock; the folder and every file are
/// excluded from backup. An account key names a folder only when it is a valid key (no separator, no "..").
final class WakeFiles: QueueStorage {
    static let shared = WakeFiles()

    private let manager = FileManager.default
    private let protection = FileProtectionType.completeUntilFirstUserAuthentication

    /// `Application Support/LottiesWake`.
    var root: URL? {
        manager.urls(for: .applicationSupportDirectory, in: .userDomainMask).first?
            .appendingPathComponent("LottiesWake", isDirectory: true)
    }

    private func folder(_ accountKey: String) -> URL? {
        guard AccountKey.isValid(accountKey) else { return nil }
        return root?.appendingPathComponent(accountKey, isDirectory: true)
    }

    private func file(_ accountKey: String, _ name: String) -> URL? {
        folder(accountKey)?.appendingPathComponent(name, isDirectory: false)
    }

    private var lastStateURL: URL? {
        root?.appendingPathComponent("last-state.json", isDirectory: false)
    }

    // MARK: - Snapshot

    func writeSnapshot(accountKey: String, data: Data) throws {
        guard let url = file(accountKey, "snapshot.json") else { throw CocoaError(.fileWriteInvalidFileName) }
        try write(data, to: url)
    }

    func readSnapshot(accountKey: String) -> String? {
        guard let url = file(accountKey, "snapshot.json"), let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    // MARK: - Queue (QueueStore holds the lock)

    /// Only a file that does not exist is an empty queue; any other read error is `failed` (never taken for empty).
    func readQueue(accountKey: String) -> QueueRead {
        guard let url = file(accountKey, "queue.json") else { return .failed }
        do {
            return .data(try Data(contentsOf: url))
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return .missing
        } catch {
            return .failed
        }
    }

    func writeQueue(accountKey: String, data: Data) throws {
        guard let url = file(accountKey, "queue.json") else { throw CocoaError(.fileWriteInvalidFileName) }
        try write(data, to: url)
    }

    func deleteQueue(accountKey: String) {
        guard let url = file(accountKey, "queue.json") else { return }
        try? manager.removeItem(at: url)
    }

    // MARK: - Last state

    func readLastState() -> String? {
        guard let url = lastStateURL, let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    func writeLastState(_ text: String) {
        guard let url = lastStateURL else { return }
        try? write(Data(text.utf8), to: url)
    }

    func deleteLastState() {
        guard let url = lastStateURL else { return }
        try? manager.removeItem(at: url)
    }

    // MARK: - Accounts

    /// Deletes one account's folder (snapshot and queue).
    func deleteAccount(_ accountKey: String) {
        guard let url = folder(accountKey) else { return }
        try? manager.removeItem(at: url)
    }

    /// Deletes every account folder but `keep`'s; the last-state file stays.
    func deleteOtherAccounts(than keep: String) {
        guard let root, let names = try? manager.contentsOfDirectory(atPath: root.path) else { return }
        for name in names where name != keep && name != "last-state.json" {
            try? manager.removeItem(at: root.appendingPathComponent(name))
        }
    }

    /// The account keys that have a folder.
    func accountKeys() -> [String] {
        guard let root, let names = try? manager.contentsOfDirectory(atPath: root.path) else { return [] }
        return names.filter(AccountKey.isValid)
    }

    // MARK: - Writing

    private func write(_ data: Data, to url: URL) throws {
        try prepare(url.deletingLastPathComponent())
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        excludeFromBackup(url)
    }

    /// Creates the folder (and `LottiesWake` above it) protected and excluded from backup.
    private func prepare(_ directory: URL) throws {
        guard let root else { throw CocoaError(.fileNoSuchFile) }
        for url in [root, directory] where !manager.fileExists(atPath: url.path) {
            try manager.createDirectory(
                at: url, withIntermediateDirectories: true, attributes: [.protectionKey: protection])
            excludeFromBackup(url)
        }
    }

    private func excludeFromBackup(_ url: URL) {
        var target = url
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? target.setResourceValues(values)
    }
}
