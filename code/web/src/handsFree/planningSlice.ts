import type { BabyEvent, EventPayload, EventType, Formula } from '../db/models';
import { currentFormula } from '../formulas/formulaModel';
import { DAY_MS, HOUR_MS, pastLiveEvents, typeForKey } from '../now/eventFacts';
import { isNursingEvent } from '../now/nursingFacts';
import { PAUSE_KEYS } from '../timers/pauseMath';
import type { UnitSystem } from '../units/system';
import { getOwn } from '../util/ownProperty';
import type { HandsFreeContext } from './handsFreeRules';

/*
 * The snapshot the native core plans on while the phone is locked (docs/design/51-wake-word.md section 3.3): of the
 * hands-free context, only what the rules read, so `hands-free-snapshot.json` holds as little as the rules allow.
 * Pure. Kept: the baby's id, role and the person's id; the built-in kinds the rules use (feeding, sleep, diaper); the
 * running events (a timer the rules do not touch keeps only its pause state); the last feed; today's finished
 * bottles; feeds and sleeps dated after now (another phone's clock); the last finished breastfeed of the last 7 days;
 * the bed-time markers of the last 3 hours (the sleep kind reads them); entries of those kinds created in the last 2
 * minutes (the repeat check reads them); the undo slot and the entry it names; the
 * current formula (its id and name go into a bottle); "Time bottle feedings"; the unit system and whether the core
 * consent is current. Never a note or the family's words (`FREE_TEXT_KEYS`: a plan on the slice equals the real one
 * apart from them), another kind of entry, an older entry, another formula or anything about other members. The guard
 * test (planningSlice.test.ts) runs every vector on the full context and on the slice and requires the same plan.
 */

export const PLANNING_SLICE_VERSION = 1;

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
const RULE_KINDS: ReadonlySet<string> = new Set(['feeding', 'sleep', 'diaper']);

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
];

const isRunning = (event: BabyEvent) => event.endedAt === null && event.deletedAt === null;

/** The events the rules can read at `now`, in their stored order (ties keep their order, so a sort picks the same). */
function eventsTheRulesRead(context: HandsFreeContext): BabyEvent[] {
  const now = context.now.getTime();
  const feedingId = typeForKey(context.types, 'feeding')?.id;
  const sleepId = typeForKey(context.types, 'sleep')?.id;
  const diaperId = typeForKey(context.types, 'diaper')?.id;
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
  const keep = (e: BabyEvent) =>
    isRunning(e) ||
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
      (e.typeId === feedingId || e.typeId === sleepId || e.typeId === diaperId) &&
      Date.parse(e.createdAt) >= now - RECENT_CREATED_MS);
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

/** A running timer of a kind the rules never write keeps only its pause state (it only makes a bare pause ambiguous). */
function trimmed(event: BabyEvent, ruleTypeIds: ReadonlySet<string>): BabyEvent {
  const base = { ...event, notes: null, payload: withoutFreeText(event.payload) };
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
  const types = context.types.filter((type) => RULE_KINDS.has(type.key));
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
    lastStored: context.lastStored
      ? { ...context.lastStored, notes: null, payload: withoutFreeText(context.lastStored.payload) }
      : null,
    units: extras.units,
    consentOk: extras.consentOk,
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
  };
}
