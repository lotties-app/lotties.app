import Foundation

/// One entry of `queue.json`: the core's object as text (never re-encoded), with the id and spoken moment read from it.
public struct QueueEntryText: Equatable {
    public let id: String
    public let spokenAt: Int64?
    public let raw: String

    /// Reads an entry the core returned (or the file held): a JSON object with a lower-case UUID `id`; nil otherwise.
    public init?(raw: String) {
        guard RawJSON.isSingleValue(raw), let object = JSONValue.object(raw),
              let id = object["id"] as? String, JSONValue.isLowerUUID(id)
        else { return nil }
        self.id = id
        spokenAt = JSONValue.int64(object["spokenAt"])
        self.raw = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The entry's `account`, read when native appends it (it must be the session's account key).
    public var account: String? {
        JSONValue.object(raw)?["account"] as? String
    }
}

/// `queue.json` (docs/design/51-wake-word.md 17.3.4): written by native only, `{format, version, accountKey, entries}`.
/// Native never interprets `command`; it appends the objects the core returned, removes one by id (an undo after
/// "sim"), and removes the ids the page acknowledged. At most `maxEntries`: a full queue is a refusal.
public struct QueueFileModel: Equatable {
    public static let format = "lotties-wake-queue"
    public static let version = 1
    public static let maxEntries = 100

    public let accountKey: String
    public private(set) var entries: [QueueEntryText]

    public init(accountKey: String, entries: [QueueEntryText] = []) {
        self.accountKey = accountKey
        self.entries = entries
    }

    /// The file read back strictly: exactly its four members, this format and version, a valid account key, every
    /// entry an object with a unique lower-case id. Nil: unreadable (then nothing is appended to it: fail closed).
    public static func decode(_ text: String) -> QueueFileModel? {
        guard let members = RawJSON.members(text), members.count == 4 else { return nil }
        var values: [String: String] = [:]
        for member in members { values[member.key] = member.raw }
        guard let format = values["format"], format == JSONText.string(Self.format),
              values["version"] == String(Self.version),
              let keyRaw = values["accountKey"], let key = RawJSON.JSONScanner.decodeString(keyRaw),
              AccountKey.isValid(key),
              let entriesRaw = values["entries"], let elements = RawJSON.elements(entriesRaw)
        else { return nil }
        var entries: [QueueEntryText] = []
        for element in elements {
            guard let entry = QueueEntryText(raw: element), !entries.contains(where: { $0.id == entry.id }) else {
                return nil
            }
            entries.append(entry)
        }
        return QueueFileModel(accountKey: key, entries: entries)
    }

    public func encode() -> String {
        JSONText.object([
            ("format", JSONText.string(Self.format)),
            ("version", String(Self.version)),
            ("accountKey", JSONText.string(accountKey)),
            ("entries", JSONText.array(entries.map(\.raw))),
        ])
    }

    public var ids: [String] { entries.map(\.id) }

    public var oldestSpokenAt: Int64? { entries.compactMap(\.spokenAt).min() }

    public enum Append: Equatable {
        case appended, full, duplicate
    }

    public mutating func append(_ entry: QueueEntryText) -> Append {
        if entries.contains(where: { $0.id == entry.id }) { return .duplicate }
        guard entries.count < Self.maxEntries else { return .full }
        entries.append(entry)
        return .appended
    }

    @discardableResult
    public mutating func remove(_ ids: Set<String>) -> Int {
        let before = entries.count
        entries.removeAll { ids.contains($0.id) }
        return before - entries.count
    }
}

/// What an account key may be (design 51 section 3.6): 8-128 of `A-Z a-z 0-9 . _ : -`, never an e-mail or a name. It
/// also names the account's folder, so it can never hold a path separator or "..".
public enum AccountKey {
    public static func isValid(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard (8...128).contains(bytes.count) else { return false }
        guard value != "." && value != ".." else { return false }
        return bytes.allSatisfy { byte in
            (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "Z")) || (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z"))
                || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))
                || byte == UInt8(ascii: ".") || byte == UInt8(ascii: "_") || byte == UInt8(ascii: ":")
                || byte == UInt8(ascii: "-")
        }
    }
}

/// What reading the queue file gave. Only `missing` is an empty queue: a file that exists but cannot be read is never
/// taken for one (nothing is appended to it or written over it).
public enum QueueRead {
    case missing
    case data(Data)
    case failed
}

/// Where the queue file lives: one per account key (WakeFiles on the phone, memory in the tests). `write` replaces the
/// file atomically (a temporary file, then a rename).
public protocol QueueStorage: AnyObject {
    func readQueue(accountKey: String) -> QueueRead
    func writeQueue(accountKey: String, data: Data) throws
    func deleteQueue(accountKey: String)
}

/// The queue file under one lock, with the ids in flight (design 51 17.6, "Undo against the drain"): the ids the last
/// `wakeReadQueue` handed to the page and that it has not acknowledged yet. A new read replaces the set, an
/// acknowledgement removes its ids, and native never removes an entry whose id is in it (the page's drain may be
/// writing it): such an undo is answered with the refusal tone and `checkInApp`. Every method may be called from any
/// thread.
public final class QueueStore {
    public enum ForCore: Equatable {
        /// `queueText` nil: no file (an empty queue); `inFlight` to pass to `decide` and `confirm`.
        case ok(queueText: String?, inFlight: [String])
        /// The file cannot be read: the core is not asked and nothing is appended.
        case unreadable
    }

    public enum Applied: Equatable {
        case appended(count: Int)
        case removed(count: Int)
        /// 100 entries already.
        case full
        /// The entry is not the one the utterance may append (another id, another account, not an entry).
        case refused
        /// The id is already queued.
        case duplicate
        /// The entry to remove is held by the page's drain.
        case inFlight
        /// The entry to remove is gone (drained and acknowledged meanwhile).
        case absent
        /// The file is unreadable or could not be written.
        case failed
    }

    private let storage: QueueStorage
    private let lock = NSLock()
    private var inFlight: [String: Set<String>] = [:]

    public init(storage: QueueStorage) {
        self.storage = storage
    }

    private func locked<T>(_ work: () -> T) -> T {
        lock.lock()
        defer { lock.unlock() }
        return work()
    }

    /// What is on disk for an account (read while locked).
    private enum Stored {
        case none
        case file(QueueFileModel)
        case unreadable
    }

    private func stored(_ accountKey: String) -> Stored {
        let data: Data
        switch storage.readQueue(accountKey: accountKey) {
        case .missing: return .none
        case .failed: return .unreadable
        case .data(let bytes): data = bytes
        }
        guard let file = QueueFileModel.decode(String(decoding: data, as: UTF8.self)), file.accountKey == accountKey
        else { return .unreadable }
        return .file(file)
    }

    private func save(_ file: QueueFileModel) -> Bool {
        if file.entries.isEmpty {
            storage.deleteQueue(accountKey: file.accountKey)
            return true
        }
        do {
            try storage.writeQueue(accountKey: file.accountKey, data: Data(file.encode().utf8))
            return true
        } catch {
            return false
        }
    }

    /// `wakeReadQueue`: the file's text for the page (an empty envelope when there is none; a file that is not this
    /// account's queue as it is, which the page's strict reader leaves alone); nil when the file exists but cannot be
    /// read (the ids in flight stay as they were). Its ids become the ids in flight.
    public func readForPage(accountKey: String) -> String? {
        locked { () -> String? in
            let data: Data
            switch storage.readQueue(accountKey: accountKey) {
            case .missing:
                inFlight[accountKey] = []
                return QueueFileModel(accountKey: accountKey).encode()
            case .failed:
                return nil
            case .data(let bytes):
                data = bytes
            }
            let text = String(decoding: data, as: UTF8.self)
            if let file = QueueFileModel.decode(text), file.accountKey == accountKey {
                inFlight[accountKey] = Set(file.ids)
            } else {
                inFlight[accountKey] = []
            }
            return text
        }
    }

    /// `wakeAckQueue`: removes the acknowledged ids from the file and from the ids in flight; the remaining count, or
    /// nil when the file cannot be read or written.
    public func acknowledge(accountKey: String, ids: [String]) -> Int? {
        locked { () -> Int? in
            let acked = Set(ids.map { $0.lowercased() })
            inFlight[accountKey]?.subtract(acked)
            switch stored(accountKey) {
            case .unreadable:
                return nil
            case .none:
                return 0
            case .file(var file):
                guard file.remove(acked) > 0 else { return file.entries.count }
                return save(file) ? file.entries.count : nil
            }
        }
    }

    /// The queue as the core reads it now, and the ids in flight.
    public func forCore(accountKey: String) -> ForCore {
        locked { () -> ForCore in
            let ids = (inFlight[accountKey] ?? []).sorted()
            switch stored(accountKey) {
            case .unreadable: return .unreadable
            case .none: return .ok(queueText: nil, inFlight: ids)
            case .file(let file): return .ok(queueText: file.encode(), inFlight: ids)
            }
        }
    }

    /// Appends an entry the core returned for `utteranceId`: only that id, only this account, never twice, never past
    /// 100 entries.
    public func append(accountKey: String, utteranceId: String, raw: String) -> Applied {
        locked { () -> Applied in
            guard let entry = QueueEntryText(raw: raw), entry.id == utteranceId, entry.account == accountKey else {
                return .refused
            }
            var file: QueueFileModel
            switch stored(accountKey) {
            case .unreadable: return .failed
            case .none: file = QueueFileModel(accountKey: accountKey)
            case .file(let existing): file = existing
            }
            switch file.append(entry) {
            case .duplicate: return .duplicate
            case .full: return .full
            case .appended: return save(file) ? .appended(count: file.entries.count) : .failed
            }
        }
    }

    /// Removes a queued entry (an undo confirmed by "sim"), never one in flight.
    public func remove(accountKey: String, id: String) -> Applied {
        locked { () -> Applied in
            guard JSONValue.isLowerUUID(id) else { return .refused }
            if inFlight[accountKey]?.contains(id) == true { return .inFlight }
            switch stored(accountKey) {
            case .unreadable:
                return .failed
            case .none:
                return .absent
            case .file(var file):
                guard file.ids.contains(id) else { return .absent }
                file.remove([id])
                return save(file) ? .removed(count: file.entries.count) : .failed
            }
        }
    }

    /// The queue's count and its oldest spoken moment (the status); nil when unreadable.
    public func summary(accountKey: String) -> (count: Int, oldestSpokenAt: Int64?)? {
        locked { () -> (count: Int, oldestSpokenAt: Int64?)? in
            switch stored(accountKey) {
            case .unreadable: return nil
            case .none: return (0, nil)
            case .file(let file): return (file.entries.count, file.oldestSpokenAt)
            }
        }
    }

    /// Forgets the ids in flight of an account (its folder was deleted).
    public func forget(accountKey: String) {
        locked { () -> Void in inFlight[accountKey] = nil }
    }

    /// Forgets every account's ids in flight but `keep`'s.
    public func forgetOthers(than keep: String) {
        locked { () -> Void in inFlight = inFlight.filter { $0.key == keep } }
    }
}
