import Foundation
import XCTest
@testable import LottiesWakeCore

final class MemoryQueueStorage: QueueStorage {
    var files: [String: Data] = [:]
    var failWrites = false
    /// The file exists but cannot be read (data protection, an I/O error).
    var failReads = false
    var writes = 0

    func readQueue(accountKey: String) -> QueueRead {
        guard let data = files[accountKey] else { return .missing }
        return failReads ? .failed : .data(data)
    }

    func writeQueue(accountKey: String, data: Data) throws {
        if failWrites { throw CocoaError(.fileWriteUnknown) }
        writes += 1
        files[accountKey] = data
    }

    func deleteQueue(accountKey: String) { files[accountKey] = nil }
}

/// The queue file (17.3.4) and its lock with the ids in flight (17.6): append only the core's entry of this utterance
/// and account, at most 100, removal never of an id the page's drain holds, acknowledgements, an unreadable file left
/// alone.
final class QueueStoreTests: XCTestCase {
    static let key = "a0123456789abcdef0123456789abcdef01234567"
    static let other = "b0123456789abcdef0123456789abcdef01234567"

    static func id(_ n: Int) -> String {
        let digits = String(n)
        return "00000000-0000-4000-8000-" + String(repeating: "0", count: 12 - digits.count) + digits
    }

    /// An entry as the core writes it (members as in 17.3.4; native reads only `id`, `account`, `spokenAt`).
    static func entry(_ n: Int, account: String = key, spokenAt: Int64 = 1_764_561_000_000) -> String {
        #"{"id":"\#(id(n))","account":"\#(account)","babyId":"b1","spokenAt":\#(spokenAt + Int64(n)),"command":{"kind":"sleep_start"},"tier":"B","asked":["may_be_question","always_ask"],"confirmedAt":1764561006000,"preOutcome":"sleep_started","target":null,"told":"\#(String(repeating: "a", count: 64))"}"#
    }

    private var storage = MemoryQueueStorage()
    private lazy var store = QueueStore(storage: storage)

    func testAppendsTheCoresEntryByteForByte() throws {
        XCTAssertEqual(store.forCore(accountKey: Self.key), .ok(queueText: nil, inFlight: []))
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .appended(count: 1))
        let text = String(decoding: try XCTUnwrap(storage.files[Self.key]), as: UTF8.self)
        XCTAssertEqual(
            text,
            #"{"format":"lotties-wake-queue","version":1,"accountKey":"\#(Self.key)","entries":[\#(Self.entry(1))]}"#)
        XCTAssertEqual(QueueFileModel.decode(text)?.ids, [Self.id(1)])
        guard case .ok(let queue, let inFlight) = store.forCore(accountKey: Self.key) else { return XCTFail() }
        XCTAssertEqual(queue, text)
        XCTAssertEqual(inFlight, [])
        XCTAssertEqual(store.summary(accountKey: Self.key)?.count, 1)
        XCTAssertEqual(store.summary(accountKey: Self.key)?.oldestSpokenAt, 1_764_561_000_001)
    }

    func testAppendsOnlyThisUtterancesEntryOfThisAccount() {
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(2), raw: Self.entry(1)), .refused)
        XCTAssertEqual(
            store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1, account: Self.other)), .refused)
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: "[]"), .refused)
        XCTAssertEqual(
            store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1) + #", "x":1"#), .refused)
        XCTAssertNil(storage.files[Self.key])
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .appended(count: 1))
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .duplicate)
    }

    func testAFullQueueRefuses() {
        for n in 1...QueueFileModel.maxEntries {
            XCTAssertEqual(
                store.append(accountKey: Self.key, utteranceId: Self.id(n), raw: Self.entry(n)), .appended(count: n))
        }
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(101), raw: Self.entry(101)), .full)
    }

    func testAFailedWriteIsReported() {
        storage.failWrites = true
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .failed)
    }

    func testAnUnreadableFileIsLeftAloneAndNotUsed() {
        storage.files[Self.key] = Data("{\"format\":\"lotties-wake-queue\"".utf8)
        XCTAssertEqual(store.forCore(accountKey: Self.key), .unreadable)
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .failed)
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(1)), .failed)
        XCTAssertNil(store.acknowledge(accountKey: Self.key, ids: [Self.id(1)]))
        XCTAssertEqual(store.readForPage(accountKey: Self.key), "{\"format\":\"lotties-wake-queue\"")
        XCTAssertEqual(storage.writes, 0)
        // Another account's file under this key is unreadable too.
        storage.files[Self.key] = Data(QueueFileModel(accountKey: Self.other).encode().utf8)
        XCTAssertEqual(store.forCore(accountKey: Self.key), .unreadable)
    }

    func testTheStrictReader() {
        let good = QueueFileModel(accountKey: Self.key).encode()
        XCTAssertNotNil(QueueFileModel.decode(good))
        XCTAssertNil(QueueFileModel.decode(good.replacingOccurrences(of: "\"version\":1", with: "\"version\":2")))
        XCTAssertNil(QueueFileModel.decode(good.replacingOccurrences(of: "}", with: ",\"x\":1}")))
        XCTAssertNil(QueueFileModel.decode(
            #"{"format":"lotties-wake-queue","version":1,"accountKey":"short","entries":[]}"#))
        let twice = #"{"format":"lotties-wake-queue","version":1,"accountKey":"\#(Self.key)","entries":[\#(Self.entry(1)),\#(Self.entry(1))]}"#
        XCTAssertNil(QueueFileModel.decode(twice))
    }

    /// 17.6: a read hands the ids out; native never removes one of them; an acknowledgement removes them.
    func testTheIdsInFlight() throws {
        _ = store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1))
        _ = store.append(accountKey: Self.key, utteranceId: Self.id(2), raw: Self.entry(2))
        let read = try XCTUnwrap(store.readForPage(accountKey: Self.key))
        XCTAssertEqual(QueueFileModel.decode(read)?.ids, [Self.id(1), Self.id(2)])
        XCTAssertEqual(store.forCore(accountKey: Self.key), .ok(
            queueText: read, inFlight: [Self.id(1), Self.id(2)]))
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(1)), .inFlight)
        // Appended after the read: not in flight, may be removed.
        _ = store.append(accountKey: Self.key, utteranceId: Self.id(3), raw: Self.entry(3))
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(3)), .removed(count: 2))
        XCTAssertEqual(store.acknowledge(accountKey: Self.key, ids: [Self.id(1)]), 1)
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(1)), .absent, "drained and acknowledged")
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(2)), .inFlight)
        // A new read replaces the set.
        storage.files[Self.key] = nil
        XCTAssertEqual(store.readForPage(accountKey: Self.key)?.contains("\"entries\":[]"), true)
        guard case .ok(_, let inFlight) = store.forCore(accountKey: Self.key) else { return XCTFail() }
        XCTAssertEqual(inFlight, [])
        XCTAssertEqual(store.remove(accountKey: Self.key, id: "NOT-AN-ID"), .refused)
    }

    /// Fix round 1, item 8: only a missing file is an empty queue. A file that exists but cannot be read refuses
    /// everything (the core is not asked, nothing is appended, removed or acknowledged, nothing is written over it).
    func testAFailedReadIsNeverAnEmptyQueue() throws {
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1)), .appended(count: 1))
        let before = try XCTUnwrap(storage.files[Self.key])
        storage.failReads = true
        XCTAssertEqual(store.forCore(accountKey: Self.key), .unreadable)
        XCTAssertEqual(store.append(accountKey: Self.key, utteranceId: Self.id(2), raw: Self.entry(2)), .failed)
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(1)), .failed)
        XCTAssertNil(store.acknowledge(accountKey: Self.key, ids: [Self.id(1)]))
        XCTAssertNil(store.readForPage(accountKey: Self.key))
        XCTAssertNil(store.summary(accountKey: Self.key))
        XCTAssertEqual(storage.writes, 1, "nothing written over it")
        XCTAssertEqual(storage.files[Self.key], before, "the file is intact")
        // A missing file is an empty queue.
        XCTAssertEqual(store.forCore(accountKey: Self.other), .ok(queueText: nil, inFlight: []))
        storage.failReads = false
        XCTAssertEqual(store.summary(accountKey: Self.key)?.count, 1)
    }

    func testAcknowledgingTheLastEntryDeletesTheFile() {
        _ = store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1))
        XCTAssertEqual(store.acknowledge(accountKey: Self.key, ids: [Self.id(1).uppercased()]), 0)
        XCTAssertNil(storage.files[Self.key])
        XCTAssertEqual(store.acknowledge(accountKey: Self.key, ids: [Self.id(9)]), 0)
    }

    func testAccountsAreSeparate() {
        _ = store.append(accountKey: Self.key, utteranceId: Self.id(1), raw: Self.entry(1))
        _ = store.readForPage(accountKey: Self.key)
        store.forgetOthers(than: Self.other)
        XCTAssertEqual(store.remove(accountKey: Self.key, id: Self.id(1)), .removed(count: 0))
        XCTAssertEqual(store.summary(accountKey: Self.other)?.count, 0)
    }

    func testAccountKeys() {
        XCTAssertTrue(AccountKey.isValid(Self.key))
        XCTAssertTrue(AccountKey.isValid("abc.def_1:2-3"))
        XCTAssertFalse(AccountKey.isValid("short"))
        XCTAssertFalse(AccountKey.isValid("../../../etc"))
        XCTAssertFalse(AccountKey.isValid("someone@example.com"))
        XCTAssertFalse(AccountKey.isValid(String(repeating: "a", count: 129)))
    }
}
