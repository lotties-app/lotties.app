import Foundation
import UIKit

/// What the status's meters and the session read from the device: battery, charging, CPU time, the lock, the clock that
/// counts sleep. Numbers only.
enum DeviceMeters {
    static func batteryPercent() -> Int? {
        UIDevice.current.isBatteryMonitoringEnabled = true
        let level = UIDevice.current.batteryLevel
        return level < 0 ? nil : Int((level * 100).rounded())
    }

    static var charging: Bool {
        UIDevice.current.batteryState == .charging || UIDevice.current.batteryState == .full
    }

    /// CPU time of the whole app process (user and system), ms.
    static func cpuMs() -> Int64? {
        var usage = rusage()
        guard getrusage(RUSAGE_SELF, &usage) == 0 else { return nil }
        let user = Int64(usage.ru_utime.tv_sec) * 1000 + Int64(usage.ru_utime.tv_usec) / 1000
        let system = Int64(usage.ru_stime.tv_sec) * 1000 + Int64(usage.ru_stime.tv_usec) / 1000
        return user + system
    }

    /// The protected data is unavailable: locked with a passcode (unknown without one). Main thread.
    static var screenLocked: Bool? {
        !UIApplication.shared.isProtectedDataAvailable
    }

    /// Seconds since boot on a clock that goes on while the phone sleeps (Darwin's CLOCK_MONOTONIC).
    static var uptime: Double {
        Double(clock_gettime_nsec_np(CLOCK_MONOTONIC)) / 1_000_000_000
    }

    /// Epoch ms.
    static var nowMs: Int64 {
        Int64((Date().timeIntervalSince1970 * 1000).rounded())
    }
}
