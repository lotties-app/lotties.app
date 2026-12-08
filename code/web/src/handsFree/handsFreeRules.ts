import {
  canChangeEvent,
  canControlTimer,
  canLog,
  isDoctor,
  isOwnEvent,
  isRunningControlChange,
} from '../baby/permissions';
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
} from '../now/nursingFacts';
import { milkFromBottles } from '../now/todayStats';
import { inferFellAsleepKind } from '../presets/sleepKind';
import {
  effectiveDurationSeconds,
  isPaused,
  normalizePause,
  PAUSE_COUNT_KEY,
  PAUSE_KEYS,
  PAUSED_AT_KEY,
  PAUSED_SECONDS_KEY,
  readPause,
} from '../timers/pauseMath';
import { pausedPayload, resumedPayload } from '../timers/pausePayload';
import type { UnitSystem } from '../units/system';
import { getOwn } from '../util/ownProperty';
import type {
  BottleContent,
  DiaperKind,
  HandsFreeCommand,
  PauseTarget,
} from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import { parseTapAlternatives, type TapReason } from '../voice/tapParser';
import { phrasesForTap, type AppliedPhrases } from '../voice/phrases/phraseReading';
import type { MedicationFacts } from './medicationFacts';

/*
 * The hands-free command layer (docs/design/49b-hands-free-logging.md): what one understood command
 * does to the baby's log, decided here and nowhere else. Pure: no I/O, no clock (the caller passes
 * `now`), no storage; handsFreeRunner.ts applies the writes it returns in one local transaction (the
 * events + outbox path of a tap, so it works offline and syncs later) and is the only writer of
 * hands-free. It mirrors the assistants' command layer (Application/Assistants, design 32 section 5):
 * - every entry it creates carries `via: handsfree`; a stop of an entry another origin made adds
 *   `updated_via: handsfree` (an entry it made itself keeps only `via`);
 * - on an entry it did not create it only stops, pauses or resumes a running timer (made by anyone),
 *   and none of these changes anything a person set: a stop writes the end, the folded pause, the
 *   timer's own running state (a bottle's open stretch, a nursing side clock) and values that were
 *   empty, nothing else (`stopsOnly`); a pause or a resume writes only what the app's Pause or Resume
 *   tap writes (`pausedPayload`, `resumedPayload`), checked by `pausesOnly`; a Caregiver keeps the
 *   app's lock on someone else's timer (`canControlTimer`, `isRunningControlChange`, the API's
 *   RunningEventControl);
 * - Viewers and Doctors write nothing (questions still answer);
 * - the only removal is "undo": the last entry hands-free created on this device for this account,
 *   at most 60 minutes old, never edited since, one level (`planUndo`); it never reverts a stop, a
 *   pause or a resume.
 */

/** "Undo" reaches back at most this far (from the moment hands-free created the entry). */
export const UNDO_WINDOW_MS = 60 * 60_000;

/** A recogniser confidence below this (and above 0, which engines report when they have none) writes nothing. */
export const LOW_CONFIDENCE = 0.4;

/** How far back the snapshot reads the log (the assistants' sleep and feeding look-back). */
export const LOOKBACK_DAYS = 30;

const NURSING_SIDE_LOOKBACK_MS = 7 * DAY_MS;
const MAX_FUTURE_END_MS = 5 * 60_000;

/** The kind of entry an undo removed (`medication`: a dose the wake word mode logged, design 51 section 18.7). */
export type EntryKind = 'bottle' | 'nursing' | 'sleep' | 'diaper' | 'medication';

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
  /** The last thing was a stop, a pause or a resume: never reverted, so nothing to undo. */
  | { kind: 'stopped' | 'paused' | 'resumed'; account: string; babyId: string; at: string };

/** The running timers a pause or a resume reaches: a breastfeed, a bottle, a sleep (nap or night), a night waking. */
export type PauseTimer = 'nursing' | 'bottle' | 'sleep' | 'waking';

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
  /**
   * The baby's medicines and reminders (medicationFacts.ts), read only by the wake word mode's two medicine commands;
   * absent: none known (they refuse).
   */
  medication?: MedicationFacts;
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
  | { code: 'timer_paused' | 'timer_resumed'; at: string; timer: PauseTimer }
  /** A dose of the one medicine with an active prescription, as the app's "given" writes it (the wake mode only). */
  | { code: 'medication_logged'; at: string }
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
  /** The newest diaper (of the kind asked about: a mixed one counts as wet and as dirty); `diaper` is its own kind. */
  | { code: 'last_diaper'; at: string; diaper: DiaperKind | 'other'; asked: DiaperKind | null }
  | { code: 'no_diapers'; asked: DiaperKind | null }
  /** The newest sleep (nap or night): running (`endedAt` null) or finished. */
  | { code: 'last_sleep'; at: string; endedAt: string | null; sleepKind: 'nap' | 'night' }
  | { code: 'no_sleeps' }
  /**
   * The family's own reminders (the wake mode only): how many scheduled doses are due now and the next scheduled time
   * within 12 hours (null: none). Never an amount, a unit, a schedule or an interval, never a name.
   */
  | { code: 'medication_reminder'; due: number; nextAt: string | null }
  /** The reminders cannot be told from what this phone knows now (open the app). */
  | { code: 'reminder_unknown' }
  // Nothing written: the input
  | { code: 'needs_amount' }
  | { code: 'out_of_range'; amountMl: number }
  | { code: 'ambiguous' }
  | { code: 'low_confidence' }
  | { code: 'not_understood'; reason: TapReason }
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
  | { code: 'undo_not_own' }
  | { code: 'undo_pause' }
  // Nothing written: pause and resume
  | { code: 'pause_nothing_running'; target: PauseTarget | null }
  | { code: 'already_paused' | 'not_paused'; timer: PauseTimer | 'other'; at: string }
  /** Several of the kind named run, none in the state the command needs. */
  | { code: 'none_to_pause' | 'none_to_resume'; target: PauseTarget }
  | {
      code: 'several_timers';
      command: 'pause' | 'resume';
      target: PauseTarget | null;
      count: number;
    }
  | { code: 'pause_unsupported' }
  | { code: 'pause_changes_entry' }
  // Nothing written: a medicine dose (the wake mode only; each says to open the app)
  /** No medicine has a prescription active today. */
  | { code: 'no_medicine' }
  /** Two or more prescriptions are active today: which one is not guessed. */
  | { code: 'several_medicines' }
  /** The one prescription is dosed per kg: the app computes it and asks the person, voice never does. */
  | { code: 'medicine_per_kg' }
  /**
   * Which medicines are active cannot be told from what this phone knows at that moment (the snapshot's medicines were
   * read on another local day, design 51 section 18.7): open the app.
   */
  | { code: 'medicines_unknown' };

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
  /**
   * The app's own Pause or Resume command (db/eventCommands.ts) on a running timer; `payload` is what it must
   * write (the runner refuses anything else), `updatedVia` the origin mark it adds on another origin's entry.
   */
  | { op: 'pause' | 'resume'; id: string; payload: EventPayload; updatedVia: string | null }
  | { op: 'delete'; id: string };

export interface HandsFreePlan {
  outcome: HandsFreeOutcome;
  writes: HandsFreeWrite[];
  /**
   * What the next undo remembers: a new entry, a stop, a pause or a resume (nothing to undo), the undo itself
   * (cleared), or unchanged.
   */
  remember: 'created' | 'stopped' | 'paused' | 'resumed' | 'undone' | null;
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
  'timer_paused',
  'timer_resumed',
  'medication_logged',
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
  /**
   * The voice phrases this phone kept for `locale` (voice/phrases/phraseGate.ts `applyPhrases`, design 53); none
   * (the default): the built-in parser only. Tap and speak reads only questions and trusted phrases.
   */
  phrases?: AppliedPhrases | null;
}

export type Understood =
  | {
      ok: true;
      command: HandsFreeCommand;
      index: number | null;
      /** Every alternative named the same bottle amount (or none): the tier check of tapRules.ts reads it. */
      amountsAgree: boolean;
      /**
       * Some alternative is worded as a statement that could be a question (voice/statementShape.ts): the parser
       * already refused a command that writes; the tier check of tapRules.ts reads it again.
       */
      statement: boolean;
      /** Read through an untrusted voice phrase that writes (never in tap and speak: `phrasesForTap`). */
      addedPhrase?: true;
    }
  | { ok: false; outcome: HandsFreeOutcome; index: number | null };

/**
 * Tap and speak's reading of the n-best list (voice/tapParser.ts: the strict rules, and the bottles the wake mode would
 * ask about refused), with the running timers and the recogniser's confidence: an alternative the engine was not sure
 * of writes nothing.
 */
export function understand(heard: Heard, context: UnderstandContext): Understood {
  const running = {
    nursing: runningNursing(context.events, context.types).length > 0,
    sleep: runningSleeps(context.events, context.types).length > 0,
  };
  const { result, index, amountsAgree, statement, addedPhrase } = parseTapAlternatives(
    heard.alternatives,
    { locale: context.locale, units: context.units, running },
    phrasesForTap(context.phrases ?? null),
  );
  switch (result.outcome) {
    case 'command': {
      const confidence = index === null ? null : (heard.confidences[index] ?? null);
      if (confidence !== null && confidence > 0 && confidence < LOW_CONFIDENCE) {
        return { ok: false, outcome: { code: 'low_confidence' }, index };
      }
      return {
        ok: true,
        command: result.command,
        index,
        amountsAgree,
        statement,
        ...(addedPhrase ? { addedPhrase } : {}),
      };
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

/** Code-point order of two texts (ISO times here): the same on every engine, unlike a locale's collation. */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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

/** The running breastfeeds and sleep timers, as `understand` reads them (the wake mode reads them the same way). */
export function runningTimersOf(
  events: readonly BabyEvent[],
  types: readonly EventType[],
): { nursing: BabyEvent[]; sleep: BabyEvent[] } {
  return { nursing: runningNursing(events, types), sleep: runningSleeps(events, types) };
}

const laterIso = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);

const isEmptyValue = (value: unknown) => value === undefined || value === null || value === '';

/** Same JSON value (own members, any order). */
export function sameJson(left: unknown, right: unknown): boolean {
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

/** What a pause may change: the open pause, and a bottle's stretches (the tap closes the open one). */
const PAUSE_CHANGES: ReadonlySet<string> = new Set([PAUSED_AT_KEY, SEGMENTS_KEY]);
/** What a resume may change: the pause folded into its totals, and the nursing side clock moved past it. */
const RESUME_CHANGES: ReadonlySet<string> = new Set([
  PAUSED_AT_KEY,
  PAUSED_SECONDS_KEY,
  PAUSE_COUNT_KEY,
  SIDE_SINCE_KEY,
]);

const rawNumber = (payload: EventPayload, key: string) => {
  const value = getOwn(payload, key);
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
};

/**
 * Whether `next` only pauses (or only resumes) the running `stored` timer (hard rule 2 of design 49b section 4):
 * same type, start and note, still running; a pause sets `paused_at` (not already paused, at or after the start and
 * not past `now` + 5 min) and, on a bottle, may only add to its history; a resume removes `paused_at` (it was paused),
 * folds the pause into `paused_seconds` and `pause_count` and may move the nursing side clock forward. Recorded paused
 * time and the pause count never decrease, a bottle's history only grows, and every other member stays exactly as
 * stored (empty ones too: nothing is filled), except `updated_via`, which may only appear as `handsfree`.
 */
export function pausesOnly(
  op: 'pause' | 'resume',
  stored: BabyEvent,
  next: Pick<BabyEvent, 'typeId' | 'startedAt' | 'endedAt' | 'payload' | 'notes'>,
  now: Date,
): boolean {
  if (!isRunning(stored) || next.endedAt !== null) return false;
  if (next.typeId !== stored.typeId) return false;
  if (Date.parse(next.startedAt) !== Date.parse(stored.startedAt)) return false;
  if ((next.notes?.trim() || null) !== (stored.notes?.trim() || null)) return false;
  const before = readPause(stored.payload);
  const after = readPause(next.payload);
  if (op === 'pause') {
    if (before.pausedAt !== null || after.pausedAt === null) return false;
    const pausedAt = Date.parse(after.pausedAt);
    if (pausedAt < Date.parse(stored.startedAt) || pausedAt > now.getTime() + MAX_FUTURE_END_MS) {
      return false;
    }
  } else if (before.pausedAt === null || Object.hasOwn(next.payload, PAUSED_AT_KEY)) {
    return false;
  }
  if (after.pausedSeconds < before.pausedSeconds || after.count < before.count) return false;
  for (const key of [PAUSED_SECONDS_KEY, PAUSE_COUNT_KEY]) {
    const old = rawNumber(stored.payload, key);
    const later = rawNumber(next.payload, key);
    if (old !== null && (later === null || later < old)) return false;
  }
  if (Object.hasOwn(stored.payload, SEGMENTS_KEY) && !Object.hasOwn(next.payload, SEGMENTS_KEY)) {
    return false;
  }
  if (
    !historyOnlyExtends(getOwn(stored.payload, SEGMENTS_KEY), getOwn(next.payload, SEGMENTS_KEY))
  ) {
    return false;
  }
  const since = getOwn(stored.payload, SIDE_SINCE_KEY);
  if (op === 'resume' && since !== undefined) {
    const moved = getOwn(next.payload, SIDE_SINCE_KEY);
    if (typeof since !== 'string' || typeof moved !== 'string') return false;
    if (!(Date.parse(moved) >= Date.parse(since))) return false;
  }
  const changeable = op === 'pause' ? PAUSE_CHANGES : RESUME_CHANGES;
  const isBottle = getOwn(stored.payload, 'method') === 'bottle';
  const keys = new Set([...Object.keys(stored.payload), ...Object.keys(next.payload)]);
  return [...keys].every((key) => {
    if (changeable.has(key) && (key !== SEGMENTS_KEY || isBottle)) return true;
    const old = getOwn(stored.payload, key);
    const value = getOwn(next.payload, key);
    if (key === UPDATED_VIA_KEY && isEmptyValue(old) && value === HANDS_FREE_VIA) return true;
    return (
      Object.hasOwn(stored.payload, key) === Object.hasOwn(next.payload, key) &&
      sameJson(old, value)
    );
  });
}

/** Why hands-free may not pause or resume `stored` with `next`, or null when it may. */
function controlRefusal(
  op: 'pause' | 'resume',
  context: HandsFreeContext,
  stored: BabyEvent,
  next: Pick<BabyEvent, 'typeId' | 'startedAt' | 'endedAt' | 'payload' | 'notes'>,
): HandsFreeOutcome | null {
  const now = context.now.getTime();
  // The app's lock (the Pause and Resume buttons), then the API's rule for this very write.
  if (
    !canControlTimer(context.baby, stored, now) ||
    (!canChangeEvent(context.baby, stored) && !isRunningControlChange(stored, next, now))
  ) {
    return { code: 'locked' };
  }
  if (!pausesOnly(op, stored, next, context.now)) return { code: 'pause_changes_entry' };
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
 * did was that creation (a stop, a pause or a resume is never reverted, even of its own entry), at most `UNDO_WINDOW_MS` after it, still marked as
 * hands-free's, the person's own, and unchanged since (its edit time is the one hands-free wrote). One level:
 * after it the slot is empty, so a second undo finds nothing.
 */
function planUndo(context: HandsFreeContext): HandsFreePlan {
  if (!canLog(context.baby)) return nothing({ code: 'not_allowed' });
  const last = context.last;
  if (!last || last.account !== context.account || last.babyId !== context.baby.id) {
    return nothing({ code: 'nothing_to_undo' });
  }
  if (last.kind !== 'created') {
    return nothing({ code: last.kind === 'stopped' ? 'undo_stop' : 'undo_pause' });
  }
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
  // Newest first: a code-point comparison of the ISO times (never a locale's collation: the wake core, design 51 D3).
  const last = feeds.sort((a, b) => byText(b.startedAt, a.startedAt))[0];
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

/** The kind of a stored diaper (`content`): WET, DIRTY, MIXED; anything else (DRY, none) is `other`. */
function storedDiaperKind(event: BabyEvent): DiaperKind | 'other' {
  const content = payloadString(event, 'content');
  if (content === 'WET') return 'wet';
  if (content === 'DIRTY') return 'dirty';
  if (content === 'MIXED') return 'both';
  return 'other';
}

/** A stored kind answers a question about `asked`: a mixed diaper had both, so it answers "wet" and "dirty". */
function diaperAnswers(stored: DiaperKind | 'other', asked: DiaperKind | null): boolean {
  if (asked === null) return true;
  if (stored === asked) return true;
  return stored === 'both' && asked !== 'both';
}

/** "Quando foi a última fralda (de cocô)": the newest past diaper of that kind; facts only. */
function planLastDiaper(
  command: Extract<HandsFreeCommand, { kind: 'ask_last_diaper' }>,
  context: HandsFreeContext,
): HandsFreePlan {
  const type = typeForKey(context.types, 'diaper');
  const diapers = pastLiveEvents(context.events, context.now).filter(
    (e) => e.typeId === type?.id && diaperAnswers(storedDiaperKind(e), command.diaper),
  );
  const last = diapers.sort((a, b) => byText(b.startedAt, a.startedAt))[0];
  if (!last) return nothing({ code: 'no_diapers', asked: command.diaper });
  return nothing({
    code: 'last_diaper',
    at: last.startedAt,
    diaper: storedDiaperKind(last),
    asked: command.diaper,
  });
}

/** "Quando ela dormiu", "quando ela acordou", "há quanto tempo ela dorme": the newest past sleep (nap or night). */
function planLastSleep(context: HandsFreeContext): HandsFreePlan {
  const sleepTypeId = typeForKey(context.types, 'sleep')?.id;
  const sleeps = pastLiveEvents(context.events, context.now).filter((e) =>
    isSleepTimer(e, sleepTypeId),
  );
  const last = sleeps.sort((a, b) => byText(b.startedAt, a.startedAt))[0];
  if (!last) return nothing({ code: 'no_sleeps' });
  const nowIso = context.now.toISOString();
  // An end after now (another phone's clock) is not over yet as far as this moment knows.
  const endedAt = last.endedAt !== null && last.endedAt <= nowIso ? last.endedAt : null;
  return nothing({
    code: 'last_sleep',
    at: last.startedAt,
    endedAt,
    sleepKind: getOwn(last.payload, 'kind') === 'night' ? 'night' : 'nap',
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

/** Which running timer `event` is, for a pause or a resume (`other`: a timer hands-free does not pause). */
function pauseTimerOf(event: BabyEvent, types: readonly EventType[]): PauseTimer | 'other' {
  const feedingTypeId = typeForKey(types, 'feeding')?.id;
  const sleepTypeId = typeForKey(types, 'sleep')?.id;
  if (isNursingEvent(event, feedingTypeId)) return 'nursing';
  if (event.typeId === feedingTypeId && getOwn(event.payload, 'method') === 'bottle') {
    return 'bottle';
  }
  if (isSleepTimer(event, sleepTypeId)) return 'sleep';
  if (event.typeId === sleepTypeId && getOwn(event.payload, 'kind') === 'night_waking') {
    return 'waking';
  }
  return 'other';
}

/**
 * "Pausar" / "retomar" (design 49b section 4a): pauses the one running timer of the kind named that is not paused
 * (resume: the one that is), writing exactly what the app's tap writes. Without a kind it acts only when exactly one
 * timer runs at all, paused or not and of any kind (other timers included), so it never picks by pause state; "sono" /
 * "sleep" never means a night waking.
 * Nothing written when none runs, when the one named is already in that state (with its time), when several could be
 * meant, when the only one is a timer hands-free does not pause, for the app's lock, or when the write would change
 * anything but the running state. Another origin's entry keeps its `via` and gets `updated_via: handsfree`.
 */
function planPauseResume(
  command: Extract<HandsFreeCommand, { kind: 'pause' | 'resume' }>,
  context: HandsFreeContext,
): HandsFreePlan {
  const op = command.kind;
  const running = context.events
    .filter(isRunning)
    .map((event) => ({ event, timer: pauseTimerOf(event, context.types) }))
    .sort((a, b) => byText(a.event.startedAt, b.event.startedAt));
  const named =
    command.target === null ? running : running.filter((r) => r.timer === command.target);
  if (named.length === 0) {
    return nothing({ code: 'pause_nothing_running', target: command.target });
  }
  // A bare command acts only when exactly one timer runs at all (paused or not, of any kind): never a guess.
  if (command.target === null && named.length > 1) {
    return nothing({ code: 'several_timers', command: op, target: null, count: named.length });
  }
  if (command.target === null && named[0].timer === 'other') {
    return nothing({ code: 'pause_unsupported' });
  }
  const wanted = op === 'resume';
  const candidates = named.filter((r) => isPaused(r.event) === wanted);
  if (candidates.length === 0) {
    if (named.length > 1 && command.target !== null) {
      return nothing({
        code: op === 'pause' ? 'none_to_pause' : 'none_to_resume',
        target: command.target,
      });
    }
    const [only] = named;
    const at =
      op === 'pause'
        ? (readPause(only.event.payload).pausedAt ?? only.event.startedAt)
        : only.event.startedAt;
    return nothing({
      code: op === 'pause' ? 'already_paused' : 'not_paused',
      timer: only.timer,
      at,
    });
  }
  if (candidates.length > 1) {
    return nothing({
      code: 'several_timers',
      command: op,
      target: command.target,
      count: candidates.length,
    });
  }
  const [{ event: stored, timer }] = candidates;
  if (timer === 'other') return nothing({ code: 'pause_unsupported' });
  const at = context.now.getTime();
  const type = context.types.find((t) => t.id === stored.typeId);
  const tapped = op === 'pause' ? pausedPayload(stored, type, at) : resumedPayload(stored, at);
  const payload = markedChanged(tapped);
  const refusal = controlRefusal(op, context, stored, { ...stored, payload });
  if (refusal) return nothing(refusal);
  return {
    outcome: {
      code: op === 'pause' ? 'timer_paused' : 'timer_resumed',
      at: context.now.toISOString(),
      timer,
    },
    writes: [
      { op, id: stored.id, payload, updatedVia: payload === tapped ? null : HANDS_FREE_VIA },
    ],
    remember: op === 'pause' ? 'paused' : 'resumed',
  };
}

/**
 * "Dei o remédio" (the wake word mode, design 51 section 18.7, Alexa's `LogMedication` of design 32 section 5.4): a dose of
 * the one medicine whose prescription is active on the local today, written as the app's "given" writes a fixed dose
 * (the registered medicine, its prescription and its dose copied, one instant entry). Nothing is computed, checked or
 * judged (no interval, no "too early"); a per-kg dose, which the app computes and asks about, is never logged; none or
 * several active prescriptions: nothing is guessed. The wake mode writes it only after a spoken "sim" (wakeRules.ts
 * `wakeTier`, reason `medication`).
 */
function planLogMedication(context: HandsFreeContext): HandsFreePlan {
  const type = typeForKey(context.types, 'medication');
  if (!type) return nothing({ code: 'not_available' });
  // Which prescriptions are active depends on the local day: facts of another day never plan a dose.
  const medicines = context.medication?.medicines ?? [];
  const valid = context.medication?.medicinesValid ?? null;
  const now = context.now.getTime();
  const known = valid !== null && now >= Date.parse(valid.from) && now < Date.parse(valid.until);
  if (medicines.length > 0 && !known) return nothing({ code: 'medicines_unknown' });
  if (medicines.length === 0) return nothing({ code: 'no_medicine' });
  if (medicines.length > 1) return nothing({ code: 'several_medicines' });
  const [medicine] = medicines;
  if (medicine.perKg) return nothing({ code: 'medicine_per_kg' });
  const given = {
    medicationId: medicine.medicationId,
    ...(medicine.name === undefined ? {} : { name: medicine.name }),
    ...(medicine.dose === undefined
      ? {}
      : { dose: { amount: medicine.dose.amount, unit: medicine.dose.unit } }),
    prescriptionId: medicine.prescriptionId,
  };
  const at = context.now.toISOString();
  return {
    outcome: { code: 'medication_logged', at },
    writes: [create(type.id, at, at, { medications: [given] }, 'medication')],
    remember: 'created',
  };
}

/**
 * "Tem algum remédio para dar" (the wake word mode, Alexa's `ReadMedicationReminder`): the family's own reminders as the
 * app computes them (medicationFacts.ts), when they hold at `now`: computed at or before it, not past their `until`, and
 * no dose logged after they were computed (a queued "dei o remédio" changes them). Else nothing is said but that the app
 * tells it. A Doctor never gets reminders.
 */
function planMedicationReminder(context: HandsFreeContext): HandsFreePlan {
  if (isDoctor(context.baby)) return nothing({ code: 'not_allowed' });
  const reminder = context.medication?.reminder ?? null;
  if (!reminder) return nothing({ code: 'reminder_unknown' });
  const now = context.now.getTime();
  const at = Date.parse(reminder.at);
  const until = reminder.until === null ? at + 1 : Date.parse(reminder.until);
  const medicationTypeId = typeForKey(context.types, 'medication')?.id;
  const doseSince = context.events.some(
    (e) => e.deletedAt === null && e.typeId === medicationTypeId && Date.parse(e.startedAt) > at,
  );
  if (now < at || now >= until || doseSince) return nothing({ code: 'reminder_unknown' });
  return nothing({ code: 'medication_reminder', due: reminder.due, nextAt: reminder.nextAt });
}

/** What `command` does to the log, or why it does nothing. */
export function planHandsFree(command: HandsFreeCommand, context: HandsFreeContext): HandsFreePlan {
  switch (command.kind) {
    case 'ask_last_feed':
      return planLastFeed(context);
    case 'ask_milk_today':
      return planMilkToday(context);
    case 'ask_last_diaper':
      return planLastDiaper(command, context);
    case 'ask_last_sleep':
      return planLastSleep(context);
    case 'ask_medication_reminder':
      return planMedicationReminder(context);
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
    case 'pause':
    case 'resume':
      return planPauseResume(command, context);
    case 'log_medication':
      return planLogMedication(context);
  }
}
