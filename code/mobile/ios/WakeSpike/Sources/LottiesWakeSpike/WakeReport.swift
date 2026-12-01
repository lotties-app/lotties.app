import LottiesWakeSpikeCore
import UIKit

/// The report ("Copy report", and the file of "Preview and share"): the build, the phone model and iOS version, the
/// app version, the state and its problem codes (missing vocabulary words included), the guided tests (per step: the
/// prompt, woke or not, the configured spelling, confidence, latency, what stage 2 did, and its details: endpointer
/// mode, segments with offsets, source and token counts, the wake's clocks), the guided test v2 (a table per attempt:
/// what was asked, what the tester says she said, the wake, what stage 2 understood with words, confidences and
/// alternatives, the yes/no round, the clip's file name, the verdict; whether its clips stay on the phone and were
/// shared), counts, and the times-and-codes log. Never audio (the guided test v2's clips leave the phone only through
/// "Share the audio"), no account, no member, no baby data, no device name. What was recognised after a wake is in it
/// for the guided test v2 always, for the first guided test's steps (and false wakes during it) only while the tester
/// had "include recognised text" on; the free listening mode never puts it in.
extension WakeSpikeController {
    func report() -> String {
        let runs = allGuidedRuns
        var lines: [String] = []
        lines.append("Lotties wake word prototype report")
        lines.append("generated \(Self.isoTime(Date()))")
        lines.append("device \(Self.deviceModel) iOS \(UIDevice.current.systemVersion)")
        lines.append("app \(Self.appVersion)")
        lines.append(contentsOf: WakeBundle.buildLines.map { "build \($0)" })
        lines.append("language \(languageCode)")
        if let started = sessionStartedAt { lines.append("session started \(Self.isoTime(started))") }
        lines.append("listened \(Self.duration(totalListenedSeconds)), state \(state.rawValue)")
        let charging = UIDevice.current.batteryState == .charging || UIDevice.current.batteryState == .full
        lines.append(
            "battery at start \(batteryAtStart.map { "\($0)%" } ?? "?"), now \(Self.batteryPercent.map { "\($0)%" } ?? "?"), charging \(charging ? "yes" : "no")")
        lines.append("beep on wake \(beepOnWake ? "on" : "off"), no interruptions from call alerts \(noInterruptionsFromAlerts ? "on" : "off")")
        lines.append(
            "speak and ask after each wake \(probeAfterWake ? "on" : "off") (\(probeUseSpeak ? "speak" : "write")), "
                + "free listening command endpoint patient, word times on")
        let codes = stateCodes
        lines.append(contentsOf: codes)
        if runs.contains(where: \.includeText) {
            lines.append(
                "NOTE: this report includes text recognised during guided test steps (the tester turned it on); "
                    + "anyone speaking nearby may be in it.")
        }
        let v2Test = guidedV2.test
        let v2Attempts = guidedV2.attempts
        if v2Test != nil || !v2Attempts.isEmpty {
            lines.append(
                "NOTE: the guided test v2 always keeps what was recognised (anyone speaking nearby may be in it); its "
                    + "audio clips are not in this report.")
        }

        lines.append("")
        lines.append(contentsOf: GuidedV2Report.lines(v2Test, v2Attempts, time: Self.isoTime))

        lines.append("")
        lines.append(contentsOf: GuidedReport.lines(runs, time: Self.isoTime))

        lines.append("")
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
        // The T10 probe (design 51 section 17.4, P0): what the phone reported; whether a person heard it is the
        // tester's own note.
        lines.append(contentsOf: ProbeSummary.lines(log.entries.map {
            ProbeSummary.Entry(code: $0.code, lang: $0.lang, ok: $0.ok, detail: $0.detail)
        }))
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

        lines.append("")
        lines.append("---- guided test as JSON (lotties-wake-guided 1) ----")
        let meta = reportMeta
        lines.append(GuidedReport.json(runs, meta: meta, codes: codes))
        if v2Test != nil || !v2Attempts.isEmpty {
            lines.append("")
            lines.append("---- guided test v2 as JSON (\(V2Test.formatName) \(V2Test.formatVersion)) ----")
            lines.append(GuidedV2Report.json(v2Test, v2Attempts, meta: meta))
        }
        return lines.joined(separator: "\n")
    }

    /// The state and its problem codes: stage 2's mode, words missing from the model (wake words stop listening;
    /// command words switch stage 2 to free-form), and the last problem the log recorded.
    var stateCodes: [String] {
        var lines = ["state \(state.rawValue), command mode \(commandMode)"]
        if state == .modelProblem, !missingWords.isEmpty {
            lines.append("wake words missing from the model: \(missingWords.joined(separator: " "))")
        }
        if !commandWordsMissing.isEmpty {
            lines.append("command words missing from the model: \(commandWordsMissing.joined(separator: " "))")
        }
        let problems: Set<String> = [
            "bundle_missing", "mic_denied", "model_words_missing", "model_load_failed", "audio_start_failed",
            "command_words_missing", "probe_words_missing",
        ]
        if let last = log.entries.last(where: { problems.contains($0.code) }) {
            lines.append(
                "last problem \(Self.isoTime(last.at)) \(last.code) \(last.lang ?? "-") \(last.detail ?? "")"
                    .trimmingCharacters(in: .whitespaces))
        }
        return lines
    }

    static func duration(_ seconds: TimeInterval) -> String {
        let total = Int(seconds)
        return String(format: "%d:%02d:%02d", total / 3600, (total % 3600) / 60, total % 60)
    }

    /// Marketing version and build number (for example 1.4.0 (62.2)).
    static var appVersion: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(version) (\(build))"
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

/// The report file handed to the share sheet: in the app's temporary folder, complete file protection, deleted when
/// the share sheet closes, when the screen closes and at the next launch (in case the app ended in between).
enum WakeShareFile {
    static var directory: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("LottiesWakeSpikeShare", isDirectory: true)
    }

    static func write(_ text: String) throws -> URL {
        delete()
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.dateFormat = "yyyyMMdd-HHmmss"
        let url = directory.appendingPathComponent("lotties-wake-report-\(formatter.string(from: Date())).txt")
        try Data(text.utf8).write(to: url, options: [.atomic, .completeFileProtection])
        return url
    }

    static func delete() {
        try? FileManager.default.removeItem(at: directory)
    }
}
