import type { BabyEvent } from '../db/models';
import { getOwn } from '../util/ownProperty';

/*
 * The kind of sleep "Fell asleep" starts, pure (no i18n, no store), so the wake word core
 * (docs/design/51-wake-word.md section 17, D3) can bundle it; presets/status.ts re-exports it.
 */

const HOUR_MS = 3_600_000;
/** Sleep started within this long after a bedtime marker is the night. */
const BEDTIME_WINDOW_MS = 3 * HOUR_MS;

/**
 * Kind of the sleep timer started by "Fell asleep": `night` when a bedtime marker was logged in
 * the last 3 hours or the local time is 19:00-05:00, else `nap`.
 */
export function inferFellAsleepKind(events: readonly BabyEvent[], now: Date): 'night' | 'nap' {
  const since = now.getTime() - BEDTIME_WINDOW_MS;
  const bedtimeLogged = events.some((e) => {
    const t = Date.parse(e.startedAt);
    return (
      e.deletedAt === null &&
      getOwn(e.payload, 'kind') === 'bed_time' &&
      t >= since &&
      t <= now.getTime()
    );
  });
  const hour = now.getHours();
  return bedtimeLogged || hour >= 19 || hour < 5 ? 'night' : 'nap';
}
