import type { WakeLanguage, WakePhase } from '../platform/wakeWordTypes';

/*
 * Whether a wake word session of this account is running on this phone, for the rest of the app (memory only): the
 * tap-to-Speak button stays off while it runs, so it never fights the service for the microphone (design 51 section
 * 8, T4). Written only by the wake host; read through a lazy import, so a build without VITE_WAKE_WORD never holds it.
 */

export interface WakeActivity {
  active: boolean;
  language: WakeLanguage | null;
  /** What the person says to wake the phone in that language ("lótis", "Lotties"), for the Speak button's hint. */
  word: string | null;
}

const IDLE: WakeActivity = { active: false, language: null, word: null };
let current: WakeActivity = IDLE;
const listeners = new Set<() => void>();

/** The phases in which the microphone belongs to the wake service (or will, for `starting`). */
export function phaseHoldsMicrophone(phase: WakePhase): boolean {
  return phase !== 'off' && phase !== 'stopped';
}

export function readWakeActivity(): WakeActivity {
  return current;
}

export function publishWakeActivity(next: WakeActivity): void {
  if (next.active === current.active && next.language === current.language) return;
  current = next.active ? next : IDLE;
  for (const listener of listeners) listener();
}

export function subscribeWakeActivity(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
