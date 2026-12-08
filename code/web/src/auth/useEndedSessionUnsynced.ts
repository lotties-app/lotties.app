import { useEffect, useState } from 'react';
import Dexie from 'dexie';
import { createDatabase } from '../db/database';
import { countUnsyncedMutations } from '../db/outbox';
import { readEndedSession } from './endedSession';

/**
 * A drain of the iOS wake queue still running when the session ended finishes before the count
 * (docs/design/51-wake-word.md section 17, D4; no new drain starts here: the shell, and with it a current consent, is
 * gone). Only builds with VITE_WAKE_WORD hold this code.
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
 * Unsynced changes left in the database of a session that ended (`null` while counting or when
 * unknown). The database is only read: it stays for the next sign-in of the same account.
 */
export function useEndedSessionUnsynced(): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const name = readEndedSession();
    if (!name) return;
    let cancelled = false;
    void (async () => {
      await settleWakeQueue();
      if (!(await Dexie.exists(name).catch(() => false))) return;
      const db = createDatabase(name);
      try {
        const unsynced = await countUnsyncedMutations(db);
        if (!cancelled) setCount(unsynced);
      } catch {
        // Unreadable store: the generic notice is enough.
      } finally {
        db.close();
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);
  return count;
}
