import { canChangeEvent, canLog, isOwnEvent, isRunningControlChange } from '../baby/permissions';
import type { Baby, BabyEvent, EventPayload, EventType, Formula } from '../db/models';
import { HANDS_FREE_VIA, UPDATED_VIA_KEY, VIA_KEY } from '../events/assistantOrigin';
import { drunkMl } from '../events/bottleAmounts';
import { historyOnlyExtends } from '../events/bottleHistory';
import { SEGMENTS_KEY } from '../events/bottleSegments';
import { validatePayload } from '../events/payloadRules';
import { currentFormula, declaresFormula, formulaMembers } from '../formulas/formulaModel';
import { DAY_MS, payloadString, pastLiveEvents, typeForKey } from '../now/eventFacts';
import {
  isNursingEvent,
  nursingElapsed,
  SIDE_SINCE_KEY,
  stoppedNursingPayload,
  suggestedStartSide,
  type BreastSide,
} from '../now/nursing';
import { milkFromBottles } from '../now/todayStats';
import { inferFellAsleepKind } from '../presets/status';
import { effectiveDurationSeconds, normalizePause, PAUSE_KEYS } from '../timers/pauseMath';
import type { UnitSystem } from '../units/system';
import { getOwn } from '../util/ownProperty';
import {
  parseAlternatives,
  type BottleContent,
  type DiaperKind,
  type HandsFreeCommand,
  type NotUnderstoodReason,
} from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';

/*
 * The hands-free command layer (docs/design/49b-hands-free-logging.md): what one understood command
 * does to the baby's log, decided here and nowhere else. Pure: no I/O, no clock (the caller passes
 * `now`), no storage; handsFreeRunner.ts applies the writes it returns in one local transaction (the
 * events + outbox path of a tap, so it works offline and syncs later) and is the only writer of
 * hands-free. It mirrors the assistants' command layer (Application/Assistants, design 32 section 5):
 * - every entry it creates carries `via: handsfree`; a stop of an entry another origin made adds
 *   `updated_via: handsfree` (an entry it made itself keeps only `via`);
 * - on an entry it did not create it only stops a running timer, and a stop changes nothing a person
 *   set: the end, the folded pause, the timer's own running state (a bottle's open stretch, a nursing
 *   side clock) and values that were empty, nothing else (`stopsOnly`); a Caregiver keeps the app's
 *   lock on someone else's timer (`isRunningControlChange`, the API's RunningEventControl);
 * - Viewers and Doctors write nothing (questions still answer);
 * - the only removal is "undo": the last entry hands-free created on this device for this account,
 *   at most 60 minutes old, never edited since, one level (`planUndo`); it never reverts a stop.
 */

/** "Undo" reaches back at most this far (from the moment hands-free created the entry). */
export const UNDO_WINDOW_MS = 60 * 60_000;

/** A recogniser confidence below this (and above 0, which engines report when they have none) writes nothing. */
export const LOW_CONFIDENCE = 0.4;

/** How far back the snapshot reads the log (the assistants' sleep and feeding look-back). */
export const LOOKBACK_DAYS = 30;

const NURSING_SIDE_LOOKBACK_MS = 7 * DAY_MS;
const MAX_FUTURE_END_MS = 5 * 60_000;

/** The kind of entry an undo removed. */
export type EntryKind = 'bottle' | 'nursing' | 'sleep' | 'diaper';

/** What hands-free last wrote on this device (kept by lastWrite.ts in the device's storage, per account). */
export type LastWrite =
  | {
      kind: 'created';
      /** The account (the device's database name for it). */
      account: string;
      babyId: string;
      eventId: string;
      entry: EntryKind;
      /** When hands-free created it (UTC ISO). */
      at: string;
      /** The entry's edit time as hands-free wrote it: any later edit changes it. */
      stamp: string;
    }
  | { kind: 'stopped'; account: string; babyId: string; at: string };

export interface HandsFreeContext {
  baby: Pick<Baby, 'id' | 'role' | 'userId'>;
  types: readonly EventType[];
  /** The baby's live events: every running one and those started in the last `LOOKBACK_DAYS` days. */
  events: readonly BabyEvent[];
  formulas: readonly Formula[];
  /** "Time bottle feedings" (presets/timeBottlesStorage.ts), as the Feed tray and Alexa read it. */
  timeBottles: boolean;
  now: Date;
  account: string;
  last: LastWrite | null;
  /** The entry `last` names as stored now (deleted ones included), else null. */
  lastStored: BabyEvent | null;
}

export type HandsFreeOutcome =
  // Written
  | {
      code: 'bottle_logged' | 'bottle_started';
      at: string;
      amountMl: number;
      content: BottleContent | null;
    }
  | { code: 'nursing_started'; at: string; side: BreastSide }
  | { code: 'nursing_stopped'; at: string; leftSeconds: number; rightSeconds: number }
  | { code: 'sleep_started'; at: string; sleepKind: 'nap' | 'night' }
  | { code: 'sleep_ended'; at: string; minutes: number }
  | { code: 'diaper_logged'; at: string; diaper: DiaperKind }
  | { code: 'undone'; entry: EntryKind; at: string }
  // Read
  | {
      code: 'last_feed';
      at: string;
      running: boolean;
      method: 'bottle' | 'breast' | 'other';
      amountMl: number | null;
      side: 'left' | 'right' | 'both' | null;
    }
  | { code: 'no_feeds' }
  | { code: 'milk_today'; drunkMl: number; preparedMl: number }
  | { code: 'no_milk_today' }
  // Nothing written: the input
  | { code: 'needs_amount' }
  | { code: 'out_of_range'; amountMl: number }
  | { code: 'ambiguous' }
  | { code: 'low_confidence' }
  | { code: 'not_understood'; reason: NotUnderstoodReason }
  // Nothing written: the rules
  | { code: 'not_allowed' }
  | { code: 'not_available' }
  | { code: 'invalid' }
  | { code: 'sleep_already_running'; at: string }
  | { code: 'nursing_already_running'; at: string }
  | { code: 'no_running_sleep' }
  | { code: 'several_running_sleeps'; count: number }
  | { code: 'no_running_nursing' }
  | { code: 'several_running_nursing'; count: number }
  | { code: 'locked' }
  | { code: 'stop_changes_entry' }
  | { code: 'needs_details' }
  | { code: 'nothing_to_undo' }
  | { code: 'undo_stop' }
  | { code: 'undo_expired' }
  | { code: 'undo_edited' }
  | { code: 'undo_not_own' };

export type HandsFreeCode = HandsFreeOutcome['code'];

/** One local write. `create` entries get their client GUID from the runner. */
export type HandsFreeWrite =
  | {
      op: 'create';
      typeId: string;
      startedAt: string;
      endedAt: string | null;
      payload: EventPayload;
      /** The entry an undo would remove (one per command at most). */
      undoable?: EntryKind;
    }
  | { op: 'stop'; id: string; endedAt: string; payload: EventPayload }
  | { op: 'delete'; id: string };

export interface HandsFreePlan {
  outcome: HandsFreeOutcome;
  writes: HandsFreeWrite[];
  /** What the next undo remembers: a new entry, a stop (nothing to undo), the undo itself (cleared), or unchanged. */
  remember: 'created' | 'stopped' | 'undone' | null;
}

/** The codes that wrote something. */
export const WRITTEN: ReadonlySet<HandsFreeCode> = new Set<HandsFreeCode>([
  'bottle_logged',
  'bottle_started',
  'nursing_started',
  'nursing_stopped',
  'sleep_started',
  'sleep_ended',
  'diaper_logged',
  'undone',
]);

const nothing = (outcome: HandsFreeOutcome): HandsFreePlan => ({
  outcome,
  writes: [],
  remember: null,
});

/* ---------- from what the phone heard to one command ---------- */

export interface Heard {
  /** The recogniser's alternatives, best first. */
  alternatives: readonly string[];
  confidences: readonly (number | null)[];
}

export interface UnderstandContext {
  locale: SpeechLocale;
  units: UnitSystem;
  events: readonly BabyEvent[];
  types: readonly EventType[];
}

export type Understood =
  | { ok: true; command: HandsFreeCommand; index: number | null }
  | { ok: false; outcome: HandsFreeOutcome; index: number | null };

/**
 * The parser over the n-best list, with the running timers (a bare "parou" stops the one that runs)
 * and the recogniser's confidence: an alternative the engine was not sure of writes nothing.
 */
export function understand(heard: Heard, context: UnderstandContext): Understood {
  const running = {
    nursing: runningNursing(context.events, context.types).length > 0,
    sleep: runningSleeps(context.events, context.types).length > 0,
  };
  const { result, index } = parseAlternatives(heard.alternatives, {
    locale: context.locale,
    units: context.units,
    running,
  });
  switch (result.outcome) {
    case 'command': {
      const confidence = index === null ? null : (heard.confidences[index] ?? null);
      if (confidence !== null && confidence > 0 && confidence < LOW_CONFIDENCE) {
        return { ok: false, outcome: { code: 'low_confidence' }, index };
      }
      return { ok: true, command: result.command, index };
    }
    case 'needs_amount':
      return { ok: false, outcome: { code: 'needs_amount' }, index };
    case 'out_of_range':
      return { ok: false, outcome: { code: 'out_of_range', amountMl: result.amountMl }, index };
    case 'ambiguous':
      return { ok: false, outcome: { code: 'ambiguous' }, index };
    case 'not_understood':
      return { ok: false, outcome: { code: 'not_understood', reason: result.reason }, index };
  }
}

/* ---------- facts ---------- */

const isRunning = (event: BabyEvent) => event.endedAt === null && event.deletedAt === null;

/** A sleep timer (nap, night or no kind), as the assistants' `IsSleepTimer`; markers and night wakings are not. */
function isSleepTimer(event: BabyEvent, sleepTypeId: string | undefined): boolean {
  if (event.typeId !== sleepTypeId) return false;
  const kind = getOwn(event.payload, 'kind');
  return kind === undefined || kind === null || kind === 'nap' || kind === 'night';
}

function runningSleeps(events: readonly BabyEvent[], types: readonly EventType[]): BabyEvent[] {
  const sleepTypeId = typeForKey(types, 'sleep')?.id;
  return events.filter((e) => isRunning(e) && isSleepTimer(e, sleepTypeId));
}

function runningNursing(events: readonly BabyEvent[], types: readonly EventType[]): BabyEvent[] {
  const feedingTypeId = typeForKey(types, 'feeding')?.id;
  return events.filter((e) => isRunning(e) && isNursingEvent(e, feedingTypeId));
}

const laterIso = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);

const isEmptyValue = (value: unknown) => value === undefined || value === null || value === '';

function sameJson(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  if (Array.isArray(left) !== Array.isArray(right)) return false;
  const leftKeys = Object.keys(left);
  return (
    leftKeys.length === Object.keys(right).length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        sameJson(
          getOwn(left as Record<string, unknown>, key),
          getOwn(right as Record<string, unknown>, key),
        ),
    )
  );
}

/** What a stop may change besides filling empty values: the pause, a bottle's stretches, a nursing side clock. */
const TIMER_STATE_KEYS: ReadonlySet<string> = new Set([
  ...PAUSE_KEYS,
  SEGMENTS_KEY,
  SIDE_SINCE_KEY,
]);

/**
 * Whether `next` only stops the running `stored` entry (hard rule 2 of design 49b section 4): same type, start
 * and note; an end at or after the start and not past `now` + 5 min; a bottle's history only grows; and every
 * stored value that is not empty stays, except the timer's own running state (`TIMER_STATE_KEYS`). New members
 * (the side seconds of a session that never switched sides, `last_side`, `updated_via`) fill what was empty.
 */
export function stopsOnly(
  stored: BabyEvent,
  next: Pick<BabyEvent, 'typeId' | 'startedAt' | 'endedAt' | 'payload' | 'notes'>,
  now: Date,
): boolean {
  if (!isRunning(stored) || next.endedAt === null) return false;
  if (next.typeId !== stored.typeId) return false;
  if (Date.parse(next.startedAt) !== Date.parse(stored.startedAt)) return false;
  if ((next.notes?.trim() || null) !== (stored.notes?.trim() || null)) return false;
  const end = Date.parse(next.endedAt);
  if (!(end >= Date.parse(stored.startedAt) && end <= now.getTime() + MAX_FUTURE_END_MS)) {
    return false;
  }
  if (
    !historyOnlyExtends(getOwn(stored.payload, SEGMENTS_KEY), getOwn(next.payload, SEGMENTS_KEY))
  ) {
    return false;
  }
  return Object.keys(stored.payload).every(
    (key) =>
      TIMER_STATE_KEYS.has(key) ||
      isEmptyValue(getOwn(stored.payload, key)) ||
      (Object.hasOwn(next.payload, key) &&
        sameJson(getOwn(stored.payload, key), getOwn(next.payload, key))),
  );
}

/** `payload` of an entry hands-free changes: `updated_via` unless hands-free made it (AssistantOrigin.Changed). */
function markedChanged(payload: EventPayload): EventPayload {
  if (getOwn(payload, VIA_KEY) === HANDS_FREE_VIA) return payload;
  return { ...payload, [UPDATED_VIA_KEY]: HANDS_FREE_VIA };
}

const marked = (payload: EventPayload): EventPayload => ({ ...payload, [VIA_KEY]: HANDS_FREE_VIA });

/** Why hands-free may not stop `stored` with `next`, or null when it may. */
function stopRefusal(
  context: HandsFreeContext,
  stored: BabyEvent,
  next: Pick<BabyEvent, 'typeId' | 'startedAt' | 'endedAt' | 'payload' | 'notes'>,
): HandsFreeOutcome | null {
  // The app's lock: a Caregiver stops someone else's timer only within the running-event exception.
  if (
    !canChangeEvent(context.baby, stored) &&
    !isRunningControlChange(stored, next, context.now.getTime())
  ) {
    return { code: 'locked' };
  }
  if (!stopsOnly(stored, next, context.now)) return { code: 'stop_changes_entry' };
  const type = context.types.find((t) => t.id === stored.typeId);
  if (!type || validatePayload(type, next.payload, true).length > 0)
    return { code: 'needs_details' };
  return null;
}

/* ---------- the commands ---------- */

function create(
  typeId: string,
  at: string,
  endedAt: string | null,
  payload: EventPayload,
  undoable: EntryKind,
): HandsFreeWrite {
  return { op: 'create', typeId, startedAt: at, endedAt, payload: marked(payload), undoable };
}

function planBottle(
  command: Extract<HandsFreeCommand, { kind: 'bottle' }>,
  context: HandsFreeContext,
): HandsFreePlan {
  const type = typeForKey(context.types, 'feeding');
  if (!type) return nothing({ code: 'not_available' });
  const payload: EventPayload = { method: 'bottle', amount_ml: command.amountMl };
  if (command.content) payload.bottle_feeding_type = command.content;
  if (command.content === 'formula' && declaresFormula(type)) {
    const formula = currentFormula(context.formulas);
    if (formula) Object.assign(payload, formulaMembers(formula));
  }
  // "Time bottle feedings": the bottle runs with the prepared amount and is stopped in the app (Alexa's rule).
  const timed = context.timeBottles;
  if (validatePayload(type, payload, !timed).length > 0) return nothing({ code: 'invalid' });
  const at = context.now.toISOString();
  return {
    outcome: {
      code: timed ? 'bottle_started' : 'bottle_logged',
      at,
      amountMl: command.amountMl,
      content: command.content,
    },
    writes: [create(type.id, at, timed ? null : at, payload, 'bottle')],
    remember: 'created',
  };
}

function planNursingStart(
  command: Extract<HandsFreeCommand, { kind: 'nursing_start' }>,
  context: HandsFreeContext,
): HandsFreePlan {
  const type = typeForKey(context.types, 'feeding');
  if (!type) return nothing({ code: 'not_available' });
  const running = runningNursing(context.events, context.types);
  if (running.length > 0)
    return nothing({ code: 'nursing_already_running', at: running[0].startedAt });
  const at = context.now.toISOString();
  const recent = context.events.filter(
    (e) => Date.parse(e.startedAt) >= context.now.getTime() - NURSING_SIDE_LOOKBACK_MS,
  );
  const side = command.side ?? suggestedStartSide(recent, type.id).side;
  const payload: EventPayload = { method: 'breast', side, [SIDE_SINCE_KEY]: at };
  if (validatePayload(type, payload, false).length > 0) return nothing({ code: 'invalid' });
  return {
    outcome: { code: 'nursing_started', at, side },
    writes: [create(type.id, at, null, payload, 'nursing')],
    remember: 'created',
  };
}

function planNursingStop(context: HandsFreeContext): HandsFreePlan {
  const running = runningNursing(context.events, context.types);
  if (running.length === 0) return nothing({ code: 'no_running_nursing' });
  if (running.length > 1)
    return nothing({ code: 'several_running_nursing', count: running.length });
  const [session] = running;
  const end = laterIso(context.now.toISOString(), session.startedAt);
  const payload = markedChanged(stoppedNursingPayload(session, end));
  const next = { ...session, endedAt: end, payload };
  const refusal = stopRefusal(context, session, next);
  if (refusal) return nothing(refusal);
  const elapsed = nursingElapsed(next, context.now);
  return {
    outcome: {
      code: 'nursing_stopped',
      at: end,
      leftSeconds: elapsed.left,
      rightSeconds: elapsed.right,
    },
    writes: [{ op: 'stop', id: session.id, endedAt: end, payload }],
    remember: 'stopped',
  };
}

function planSleepStart(context: HandsFreeContext): HandsFreePlan {
  const type = typeForKey(context.types, 'sleep');
  if (!type) return nothing({ code: 'not_available' });
  const running = runningSleeps(context.events, context.types);
  if (running.length > 0)
    return nothing({ code: 'sleep_already_running', at: running[0].startedAt });
  // The kind is the web's (and Alexa's) rule; no fell_asleep marker, as Alexa (design 32 section 5).
  const sleepKind = inferFellAsleepKind(
    context.events.filter((e) => e.typeId === type.id),
    context.now,
  );
  const payload: EventPayload = { kind: sleepKind };
  if (validatePayload(type, payload, false).length > 0) return nothing({ code: 'invalid' });
  const at = context.now.toISOString();
  return {
    outcome: { code: 'sleep_started', at, sleepKind },
    writes: [create(type.id, at, null, payload, 'sleep')],
    remember: 'created',
  };
}

/**
 * Woke up, as Alexa's: the one running sleep timer stops (none: `no_running_sleep`, several:
 * `several_running_sleeps`, nothing changed), running night wakings stop too, and a `woke_up` marker is logged
 * at the end. Every stop passes the stop rules or nothing is written.
 */
function planSleepEnd(context: HandsFreeContext): HandsFreePlan {
  const type = typeForKey(context.types, 'sleep');
  if (!type) return nothing({ code: 'not_available' });
  const running = runningSleeps(context.events, context.types);
  if (running.length === 0) return nothing({ code: 'no_running_sleep' });
  if (running.length > 1) return nothing({ code: 'several_running_sleeps', count: running.length });
  const [sleep] = running;
  const end = laterIso(context.now.toISOString(), sleep.startedAt);
  const wakings = context.events.filter(
    (e) => isRunning(e) && e.typeId === type.id && getOwn(e.payload, 'kind') === 'night_waking',
  );
  const writes: HandsFreeWrite[] = [];
  for (const timer of [sleep, ...wakings]) {
    const endedAt = laterIso(end, timer.startedAt);
    const payload = markedChanged(timer.payload);
    const refusal = stopRefusal(context, timer, { ...timer, endedAt, payload });
    if (refusal) return nothing(refusal);
    writes.push({ op: 'stop', id: timer.id, endedAt, payload });
  }
  const marker: EventPayload = { kind: 'woke_up' };
  if (validatePayload(type, marker, true).length > 0) return nothing({ code: 'invalid' });
  writes.push({
    op: 'create',
    typeId: type.id,
    startedAt: end,
    endedAt: end,
    payload: marked(marker),
  });
  // The length as the stopped entry will have it: an open pause folded in, as the store folds it.
  const stopped = {
    ...sleep,
    endedAt: end,
    payload: normalizePause(sleep.payload, sleep.startedAt, end),
  };
  const minutes = Math.floor(effectiveDurationSeconds(stopped, context.now) / 60);
  return { outcome: { code: 'sleep_ended', at: end, minutes }, writes, remember: 'stopped' };
}

const DIAPER_CONTENT: Record<DiaperKind, string> = { wet: 'WET', dirty: 'DIRTY', both: 'MIXED' };

function planDiaper(
  command: Extract<HandsFreeCommand, { kind: 'diaper' }>,
  context: HandsFreeContext,
): HandsFreePlan {
  const type = typeForKey(context.types, 'diaper');
  if (!type) return nothing({ code: 'not_available' });
  const payload: EventPayload = { content: DIAPER_CONTENT[command.diaper] };
  if (validatePayload(type, payload, true).length > 0) return nothing({ code: 'invalid' });
  const at = context.now.toISOString();
  return {
    outcome: { code: 'diaper_logged', at, diaper: command.diaper },
    writes: [create(type.id, at, at, payload, 'diaper')],
    remember: 'created',
  };
}

/**
 * "Undo": the last entry hands-free created on this device for this account and baby, when the last thing it
 * did was that creation (a stop is never reverted), at most `UNDO_WINDOW_MS` after it, still marked as
 * hands-free's, the person's own, and unchanged since (its edit time is the one hands-free wrote). One level:
 * after it the slot is empty, so a second undo finds nothing.
 */
function planUndo(context: HandsFreeContext): HandsFreePlan {
  if (!canLog(context.baby)) return nothing({ code: 'not_allowed' });
  const last = context.last;
  if (!last || last.account !== context.account || last.babyId !== context.baby.id) {
    return nothing({ code: 'nothing_to_undo' });
  }
  if (last.kind === 'stopped') return nothing({ code: 'undo_stop' });
  const stored = context.lastStored;
  if (!stored || stored.id !== last.eventId || stored.deletedAt !== null) {
    return nothing({ code: 'nothing_to_undo' });
  }
  if (context.now.getTime() - Date.parse(last.at) > UNDO_WINDOW_MS) {
    return nothing({ code: 'undo_expired' });
  }
  if (!isOwnEvent(context.baby, stored) || !canChangeEvent(context.baby, stored)) {
    return nothing({ code: 'undo_not_own' });
  }
  const editedAt = stored.clientUpdatedAt ?? stored.updatedAt;
  if (
    getOwn(stored.payload, VIA_KEY) !== HANDS_FREE_VIA ||
    Date.parse(editedAt) !== Date.parse(last.stamp)
  ) {
    return nothing({ code: 'undo_edited' });
  }
  return {
    outcome: { code: 'undone', entry: last.entry, at: stored.startedAt },
    writes: [{ op: 'delete', id: stored.id }],
    remember: 'undone',
  };
}

function planLastFeed(context: HandsFreeContext): HandsFreePlan {
  const type = typeForKey(context.types, 'feeding');
  const feeds = pastLiveEvents(context.events, context.now).filter((e) => e.typeId === type?.id);
  const last = feeds.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0];
  if (!last) return nothing({ code: 'no_feeds' });
  const method = payloadString(last, 'method');
  const side = payloadString(last, 'side');
  return nothing({
    code: 'last_feed',
    at: last.startedAt,
    running: last.endedAt === null,
    method: method === 'bottle' || method === 'breast' ? method : 'other',
    amountMl: method === 'bottle' ? (drunkMl(last.payload) ?? null) : null,
    side:
      method === 'breast' && (side === 'left' || side === 'right' || side === 'both') ? side : null,
  });
}

function planMilkToday(context: HandsFreeContext): HandsFreePlan {
  const type = typeForKey(context.types, 'feeding');
  const now = context.now;
  const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const today = pastLiveEvents(context.events, now).filter(
    (e) => e.typeId === type?.id && Date.parse(e.startedAt) >= dayStart,
  );
  const milk = milkFromBottles(today);
  return nothing(
    milk
      ? { code: 'milk_today', drunkMl: milk.drunkMl, preparedMl: milk.preparedMl }
      : { code: 'no_milk_today' },
  );
}

/** What `command` does to the log, or why it does nothing. */
export function planHandsFree(command: HandsFreeCommand, context: HandsFreeContext): HandsFreePlan {
  switch (command.kind) {
    case 'ask_last_feed':
      return planLastFeed(context);
    case 'ask_milk_today':
      return planMilkToday(context);
    case 'undo':
      return planUndo(context);
    default:
      break;
  }
  if (!canLog(context.baby)) return nothing({ code: 'not_allowed' });
  switch (command.kind) {
    case 'bottle':
      return planBottle(command, context);
    case 'nursing_start':
      return planNursingStart(command, context);
    case 'nursing_stop':
      return planNursingStop(context);
    case 'sleep_start':
      return planSleepStart(context);
    case 'sleep_end':
      return planSleepEnd(context);
    case 'diaper':
      return planDiaper(command, context);
  }
}
