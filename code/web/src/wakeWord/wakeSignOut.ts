import { wakeWordPlatform } from '../platform/wakeWord';
import { clearWakeSettings } from './wakeSettings';

/*
 * Sign-out of the wake word mode (docs/design/51-wake-word.md section 3.6 step 7): stop the session (`signed_out`),
 * then delete every model, partial download and the last-state file, and forget the choices on this phone. Loaded
 * lazily by session/endSession.ts only in builds with VITE_WAKE_WORD.
 */
export async function stopWakeWordAtSignOut(): Promise<void> {
  clearWakeSettings();
  const platform = wakeWordPlatform();
  if (!platform) return;
  await platform.stop('signed_out').catch(() => undefined);
  await platform.deleteModel().catch(() => undefined);
}
