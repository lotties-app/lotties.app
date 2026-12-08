import type {
  BabyEvent,
  BabyRole,
  EventFieldDefinition,
  EventPayload,
  EventType,
  Formula,
} from '../db/models';
import { currentFormula } from '../formulas/formulaModel';
import { DAY_MS, HOUR_MS, pastLiveEvents, typeForKey } from '../now/eventFacts';
import { isNursingEvent } from '../now/nursingFacts';
import { PAUSE_KEYS } from '../timers/pauseMath';
import type { UnitSystem } from '../units/system';
import { getOwn } from '../util/ownProperty';
import type { EntryKind, HandsFreeContext, LastWrite } from './handsFreeRules';
import type { ReminderFacts } from './medicationFacts';

/*
 * The snapshot the native core plans on while the phone is locked (docs/design/51-wake-word.md section 3.3): of the
 * hands-free context, only what the rules read, so `hands-free-snapshot.json` holds as little as the rules allow.
 * Pure. Kept: the baby's id, role and the person's id; the built-in kinds the rules use (feeding, sleep, diaper); the
 * running events (a timer the rules do not touch keeps only its pause state); the last feed; today's finished
 * bottles; feeds and sleeps dated after now (another phone's clock); the last finished breastfeed of the last 7 days;
 * the bed-time markers of the last 3 hours (the sleep kind reads them); the newest past diaper of each stored kind and the
 * newest past sleep (nap or night: the last-diaper and last-sleep questions); entries of those kinds created in the last 2
 * minutes (the repeat check reads them); the undo slot and the entry it names; the
 * current formula (its id and name go into a bottle); "Time bottle feedings"; the unit system and whether the core
 * consent is current. Of the medicines (design 51 section 18.7): the ids of the prescriptions active today, whether
 * each is dosed per kg and an opaque revision of what a dose copies, the local day that list holds for, the reminder answer the page computed (due count, next time, until when it holds), and the
 * doses created in the last 2 minutes or dated after now, as ids only; never a medicine's name, an amount, a unit, a
 * schedule or an interval (`withoutMedicineDetails`). Never a note or the family's words (`FREE_TEXT_KEYS`: a plan on the slice equals the real one
 * apart from them), another kind of entry, an older entry, another formula or anything about other members. The guard
 * test (planningSlice.test.ts) runs every vector on the full context and on the slice and requires the same plan.
 */

export const PLANNING_SLICE_VERSION = 2;

/** The bed-time look-back of the sleep kind (presets/status.ts inferFellAsleepKind). */
const BEDTIME_WINDOW_MS = 3 * HOUR_MS;
/** The side look-back of a nursing start (handsFreeRules.ts planNursingStart). */
const NURSING_SIDE_WINDOW_MS = 7 * DAY_MS;
/**
 * Entries of the rules' kinds created this recently before now are kept: the repeat check (wakeRules.ts `recentTwin`,
 * `TWIN_WINDOW_MS`, at most this long) reads them; planningSlice.test.ts keeps the two equal.
 */
export const RECENT_CREATED_MS = 2 * 60_000;
/** The kinds the rules plan on. */
const RULE_KINDS: ReadonlySet<string> = new Set(['feeding', 'sleep', 'diaper', 'medication']);

/**
 * What the slice keeps of the medicines (design 51 section 18.7): ids, the per-kg flag, the opaque revision, the local
 * day the list holds for (null only with no medicine), the reminder answer.
 */
export interface SliceMedication {
  medicines: { medicationId: string; prescriptionId: string; perKg: boolean; revision: string }[];
  medicinesValid: { from: string; until: string } | null;
  reminder: ReminderFacts | null;
}

export interface PlanningSlice {
  version: typeof PLANNING_SLICE_VERSION;
  account: HandsFreeContext['account'];
  baby: HandsFreeContext['baby'];
  types: EventType[];
  events: BabyEvent[];
  formulas: Formula[];
  timeBottles: boolean;
  last: HandsFreeContext['last'];
  lastStored: BabyEvent | null;
  units: UnitSystem;
  /** The person has a current core consent: otherwise nothing is planned (design 38). */
  consentOk: boolean;
  /** The medicines without their names or doses, and the reminder answer (design 51 section 18.7). */
  medication: SliceMedication;
}

/** The members of a slice, in order: nothing else is ever written to the snapshot. */
export const PLANNING_SLICE_KEYS: readonly (keyof PlanningSlice)[] = [
  'version',
  'account',
  'baby',
  'types',
  'events',
  'formulas',
  'timeBottles',
  'last',
  'lastStored',
  'units',
  'consentOk',
  'medication',
];

const isRunning = (event: BabyEvent) => event.endedAt === null && event.deletedAt === null;

/** The events the rules can read at `now`, in their stored order (ties keep their order, so a sort picks the same). */
function eventsTheRulesRead(context: HandsFreeContext): BabyEvent[] {
  const now = context.now.getTime();
  const feedingId = typeForKey(context.types, 'feeding')?.id;
  const sleepId = typeForKey(context.types, 'sleep')?.id;
  const diaperId = typeForKey(context.types, 'diaper')?.id;
  const medicationId = typeForKey(context.types, 'medication')?.id;
  const isSleepSession = (e: BabyEvent) => {
    const kind = getOwn(e.payload, 'kind');
    return kind === undefined || kind === null || kind === 'nap' || kind === 'night';
  };
  const latestStart = (events: readonly BabyEvent[]) =>
    events.reduce<string | null>(
      (max, e) => (max === null || e.startedAt > max ? e.startedAt : max),
      null,
    );
  const feeds = pastLiveEvents(context.events, context.now).filter((e) => e.typeId === feedingId);
  const lastFeedAt = latestStart(feeds);
  const nursings = context.events.filter(
    (e) =>
      e.endedAt !== null &&
      Date.parse(e.startedAt) >= now - NURSING_SIDE_WINDOW_MS &&
      isNursingEvent(e, feedingId),
  );
  const lastNursingAt = latestStart(nursings);
  const dayStart = new Date(
    context.now.getFullYear(),
    context.now.getMonth(),
    context.now.getDate(),
  ).getTime();
  const isBedTime = (e: BabyEvent) => {
    const t = Date.parse(e.startedAt);
    return (
      e.typeId === sleepId &&
      e.deletedAt === null &&
      getOwn(e.payload, 'kind') === 'bed_time' &&
      t >= now - BEDTIME_WINDOW_MS &&
      t <= now
    );
  };
  // The two questions of design 51 section 18: the newest past diaper of each stored kind (any question about a kind
  // reads one of them) and the newest past sleep timer (nap or night).
  const past = pastLiveEvents(context.events, context.now);
  const diapers = past.filter((e) => e.typeId === diaperId);
  const newestDiaperOf = new Map<string, string>();
  for (const e of diapers) {
    const content = String(getOwn(e.payload, 'content') ?? '');
    const seen = newestDiaperOf.get(content);
    if (seen === undefined || e.startedAt > seen) newestDiaperOf.set(content, e.startedAt);
  }
  const isNewestDiaper = (e: BabyEvent) =>
    diapers.includes(e) &&
    newestDiaperOf.get(String(getOwn(e.payload, 'content') ?? '')) === e.startedAt;
  const sleeps = past.filter((e) => e.typeId === sleepId && isSleepSession(e));
  const lastSleepAt = latestStart(sleeps);
  const keep = (e: BabyEvent) =>
    isRunning(e) ||
    isNewestDiaper(e) ||
    (sleeps.includes(e) && e.startedAt === lastSleepAt) ||
    (feeds.includes(e) && e.startedAt === lastFeedAt) ||
    (feeds.includes(e) &&
      e.endedAt !== null &&
      Date.parse(e.startedAt) >= dayStart &&
      getOwn(e.payload, 'method') === 'bottle') ||
    (nursings.includes(e) && e.startedAt === lastNursingAt) ||
    isBedTime(e) ||
    // Dated after now (another phone's clock): the rules read it once the spoken moment reaches it.
    (e.deletedAt === null &&
      (e.typeId === feedingId || e.typeId === sleepId) &&
      Date.parse(e.startedAt) > now) ||
    // Created a moment ago (or later, by another phone's clock): a repeat of it asks first (T10).
    (e.deletedAt === null &&
      (e.typeId === feedingId ||
        e.typeId === sleepId ||
        e.typeId === diaperId ||
        e.typeId === medicationId) &&
      Date.parse(e.createdAt) >= now - RECENT_CREATED_MS) ||
    // A dose dated after now: the reminder answer computed now no longer holds once the spoken moment reaches it.
    (e.deletedAt === null && e.typeId === medicationId && Date.parse(e.startedAt) > now);
  return context.events.filter(keep);
}

/**
 * The family's own words in a payload (design 51 section 5: never filled by voice, never changed by hands-free): the
 * snapshot does not keep them. A plan on the slice differs from the real plan only by them (`withoutFreeText`).
 */
export const FREE_TEXT_KEYS: readonly string[] = ['food', 'mood', 'custom'];

/** `payload` without the family's own words. */
export function withoutFreeText(payload: EventPayload): EventPayload {
  return Object.fromEntries(
    Object.entries(payload).filter(([key]) => !FREE_TEXT_KEYS.includes(key)),
  );
}

/** What a dose entry keeps of each medicine it names: which one and under which prescription (never a name or a dose). */
const MEDICINE_KEYS: readonly string[] = ['medicationId', 'prescriptionId'];

/**
 * `payload` with each entry of a dose (`medications`) reduced to its ids: the snapshot never holds a medicine's name, an
 * amount or a unit, and the fingerprint of a dose (wakeQueue.ts `toldOf`) reads only which medicine and prescription it
 * is (the phone never says the rest). Any other payload is returned as it is.
 */
export function withoutMedicineDetails(payload: EventPayload): EventPayload {
  const list = getOwn(payload, 'medications');
  if (!Array.isArray(list)) return payload;
  const medications = list.map((item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(
          MEDICINE_KEYS.filter((key) => Object.hasOwn(item, key)).map((key) => [
            key,
            getOwn(item as Record<string, unknown>, key),
          ]),
        )
      : {},
  );
  return { ...payload, medications };
}

/** The members of an entry the snapshot keeps (exactly these: the reader `planningSliceOf` refuses any other). */
function entryOf(event: BabyEvent): BabyEvent {
  return {
    id: event.id,
    babyId: event.babyId,
    typeId: event.typeId,
    startedAt: event.startedAt,
    endedAt: event.endedAt,
    payload: withoutMedicineDetails(withoutFreeText(event.payload)),
    notes: null,
    createdBy: event.createdBy,
    createdAt: event.createdAt,
    updatedAt: event.updatedAt,
    ...(event.clientUpdatedAt === undefined ? {} : { clientUpdatedAt: event.clientUpdatedAt }),
    deletedAt: event.deletedAt,
  };
}

/** The members of an event type the snapshot keeps. */
function typeOf(type: EventType): EventType {
  return {
    id: type.id,
    babyId: type.babyId,
    key: type.key,
    name: type.name,
    icon: type.icon,
    color: type.color,
    hasDuration: type.hasDuration,
    fields: type.fields.map((field) => ({ ...field })),
  };
}

/** A running timer of a kind the rules never write keeps only its pause state (it only makes a bare pause ambiguous). */
function trimmed(event: BabyEvent, ruleTypeIds: ReadonlySet<string>): BabyEvent {
  const base = entryOf(event);
  if (ruleTypeIds.has(event.typeId)) return base;
  const payload = Object.fromEntries(
    PAUSE_KEYS.filter((k) => Object.hasOwn(event.payload, k)).map((k) => [
      k,
      getOwn(event.payload, k),
    ]),
  );
  return { ...base, payload };
}

/** Only what a bottle reads of the current formula: its id and name (the rest is the family's own text). */
function formulaSlice(formulas: readonly Formula[]): Formula[] {
  const current = currentFormula(formulas);
  if (!current) return [];
  return [
    {
      id: current.id,
      babyId: current.babyId,
      name: current.name,
      brand: null,
      stage: null,
      notes: null,
      startedOn: null,
      isCurrent: true,
      archived: false,
      createdBy: null,
      createdAt: current.createdAt,
      updatedAt: current.updatedAt,
      ...(current.clientUpdatedAt === undefined
        ? {}
        : { clientUpdatedAt: current.clientUpdatedAt }),
    },
  ];
}

/** The slice of `context` the snapshot keeps (design 51 section 3.3). */
export function planningSlice(
  context: HandsFreeContext,
  extras: { units: UnitSystem; consentOk: boolean },
): PlanningSlice {
  const types = context.types.filter((type) => RULE_KINDS.has(type.key)).map(typeOf);
  const ruleTypeIds = new Set(types.map((type) => type.id));
  return {
    version: PLANNING_SLICE_VERSION,
    account: context.account,
    baby: { id: context.baby.id, role: context.baby.role, userId: context.baby.userId },
    types,
    events: eventsTheRulesRead(context).map((event) => trimmed(event, ruleTypeIds)),
    formulas: formulaSlice(context.formulas),
    timeBottles: context.timeBottles,
    last: context.last,
    lastStored: context.lastStored ? entryOf(context.lastStored) : null,
    units: extras.units,
    consentOk: extras.consentOk,
    medication: {
      medicines: (context.medication?.medicines ?? []).map((m) => ({
        medicationId: m.medicationId,
        prescriptionId: m.prescriptionId,
        perKg: m.perKg,
        revision: m.revision,
      })),
      medicinesValid: context.medication?.medicinesValid ?? null,
      reminder: context.medication?.reminder ?? null,
    },
  };
}

/** The hands-free context a slice gives at `now` (the spoken moment), for `understandWake` and `planHandsFree`. */
export function contextFromSlice(slice: PlanningSlice, now: Date): HandsFreeContext {
  return {
    baby: slice.baby,
    types: slice.types,
    events: slice.events,
    formulas: slice.formulas,
    timeBottles: slice.timeBottles,
    now,
    account: slice.account,
    last: slice.last,
    lastStored: slice.lastStored,
    medication: slice.medication,
  };
}

/* ---------- reading the slice back (the snapshot file, design 51 section 17.3.4) ---------- */

type Loose = Record<string, unknown>;
const isRecord = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasOnly = (record: Loose, keys: readonly string[]) =>
  Object.keys(record).every((key) => keys.includes(key));
const hasAll = (record: Loose, keys: readonly string[]) =>
  keys.every((key) => Object.hasOwn(record, key));
const text = (value: unknown): value is string => typeof value === 'string' && value !== '';
const textOrNull = (value: unknown): value is string | null => value === null || text(value);
const instant = (value: unknown): value is string =>
  text(value) && Number.isFinite(Date.parse(value));
const instantOrNull = (value: unknown): value is string | null => value === null || instant(value);
const numberOrNull = (value: unknown) =>
  value === null || (typeof value === 'number' && Number.isFinite(value));
const ROLES: readonly BabyRole[] = ['Owner', 'Parent', 'Caregiver', 'Viewer', 'Doctor'];
const ENTRY_KINDS: readonly EntryKind[] = ['bottle', 'nursing', 'sleep', 'diaper', 'medication'];

const EVENT_KEYS = [
  'id',
  'babyId',
  'typeId',
  'startedAt',
  'endedAt',
  'payload',
  'notes',
  'createdBy',
  'createdAt',
  'updatedAt',
  'clientUpdatedAt',
  'deletedAt',
];

/** An entry as `entryOf` writes it, else null. */
function eventOf(value: unknown): BabyEvent | null {
  if (!isRecord(value) || !hasOnly(value, EVENT_KEYS)) return null;
  if (
    !hasAll(
      value,
      EVENT_KEYS.filter((key) => key !== 'clientUpdatedAt'),
    )
  )
    return null;
  const v = value as unknown as BabyEvent;
  const ok =
    text(v.id) &&
    text(v.babyId) &&
    text(v.typeId) &&
    instant(v.startedAt) &&
    instantOrNull(v.endedAt) &&
    isRecord(v.payload) &&
    v.notes === null &&
    textOrNull(v.createdBy) &&
    instant(v.createdAt) &&
    instant(v.updatedAt) &&
    (!Object.hasOwn(value, 'clientUpdatedAt') || instant(v.clientUpdatedAt)) &&
    instantOrNull(v.deletedAt);
  return ok ? v : null;
}

const FIELD_KEYS = [
  'key',
  'label',
  'kind',
  'isRequired',
  'options',
  'min',
  'max',
  'unit',
  'visibleWhen',
  'hidden',
  'integer',
  'decimals',
];

function fieldOk(value: unknown): value is EventFieldDefinition {
  if (!isRecord(value) || !hasOnly(value, FIELD_KEYS)) return false;
  const f = value as unknown as EventFieldDefinition;
  const visible = f.visibleWhen;
  const visibleOk =
    visible === undefined ||
    visible === null ||
    (isRecord(visible) &&
      text(visible.field) &&
      Array.isArray(visible.equals) &&
      visible.equals.every((item) => typeof item === 'string'));
  return (
    text(f.key) &&
    typeof f.label === 'string' &&
    text(f.kind) &&
    typeof f.isRequired === 'boolean' &&
    Array.isArray(f.options) &&
    f.options.every((option) => typeof option === 'string') &&
    numberOrNull(f.min) &&
    numberOrNull(f.max) &&
    (f.unit === null || typeof f.unit === 'string') &&
    visibleOk &&
    (f.hidden === undefined || typeof f.hidden === 'boolean') &&
    (f.integer === undefined || typeof f.integer === 'boolean') &&
    (f.decimals === undefined || (typeof f.decimals === 'number' && Number.isInteger(f.decimals)))
  );
}

const TYPE_KEYS = ['id', 'babyId', 'key', 'name', 'icon', 'color', 'hasDuration', 'fields'];

function typeOk(value: unknown): value is EventType {
  if (!isRecord(value) || !hasOnly(value, TYPE_KEYS) || !hasAll(value, TYPE_KEYS)) return false;
  const t = value as unknown as EventType;
  return (
    text(t.id) &&
    textOrNull(t.babyId) &&
    RULE_KINDS.has(t.key) &&
    typeof t.name === 'string' &&
    typeof t.icon === 'string' &&
    typeof t.color === 'string' &&
    typeof t.hasDuration === 'boolean' &&
    Array.isArray(t.fields) &&
    t.fields.every(fieldOk)
  );
}

const FORMULA_KEYS = [
  'id',
  'babyId',
  'name',
  'brand',
  'stage',
  'notes',
  'startedOn',
  'isCurrent',
  'archived',
  'createdBy',
  'createdAt',
  'updatedAt',
  'clientUpdatedAt',
];

function formulaOk(value: unknown): value is Formula {
  if (!isRecord(value) || !hasOnly(value, FORMULA_KEYS)) return false;
  if (
    !hasAll(
      value,
      FORMULA_KEYS.filter((key) => key !== 'clientUpdatedAt'),
    )
  )
    return false;
  const f = value as unknown as Formula;
  return (
    text(f.id) &&
    text(f.babyId) &&
    text(f.name) &&
    f.brand === null &&
    f.stage === null &&
    f.notes === null &&
    f.startedOn === null &&
    f.isCurrent === true &&
    f.archived === false &&
    f.createdBy === null &&
    instant(f.createdAt) &&
    instant(f.updatedAt) &&
    (!Object.hasOwn(value, 'clientUpdatedAt') || instant(f.clientUpdatedAt))
  );
}

/** The undo slot as the snapshot holds it (lastWrite.ts `parseLastWrite`, on a value), else undefined. */
function lastWriteOf(value: unknown): LastWrite | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { kind, account, babyId, at } = value;
  if (!text(account) || !text(babyId) || !instant(at)) return undefined;
  if (kind === 'stopped' || kind === 'paused' || kind === 'resumed') {
    return hasOnly(value, ['kind', 'account', 'babyId', 'at'])
      ? { kind, account, babyId, at }
      : undefined;
  }
  if (kind !== 'created') return undefined;
  const { eventId, entry, stamp } = value;
  if (!hasOnly(value, ['kind', 'account', 'babyId', 'at', 'eventId', 'entry', 'stamp'])) {
    return undefined;
  }
  if (!text(eventId) || !ENTRY_KINDS.includes(entry as EntryKind) || !instant(stamp)) {
    return undefined;
  }
  return { kind, account, babyId, at, eventId, entry: entry as EntryKind, stamp };
}

const MEDICINE_SLICE_KEYS = ['medicationId', 'prescriptionId', 'perKg', 'revision'];
const REVISION = /^[0-9a-f]{32}$/;
const REMINDER_KEYS = ['at', 'due', 'nextAt', 'until'];

/** The medicines as `planningSlice` keeps them: ids, the per-kg flag, the reminder answer; else null. */
function sliceMedicationOf(value: unknown): SliceMedication | null {
  const keys = ['medicines', 'medicinesValid', 'reminder'];
  if (!isRecord(value) || !hasOnly(value, keys) || !hasAll(value, keys)) return null;
  const { medicines, medicinesValid, reminder } = value;
  if (!Array.isArray(medicines) || medicines.length > 50) return null;
  const medicinesOk = medicines.every(
    (m: unknown) =>
      isRecord(m) &&
      hasOnly(m, MEDICINE_SLICE_KEYS) &&
      hasAll(m, MEDICINE_SLICE_KEYS) &&
      text(m.medicationId) &&
      text(m.prescriptionId) &&
      typeof m.perKg === 'boolean' &&
      typeof m.revision === 'string' &&
      REVISION.test(m.revision),
  );
  if (!medicinesOk) return null;
  if (medicinesValid === null) {
    if (medicines.length > 0) return null;
  } else {
    if (!isRecord(medicinesValid) || !hasOnly(medicinesValid, ['from', 'until'])) return null;
    if (!instant(medicinesValid.from) || !instant(medicinesValid.until)) return null;
    if (Date.parse(medicinesValid.from) >= Date.parse(medicinesValid.until)) return null;
  }
  if (reminder !== null) {
    if (!isRecord(reminder) || !hasOnly(reminder, REMINDER_KEYS)) return null;
    if (!hasAll(reminder, REMINDER_KEYS)) return null;
    const due = reminder.due;
    if (!instant(reminder.at) || !instantOrNull(reminder.nextAt)) return null;
    if (!instantOrNull(reminder.until)) return null;
    if (typeof due !== 'number' || !Number.isInteger(due) || due < 0 || due > 1000) return null;
  }
  return value as unknown as SliceMedication;
}

/**
 * A planning slice read back from the snapshot file (design 51 section 17.3.4): exactly the members `planningSlice`
 * writes, each of its type (entries, event types and the formula as `planningSlice` keeps them, the undo slot as
 * lastWrite.ts stores it), else null. The core plans nothing on anything else.
 */
export function planningSliceOf(value: unknown): PlanningSlice | null {
  if (!isRecord(value) || !hasOnly(value, PLANNING_SLICE_KEYS)) return null;
  if (!hasAll(value, PLANNING_SLICE_KEYS)) return null;
  const v = value as unknown as PlanningSlice;
  if (v.version !== PLANNING_SLICE_VERSION || !text(v.account)) return null;
  const baby = value.baby;
  if (!isRecord(baby) || !hasOnly(baby, ['id', 'role', 'userId'])) return null;
  if (!text(baby.id) || !ROLES.includes(baby.role as BabyRole)) return null;
  if (baby.userId !== undefined && !textOrNull(baby.userId)) return null;
  if (!Array.isArray(v.types) || !v.types.every(typeOk)) return null;
  if (!Array.isArray(v.events)) return null;
  const events = v.events.map(eventOf);
  if (events.some((event) => event === null || event.babyId !== baby.id)) return null;
  if (!Array.isArray(v.formulas) || v.formulas.length > 1 || !v.formulas.every(formulaOk)) {
    return null;
  }
  if (typeof v.timeBottles !== 'boolean' || typeof v.consentOk !== 'boolean') return null;
  if (v.units !== 'metric' && v.units !== 'us') return null;
  const last = lastWriteOf(value.last);
  if (last === undefined) return null;
  const lastStored = value.lastStored === null ? null : eventOf(value.lastStored);
  if (value.lastStored !== null && lastStored === null) return null;
  if (!sliceMedicationOf(value.medication)) return null;
  return v;
}
