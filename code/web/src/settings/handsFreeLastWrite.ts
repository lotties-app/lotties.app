/*
 * Where hands-free keeps what it last wrote on this device (docs/design/49b-hands-free-logging.md section 4,
 * rule 3), so "undo" still works within its 60 minutes after the phone closed or killed the app: ids,
 * times and the edit stamp only, never anything said. Part of the account's device state: cleared at
 * sign-out and when another account signs in (session/deviceState.ts), and when hands-free is switched
 * off (voiceTestOptIn.ts). The stored text is only read back by handsFree/lastWrite.ts, which validates
 * it (anything it does not recognise is "nothing to undo").
 *
 * This file stays outside handsFree/ on purpose: the sign-out clean-up imports it statically, and the
 * app entry must never reach the hands-free code (voiceLab/voiceLabSwitch.test.tsx).
 */

const KEY = 'lotties.hands-free.last-write';

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** The stored text, or null (none, or storage unavailable). */
export function readStoredHandsFreeWrite(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** Stores `text` (null removes it). */
export function writeStoredHandsFreeWrite(text: string | null): void {
  try {
    if (text === null) window.localStorage.removeItem(KEY);
    else window.localStorage.setItem(KEY, text);
  } catch {
    // Storage unavailable: undo then only knows what the store already shows (nothing to undo).
  }
  notify();
}

/** Forgets what hands-free last wrote (sign-out, another account, hands-free switched off). */
export function clearHandsFreeLastWrite(): void {
  writeStoredHandsFreeWrite(null);
}

/** Calls `listener` when the stored write changes here or in another tab of the same origin. */
export function subscribeHandsFreeWrite(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}
