import type { BabyEvent } from '../db/models';
import { getOwn } from '../util/ownProperty';
import {
  BOTTLE_MAX_ML,
  BOTTLE_MIN_ML,
  type HandsFreeCommand,
  type PauseTarget,
} from '../voice/commandParser';
import {
  planHandsFree,
  type HandsFreeCode,
  type EntryKind,
  type HandsFreePlan,
  type LastWrite,
} from './handsFreeRules';
import { contextFromSlice, type PlanningSlice } from './planningSlice';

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
  tier: 'A' | 'B';
  /** Epoch ms of the "sim" (tier B only); a tier B entry without it is never written. */
  confirmedAt: number | null;
  /** What the phone said at speak time (an outcome code, never words). */
  preOutcome: HandsFreeCode;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE = /^[a-z_]{1,40}$/;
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

const epoch = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

/** One entry of `hands-free-queue.json` as native returns it, checked member by member; null when it is not one. */
export function queueEntryOf(value: unknown): WakeQueueEntry | null {
  if (!isRecord(value) || !hasOnly(value, ENTRY_KEYS)) return null;
  const id = member(value, 'id');
  const account = member(value, 'account');
  const babyId = member(value, 'babyId');
  const spokenAt = member(value, 'spokenAt');
  const tier = member(value, 'tier');
  const confirmedAt = member(value, 'confirmedAt') ?? null;
  const preOutcome = member(value, 'preOutcome');
  const command = queuedCommandOf(member(value, 'command'));
  if (typeof id !== 'string' || !UUID.test(id)) return null;
  if (
    typeof account !== 'string' ||
    account === '' ||
    typeof babyId !== 'string' ||
    babyId === ''
  ) {
    return null;
  }
  if (!epoch(spokenAt) || !command || (tier !== 'A' && tier !== 'B')) return null;
  if (confirmedAt !== null && !(epoch(confirmedAt) && confirmedAt >= spokenAt)) return null;
  if (typeof preOutcome !== 'string' || !CODE.test(preOutcome)) return null;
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
 * The entries a drain or a projection may apply for this account and baby, oldest first: a tier B entry counts only
 * with its "sim".
 */
export function pendingEntries(
  entries: readonly WakeQueueEntry[],
  account: string,
  babyId: string,
): WakeQueueEntry[] {
  return entries
    .filter((entry) => entry.account === account && entry.babyId === babyId)
    .filter((entry) => entry.tier === 'A' || entry.confirmedAt !== null)
    .sort((a, b) => a.spokenAt - b.spokenAt || a.id.localeCompare(b.id));
}

/** The id of the n-th entry a queued command creates: the entry id for the one an undo removes. */
const createdId = (entry: WakeQueueEntry, n: number, undoable: boolean) =>
  undoable ? entry.id : `${entry.id}#${n}`;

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
 * before it; an entry that would write nothing now is skipped (as the drain would skip it).
 */
export function projectQueue(
  slice: PlanningSlice,
  entries: readonly WakeQueueEntry[],
): PlanningSlice {
  return pendingEntries(entries, slice.account, slice.baby.id).reduce((projected, entry) => {
    const plan = planHandsFree(
      entry.command,
      contextFromSlice(projected, new Date(entry.spokenAt)),
    );
    return plan.writes.length === 0 ? projected : applied(projected, entry, plan);
  }, slice);
}

/**
 * "Desfazer" on a command still in the queue (design 51 section 3.4): when the undo's plan (made on the projected
 * slice, so the undo rules apply: own, last, 60 minutes, unedited) deletes what a queued entry would create, that entry
 * is removed from the queue instead and nothing is written. Returns its id, else null.
 */
export function queuedUndoTarget(
  plan: HandsFreePlan,
  entries: readonly WakeQueueEntry[],
): string | null {
  if (plan.writes.length !== 1) return null;
  const [write] = plan.writes;
  if (write.op !== 'delete') return null;
  return entries.some((entry) => entry.id === write.id) ? write.id : null;
}
