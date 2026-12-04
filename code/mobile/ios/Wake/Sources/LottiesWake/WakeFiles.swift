import Foundation
import LottiesWakeCore

/// The only place the wake package touches the file system (docs/design/51-wake-word.md D4; a source test checks that
/// no other file of the package writes, deletes or lists files). Everything lives under
/// `Application Support/LottiesWake/`: `<accountKey>/snapshot.json` (written by the page), `<accountKey>/queue.json`
/// (written by native only), `<accountKey>/cycles.json` (the wake test build's cycle log, design 51 17.11: what the
/// recognisers heard after each wake, text and codes, never audio) and `last-state.json` (times and codes). The app container, never the widgets' App Group;
/// every write is atomic (a temporary file, then a rename) with `completeUntilFirstUserAuthentication` protection, so
/// the files can be read and written while the phone is locked after its first unlock; the folder and every file are
/// excluded from backup. An account key names a folder only when it is a valid key (no separator, no ".."). Callers
/// write and delete only on WakeService's file queue, in order (the queue file also under QueueStore's lock).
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

    // MARK: - Cycle log

    func readCycles(accountKey: String) -> String? {
        guard let url = file(accountKey, "cycles.json"), let data = try? Data(contentsOf: url) else { return nil }
        return String(decoding: data, as: UTF8.self)
    }

    func writeCycles(accountKey: String, data: Data) throws {
        guard let url = file(accountKey, "cycles.json") else { throw CocoaError(.fileWriteInvalidFileName) }
        try write(data, to: url)
    }

    /// Deletes the cycle log of every account (the page's clean-up of a former account's data on this phone).
    func deleteAllCycles() {
        for key in accountKeys() {
            guard let url = file(key, "cycles.json") else { continue }
            try? manager.removeItem(at: url)
        }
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

    /// Deletes one account's folder (snapshot, queue and cycle log).
    func deleteAccount(_ accountKey: String) {
        guard let url = folder(accountKey) else { return }
        try? manager.removeItem(at: url)
    }

    /// Deletes every account folder but `keep`'s: only folders named by a valid account key, never a file (the
    /// last-state file, or the temporary file of a write).
    func deleteOtherAccounts(than keep: String) {
        guard let root,
              let entries = try? manager.contentsOfDirectory(
                at: root, includingPropertiesForKeys: [.isDirectoryKey], options: [])
        else { return }
        for url in entries {
            let name = url.lastPathComponent
            guard name != keep, AccountKey.isValid(name),
                  (try? url.resourceValues(forKeys: [.isDirectoryKey]))?.isDirectory == true
            else { continue }
            try? manager.removeItem(at: url)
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
