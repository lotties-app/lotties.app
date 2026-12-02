/*
 * Where the app keeps the voice check ledger on this device (docs/design/51-wake-word.md section 17.10, "check by
 * entry"): one raw text under one key, per device and cleared with the account's device state (sign-out and another
 * account signing in, session/deviceState.ts), never synced, never in the baby backup, never sent on its own. It is
 * NOT cleared when hands-free is switched off (the person may still want to share the results). The stored text is
 * only read back by voiceCheck/voiceCheckModel.ts, which validates every member (anything it does not recognise is
 * dropped).
 *
 * This file stays outside voiceCheck/ and handsFree/ on purpose, like handsFreeLastWrite.ts: the sign-out clean-up
 * imports it statically, and the app entry must never reach the hands-free or wake word code
 * (voiceLab/voiceLabSwitch.test.tsx, wakeWord/wakeWordSwitch.test.tsx).
 */

const KEY = 'lotties.voice-check.ledger';

const listeners = new Set<() => void>();

/** Every listener hears it, and one that throws never breaks the write (or the listeners after it). */
function notify(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener's own failure is its own: the ledger write stays done.
    }
  }
}

/** The stored text, or null (none, or storage unavailable). */
export function readStoredVoiceCheck(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Stores `text` (null removes it). */
export function writeStoredVoiceCheck(text: string | null): void {
  try {
    if (text === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, text);
  } catch {
    // Storage unavailable: the ledger then holds nothing (the check is optional anyway).
  }
  notify();
}

/** Forgets the whole ledger (sign-out, another account, "Clear results"). */
export function clearStoredVoiceCheck(): void {
  writeStoredVoiceCheck(null);
}

/** Calls `listener` when the stored ledger changes here or in another tab of the same origin. */
export function subscribeVoiceCheck(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== null) return;
    try {
      listener();
    } catch {
      // See notify: a listener's failure stays its own.
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}
