import { isNativeApp, nativePlatform } from '../platform/nativeApp';

/*
 * The wake word mode's build switch (docs/design/51-wake-word.md section 8, T4), the VITE_VOICE_LAB pattern: off unless
 * the build sets VITE_WAKE_WORD=true, and not set in code/web/.env.native, so no build of the app carries it today.
 * Off, the app has no wake host in the shell, no Settings choice, no wake tab on the voice commands page and no clean-up
 * code: every reach into wakeWord/ sits behind the inline comparison, so the build drops the chunks
 * (wakeWordSwitch.test.tsx). Even on, the mode is offered only inside the Android and iOS apps (T10, design 51 section
 * 17) and only when native reports the service (an Android build with LOTTIES_WAKE_WORD=true, the iOS wake build);
 * never on the web.
 */

/** The build-time variable that turns the wake word mode on. */
export const WAKE_WORD_FLAG = 'VITE_WAKE_WORD';

/** Whether these build values turn the wake word mode on (only the exact value `true`). */
export function wakeWordFlagOn(env: Readonly<Record<string, unknown>>): boolean {
  return env[WAKE_WORD_FLAG] === 'true';
}

/** Whether this build has the wake word mode. */
export function wakeWordEnabled(): boolean {
  return import.meta.env.VITE_WAKE_WORD === 'true';
}

/** Whether the mode may be offered here: a build with it, inside the Android or iOS app (native decides the rest). */
export function wakeWordOffered(): boolean {
  const platform = nativePlatform();
  return wakeWordEnabled() && isNativeApp() && (platform === 'android' || platform === 'ios');
}
