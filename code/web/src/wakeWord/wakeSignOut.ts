import { isWakeQueuePlatform } from '../platform/wakeWordTypes';
import { wakeWordPlatform } from '../platform/wakeWord';
import { closeWakeAccount } from './iosQueueHost';
import { wakeAccountKey } from './wakeHost';
import { clearWakeSettings } from './wakeSettings';

/*
 * Sign-out of the wake word mode (docs/design/51-wake-word.md section 3.6 step 7): stop the session (`signed_out`),
 * then delete every model, partial download and the last-state file, and forget the choices on this phone. On iOS
 * (section 17, D4) this account's folder (snapshot and queue) goes too, after the snapshot writes under way (none can
 * follow the deletion). The queue was drained before the unsynced count (useSignOut's `settleWakeQueue`, which also
 * stopped the session, so nothing was queued after); the paths that sign out without counting are the consent
 * screen's decline (no current consent: deleted without a drain, as D4 intends) and the account deletion. Loaded
 * lazily by session/endSession.ts only in builds with VITE_WAKE_WORD.
 */
/**
 * Deletes every account's cycle log on this iPhone (the wake test build's log of what was heard after each wake,
 * design 51 17.11): the device-state clean-up when another account takes this phone. Android keeps none. Never
 * rejects.
 */
export async function clearWakeCycles(): Promise<void> {
  const platform = wakeWordPlatform();
  if (!isWakeQueuePlatform(platform)) return;
  await platform.clearCycles().catch(() => undefined);
}

export async function stopWakeWordAtSignOut(accountDatabaseName?: string): Promise<void> {
  // First: with the choices gone the mode is off, so no snapshot is written from here on.
  clearWakeSettings();
  const platform = wakeWordPlatform();
  if (!platform) return;
  await platform.stop('signed_out').catch(() => undefined);
  if (isWakeQueuePlatform(platform) && accountDatabaseName) {
    const key = wakeAccountKey(accountDatabaseName);
    await closeWakeAccount(key);
    await platform.clearAccount(key).catch(() => undefined);
  }
  await platform.deleteModel().catch(() => undefined);
}
