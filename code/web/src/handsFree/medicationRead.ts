import type { BabyRoutineDb } from '../db/database';
import { medicationsFor, prescriptionsFor } from '../db/queries';
import type { HandsFreeContext } from './handsFreeRules';
import { medicationFacts, type MedicationFacts } from './medicationFacts';

/*
 * Reads the baby's medicine facts from the local store for the wake word mode (design 51 section 18.7): the runner's
 * context and the iPhone snapshot (wakeSnapshot.ts). Read only: the caller's transaction must name the medications and
 * prescriptions tables.
 */

/** The device's local day around `now`, by its own calendar (a day of 23 or 25 hours at a daylight saving change). */
function localDayBounds(now: Date): { from: number; until: number } {
  const from = new Date(now.getTime());
  from.setHours(0, 0, 0, 0);
  const until = new Date(from.getTime());
  until.setDate(until.getDate() + 1);
  return { from: from.getTime(), until: until.getTime() };
}

/**
 * The baby's medicines and reminders at `now` (medicationFacts.ts), from the local store (design 51 section 18.7):
 * `horizonMs` 0 for the runner (planned and written at once); the iPhone snapshot asks for a horizon (wakeSnapshot.ts).
 */
export async function loadMedicationFacts(
  db: BabyRoutineDb,
  babyId: string,
  types: HandsFreeContext['types'],
  events: HandsFreeContext['events'],
  now: Date,
  horizonMs = 0,
): Promise<MedicationFacts> {
  return medicationFacts(
    {
      medications: await medicationsFor(db, babyId),
      prescriptions: await prescriptionsFor(db, babyId),
      events,
      medicationTypeIds: new Set(types.filter((t) => t.key === 'medication').map((t) => t.id)),
      // Keys the revisions with this account's database name, which the snapshot never holds.
      revisionKey: db.name,
    },
    now,
    // The device's offset at that moment, as the app's own status reads it (predictions/usePredictions.ts).
    -now.getTimezoneOffset() || 0,
    horizonMs,
    localDayBounds(now),
  );
}
