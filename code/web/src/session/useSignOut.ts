import { useQueryClient } from '@tanstack/react-query';
import { useApiClient } from '../api/ApiClientContext';
import { useAuth } from '../auth/useAuth';
import { useDatabase } from '../db/DatabaseContext';
import { countUnsyncedMutations } from '../db/outbox';
import { releaseThisDevice } from '../notifications/pushActions';
import { useSyncEngine } from '../sync/SyncEngineContext';
import { useAccountSession } from './AccountSessionContext';
import { endAccountSession } from './endSession';

/**
 * The iOS wake queue is drained before the outbox is counted (docs/design/51-wake-word.md section 17, D4), so a
 * command said with the phone locked is pushed with the rest or counted in the warning. Only builds with
 * VITE_WAKE_WORD hold this code.
 */
async function settleWakeQueue(): Promise<void> {
  if (import.meta.env.VITE_WAKE_WORD !== 'true') return;
  try {
    const { settleWakeQueue: settle } = await import('../wakeWord/iosQueueHost');
    await settle();
  } catch {
    // Best effort: count what the outbox holds.
  }
}

/**
 * Sign-out that leaves nothing of the account on the device: stops sync, drops cached server
 * state, deletes the account's database and localStorage entries, then ends the OIDC session.
 * Check `countUnsynced` first: changes still in the outbox are lost.
 */
export function useSignOut() {
  const db = useDatabase();
  const engine = useSyncEngine();
  const { logout } = useAuth();
  const queryClient = useQueryClient();
  const session = useAccountSession();
  const api = useApiClient();

  const signOut = async () => {
    engine.stop();
    await engine.whenIdle();
    queryClient.clear();
    await (session ? session.end() : endAccountSession(db, logout, releaseThisDevice(api)));
  };

  return {
    signOut,
    /** Pending plus dead-lettered changes (all lost on sign-out). */
    countUnsynced: async () => {
      await settleWakeQueue();
      return countUnsyncedMutations(db);
    },
  };
}
