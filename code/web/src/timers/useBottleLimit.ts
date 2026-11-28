import { useLiveQuery } from 'dexie-react-hooks';
import { useDatabase } from '../db/DatabaseContext';
import { useFormulas } from '../db/hooks';
import type { BabyEvent, EventType } from '../db/models';
import { bottleLimit, type BottleLimit } from './bottleLimit';

/**
 * The limit of a running bottle from what this device holds (works offline): the baby's limits
 * (cached with the baby, `GET /babies`) and her formulas (synced). `null` while loading and for
 * anything but a running built-in bottle.
 */
export function useBottleLimit(
  babyId: string,
  event: BabyEvent,
  type: EventType | undefined,
): BottleLimit | null {
  const db = useDatabase();
  const baby = useLiveQuery(async () => (await db.babies.get(babyId)) ?? null, [db, babyId]);
  const formulas = useFormulas(babyId);
  // Nothing until both are read, so a label value never shows after a brief default.
  if (formulas === undefined || baby === undefined) return null;
  return bottleLimit(event, type, baby ?? undefined, formulas);
}
