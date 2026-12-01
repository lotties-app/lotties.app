import Foundation

/// `last-state.json` (docs/design/51-wake-word.md 17.3.4 and D8): what the service leaves on disk about itself, times
/// and codes only: `{format, version, running, sessionId, accountKey, startedAt, beatAt, uptimeAtBeat, stoppedAt,
/// reason}`. Written at a start, every 60 s while running (the heartbeat) and at the stop; read at the next launch to
/// tell how a session ended while the app was not running: its own stop, or, with no stop written, `reboot` (the phone
/// restarted since the last beat) or `killed` (the app died). `uptimeAtBeat` is seconds since boot on a clock that
/// counts sleep (Darwin's CLOCK_MONOTONIC). Pure.
public struct LastState: Equatable {
    public static let format = "lotties-wake-last-state"
    public static let version = 1
    /// A beat this much older than the boot (clock and rounding) still counts as before it.
    public static let bootSlackMs: Int64 = 5_000

    public var running: Bool
    public var sessionId: String
    public var accountKey: String
    public var startedAt: Int64
    public var beatAt: Int64
    public var uptimeAtBeat: Double
    public var stoppedAt: Int64?
    public var reason: String?

    public init(
        running: Bool, sessionId: String, accountKey: String, startedAt: Int64, beatAt: Int64, uptimeAtBeat: Double,
        stoppedAt: Int64? = nil, reason: String? = nil
    ) {
        self.running = running
        self.sessionId = sessionId
        self.accountKey = accountKey
        self.startedAt = startedAt
        self.beatAt = beatAt
        self.uptimeAtBeat = uptimeAtBeat
        self.stoppedAt = stoppedAt
        self.reason = reason
    }

    public func encode() -> String {
        JSONText.object([
            ("format", JSONText.string(Self.format)),
            ("version", String(Self.version)),
            ("running", JSONText.bool(running)),
            ("sessionId", JSONText.string(sessionId)),
            ("accountKey", JSONText.string(accountKey)),
            ("startedAt", JSONText.int(startedAt)),
            ("beatAt", JSONText.int(beatAt)),
            ("uptimeAtBeat", JSONText.double(uptimeAtBeat)),
            ("stoppedAt", stoppedAt.map(JSONText.int) ?? JSONText.null),
            ("reason", reason.map(JSONText.string) ?? JSONText.null),
        ])
    }

    /// Nil for a missing, foreign or damaged file.
    public static func decode(_ text: String?) -> LastState? {
        guard let text, let root = JSONValue.object(text),
              root["format"] as? String == format, JSONValue.int64(root["version"]) == Int64(version),
              let running = RawJSON.bool(RawJSON.member(text, path: ["running"])),
              let sessionId = root["sessionId"] as? String, isCode(sessionId, max: 64, allowDash: true),
              let accountKey = root["accountKey"] as? String, AccountKey.isValid(accountKey),
              let startedAt = JSONValue.int64(root["startedAt"]), startedAt > 0,
              let beatAt = JSONValue.int64(root["beatAt"]), beatAt >= startedAt,
              let uptime = JSONValue.double(root["uptimeAtBeat"]), uptime.isFinite, uptime >= 0
        else { return nil }
        let stoppedAt = root["stoppedAt"] is NSNull ? nil : JSONValue.int64(root["stoppedAt"])
        let reason = (root["reason"] as? String).flatMap { isCode($0, max: 32, allowDash: false) ? $0 : nil }
        return LastState(
            running: running, sessionId: sessionId, accountKey: accountKey, startedAt: startedAt, beatAt: beatAt,
            uptimeAtBeat: uptime, stoppedAt: stoppedAt, reason: reason)
    }

    /// How the last session ended: its own stop, or `reboot` / `killed` at its last beat when no stop was written.
    /// `uptimeNow` is seconds since boot on the same clock as `uptimeAtBeat`.
    public func lastStop(nowMs: Int64, uptimeNow: Double) -> (stoppedAt: Int64, reason: String) {
        if !running {
            return (stoppedAt ?? beatAt, reason ?? "error")
        }
        let bootAt = nowMs - Int64(uptimeNow * 1000)
        let rebooted = uptimeNow < uptimeAtBeat || beatAt < bootAt - Self.bootSlackMs
        return (beatAt, rebooted ? "reboot" : "killed")
    }

    /// The same session ended by `reason` at `nowMs`.
    public func stopped(at nowMs: Int64, reason: String) -> LastState {
        var copy = self
        copy.running = false
        copy.stoppedAt = nowMs
        copy.reason = reason
        return copy
    }

    /// A beat of the running session.
    public func beat(at nowMs: Int64, uptime: Double) -> LastState {
        var copy = self
        copy.beatAt = max(nowMs, startedAt)
        copy.uptimeAtBeat = uptime
        return copy
    }

    private static func isCode(_ value: String, max: Int, allowDash: Bool) -> Bool {
        guard !value.isEmpty, value.utf8.count <= max else { return false }
        return value.utf8.allSatisfy { byte in
            (byte >= UInt8(ascii: "a") && byte <= UInt8(ascii: "z")) || byte == UInt8(ascii: "_")
                || (allowDash && (byte == UInt8(ascii: "-") || (byte >= UInt8(ascii: "0") && byte <= UInt8(ascii: "9"))))
        }
    }
}

/// Session rules (Android's SessionRules): the session's length and the battery floor.
public enum SessionRules {
    public static let hourMs: Int64 = 3_600_000
    public static let minuteMs: Int64 = 60_000

    public enum Limit: Equatable {
        case until(ms: Int64)
        case untilStopped
    }

    /// The session length for `limitHours` (nil: "until I stop"), or nil when the choice is not offered.
    public static func limit(_ limitHours: Int?, choices: [Int], allowUntilStopped: Bool) -> Limit? {
        guard let hours = limitHours else { return allowUntilStopped ? .untilStopped : nil }
        return choices.contains(hours) ? .until(ms: Int64(hours) * hourMs) : nil
    }

    /// Stop (or refuse to start) under the battery floor when not charging; an unknown level never stops.
    public static func batteryStops(percent: Int?, charging: Bool, floor: Int) -> Bool {
        guard let percent, (0...100).contains(percent) else { return false }
        return !charging && percent < floor
    }
}
