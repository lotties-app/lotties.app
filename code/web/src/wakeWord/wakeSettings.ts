import { isWakeLanguage, WAKE_CONFIGS, type WakeLanguage } from '../handsFree/wakeConfig';
import { clearWakeSoak } from './wakeSoak';

/*
 * The person's wake word choices on this phone, for one account (docs/design/51-wake-word.md sections 7 and 9): the
 * opt-in (she read the explainer and ticked both boxes), the session language, the session limit, night tones and
 * listen-only. Kept in this device's storage with the account key it belongs to: another account reads the defaults
 * (opted out), and sign-out and an account switch remove it and the soak counters (session/deviceState.ts, behind
 * VITE_WAKE_WORD). Never anything heard. Storage may be unavailable: reads then say "off".
 */

const KEY = 'lotties.wake-word.settings';

/** `app`: the wake language follows the app's language (a change stops the session and starts it again). */
export type WakeLanguageChoice = 'app' | WakeLanguage;

export interface WakeSettings {
  optedIn: boolean;
  language: WakeLanguageChoice;
  /** One of the config's `session.limitChoicesHours`, or null for "until I stop". */
  limitHours: number | null;
  night: boolean;
  listenOnly: boolean;
}

export const DEFAULT_WAKE_SETTINGS: WakeSettings = {
  optedIn: false,
  language: 'app',
  limitHours: WAKE_CONFIGS['pt-BR'].session.defaultLimitHours,
  night: false,
  listenOnly: false,
};

/** The limits the person may choose (the same in every language's config; a test keeps them equal). */
export function limitChoices(): (number | null)[] {
  const session = WAKE_CONFIGS['pt-BR'].session;
  return [...session.limitChoicesHours, ...(session.allowUntilStopped ? [null] : [])];
}

const listeners = new Set<() => void>();
let cachedText: string | null | undefined;
let cachedOwner: string | null = null;
let cached: WakeSettings = DEFAULT_WAKE_SETTINGS;

function parse(text: string | null, owner: string): WakeSettings {
  if (text === null) return DEFAULT_WAKE_SETTINGS;
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    if (value.owner !== owner) return DEFAULT_WAKE_SETTINGS;
    const limit = value.limitHours;
    return {
      optedIn: value.optedIn === true,
      language: value.language === 'app' || isWakeLanguage(value.language) ? value.language : 'app',
      limitHours:
        limit === null || (typeof limit === 'number' && limitChoices().includes(limit))
          ? (limit as number | null)
          : DEFAULT_WAKE_SETTINGS.limitHours,
      night: value.night === true,
      listenOnly: value.listenOnly === true,
    };
  } catch {
    return DEFAULT_WAKE_SETTINGS;
  }
}

function readText(): string | null {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/** The settings of `owner` (the account key) on this phone. */
export function readWakeSettings(owner: string): WakeSettings {
  const text = readText();
  if (text !== cachedText || owner !== cachedOwner) {
    cachedText = text;
    cachedOwner = owner;
    cached = parse(text, owner);
  }
  return cached;
}

export function writeWakeSettings(owner: string, next: WakeSettings): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ owner, ...next }));
  } catch {
    // Storage unavailable: the switch reads off next time.
  }
  for (const listener of listeners) listener();
}

/** Sign-out and account switch: the choices and the soak counters (wakeSoak.ts) of this phone go. */
export function clearWakeSettings(): void {
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was saved.
  }
  clearWakeSoak();
  for (const listener of listeners) listener();
}

export function subscribeWakeSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
