import { forgetSelectedBaby } from '../baby/selectedBabyStorage';
import { clearConsentState } from '../consent/consentStorage';
import { clearCryMonitorConsent } from '../cryMonitor/monitorStorage';
import { clearDashboardState } from '../doctor/dashboardStorage';
import { clearAllLastUsed } from '../events/lastUsedValues';
import { localPushDeviceRecord } from '../notifications/pushDeviceRecord';
import { isNativeApp } from '../platform/nativeApp';
import { clearUnitSetting } from '../units/unitSettingStorage';
import { clearPromptDismissed } from '../notifications/reminderPrompt';
import { clearAllBellyDismissals } from '../now/bellyPatternDismissal';
import { bottleFollowUpDismissal } from '../now/bottleFollowUp';
import {
  diaperDirtyDismissal,
  diaperWetDismissal,
  fussyDismissal,
  overtiredDismissal,
} from '../now/dismissalStore';
import { clearAllLastSeen } from '../now/lastSeen';
import { clearAllCachedPredictions } from '../predictions/predictionsCache';
import { clearAllPinned } from '../presets/pinnedStorage';
import { clearTimeBottles } from '../presets/timeBottlesStorage';
import { clearHandsFreeLastWrite } from '../settings/handsFreeLastWrite';
import { clearStoredVoiceCheck } from '../settings/voiceCheckStorage';
import { clearVoiceTestOptIn } from '../settings/voiceTestOptIn';

/** Which account (its database name, not the raw subject) the entries below belong to. */
const ACCOUNT_KEY = 'baby-routine.account';

/**
 * Removes the account's localStorage entries: the selected baby, the cached predictions, the pinned
 * presets, the "Time bottle feedings" setting, the measurement-units choice, the last accepted consent and the policy notice seen, the doctor dashboard's remembered patients and mode, the remembered field values, the Now "last seen" times, the belly pain and fussy
 * pattern cards' "Not today" and the overtired and diaper cards' "Not now" (all keyed by baby), this device's
 * push opt-in, the reminder card's "Not now", the cry monitor's consent and the experimental voice
 * test's opt-in on this device, what hands-free last wrote (its undo) and the voice check results.
 * Device preferences such as the theme (and the cry monitor's sensitivity) are kept.
 */
export function clearAccountDeviceState(): void {
  forgetSelectedBaby();
  clearCryMonitorConsent();
  clearVoiceTestOptIn();
  clearHandsFreeLastWrite();
  // The voice check results (docs/design/51-wake-word.md section 17.10): kept at hands-free opt-out, gone with the account.
  clearStoredVoiceCheck();
  // A report file left in the app's cache by "Share results": the module is loaded only here, in the phone app.
  if (isNativeApp()) {
    void import('../voiceCheck/voiceCheckShare')
      .then(({ deleteCheckReportFiles }) => deleteCheckReportFiles())
      .catch(() => undefined);
  }
  clearDashboardState();
  clearAllCachedPredictions();
  clearAllPinned();
  clearTimeBottles();
  clearUnitSetting();
  clearConsentState();
  clearAllLastUsed();
  clearAllLastSeen();
  clearAllBellyDismissals();
  fussyDismissal.clearAll();
  overtiredDismissal.clearAll();
  diaperWetDismissal.clearAll();
  diaperDirtyDismissal.clearAll();
  bottleFollowUpDismissal.clearAll();
  localPushDeviceRecord.clear();
  clearPromptDismissed();
  // The wake word choices (docs/design/51-wake-word.md): only builds with VITE_WAKE_WORD hold that code.
  if (import.meta.env.VITE_WAKE_WORD === 'true') {
    void import('../wakeWord/wakeSettings')
      .then(({ clearWakeSettings }) => clearWakeSettings())
      .catch(() => undefined);
  }
  // The iPhone wake test build's cycle log of every account on this phone (design 51 17.11: text heard after each wake).
  if (import.meta.env.VITE_WAKE_WORD === 'true') {
    void import('../wakeWord/wakeSignOut')
      .then(({ clearWakeCycles }) => clearWakeCycles())
      .catch(() => undefined);
  }
  try {
    window.localStorage.removeItem(ACCOUNT_KEY);
  } catch {
    // Storage unavailable: nothing was saved.
  }
}

/**
 * Records `owner` (the account's database name) as the owner of the per-account localStorage entries, clearing them first
 * when they belong to another account (a different user signed in without signing out) or to an
 * unknown one (saved before this marker existed). Idempotent.
 */
export function claimDeviceState(owner: string): void {
  try {
    if (window.localStorage.getItem(ACCOUNT_KEY) === owner) return;
    clearAccountDeviceState();
    window.localStorage.setItem(ACCOUNT_KEY, owner);
  } catch {
    // Storage unavailable: there is no saved state to protect.
  }
}
