import type { BabyRoutineDb } from '../db/database';
import { clearPendingInvite } from '../invite/inviteToken';
import { isNativeApp } from '../platform/nativeApp';
import { clearAccountDeviceState } from './deviceState';

/** The widget snapshot and the Siri outbox hold the account's data in the App Group container: gone with the session. */
async function wipeWidgetData(): Promise<void> {
  if (!isNativeApp()) return;
  try {
    const { nativeWidgetBridge } = await import('../widgets/widgetBridge');
    await nativeWidgetBridge.clearAll();
  } catch {
    // Best effort, like the push release: sign out anyway.
  }
}

/**
 * The wake word session stops and its models go (docs/design/51-wake-word.md section 3.6 step 7): first of all, so
 * nothing heard is written while the account's data is deleted. Only builds with VITE_WAKE_WORD hold this code.
 */
async function stopWakeWord(accountDatabaseName: string): Promise<void> {
  if (import.meta.env.VITE_WAKE_WORD !== 'true') return;
  try {
    const { stopWakeWordAtSignOut } = await import('../wakeWord/wakeSignOut');
    // The account's database name: on iOS its wake folder is deleted too (design 51 section 17, D4).
    await stopWakeWordAtSignOut(accountDatabaseName);
  } catch {
    // Best effort, like the push release: sign out anyway.
  }
}

/**
 * Removes everything the account left on this device, then ends the OIDC session (which removes
 * the stored OIDC user): the wake word session and models (in builds that have it), this device's push subscription (`releaseDevice`, while the access token
 * still works), the account's database (outbox included), its localStorage entries and an invite token still waiting
 * on the device (not in `clearAccountDeviceState`, which also runs when an account first signs in, right before the
 * invite page uses the token).
 * A failed delete (IndexedDB unavailable) does not keep the user signed in: the data stays
 * isolated in the account's own database.
 */
export async function endAccountSession(
  db: BabyRoutineDb,
  logout: () => Promise<void>,
  releaseDevice?: () => Promise<void>,
): Promise<void> {
  await stopWakeWord(db.name);
  try {
    await releaseDevice?.();
  } catch {
    // Push clean-up is best effort: sign out anyway.
  }
  try {
    await db.delete();
  } catch {
    // See above: sign out anyway.
  }
  clearAccountDeviceState();
  clearPendingInvite();
  await wipeWidgetData();
  await logout();
}
