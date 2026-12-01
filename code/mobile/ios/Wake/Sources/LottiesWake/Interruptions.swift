import AVFoundation
import UIKit

/// The system events a wake session reacts to (docs/design/51-wake-word.md D8), with the iOS 16-26 API of the release
/// toolchain (the iOS 27 life-cycle notifications wait for Xcode 27): an interruption (a call, Siri, an alarm, a
/// non-mixable audio app: no reliable cause, so all are `interrupted`) and its end, a route change, the media services
/// lost or reset, the engine's configuration change, and the app becoming active (a person's pause may end then; an
/// interruption is tried again). Codes only reach the service; nothing is logged. Main thread.
final class Interruptions {
    var onBegan: (() -> Void)?
    var onEnded: ((_ shouldResume: Bool) -> Void)?
    var onRouteChange: (() -> Void)?
    var onMediaLost: (() -> Void)?
    var onMediaReset: (() -> Void)?
    var onEngineConfigurationChange: (() -> Void)?
    var onAppActive: (() -> Void)?

    private var observers: [NSObjectProtocol] = []

    func start() {
        stop()
        let center = NotificationCenter.default
        let session = AVAudioSession.sharedInstance()
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: session, queue: .main
        ) { [weak self] note in
            guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                  let type = AVAudioSession.InterruptionType(rawValue: raw)
            else { return }
            switch type {
            case .began:
                self?.onBegan?()
            case .ended:
                let options = note.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
                self?.onEnded?(AVAudioSession.InterruptionOptions(rawValue: options).contains(.shouldResume))
            @unknown default:
                return
            }
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: session, queue: .main
        ) { [weak self] _ in self?.onRouteChange?() })
        observers.append(center.addObserver(
            forName: AVAudioSession.mediaServicesWereLostNotification, object: session, queue: .main
        ) { [weak self] _ in self?.onMediaLost?() })
        observers.append(center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: .main
        ) { [weak self] _ in self?.onMediaReset?() })
        observers.append(center.addObserver(
            forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main
        ) { [weak self] _ in self?.onEngineConfigurationChange?() })
        observers.append(center.addObserver(
            forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main
        ) { [weak self] _ in self?.onAppActive?() })
    }

    func stop() {
        let center = NotificationCenter.default
        observers.forEach { center.removeObserver($0) }
        observers = []
    }

    deinit {
        stop()
    }
}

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
