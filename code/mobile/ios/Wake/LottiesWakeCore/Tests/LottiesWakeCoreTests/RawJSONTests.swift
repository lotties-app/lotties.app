import Foundation
import XCTest
@testable import LottiesWakeCore

/// Raw JSON text: members and elements found byte for byte, one value only, the few values native writes.
final class RawJSONTests: XCTestCase {
    func testOneValueOnly() {
        XCTAssertTrue(RawJSON.isSingleValue(#" {"a":[1,2.5e-3,-0,"x\"y",true,false,null,{}]} "#))
        XCTAssertTrue(RawJSON.isSingleValue("null"))
        XCTAssertTrue(RawJSON.isSingleValue(#""é""#))
        XCTAssertFalse(RawJSON.isSingleValue(""))
        XCTAssertFalse(RawJSON.isSingleValue(#"{"a":1}, "accountKey":"other""#), "no member can be smuggled in")
        XCTAssertFalse(RawJSON.isSingleValue(#"1, "accountKey":"x""#))
        XCTAssertFalse(RawJSON.isSingleValue(#"{"a":1"#))
        XCTAssertFalse(RawJSON.isSingleValue(#"{"a" 1}"#))
        XCTAssertFalse(RawJSON.isSingleValue("[1,]"))
        XCTAssertFalse(RawJSON.isSingleValue("01"))
        XCTAssertFalse(RawJSON.isSingleValue("1."))
        XCTAssertFalse(RawJSON.isSingleValue("tru"))
        XCTAssertFalse(RawJSON.isSingleValue("\"a\nb\""), "a raw control character in a string")
        XCTAssertFalse(RawJSON.isSingleValue(#""\x""#))
        XCTAssertFalse(RawJSON.isSingleValue(#""\u12g4""#))
    }

    func testMembersKeepTheirRawText() throws {
        let text = #"{"ok":true,"value":{"kind":"write","apply":{"op":"append","entry":{"id":"a","n":38.50,"s":"é\n"}}}}"#
        let members = try XCTUnwrap(RawJSON.members(text))
        XCTAssertEqual(members.map(\.key), ["ok", "value"])
        XCTAssertEqual(members[0].raw, "true")
        XCTAssertEqual(
            RawJSON.member(text, path: ["value", "apply", "entry"]), #"{"id":"a","n":38.50,"s":"é\n"}"#,
            "numbers and escapes are never re-encoded")
        XCTAssertNil(RawJSON.member(text, path: ["value", "pending"]))
        XCTAssertNil(RawJSON.members(#"{"a":1,"a":2}"#), "a repeated key is refused")
        XCTAssertNil(RawJSON.members("[1]"))
        XCTAssertEqual(RawJSON.members(#"{"key":1}"#)?.first?.key, "key")
        XCTAssertEqual(RawJSON.elements(#"[ {"a":1} , "b" ]"#), [#"{"a":1}"#, #""b""#])
        XCTAssertEqual(RawJSON.elements("[]"), [])
    }

    func testWritesStringsNumbersAndObjects() {
        XCTAssertEqual(JSONText.string("a\"b\\c\nd\u{01}\u{2028}é"), #""a\"b\\c\nd\u0001\u2028é""#)
        XCTAssertEqual(JSONText.double(0.76), "0.76")
        XCTAssertEqual(JSONText.double(1), "1")
        XCTAssertEqual(JSONText.double(.nan), "null")
        XCTAssertEqual(JSONText.int(1_764_561_000_000), "1764561000000")
        XCTAssertEqual(JSONText.object([("a", "1"), ("b", JSONText.strings(["x"]))]), #"{"a":1,"b":["x"]}"#)
        XCTAssertTrue(RawJSON.isSingleValue(JSONText.string("quote \" and \\ and \u{7}")))
        let parsed = JSONValue.object(JSONText.object([("s", JSONText.string("ó \"x\" \n"))]))
        XCTAssertEqual(parsed?["s"] as? String, "ó \"x\" \n")
    }

    func testReadsValues() {
        let text = #"{"t":true,"n":1,"big":1764561000000,"f":0.5,"s":"x"}"#
        let object = JSONValue.object(text) ?? [:]
        XCTAssertEqual(RawJSON.bool(RawJSON.member(text, path: ["t"])), true)
        XCTAssertNil(RawJSON.bool(RawJSON.member(text, path: ["n"])), "a number is not a boolean")
        XCTAssertEqual(JSONValue.bool(true as Any), true)
        XCTAssertNil(JSONValue.bool(1 as Any), "a number is not a boolean")
        XCTAssertEqual(JSONValue.int64(object["big"]), 1_764_561_000_000)
        XCTAssertNil(JSONValue.int64(object["f"]))
        XCTAssertEqual(JSONValue.double(object["f"]), 0.5)
        XCTAssertTrue(JSONValue.isLowerUUID("0f8fad5b-d9cb-469f-a165-70867728950e"))
        XCTAssertFalse(JSONValue.isLowerUUID("0F8FAD5B-D9CB-469F-A165-70867728950E"))
        XCTAssertFalse(JSONValue.isLowerUUID("0f8fad5bd9cb469fa16570867728950e"))
    }
}

/// The envelope check of `wakeWriteSnapshot`.
final class SnapshotTextTests: XCTestCase {
    func testOnlyASnapshotOfThatAccountIsStored() {
        let key = QueueStoreTests.key
        let good = #"{"format":"lotties-wake-snapshot","version":1,"accountKey":"\#(key)","writtenAt":1,"confirmEveryWrite":true,"blocked":"no_baby","slice":null}"#
        XCTAssertTrue(SnapshotText.isSnapshot(good, of: key))
        XCTAssertFalse(SnapshotText.isSnapshot(good, of: QueueStoreTests.other))
        XCTAssertFalse(SnapshotText.isSnapshot(good.replacingOccurrences(of: "\"version\":1", with: "\"version\":2"), of: key))
        XCTAssertFalse(SnapshotText.isSnapshot(good.replacingOccurrences(of: "lotties-wake-snapshot", with: "lotties-wake-queue"), of: key))
        XCTAssertFalse(SnapshotText.isSnapshot(good + ", 1", of: key))
        XCTAssertFalse(SnapshotText.isSnapshot("[]", of: key))
        XCTAssertFalse(SnapshotText.isSnapshot(good, of: "bad key"))
    }
}
