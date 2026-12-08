import type { BabyEvent, Medication, Prescription } from '../db/models';
import {
  calculateMedicationStatus,
  coversDay,
  dosesFromEvents,
  HISTORY_LOOK_BACK_MS,
  isActive,
  localDay,
  type MedicationDose,
  type MedicationStatus,
} from '../medications/statusCalculator';
import { sha256Hex } from '../session/sha256';

/*
 * What the wake word mode knows of the baby's medicines (docs/design/51-wake-word.md section 18.7), read from the local
 * store by the page: the medicines with a prescription active on the baby's local today (for "dei o remédio", which logs
 * only when there is exactly one) and the family's own reminders as the app computes them (medications/statusCalculator.ts,
 * the offline mirror of the API's MedicationStatusCalculator, no weight: never a suggested dose). Pure: the caller passes
 * the rows, the clock and the UTC offset. The iPhone snapshot keeps only the ids, the per-kg flag and the reminder facts
 * (planningSlice.ts): never a name, an amount, a unit, a schedule or an interval.
 */

/** A medicine with a prescription active on the local today. */
export interface WakeMedicine {
  medicationId: string;
  prescriptionId: string;
  /** The dose is per kg of body weight: the app computes it and asks, so the wake mode never logs it. */
  perKg: boolean;
  /** As the family registered it (the page only; never in the snapshot): copied into the dose as the app does. */
  name?: string;
  /** The prescribed dose (the page only; never in the snapshot): copied into the dose as the app does. */
  dose?: { amount: number; unit: string };
  /**
   * An opaque revision of what a dose copies (the prescription's dose and the medicine's name, keyed by a value of this
   * account that never leaves the page): a queued dose is written only while it is the same (wakeQueue.ts `drainCheck`).
   * Never a name, an amount or a unit, and not guessable from the snapshot alone.
   */
  revision: string;
}

/**
 * The reminder answer as the app computes it at `at` (UTC ISO): how many of the family's scheduled doses are due and the
 * next scheduled time within `REMINDER_HORIZON_MS` (null: none in it). It holds until `until` (exclusive; null: only at
 * `at`), the first moment the answer could differ by time alone; a dose logged after `at` also ends it.
 */
export interface ReminderFacts {
  at: string;
  due: number;
  nextAt: string | null;
  until: string | null;
}

export interface MedicationFacts {
  medicines: WakeMedicine[];
  /**
   * When `medicines` holds (UTC ISO, `from` inclusive, `until` exclusive): the local day it was read on, since which
   * prescriptions are active depends on the calendar day only (start and end dates). Outside it a dose is refused
   * (`medicines_unknown`): the phone never says "logged" for what the drain would drop.
   */
  medicinesValid: { from: string; until: string } | null;
  reminder: ReminderFacts | null;
}

/** The reminder answer names the next time only within this (a 24-hour time is unambiguous inside it). */
export const REMINDER_HORIZON_MS = 12 * 60 * 60_000;

/** How far ahead the snapshot's reminder answer is checked, minute by minute (the locked phone answers from it). */
export const SNAPSHOT_REMINDER_HORIZON_MS = 12 * 60 * 60_000;

const STEP_MS = 60_000;
const HOUR_MS = 3_600_000;

/** A reminder is due now: overdue, or a part of the day open without a dose (the API's `IsReminderDue`). */
function reminderDue(status: MedicationStatus): boolean {
  return (
    status.overdueByMinutes !== null ||
    (status.dayParts?.parts.some((p) => p.state === 'due') ?? false)
  );
}

/** The next scheduled time after `now`: a time of day or every N hours, or a part of the day (`NextReminderAfter`). */
function nextReminderAfter(status: MedicationStatus, now: number): number | null {
  const scheduled =
    status.nextScheduledAt && status.nextScheduledAt.getTime() > now
      ? status.nextScheduledAt.getTime()
      : null;
  const parts = (status.dayParts?.parts ?? [])
    .filter((slot) => slot.state === 'upcoming')
    .map((slot) => (slot.reminderAt ?? slot.start).getTime())
    .filter((at) => at > now)
    .sort((a, b) => a - b);
  const part = parts[0] ?? null;
  if (scheduled === null) return part;
  if (part === null) return scheduled;
  return Math.min(scheduled, part);
}

interface ReminderInput {
  prescriptions: readonly Prescription[];
  doses: readonly MedicationDose[];
  utcOffsetMinutes: number;
}

function answerAt(input: ReminderInput, now: number): { due: number; nextAt: number | null } {
  const statuses = calculateMedicationStatus({
    prescriptions: input.prescriptions,
    doses: input.doses,
    now: new Date(now),
    utcOffsetMinutes: input.utcOffsetMinutes,
    weight: null,
  });
  const due = statuses.filter(reminderDue).length;
  const next = statuses
    .map((status) => nextReminderAfter(status, now))
    .filter((at): at is number => at !== null)
    .sort((a, b) => a - b)[0];
  return { due, nextAt: next !== undefined && next - now <= REMINDER_HORIZON_MS ? next : null };
}

/**
 * The reminder answer at `at`, and (with `horizonMs`) the first minute it changes by time alone: sampled every minute;
 * `until` is the last minute known to give the same answer, never past the next scheduled time.
 */
export function reminderFacts(input: ReminderInput, at: number, horizonMs = 0): ReminderFacts {
  const first = answerAt(input, at);
  let until: number | null = null;
  if (horizonMs > 0) {
    let lastSame = at;
    let changedAt: number | null = null;
    for (let t = at + STEP_MS; t <= at + horizonMs; t += STEP_MS) {
      const answer = answerAt(input, t);
      if (answer.due !== first.due || answer.nextAt !== first.nextAt) {
        changedAt = t;
        break;
      }
      lastSame = t;
    }
    // Exclusive. The answer changes at its next time itself (that time is then no longer "next"): when the first
    // different sample is at or after it, the answer holds up to it; otherwise up to the last sample that agreed.
    const next = first.nextAt;
    until = next !== null && (changedAt === null || changedAt >= next) ? next : lastSame + 1;
    if (next !== null) until = Math.min(until, next);
  }
  return {
    at: new Date(at).toISOString(),
    due: first.due,
    nextAt: first.nextAt === null ? null : new Date(first.nextAt).toISOString(),
    until: until === null ? null : new Date(until).toISOString(),
  };
}

export interface MedicationRows {
  medications: readonly Medication[];
  /** Not deleted (db/queries.ts `prescriptionsFor`). */
  prescriptions: readonly Prescription[];
  /** The baby's events (the doses are read from its medication entries). */
  events: readonly BabyEvent[];
  /** The ids of the event types with key `medication`. */
  medicationTypeIds: ReadonlySet<string>;
  /** Keys the medicines' revisions (the page passes its local database name, never in the snapshot); default empty. */
  revisionKey?: string;
}

const DAY_MS = 24 * HOUR_MS;

/** The revision of what a dose of `p` copies (`WakeMedicine.revision`). */
function revisionOf(key: string, p: Prescription, name: string): string {
  const copied = [
    p.id,
    p.medicationId,
    name,
    p.dose.amount,
    p.dose.unit,
    p.dose.perKg,
    p.dose.roundingStep,
  ];
  return sha256Hex(`${key}\u0000${JSON.stringify(copied)}`).slice(0, 32);
}

/**
 * The medicine facts at `now` (`utcOffsetMinutes`: the device's offset then). `horizonMs` 0 (the live plan and the drain:
 * the answer holds only at `now`) or `SNAPSHOT_REMINDER_HORIZON_MS` (the iPhone snapshot, answered later while locked).
 * The doses are those the app's own status reads (the last `HISTORY_LOOK_BACK_MS`, from the hour).
 */
export function medicationFacts(
  rows: MedicationRows,
  now: Date,
  utcOffsetMinutes: number,
  horizonMs = 0,
  /** The local day's bounds as the device's calendar gives them (daylight saving); default from the offset. */
  day?: { from: number; until: number },
): MedicationFacts {
  const today = localDay(now, utcOffsetMinutes);
  const from = day?.from ?? Date.parse(`${today}T00:00:00.000Z`) - utcOffsetMinutes * 60_000;
  const dayUntil = day?.until ?? from + DAY_MS;
  const names = new Map(rows.medications.map((m) => [m.id, m.name]));
  const active = rows.prescriptions.filter((p) => p.deletedAt === null);
  const medicines: WakeMedicine[] = active
    .filter((p) => isActive(p) && coversDay(p, today) && names.has(p.medicationId))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((p) => ({
      medicationId: p.medicationId,
      prescriptionId: p.id,
      perKg: p.dose.perKg,
      name: names.get(p.medicationId) as string,
      dose: { amount: p.dose.amount, unit: p.dose.unit },
      revision: revisionOf(rows.revisionKey ?? '', p, names.get(p.medicationId) as string),
    }));
  const since = Math.floor((now.getTime() - HISTORY_LOOK_BACK_MS) / HOUR_MS) * HOUR_MS;
  const doses = dosesFromEvents(
    rows.events.filter((e) => Date.parse(e.startedAt) >= since),
    rows.medicationTypeIds,
  );
  const reminder = reminderFacts(
    { prescriptions: active, doses, utcOffsetMinutes },
    now.getTime(),
    horizonMs,
  );
  return {
    medicines,
    medicinesValid: { from: new Date(from).toISOString(), until: new Date(dayUntil).toISOString() },
    reminder,
  };
}
