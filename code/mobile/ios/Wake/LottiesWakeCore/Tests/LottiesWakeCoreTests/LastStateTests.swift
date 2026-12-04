import Foundation
import XCTest
@testable import LottiesWakeCore

/// `last-state.json` (17.3.4) and the session rules: a stop written, a kill, a reboot; times and codes only.
final class LastStateTests: XCTestCase {
    private let key = "a0123456789abcdef0123456789abcdef01234567"
    private let session = "0f8fad5b-d9cb-469f-a165-70867728950e"

    private func running(beatAt: Int64 = 1_764_561_060_000, uptime: Double = 3_600) -> LastState {
        LastState(
            running: true, sessionId: session, accountKey: key, startedAt: 1_764_561_000_000, beatAt: beatAt,
            uptimeAtBeat: uptime)
    }

    func testRoundTripsTheDesignsFormat() throws {
        let state = running()
        let text = state.encode()
        XCTAssertEqual(
            text,
            #"{"format":"lotties-wake-last-state","version":1,"running":true,"sessionId":"\#(session)","accountKey":"\#(key)","startedAt":1764561000000,"beatAt":1764561060000,"uptimeAtBeat":3600,"stoppedAt":null,"reason":null}"#)
        XCTAssertEqual(LastState.decode(text), state)
        let stopped = state.stopped(at: 1_764_561_090_000, reason: "voice")
        XCTAssertEqual(LastState.decode(stopped.encode()), stopped)
        XCTAssertNil(LastState.decode(nil))
        XCTAssertNil(LastState.decode("{}"))
        XCTAssertNil(LastState.decode(text.replacingOccurrences(of: "\"version\":1", with: "\"version\":2")))
        XCTAssertNil(LastState.decode(text.replacingOccurrences(of: key, with: "me@example.com")))
    }

    func testAReasonThatIsNotACodeIsDropped() {
        let odd = running().stopped(at: 1_764_561_090_000, reason: "Not A Code!")
        XCTAssertNil(LastState.decode(odd.encode())?.reason)
    }

    func testHowTheLastSessionEnded() {
        let now: Int64 = 1_764_600_000_000
        // Stopped by itself.
        let stopped = running().stopped(at: 1_764_561_090_000, reason: "limit")
        XCTAssertEqual(stopped.lastStop(nowMs: now, uptimeNow: 50_000).reason, "limit")
        XCTAssertEqual(stopped.lastStop(nowMs: now, uptimeNow: 50_000).stoppedAt, 1_764_561_090_000)
        // No stop written, the phone up since before the beat: killed, at the last beat.
        let killed = running().lastStop(nowMs: now, uptimeNow: 50_000)
        XCTAssertEqual(killed.reason, "killed")
        XCTAssertEqual(killed.stoppedAt, 1_764_561_060_000)
        // The uptime went back: rebooted.
        XCTAssertEqual(running(uptime: 3_600).lastStop(nowMs: now, uptimeNow: 120).reason, "reboot")
        // The boot is after the beat (the clock counts sleep): rebooted, even with a larger uptime.
        XCTAssertEqual(running(uptime: 10).lastStop(nowMs: now, uptimeNow: 3_000).reason, "reboot")
    }

    func testSessionRules() {
        XCTAssertEqual(SessionRules.limit(nil, choices: [2, 4], allowUntilStopped: true), .untilStopped)
        XCTAssertNil(SessionRules.limit(nil, choices: [2, 4], allowUntilStopped: false))
        XCTAssertEqual(SessionRules.limit(2, choices: [2, 4], allowUntilStopped: true), .until(ms: 7_200_000))
        XCTAssertNil(SessionRules.limit(3, choices: [2, 4], allowUntilStopped: true))
        XCTAssertTrue(SessionRules.batteryStops(percent: 14, charging: false, floor: 15))
        XCTAssertFalse(SessionRules.batteryStops(percent: 14, charging: true, floor: 15))
        XCTAssertFalse(SessionRules.batteryStops(percent: 15, charging: false, floor: 15))
        XCTAssertFalse(SessionRules.batteryStops(percent: nil, charging: false, floor: 15))
    }
}
