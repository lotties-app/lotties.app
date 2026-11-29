import type { BabyEvent } from '../db/models';
import { getOwn } from '../util/ownProperty';
import {
  BOTTLE_MAX_ML,
  BOTTLE_MIN_ML,
  type HandsFreeCommand,
  type PauseTarget,
} from '../voice/commandParser';
import type {
  EntryKind,
  HandsFreeCode,
  HandsFreeContext,
  HandsFreePlan,
  LastWrite,
} from './handsFreeRules';
import type { PlanningSlice } from './planningSlice';
import { EARLIEST_SPOKEN_AT, planOnSlice, wakeTier, type WakePlan } from './wakeRules';

/*
 * The native queue of parsed commands (docs/design/51-wake-word.md sections 3.3 and 3.4, iOS with the screen locked):
 * what a queued entry is, how native data is read back (strictly: anything else is not an entry), and the projection
 * of the pending entries onto the snapshot, so the core plans the next command as if they were written ("acordou"
 * stops the sleep a queued "dormiu" started). Pure: nothing here writes; the page's runner writes when it drains the
 * queue, planning again on the real data. Never a transcript, never audio: an entry holds the parsed command only.
 */

export interface WakeQueueEntry {
  /** UUID made at speak time: the event id of what the drain writes (idempotent). */
  id: string;
  /** The device database name of the account (another account never drains it). */
  account: string;
  babyId: string;
  /** Epoch ms of the spoken moment: the clock of the plan, now and at the drain. */
  spokenAt: number;
  command: HandsFreeCommand;
  /** What native decided at speak time; never trusted alone (`needsConfirmation` decides again). */
  tier: 'A' | 'B';
  /** Epoch ms of the "sim"; an entry that needs one and lacks it is never written. */
  confirmedAt: number | null;
  /** What the phone said at speak time (an outcome code, never words). */
  preOutcome: HandsFreeCode;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PAUSE_TARGETS: readonly (PauseTarget | null)[] = ['nursing', 'bottle', 'sleep', null];

type Loose = Record<string, unknown>;
const isRecord = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const member = (record: Loose, key: string) => getOwn(record, key);
const hasOnly = (record: Loose, keys: readonly string[]) =>
  Object.keys(record).every((key) => keys.includes(key));

/** A queued command read back from native: exactly one of the parser's commands, else null. */
export function queuedCommandOf(value: unknown): HandsFreeCommand | null {
  if (!isRecord(value)) return null;
  const kind = member(value, 'kind');
  switch (kind) {
    case 'bottle': {
      const amountMl = member(value, 'amountMl');
      const content = member(value, 'content');
      const amountOk =
        typeof amountMl === 'number' &&
        Number.isInteger(amountMl) &&
        amountMl >= BOTTLE_MIN_ML &&
        amountMl <= BOTTLE_MAX_ML;
      const contentOk = content === null || content === 'formula' || content === 'breast_milk';
      if (!amountOk || !contentOk || !hasOnly(value, ['kind', 'amountMl', 'content'])) return null;
      return { kind, amountMl, content };
    }
    case 'nursing_start': {
      const side = member(value, 'side');
      if (!(side === null || side === 'left' || side === 'right')) return null;
      return hasOnly(value, ['kind', 'side']) ? { kind, side } : null;
    }
    case 'diaper': {
      const diaper = member(value, 'diaper');
      if (!(diaper === 'wet' || diaper === 'dirty' || diaper === 'both')) return null;
      return hasOnly(value, ['kind', 'diaper']) ? { kind, diaper } : null;
    }
    case 'pause':
    case 'resume': {
      const target = member(value, 'target');
      if (!PAUSE_TARGETS.includes(target as PauseTarget | null)) return null;
      return hasOnly(value, ['kind', 'target'])
        ? { kind, target: target as PauseTarget | null }
        : null;
    }
    case 'nursing_stop':
    case 'sleep_start':
    case 'sleep_end':
    case 'undo':
      return hasOnly(value, ['kind']) ? { kind } : null;
    default:
      // The two questions are answered at speak time and never queued.
      return null;
  }
}

const ENTRY_KEYS = [
  'id',
  'account',
  'babyId',
  'spokenAt',
  'command',
  'tier',
  'confirmedAt',
  'preOutcome',
];

/** Every outcome code the phone may have said (`satisfies` keeps the list equal to the type). */
const OUTCOME_CODES = {
  bottle_logged: true,
  bottle_started: true,
  nursing_started: true,
  nursing_stopped: true,
  sleep_started: true,
  sleep_ended: true,
  diaper_logged: true,
  undone: true,
  timer_paused: true,
  timer_resumed: true,
  last_feed: true,
  no_feeds: true,
  milk_today: true,
  no_milk_today: true,
  needs_amount: true,
  out_of_range: true,
  ambiguous: true,
  low_confidence: true,
  not_understood: true,
  not_allowed: true,
  not_available: true,
  invalid: true,
  sleep_already_running: true,
  nursing_already_running: true,
  no_running_sleep: true,
  several_running_sleeps: true,
  no_running_nursing: true,
  several_running_nursing: true,
  locked: true,
  stop_changes_entry: true,
  needs_details: true,
  nothing_to_undo: true,
  undo_stop: true,
  undo_expired: true,
  undo_edited: true,
  undo_not_own: true,
  undo_pause: true,
  pause_nothing_running: true,
  already_paused: true,
  not_paused: true,
  none_to_pause: true,
  none_to_resume: true,
  several_timers: true,
  pause_unsupported: true,
  pause_changes_entry: true,
} satisfies Record<HandsFreeCode, true>;

/** A "sim" comes within this after the command (the question, `confirm.listenMs`, and the answer): later is a bad file. */
export const CONFIRM_WITHIN_MS = 60_000;

const epoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= EARLIEST_SPOKEN_AT;

/**
 * One entry of `hands-free-queue.json` as native returns it, checked member by member; null when it is not one. The
 * stored `tier` is kept only as extra strictness: whether a "sim" is needed is decided again (`needsConfirmation`).
 */
export function queueEntryOf(value: unknown): WakeQueueEntry | null {
  if (!isRecord(value) || !hasOnly(value, ENTRY_KEYS)) return null;
  const rawId = member(value, 'id');
  const account = member(value, 'account');
  const babyId = member(value, 'babyId');
  const spokenAt = member(value, 'spokenAt');
  const tier = member(value, 'tier');
  const confirmedAt = member(value, 'confirmedAt') ?? null;
  const preOutcome = member(value, 'preOutcome');
  const command = queuedCommandOf(member(value, 'command'));
  const id = typeof rawId === 'string' ? rawId.toLowerCase() : null;
  if (id === null || !UUID.test(id)) return null;
  if (
    typeof account !== 'string' ||
    account === '' ||
    typeof babyId !== 'string' ||
    babyId === ''
  ) {
    return null;
  }
  if (!epoch(spokenAt) || !command || (tier !== 'A' && tier !== 'B')) return null;
  const confirmedOk =
    confirmedAt === null ||
    (epoch(confirmedAt) && confirmedAt >= spokenAt && confirmedAt <= spokenAt + CONFIRM_WITHIN_MS);
  if (!confirmedOk) return null;
  if (typeof preOutcome !== 'string' || !Object.hasOwn(OUTCOME_CODES, preOutcome)) return null;
  return {
    id,
    account,
    babyId,
    spokenAt,
    command,
    tier,
    confirmedAt,
    preOutcome: preOutcome as HandsFreeCode,
  };
}

/**
 * The entries a drain or a projection may consider for this account and baby, oldest first. An undo is never applied
 * without its "sim", whatever tier the file says; every other entry is decided on its plan (`needsConfirmation`).
 */
export function pendingEntries(
  entries: readonly WakeQueueEntry[],
  account: string,
  babyId: string,
): WakeQueueEntry[] {
  return entries
    .filter((entry) => entry.account === account && entry.babyId === babyId)
    .filter((entry) => entry.command.kind !== 'undo' || entry.confirmedAt !== null)
    .sort((a, b) => a.spokenAt - b.spokenAt || a.id.localeCompare(b.id));
}

/**
 * Whether `plan` (the entry's command planned again) may be applied only with a "sim": its tier recomputed on the data
 * it touches now (undo, another's entry, a bottle above 300 ml or of 20 ml or less: design 51 section 4.3), or the tier
 * native stored, which can only add strictness. The noisy state and the n-best amounts are known at speak time only:
 * native stores tier B for them.
 */
export function needsConfirmation(
  entry: WakeQueueEntry,
  plan: WakePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events'>,
): boolean {
  const tier = wakeTier(plan, context, { noisy: false, amountsAgree: true });
  return entry.tier === 'B' || tier.tier === 'B';
}

/** The id of the n-th entry a queued command creates: the entry id for the one an undo removes. */
const createdId = (entry: WakeQueueEntry, n: number, undoable: boolean) =>
  undoable ? entry.id : `${entry.id}#${n}`;

/** Whether the slice already holds what the entry wrote (drained but not yet acknowledged by native). */
const alreadyWritten = (slice: PlanningSlice, entry: WakeQueueEntry) =>
  slice.events.some((event) => event.id === entry.id || event.id.startsWith(`${entry.id}#`)) ||
  slice.lastStored?.id === entry.id;

/** `plan` applied to the slice's events, as the runner would write it at the spoken moment (memory only). */
function applied(slice: PlanningSlice, entry: WakeQueueEntry, plan: HandsFreePlan): PlanningSlice {
  const at = new Date(entry.spokenAt).toISOString();
  let events = [...slice.events];
  let created: BabyEvent | null = null;
  let createdKind: EntryKind = 'bottle';
  const replace = (id: string, change: (event: BabyEvent) => BabyEvent) => {
    events = events.map((event) => (event.id === id ? change(event) : event));
  };
  for (const [n, write] of plan.writes.entries()) {
    if (write.op === 'create') {
      const event: BabyEvent = {
        id: createdId(entry, n, write.undoable !== undefined),
        babyId: slice.baby.id,
        typeId: write.typeId,
        startedAt: write.startedAt,
        endedAt: write.endedAt,
        payload: write.payload,
        notes: null,
        createdBy: null,
        createdAt: at,
        updatedAt: at,
        clientUpdatedAt: at,
        deletedAt: null,
      };
      events.push(event);
      if (write.undoable) {
        created = event;
        createdKind = write.undoable;
      }
    } else if (write.op === 'stop') {
      replace(write.id, (e) => ({ ...e, endedAt: write.endedAt, payload: write.payload }));
    } else if (write.op === 'pause' || write.op === 'resume') {
      replace(write.id, (e) => ({ ...e, payload: write.payload }));
    } else {
      replace(write.id, (e) => ({ ...e, deletedAt: at }));
    }
  }
  const base = { account: slice.account, babyId: slice.baby.id, at };
  let last: LastWrite | null = slice.last;
  let lastStored = slice.lastStored;
  if (plan.remember === 'created' && created) {
    last = { kind: 'created', ...base, eventId: created.id, entry: createdKind, stamp: at };
    lastStored = created;
  } else if (
    plan.remember === 'stopped' ||
    plan.remember === 'paused' ||
    plan.remember === 'resumed'
  ) {
    last = { kind: plan.remember, ...base };
    lastStored = null;
  } else if (plan.remember === 'undone') {
    last = null;
    lastStored = null;
  }
  return { ...slice, events, last, lastStored };
}

/**
 * The slice with the pending entries projected on top, oldest first, each planned at its spoken moment on what came
 * before it (`planOnSlice`: the consent and the spoken-moment guards apply). Skipped, as the drain would skip them: an
 * entry already written (drained, not yet acknowledged), one that would write nothing now, and one that needs a "sim"
 * it does not have. Without a current consent nothing is projected.
 */
export function projectQueue(
  slice: PlanningSlice,
  entries: readonly WakeQueueEntry[],
): PlanningSlice {
  if (!slice.consentOk) return slice;
  return pendingEntries(entries, slice.account, slice.baby.id).reduce((projected, entry) => {
    if (alreadyWritten(projected, entry)) return projected;
    const moment = new Date(entry.spokenAt);
    const plan = planOnSlice(entry.command, projected, moment);
    if (plan.writes.length === 0 || plan.outcome.code === 'consent_required') return projected;
    if (needsConfirmation(entry, plan, projected) && entry.confirmedAt === null) return projected;
    return applied(projected, entry, plan as HandsFreePlan);
  }, slice);
}

/**
 * "Desfazer" on a command still in the queue (design 51 section 3.4): when the undo's plan (made on the projected
 * slice, so the undo rules apply: own, last, 60 minutes, unedited) deletes what a queued entry would create, and that
 * entry is not written yet (`written`: the slice before projection), the entry is removed from the queue instead and
 * nothing is written. Returns its id, else null (a written entry is undone by the runner, as any other).
 */
export function queuedUndoTarget(
  plan: WakePlan,
  entries: readonly WakeQueueEntry[],
  written: PlanningSlice,
): string | null {
  if (plan.writes.length !== 1) return null;
  const [write] = plan.writes;
  if (write.op !== 'delete') return null;
  const entry = entries.find((e) => e.id === write.id);
  if (!entry || alreadyWritten(written, entry)) return null;
  return entry.id;
}
