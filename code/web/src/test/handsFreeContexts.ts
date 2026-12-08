import type { BabyEvent, BabyRole, EventPayload, EventType, Formula } from '../db/models';
import type { HandsFreeContext, LastWrite } from '../handsFree/handsFreeRules';
import type { PlanningSlice } from '../handsFree/planningSlice';
import { doseRevision, projectQueue, toldOf, type WakeQueueEntry } from '../handsFree/wakeQueue';
import { contextFromSlice } from '../handsFree/planningSlice';
import { planOnSlice } from '../handsFree/wakeRules';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { MedicationFacts } from '../handsFree/medicationFacts';
import {
  BREAST_PUMP_TYPE,
  DIAPER_TYPE,
  FEEDING_TYPE,
  MEDICATION_TYPE,
  SLEEP_TYPE,
  TUMMY_TIME_TYPE,
} from './builtInTypes';

/*
 * Synthetic hands-free logs for the wake word tests (planningSlice, wakeRules, wakeQueue): every kind of entry the
 * rules read or must ignore (running timers of every origin and person, paused ones, finished feeds of today, of
 * earlier days and of more than a week ago, bed-time markers inside and outside 3 hours, deleted and future entries,
 * notes, other timers, formulas, every state of the undo slot), at a day, an evening and a night moment.
 */

export const BABY = 'baby-1';
export const ME = 'user-me';
export const OTHER = 'user-other';
export const ACCOUNT = 'lotties-account';
export const MIN = 60_000;
export const TYPES: EventType[] = [
  FEEDING_TYPE,
  SLEEP_TYPE,
  DIAPER_TYPE,
  BREAST_PUMP_TYPE,
  TUMMY_TIME_TYPE,
];

let counter = 0;

export function entry(
  typeId: string,
  startedAt: Date,
  overrides: Partial<BabyEvent> = {},
  payload: EventPayload = {},
): BabyEvent {
  counter += 1;
  const at = startedAt.toISOString();
  return {
    id: `e-${String(counter).padStart(4, '0')}`,
    babyId: BABY,
    typeId,
    startedAt: at,
    endedAt: null,
    payload,
    notes: null,
    createdBy: OTHER,
    createdAt: at,
    updatedAt: at,
    clientUpdatedAt: at,
    deletedAt: null,
    ...overrides,
  };
}

const before = (now: Date, minutes: number) => new Date(now.getTime() - minutes * MIN);
const ended = (now: Date, minutes: number) => before(now, minutes).toISOString();

function formulas(): Formula[] {
  const base = {
    babyId: BABY,
    brand: 'Brand',
    stage: '1',
    notes: 'a note of the family',
    startedOn: '2026-11-01',
    createdBy: ME,
    createdAt: '2026-11-01T10:00:00.000Z',
    updatedAt: '2026-11-01T10:00:00.000Z',
  };
  return [
    { ...base, id: 'f-old', name: 'Old one', isCurrent: false, archived: true },
    { ...base, id: 'f-now', name: 'Stage 1', isCurrent: true, archived: false },
    { ...base, id: 'f-other', name: 'Another', isCurrent: false, archived: false },
  ];
}

export function context(
  now: Date,
  events: BabyEvent[],
  overrides: Partial<HandsFreeContext> = {},
  role: BabyRole = 'Owner',
): HandsFreeContext {
  return {
    baby: { id: BABY, role, userId: ME },
    types: TYPES,
    events,
    formulas: formulas(),
    timeBottles: false,
    now,
    account: ACCOUNT,
    last: null,
    lastStored: null,
    ...overrides,
  };
}

/** A day: a running own breastfeed, a running pump, today's bottles, older feeds, markers, deleted and future rows. */
export function busyDay(): HandsFreeContext {
  const now = new Date('2026-11-28T14:00:00');
  const diaper = entry(
    DIAPER_TYPE.id,
    before(now, 10),
    { endedAt: ended(now, 10), createdBy: null },
    { content: 'WET', via: 'handsfree' },
  );
  const events = [
    entry(
      FEEDING_TYPE.id,
      before(now, 300),
      { endedAt: ended(now, 290), notes: 'spit a bit' },
      { method: 'bottle', amount_ml: 120, drunk_ml: 100 },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 180),
      { endedAt: ended(now, 170) },
      { method: 'bottle', amount_ml: 90, formula_id: 'f-now', formula_name: 'Stage 1' },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 100),
      { endedAt: ended(now, 90), deletedAt: ended(now, 80) },
      { method: 'bottle', amount_ml: 60 },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 20),
      { createdBy: null },
      {
        method: 'breast',
        side: 'left',
        side_since: before(now, 20).toISOString(),
        via: 'handsfree',
        mood: 'vovó Rita',
      },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 2 * 24 * 60),
      { endedAt: ended(now, 2 * 24 * 60 - 15) },
      { method: 'breast', side: 'right', last_side: 'right', breast_right_seconds: 900 },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 8 * 24 * 60),
      { endedAt: ended(now, 8 * 24 * 60 - 15) },
      { method: 'breast', side: 'left' },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 26 * 60),
      { endedAt: ended(now, 26 * 60 - 10) },
      { method: 'bottle', amount_ml: 150 },
    ),
    entry(
      FEEDING_TYPE.id,
      new Date(now.getTime() + 60 * MIN),
      { endedAt: null },
      { method: 'bottle', amount_ml: 80 },
    ),
    // Dated after now by another phone's clock: the rules read it once the spoken moment passes it.
    entry(
      FEEDING_TYPE.id,
      new Date(now.getTime() + 30 * MIN),
      { endedAt: new Date(now.getTime() + 40 * MIN).toISOString() },
      { method: 'bottle', amount_ml: 70 },
    ),
    entry(SLEEP_TYPE.id, before(now, 26 * 60), { endedAt: ended(now, 25 * 60) }, { kind: 'nap' }),
    entry(SLEEP_TYPE.id, before(now, 100), { endedAt: ended(now, 100) }, { kind: 'bed_time' }),
    entry(SLEEP_TYPE.id, before(now, 300), { endedAt: ended(now, 300) }, { kind: 'bed_time' }),
    entry(
      DIAPER_TYPE.id,
      before(now, 200),
      { endedAt: ended(now, 200), notes: 'rash cream' },
      { content: 'DIRTY' },
    ),
    entry(
      BREAST_PUMP_TYPE.id,
      before(now, 15),
      {},
      { amount_left_ml: 40, note_text: 'family words' },
    ),
    entry(TUMMY_TIME_TYPE.id, before(now, 5), { endedAt: null, deletedAt: ended(now, 1) }, {}),
    diaper,
  ];
  const last: LastWrite = {
    kind: 'created',
    account: ACCOUNT,
    babyId: BABY,
    eventId: diaper.id,
    entry: 'diaper',
    at: diaper.startedAt,
    stamp: diaper.clientUpdatedAt ?? diaper.updatedAt,
  };
  return context(now, events, { last, lastStored: diaper });
}

/** An evening: someone else's running night sleep, an own night waking, a paused timed bottle of Alexa's. */
export function evening(role: BabyRole = 'Owner'): HandsFreeContext {
  const now = new Date('2026-11-28T21:30:00');
  const events = [
    entry(SLEEP_TYPE.id, before(now, 90), {}, { kind: 'night', mood: 'briga com o pai' }),
    entry(
      SLEEP_TYPE.id,
      before(now, 5),
      { createdBy: null },
      { kind: 'night_waking', via: 'handsfree' },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 30),
      {},
      { method: 'bottle', amount_ml: 150, via: 'alexa', paused_at: before(now, 10).toISOString() },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 200),
      { endedAt: ended(now, 180) },
      { method: 'breast', side: 'both', last_side: 'left' },
    ),
  ];
  return context(
    now,
    events,
    { last: { kind: 'stopped', account: ACCOUNT, babyId: BABY, at: ended(now, 40) } },
    role,
  );
}

/** A night: an own paused nap, someone else's running breastfeed, an undo slot past its 60 minutes. */
export function night(role: BabyRole = 'Owner'): HandsFreeContext {
  const now = new Date('2026-11-29T03:00:00');
  const bottle = entry(
    FEEDING_TYPE.id,
    before(now, 70),
    { endedAt: ended(now, 70), createdBy: ME },
    { method: 'bottle', amount_ml: 90, via: 'handsfree' },
  );
  const events = [
    entry(
      SLEEP_TYPE.id,
      before(now, 60),
      { createdBy: ME },
      { kind: 'nap', via: 'handsfree', paused_at: before(now, 3).toISOString() },
    ),
    entry(
      FEEDING_TYPE.id,
      before(now, 4),
      { createdBy: OTHER },
      { method: 'breast', side: 'right', side_since: before(now, 4).toISOString() },
    ),
    bottle,
  ];
  const last: LastWrite = {
    kind: 'created',
    account: ACCOUNT,
    babyId: BABY,
    eventId: bottle.id,
    entry: 'bottle',
    at: bottle.startedAt,
    stamp: bottle.updatedAt,
  };
  return context(now, events, { last, lastStored: bottle, timeBottles: true }, role);
}

/** Nothing logged at all. */
export const empty = (): HandsFreeContext => context(new Date('2026-11-28T09:00:00'), []);

/** Every log above, with every role that can or cannot write. */
export function allContexts(): [string, HandsFreeContext][] {
  return [
    ['empty', empty()],
    ['busy day', busyDay()],
    ['busy day, caregiver', { ...busyDay(), baby: { id: BABY, role: 'Caregiver', userId: ME } }],
    ['evening', evening()],
    ['evening, caregiver', evening('Caregiver')],
    ['night', night()],
    ['night, viewer', night('Viewer')],
  ];
}

/** Every command the parser can give, with every slot value. */
export const EVERY_COMMAND: HandsFreeCommand[] = [
  { kind: 'bottle', amountMl: 120, content: null },
  { kind: 'bottle', amountMl: 90, content: 'formula' },
  { kind: 'bottle', amountMl: 350, content: 'breast_milk' },
  { kind: 'nursing_start', side: null },
  { kind: 'nursing_start', side: 'left' },
  { kind: 'nursing_start', side: 'right' },
  { kind: 'nursing_stop' },
  { kind: 'sleep_start' },
  { kind: 'sleep_end' },
  { kind: 'diaper', diaper: 'wet' },
  { kind: 'diaper', diaper: 'dirty' },
  { kind: 'diaper', diaper: 'both' },
  { kind: 'ask_last_feed' },
  { kind: 'ask_milk_today' },
  { kind: 'ask_last_diaper', diaper: null },
  { kind: 'ask_last_diaper', diaper: 'wet' },
  { kind: 'ask_last_diaper', diaper: 'dirty' },
  { kind: 'ask_last_diaper', diaper: 'both' },
  { kind: 'ask_last_sleep' },
  { kind: 'undo' },
  { kind: 'pause', target: null },
  { kind: 'pause', target: 'nursing' },
  { kind: 'pause', target: 'bottle' },
  { kind: 'pause', target: 'sleep' },
  { kind: 'resume', target: null },
  { kind: 'resume', target: 'nursing' },
  { kind: 'resume', target: 'bottle' },
  { kind: 'resume', target: 'sleep' },
  { kind: 'log_medication' },
  { kind: 'ask_medication_reminder' },
];

/** The one medicine of `withMedicine` (a fixed dose: what the app's "given" copies). */
export const MEDICINE = {
  medicationId: 'med-a',
  prescriptionId: 'rx-a',
  perKg: false,
  revision: '0123456789abcdef0123456789abcdef',
  name: 'Paracetamol gotas',
  dose: { amount: 2.5, unit: 'ml' },
} as const;

/**
 * A log with the medication type and medicine facts (design 51 section 18.7): one medicine with a fixed dose, and the
 * reminder answer computed at `now` that holds for 3 hours; `facts` replaces them.
 */
export function withMedicine(
  base: HandsFreeContext = busyDay(),
  facts: Partial<MedicationFacts> = {},
): HandsFreeContext {
  const now = base.now.getTime();
  return {
    ...base,
    types: [...base.types, MEDICATION_TYPE],
    medication: {
      medicines: [{ ...MEDICINE, dose: { ...MEDICINE.dose } }],
      medicinesValid: {
        from: new Date(now - 12 * 60 * MIN).toISOString(),
        until: new Date(now + 12 * 60 * MIN).toISOString(),
      },
      reminder: {
        at: base.now.toISOString(),
        due: 1,
        nextAt: new Date(now + 2 * 60 * MIN).toISOString(),
        until: new Date(now + 2 * 60 * MIN).toISOString(),
      },
      ...facts,
    },
  };
}

/**
 * Queue entries with their `told` fingerprint filled in as the core fills it (design 51 section 17.3.4): each entry
 * without one gets the fingerprint of its command planned at its spoken moment on the slice with the entries before it
 * projected, oldest first. An entry that already has one keeps it.
 */
export function withTold(
  slice: PlanningSlice,
  entries: readonly WakeQueueEntry[],
): WakeQueueEntry[] {
  const done: WakeQueueEntry[] = [];
  for (const queued of [...entries].sort((a, b) => a.spokenAt - b.spokenAt)) {
    const projected = projectQueue(slice, done);
    const plan = planOnSlice(queued.command, projected, new Date(queued.spokenAt));
    const revision = doseRevision(plan, contextFromSlice(projected, new Date(queued.spokenAt)));
    done.push(
      queued.told
        ? queued
        : {
            ...queued,
            told: toldOf(plan, projected.events),
            ...(revision ? { revision } : {}),
          },
    );
  }
  return entries.map((queued) => done.find((d) => d.id === queued.id) as WakeQueueEntry);
}
