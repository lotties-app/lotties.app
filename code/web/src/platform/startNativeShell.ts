import { followBackButton } from './backButton';
import { followHandsFreeSpeakLink } from './handsFreeSpeakLink';
import { capacitorShell, type NativeShell } from './nativeShell';
import { followThemeWithSystemBars } from './systemBars';
import { followVoiceSettingsLink } from './voiceSettingsLink';

/**
 * Native-only start-up, loaded lazily by main.tsx when `isNativeApp()`. Sign-in redirects are
 * handled by the auth provider (auth/nativeAuth.ts); the bundled assets replace the service worker.
 * Android's back button walks the app's history and closes the app only at the first page. The
 * Android voice shortcuts' "connect first" link opens Settings > Voice assistants. The iPhone lock screen widget's
 * Speak link opens the hands-free page, listening once (builds with the voice lab only).
 * Returns the stop function (the app never stops it).
 */
export function startNativeShell(shell: NativeShell = capacitorShell): () => void {
  const stopBars = followThemeWithSystemBars(document.documentElement, shell.setSystemBarsStyle);
  const stopBack = followBackButton(shell);
  const stopVoice = followVoiceSettingsLink(shell);
  const stopSpeak = followHandsFreeSpeakLink(shell);
  return () => {
    stopBars();
    stopBack();
    stopVoice();
    stopSpeak();
  };
}
