import Foundation

/// JSON text kept as text (docs/design/51-wake-word.md 17.3): the queue entries and the opaque `pending` the core
/// returns are stored and handed back byte for byte, and the snapshot the page wrote reaches the core as the page wrote
/// it, so no number or string is ever re-encoded by Foundation on the way. `RawJSON` finds the raw text of members and
/// elements and checks that a text is exactly one JSON value (so embedding it in a larger input cannot add or override
/// a member); `JSONText` writes the few values native builds itself. Pure.
public enum RawJSON {
    /// Exactly one JSON value, with only whitespace around it.
    public static func isSingleValue(_ text: String) -> Bool {
        var scanner = JSONScanner(text)
        guard scanner.value() != nil else { return false }
        scanner.skipSpace()
        return scanner.atEnd
    }

    /// The members of a top-level object as (key, raw value text), in order; nil when the text is not exactly one
    /// object or a key repeats.
    public static func members(_ text: String) -> [(key: String, raw: String)]? {
        var scanner = JSONScanner(text)
        guard let members = scanner.objectMembers() else { return nil }
        scanner.skipSpace()
        guard scanner.atEnd else { return nil }
        var seen = Set<String>()
        for member in members where !seen.insert(member.key).inserted { return nil }
        return members
    }

    /// The elements of a top-level array as raw texts; nil when the text is not exactly one array.
    public static func elements(_ text: String) -> [String]? {
        var scanner = JSONScanner(text)
        guard let elements = scanner.arrayElements() else { return nil }
        scanner.skipSpace()
        guard scanner.atEnd else { return nil }
        return elements
    }

    /// A boolean member's raw text read exactly: `true`, `false`, else nil.
    public static func bool(_ raw: String?) -> Bool? {
        switch raw {
        case "true": return true
        case "false": return false
        default: return nil
        }
    }

    /// The raw text at a path of object keys ("value", "apply", "entry"); nil when any step is missing.
    public static func member(_ text: String, path: [String]) -> String? {
        var current = text
        for key in path {
            guard let members = members(current), let found = members.first(where: { $0.key == key }) else {
                return nil
            }
            current = found.raw
        }
        return current
    }

    /// A small JSON scanner over UTF-8 bytes: it checks the structure and returns raw texts; it does not decode
    /// numbers or strings (Foundation reads those where needed).
    struct JSONScanner {
        let bytes: [UInt8]
        var index = 0

        init(_ text: String) {
            bytes = Array(text.utf8)
        }

        var atEnd: Bool { index >= bytes.count }

        mutating func skipSpace() {
            while index < bytes.count, [0x20, 0x09, 0x0A, 0x0D].contains(bytes[index]) { index += 1 }
        }

        func text(_ range: Range<Int>) -> String {
            String(decoding: bytes[range], as: UTF8.self)
        }

        /// One value; its raw text, or nil when it is not valid here.
        mutating func value() -> String? {
            skipSpace()
            guard index < bytes.count else { return nil }
            let start = index
            switch bytes[index] {
            case UInt8(ascii: "{"):
                guard objectMembers() != nil else { return nil }
            case UInt8(ascii: "["):
                guard arrayElements() != nil else { return nil }
            case UInt8(ascii: "\""):
                guard string() else { return nil }
            case UInt8(ascii: "t"):
                guard literal("true") else { return nil }
            case UInt8(ascii: "f"):
                guard literal("false") else { return nil }
            case UInt8(ascii: "n"):
                guard literal("null") else { return nil }
            default:
                guard number() else { return nil }
            }
            return text(start..<index)
        }

        mutating func objectMembers() -> [(key: String, raw: String)]? {
            skipSpace()
            guard index < bytes.count, bytes[index] == UInt8(ascii: "{") else { return nil }
            index += 1
            var members: [(key: String, raw: String)] = []
            skipSpace()
            if index < bytes.count, bytes[index] == UInt8(ascii: "}") {
                index += 1
                return members
            }
            while true {
                skipSpace()
                let keyStart = index
                guard string(), let key = Self.decodeString(text(keyStart..<index)) else { return nil }
                skipSpace()
                guard index < bytes.count, bytes[index] == UInt8(ascii: ":") else { return nil }
                index += 1
                guard let raw = value() else { return nil }
                members.append((key: key, raw: raw))
                skipSpace()
                guard index < bytes.count else { return nil }
                if bytes[index] == UInt8(ascii: ",") {
                    index += 1
                    continue
                }
                guard bytes[index] == UInt8(ascii: "}") else { return nil }
                index += 1
                return members
            }
        }

        mutating func arrayElements() -> [String]? {
            skipSpace()
            guard index < bytes.count, bytes[index] == UInt8(ascii: "[") else { return nil }
            index += 1
            var elements: [String] = []
            skipSpace()
            if index < bytes.count, bytes[index] == UInt8(ascii: "]") {
                index += 1
                return elements
            }
            while true {
                guard let raw = value() else { return nil }
                elements.append(raw)
                skipSpace()
                guard index < bytes.count else { return nil }
                if bytes[index] == UInt8(ascii: ",") {
                    index += 1
                    continue
                }
                guard bytes[index] == UInt8(ascii: "]") else { return nil }
                index += 1
                return elements
            }
        }

        /// A string token (quotes included); control characters must be escaped.
        mutating func string() -> Bool {
            guard index < bytes.count, bytes[index] == UInt8(ascii: "\"") else { return false }
            index += 1
            while index < bytes.count {
                let byte = bytes[index]
                if byte == UInt8(ascii: "\"") {
                    index += 1
                    return true
                }
                if byte < 0x20 { return false }
                if byte == UInt8(ascii: "\\") {
                    index += 1
                    guard index < bytes.count else { return false }
                    let escaped = bytes[index]
                    if escaped == UInt8(ascii: "u") {
                        guard index + 4 < bytes.count,
                              bytes[(index + 1)...(index + 4)].allSatisfy(Self.isHex)
                        else { return false }
                        index += 5
                        continue
                    }
                    guard Array("\"\\/bfnrt".utf8).contains(escaped) else { return false }
                }
                index += 1
            }
            return false
        }

        mutating func literal(_ word: String) -> Bool {
            let wanted = Array(word.utf8)
            guard index + wanted.count <= bytes.count, Array(bytes[index..<(index + wanted.count)]) == wanted else {
                return false
            }
            index += wanted.count
            return true
        }

        /// A number token: `-? (0 | [1-9][0-9]*) (. [0-9]+)? ([eE] [+-]? [0-9]+)?`.
        mutating func number() -> Bool {
            let start = index
            if index < bytes.count, bytes[index] == UInt8(ascii: "-") { index += 1 }
            guard index < bytes.count, Self.isDigit(bytes[index]) else { return false }
            if bytes[index] == UInt8(ascii: "0") {
                index += 1
            } else {
                while index < bytes.count, Self.isDigit(bytes[index]) { index += 1 }
            }
            if index < bytes.count, bytes[index] == UInt8(ascii: ".") {
                index += 1
                guard index < bytes.count, Self.isDigit(bytes[index]) else { return false }
                while index < bytes.count, Self.isDigit(bytes[index]) { index += 1 }
            }
            if index < bytes.count, bytes[index] == UInt8(ascii: "e") || bytes[index] == UInt8(ascii: "E") {
                index += 1
                if index < bytes.count, bytes[index] == UInt8(ascii: "+") || bytes[index] == UInt8(ascii: "-") {
                    index += 1
                }
                guard index < bytes.count, Self.isDigit(bytes[index]) else { return false }
                while index < bytes.count, Self.isDigit(bytes[index]) { index += 1 }
            }
            return index > start
        }

        static func isDigit(_ byte: UInt8) -> Bool {
            byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9")
        }

        static func isHex(_ byte: UInt8) -> Bool {
            isDigit(byte) || (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "f"))
                || (byte >= UInt8(ascii: "A") && byte <= UInt8(ascii: "F"))
        }

        /// A string token's value: plain ones directly, escaped ones through Foundation (inside an array, so no
        /// fragment option is needed).
        static func decodeString(_ token: String) -> String? {
            guard token.count >= 2 else { return nil }
            if !token.contains("\\") { return String(token.dropFirst().dropLast()) }
            guard let data = "[\(token)]".data(using: .utf8),
                  let array = (try? JSONSerialization.jsonObject(with: data)) as? [Any]
            else { return nil }
            return array.first as? String
        }
    }
}

/// The few JSON values native writes itself.
public enum JSONText {
    public static let null = "null"

    /// A string with its quotes; `"`, `\`, control characters and U+2028/U+2029 escaped.
    public static func string(_ value: String) -> String {
        var out = "\""
        for scalar in value.unicodeScalars {
            switch scalar {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\r": out += "\\r"
            case "\t": out += "\\t"
            case "\u{08}": out += "\\b"
            case "\u{0C}": out += "\\f"
            case "\u{2028}": out += "\\u2028"
            case "\u{2029}": out += "\\u2029"
            default:
                if scalar.value < 0x20 {
                    let hex = String(scalar.value, radix: 16)
                    out += "\\u" + String(repeating: "0", count: 4 - hex.count) + hex
                } else {
                    out.unicodeScalars.append(scalar)
                }
            }
        }
        return out + "\""
    }

    public static func int(_ value: Int64) -> String {
        String(value)
    }

    /// A finite number (Swift's shortest round-trip form, which JSON accepts); null when not finite.
    public static func double(_ value: Double) -> String {
        guard value.isFinite else { return null }
        if value == value.rounded(), abs(value) < 1e15 { return String(Int64(value)) }
        return String(describing: value)
    }

    public static func bool(_ value: Bool) -> String {
        value ? "true" : "false"
    }

    /// An object from (key, raw value) pairs, in order.
    public static func object(_ members: [(String, String)]) -> String {
        "{" + members.map { string($0.0) + ":" + $0.1 }.joined(separator: ",") + "}"
    }

    public static func array(_ raws: [String]) -> String {
        "[" + raws.joined(separator: ",") + "]"
    }

    public static func strings(_ values: [String]) -> String {
        array(values.map(string))
    }
}

/// Reading small JSON values with Foundation (strings and numbers of the core's answers).
public enum JSONValue {
    public static func object(_ text: String) -> [String: Any]? {
        guard let data = text.data(using: .utf8) else { return nil }
        return (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    public static func int64(_ value: Any?) -> Int64? {
        if let number = value as? NSNumber {
            let double = number.doubleValue
            guard double.isFinite, double == double.rounded(), abs(double) < 9e15 else { return nil }
            return Int64(double)
        }
        if let int = value as? Int { return Int64(int) }
        if let double = value as? Double, double.isFinite, double == double.rounded(), abs(double) < 9e15 {
            return Int64(double)
        }
        return nil
    }

    public static func double(_ value: Any?) -> Double? {
        if let number = value as? NSNumber { return number.doubleValue }
        if let double = value as? Double { return double }
        if let int = value as? Int { return Double(int) }
        return nil
    }

    /// A boolean of a WebKit message body or a dictionary built in Swift (on Apple platforms an NSNumber of the boolean
    /// type, so a number 0 or 1 is not one). Booleans of JSON text are read with `RawJSON.bool` instead, the same on
    /// every platform.
    public static func bool(_ value: Any?) -> Bool? {
        #if canImport(Darwin)
        guard let number = value as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
        return number.boolValue
        #else
        return value as? Bool
        #endif
    }

    /// A lower-case UUID string (the core's ids: utterance, entry, pending).
    public static func isLowerUUID(_ value: String) -> Bool {
        let bytes = Array(value.utf8)
        guard bytes.count == 36 else { return false }
        for (index, byte) in bytes.enumerated() {
            if [8, 13, 18, 23].contains(index) {
                guard byte == UInt8(ascii: "-") else { return false }
            } else {
                let digit = byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9")
                let lower = byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "f")
                guard digit || lower else { return false }
            }
        }
        return true
    }
}
