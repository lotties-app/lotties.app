import LottiesWakeCore
import UserNotifications

/// Night mode's answers shown instead of spoken (docs/design/51-wake-word.md section 18): one local notification on
/// this phone, nothing sent anywhere (no push, no server, no third party). Every answer replaces the previous one (one
/// fixed identifier), so they never stack. Quiet: no sound, passive (it never lights the screen or breaks a Focus). The
/// text is the sentence the core made for speech, under the same rules (no baby name unless `sayBabyName`, never an
/// amount); it is never kept anywhere else. Posted only when notifications are allowed; otherwise the tones are all
/// there is. Main thread.
enum WakeNotifications {
    static let identifier = "app.lotties.wake.answer"

    /// At the start of a night session: when the person never chose, ask for provisional permission (no system dialog;
    /// the notifications go quietly to the Notification Center until the person keeps or turns them off). A person who
    /// said no is never asked again here.
    static func prepare(night: Bool) {
        guard night else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard settings.authorizationStatus == .notDetermined else { return }
            center.requestAuthorization(options: [.alert, .provisional]) { _, _ in }
        }
    }

    /// Shows `text` in place of the previous wake notification, when allowed.
    static func post(_ text: String) {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let center = UNUserNotificationCenter.current()
        center.getNotificationSettings { settings in
            guard allowed(settings.authorizationStatus) else { return }
            let content = UNMutableNotificationContent()
            content.body = trimmed
            content.threadIdentifier = identifier
            content.interruptionLevel = .passive
            center.removeDeliveredNotifications(withIdentifiers: [identifier])
            center.add(UNNotificationRequest(identifier: identifier, content: content, trigger: nil)) { _ in }
        }
    }

    /// Removes the wake notification (sign-out, account switch, opt-out, consent): an answer about one account never
    /// stays on the screen of another.
    static func clear() {
        let center = UNUserNotificationCenter.current()
        center.removeDeliveredNotifications(withIdentifiers: [identifier])
        center.removePendingNotificationRequests(withIdentifiers: [identifier])
    }

    /// Whether this status lets the notification be posted.
    static func allowed(_ status: UNAuthorizationStatus) -> Bool {
        switch status {
        case .authorized, .provisional, .ephemeral: return true
        case .denied, .notDetermined: return false
        @unknown default: return false
        }
    }

    /// The stops after which the last answer must not stay on the phone.
    static func clears(after reason: StopReason) -> Bool {
        [.signedOut, .accountSwitch, .optedOut, .consentRequired].contains(reason)
    }
}
