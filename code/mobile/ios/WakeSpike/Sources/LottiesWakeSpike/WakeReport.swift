import UIKit

/// "Copy report": times, codes, the configured wake spellings that fired, confidences and counts, plus the build and
/// phone model. Never what was said after a wake (the command text), never audio, no account or baby data.
extension WakeSpikeController {
    func report() -> String {
        var lines: [String] = []
        lines.append("Lotties wake word prototype report")
        lines.append("generated \(Self.isoTime(Date()))")
        lines.append("device \(Self.deviceModel) iOS \(UIDevice.current.systemVersion)")
        lines.append(contentsOf: WakeBundle.buildLines.map { "build \($0)" })
        lines.append("language \(languageCode)")
        if let started = sessionStartedAt { lines.append("session started \(Self.isoTime(started))") }
        lines.append("listened \(Self.duration(totalListenedSeconds)), state \(state.rawValue)")
        let charging = UIDevice.current.batteryState == .charging || UIDevice.current.batteryState == .full
        lines.append(
            "battery at start \(batteryAtStart.map { "\($0)%" } ?? "?"), now \(Self.batteryPercent.map { "\($0)%" } ?? "?"), charging \(charging ? "yes" : "no")")
        lines.append("beep on wake \(beepOnWake ? "on" : "off"), no interruptions from call alerts \(noInterruptionsFromAlerts ? "on" : "off")")

        let wakeEntries = log.entries.filter { $0.code == "wake" }
        lines.append("wakes in the log: \(wakeEntries.count)")
        let bySpelling = Dictionary(grouping: wakeEntries) { $0.phrase ?? "?" }
        for (spelling, entries) in bySpelling.sorted(by: { $0.key < $1.key }) {
            let confidences = entries.compactMap(\.conf)
            let minimum = confidences.min().map { String(format: "%.2f", $0) } ?? "?"
            let mean = confidences.isEmpty ? "?" : String(format: "%.2f", confidences.reduce(0, +) / Double(confidences.count))
            lines.append("  \(spelling): \(entries.count) (confidence min \(minimum), mean \(mean))")
        }
        let commandEntries = log.entries.filter { $0.code == "command_end" }
        let withText = commandEntries.filter { $0.ok == true }.count
        lines.append("after a wake: \(commandEntries.count) (something recognised \(withText), nothing \(commandEntries.count - withText))")
        let counts = ["interruption_began", "interruption_ended", "screen_locked", "app_background", "alive"]
            .map { code in "\(code) \(log.entries.filter { $0.code == code }.count)" }
        lines.append(counts.joined(separator: ", "))
        let resumes = log.entries.filter { $0.code == "resume" }
        lines.append("resume ok \(resumes.filter { $0.ok == true }.count), failed \(resumes.filter { $0.ok == false }.count)")
        lines.append("")
        lines.append("log (time code lang spelling conf ok detail battery app):")
        for entry in log.entries {
            let fields: [String?] = [
                Self.isoTime(entry.at), entry.code, entry.lang, entry.phrase,
                entry.conf.map { String(format: "%.2f", $0) }, entry.ok.map { $0 ? "ok" : "no" }, entry.detail,
                entry.battery.map { "\($0)%" }, entry.app,
            ]
            lines.append(fields.map { $0 ?? "-" }.joined(separator: " | "))
        }
        return lines.joined(separator: "\n")
    }

    static func duration(_ seconds: TimeInterval) -> String {
        let total = Int(seconds)
        return String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
    }

    static var deviceModel: String {
        var info = utsname()
        uname(&info)
        let bytes = Mirror(reflecting: info.machine).children.compactMap { $0.value as? Int8 }
            .prefix { $0 != 0 }
            .map { UInt8(bitPattern: $0) }
        return String(decoding: bytes, as: UTF8.self)
    }
}
