import type { BabyEvent } from '../db/models';
import { getOwn } from '../util/ownProperty';
import {
  BOTTLE_MAX_ML,
  BOTTLE_MIN_ML,
  type HandsFreeCommand,
  type PauseTarget,
} from '../voice/commandParser';
import {
  sameJson,
  type EntryKind,
  type HandsFreeCode,
  type HandsFreeContext,
  type HandsFreePlan,
  type LastWrite,
} from './handsFreeRules';
import { sha256Hex } from '../session/sha256';
import {
  contextFromSlice,
  FREE_TEXT_KEYS,
  planningSliceOf,
  withoutMedicineDetails,
  type PlanningSlice,
} from './planningSlice';
import {
  dosedMedicines,
  EARLIEST_SPOKEN_AT,
  isMedicationDose,
  planOnSlice,
  TIER_REASONS,
  TWIN_WINDOW_MS,
  wakeTier,
  type TierReason,
  type WakePlan,
} from './wakeRules';

/*
 * The native queue of parsed commands (docs/design/51-wake-word.md sections 3.3, 3.4 and 17.3.4, iOS):
 * what a queued entry is, how native data is read back (strictly: anything else is not an entry), and the projection
 * of the pending entries onto the snapshot, so the core plans the next command as if they were written ("acordou"
 * stops the sleep a queued "dormiu" started). Pure: nothing here writes; the page's runner writes when it drains the
 * queue, planning again on the real data. Never a transcript, never audio: an entry holds the parsed command only.
 */

export interface WakeQueueEntry {
  /** UUID made at speak time: the event id of what the drain writes (idempotent). */
  id: string;
  /** The opaque account key (wakeWord/wakeHost.ts `wakeAccountKey`): another account never drains it. */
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
  /** The reasons the question named when it was asked (empty for tier A): a "sim" covers only these (`drainCheck`). */
  asked: TierReason[];
  /** The event the plan stops, pauses, resumes or deletes; null for a create. Another target at the drain: `changed`. */
  target: string | null;
  /**
   * The fingerprint of what the phone said and what the command does (`toldOf`: SHA-256 hex of the outcome, each write's
   * own changes and the undo slot's move; the family's words and the formula's name left out): every value told or
   * derived (side, sleep kind, amount, content, formula, timed or finished, the entries reached, a length, a paused
   * time) must be the same at the drain, else `changed`; members of an entry the command leaves alone never count.
   * Never words: 64 hex digits.
   */
  told: string;
  /**
   * A dose only (design 51 section 18.7): the opaque revision of the prescription and medicine the phone planned it on
   * (`WakeMedicine.revision`: no name, amount or unit). The drain writes the dose only while the same revision is
   * current (a dose, unit or name changed since: `changed`); a dose entry without it is `changed`.
   */
  revision?: string;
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
    case 'log_medication':
      return hasOnly(value, ['kind']) ? { kind } : null;
    default:
      // The questions are answered at speak time and never queued.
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
  'asked',
  'target',
  'told',
];

/** Members an entry may also have: `revision` (a dose only). */
const OPTIONAL_ENTRY_KEYS = ['revision'];
const REVISION = /^[0-9a-f]{32}$/;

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
  last_diaper: true,
  no_diapers: true,
  last_sleep: true,
  no_sleeps: true,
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
  medication_logged: true,
  medication_reminder: true,
  reminder_unknown: true,
  no_medicine: true,
  several_medicines: true,
  medicine_per_kg: true,
  medicines_unknown: true,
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
  if (!isRecord(value) || !hasOnly(value, [...ENTRY_KEYS, ...OPTIONAL_ENTRY_KEYS])) return null;
  if (!ENTRY_KEYS.every((key) => Object.hasOwn(value, key))) return null;
  const rawId = member(value, 'id');
  const account = member(value, 'account');
  const babyId = member(value, 'babyId');
  const spokenAt = member(value, 'spokenAt');
  const tier = member(value, 'tier');
  const confirmedAt = member(value, 'confirmedAt');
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
  const asked = askedOf(member(value, 'asked'));
  const target = member(value, 'target');
  const told = member(value, 'told');
  if (asked === null || !(target === null || (typeof target === 'string' && target !== ''))) {
    return null;
  }
  if (typeof told !== 'string' || !TOLD.test(told)) return null;
  const revision = member(value, 'revision');
  if (revision !== undefined && (typeof revision !== 'string' || !REVISION.test(revision))) {
    return null;
  }
  // A tier B entry carries what it asked about and its "sim"; a tier A entry asked nothing.
  if (
    tier === 'A'
      ? asked.length > 0 || confirmedAt !== null
      : asked.length === 0 || confirmedAt === null
  ) {
    return null;
  }
  return {
    id,
    account,
    babyId,
    spokenAt,
    command,
    tier,
    confirmedAt,
    preOutcome: preOutcome as HandsFreeCode,
    asked,
    target,
    told,
    ...(typeof revision === 'string' ? { revision } : {}),
  };
}

const TOLD = /^[0-9a-f]{64}$/;

/** Payload members never put into the fingerprint: the family's words and the formula's name (the id stays). */
const UNTOLD_KEYS: ReadonlySet<string> = new Set([...FREE_TEXT_KEYS, 'formula_name']);

/** A canonical JSON text: object members sorted by code point, undefined members left out, names left out. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return value === undefined ? 'null' : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record)
    .filter((key) => record[key] !== undefined && !UNTOLD_KEYS.has(key))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

/**
 * What one write of a plan does, for the fingerprint: a create with its whole payload; a stop, pause or resume with its
 * target, its end and only the payload members it adds, changes (new value) or removes (null), compared with the
 * target as stored (`events`); a delete with its target. The rest of the target's payload is untouched: another
 * phone's value there (a place, a note's kind it never reads) never blocks the command, and the write keeps it.
 */
function writeDone(write: WakePlan['writes'][number], events: readonly BabyEvent[]): unknown {
  // A dose: which medicine and prescription only (the phone never says a name or an amount, and never has them).
  if (write.op === 'create') return { ...write, payload: withoutMedicineDetails(write.payload) };
  if (write.op === 'delete') return write;
  const stored = events.find((event) => event.id === write.id)?.payload ?? {};
  const changed: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(stored), ...Object.keys(write.payload)])) {
    const before = Object.hasOwn(stored, key) ? stored[key] : undefined;
    const after = Object.hasOwn(write.payload, key) ? write.payload[key] : undefined;
    if (!sameJson(before, after)) changed[key] = after === undefined ? null : after;
  }
  return write.op === 'stop'
    ? { op: write.op, id: write.id, endedAt: write.endedAt, changed }
    : { op: write.op, id: write.id, updatedVia: write.updatedVia, changed };
}

/**
 * The fingerprint of a plan (design 51 section 17.3.4 `told`): the SHA-256 hex, in canonical JSON without the family's
 * words or the formula's name, of what the phone said (the outcome: amounts, sides, the sleep kind, minutes, the
 * timer...), what each write does (`writeDone`: whole creates, the members a stop, pause or resume changes, the entry
 * an undo deletes) and how the undo slot moves. `events` are the entries the plan was made on (the targets as stored).
 * The plan on the snapshot and on the real data give the same fingerprint exactly when they say and do the same
 * thing, so the drain writes only what the person was told, and nothing it never read stops it.
 */
export function toldOf(plan: WakePlan, events: readonly BabyEvent[]): string {
  return sha256Hex(
    canonical({
      outcome: plan.outcome,
      writes: plan.writes.map((write) => writeDone(write, events)),
      remember: plan.remember,
    }),
  );
}

/** The stored reasons of a question: known reasons, each once; null for anything else. */
function askedOf(value: unknown): TierReason[] | null {
  if (!Array.isArray(value)) return null;
  const known = value.every(
    (reason) => typeof reason === 'string' && TIER_REASONS.includes(reason as TierReason),
  );
  return known && new Set(value).size === value.length ? (value as TierReason[]) : null;
}

/** Code-point order (never a locale's collation: the core runs on JavaScriptCore, design 51 D3). */
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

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
    .sort((a, b) => a.spokenAt - b.spokenAt || byText(a.id, b.id));
}

/**
 * Whether `plan` (the entry's command planned again) may be applied only with a "sim": its tier recomputed on the data
 * it touches now (undo, another's entry, a bottle above 300 ml or of 20 ml or less: design 51 section 4.3), or the tier
 * native stored, which can only add strictness. The noisy state, the n-best amounts and an untrusted voice phrase
 * (`added_phrase`, design 53) are known at speak time only: native stores tier B for them.
 */
export function needsConfirmation(
  entry: WakeQueueEntry,
  plan: WakePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events'>,
): boolean {
  const tier = wakeTier(plan, context, { noisy: false, amountsAgree: true });
  return entry.tier === 'B' || tier.tier === 'B';
}

/** The event a plan stops, pauses, resumes or deletes (its first such write), null when it only creates. */
export function planTarget(plan: Pick<WakePlan, 'writes'>): string | null {
  for (const write of plan.writes) if (write.op !== 'create') return write.id;
  return null;
}

/**
 * The revision a dose plan copies (design 51 section 18.7): the `revision` of the prescription each dose of the plan names,
 * from `context`'s medicines; null for a plan without a dose; '' when a dose names a prescription the facts lack (never
 * equal to an entry's).
 */
export function doseRevision(
  plan: Pick<WakePlan, 'writes'>,
  context: Pick<HandsFreeContext, 'medication'>,
): string | null {
  const prescriptions = plan.writes.flatMap((write) => {
    if (write.op !== 'create' || !isMedicationDose(write)) return [];
    const list = getOwn(write.payload, 'medications');
    return Array.isArray(list)
      ? list.map((item: unknown) =>
          isRecord(item) && typeof item.prescriptionId === 'string' ? item.prescriptionId : '',
        )
      : [''];
  });
  if (prescriptions.length === 0) return null;
  const revisions = prescriptions.map(
    (id) =>
      context.medication?.medicines.find((m) => id !== '' && m.prescriptionId === id)?.revision ??
      '',
  );
  return revisions.includes('') ? '' : revisions.join(',');
}

/** What the drain does with an entry whose plan on the real data is `plan` (wakeWord/queueDrain.ts, design 51 D5). */
export type DrainCheck = 'written' | 'changed' | 'needs_confirmation' | 'duplicate';

/**
 * A dose of the same medicine logged since the entry was spoken (design 51 section 18.7): created after the spoken moment
 * less the repeat window, or dated at or after it, by anyone (the app, Alexa, another phone), and not the entry itself.
 * The person said "sim" to a dose that was not there yet, so the drain never writes a second one.
 */
function doseLoggedSince(
  entry: WakeQueueEntry,
  plan: WakePlan,
  context: Pick<HandsFreeContext, 'events'>,
): boolean {
  const medicines = plan.writes.flatMap((write) =>
    write.op === 'create' && isMedicationDose(write) ? dosedMedicines(write.payload) : [],
  );
  if (medicines.length === 0) return false;
  const from = entry.spokenAt - TWIN_WINDOW_MS.medication;
  return context.events.some(
    (event) =>
      event.id !== entry.id &&
      event.deletedAt === null &&
      (Date.parse(event.createdAt) > entry.spokenAt ||
        Date.parse(event.startedAt) >= entry.spokenAt ||
        (Date.parse(event.createdAt) >= from && !entry.asked.includes('duplicate'))) &&
      dosedMedicines(event.payload).some((id) => medicines.includes(id)),
  );
}

/**
 * Whether the drain writes `entry` when its command, planned again at its spoken moment, gives `plan` on `context` (the
 * one pure predicate of design 51 D5, shared by the runner's drain and `projectQueue`, so the core projects exactly
 * what the drain will write on the same data). `changed`: the plan writes nothing, gives another outcome code than the
 * one the phone said, reaches another entry, or would say or write anything else than what the phone said and planned
 * (`told`: another side, sleep kind, formula, pause count...), or a dose whose prescription or medicine changed since
 * (`revision`, design 51 section 18.7). `duplicate`: a like entry was created a moment ago and the question
 * did not say so (a "sim" to "log a bottle" never covers "there is one already"). `needs_confirmation`: the tier on
 * these data is B (or the file says B) and the entry has no "sim". The person's policy "ask before every write" is
 * never applied here: it decided what was asked at speak time, and turning it on later never holds back an entry
 * spoken while it was off.
 */
export function drainCheck(
  entry: WakeQueueEntry,
  plan: WakePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events' | 'medication'>,
): DrainCheck {
  if (plan.writes.length === 0 || plan.outcome.code !== entry.preOutcome) return 'changed';
  if (planTarget(plan) !== entry.target || toldOf(plan, context.events) !== entry.told) {
    return 'changed';
  }
  const revision = doseRevision(plan, context);
  if (revision !== null && entry.revision !== revision) return 'changed';
  if (doseLoggedSince(entry, plan, context)) return 'duplicate';
  const tier = wakeTier(plan, context, { noisy: false, amountsAgree: true, checkTwins: true });
  if (
    tier.tier === 'B' &&
    tier.reasons.includes('duplicate') &&
    !entry.asked.includes('duplicate')
  ) {
    return 'duplicate';
  }
  if ((tier.tier === 'B' || entry.tier === 'B') && entry.confirmedAt === null) {
    return 'needs_confirmation';
  }
  return 'written';
}

/**
 * The id of the n-th write of a plan that creates: the first create gets the entry id, as the drain gives it
 * (handsFreeRunner.ts, `writeWake`'s one-id rule); a second create would roll the drain back, so it never exists.
 */
const createdId = (entry: WakeQueueEntry, n: number, first: boolean) =>
  first ? entry.id : `${entry.id}#${n}`;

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
  let creates = 0;
  const replace = (id: string, change: (event: BabyEvent) => BabyEvent) => {
    events = events.map((event) => (event.id === id ? change(event) : event));
  };
  for (const [n, write] of plan.writes.entries()) {
    if (write.op === 'create') {
      const event: BabyEvent = {
        id: createdId(entry, n, creates === 0),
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
      creates += 1;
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
 * entry already written (drained, not yet acknowledged), and one the drain would not write (`drainCheck`: another
 * plan, a missing "sim", a repeat nobody was asked about). Without a current consent nothing is projected.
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
    if (plan.outcome.code === 'consent_required') return projected;
    if (drainCheck(entry, plan, contextFromSlice(projected, moment)) !== 'written')
      return projected;
    return applied(projected, entry, plan as HandsFreePlan);
  }, slice);
}

/**
 * "Desfazer" on a command still in the queue (design 51 section 3.4): when the undo's plan (made on the projected
 * slice, so the undo rules apply: own, last, 60 minutes, unedited) deletes what a queued entry would create, and that
 * entry is not written yet (`written`: the slice before projection), the entry is removed from the queue instead and
 * nothing is written. Returns its id, else null (a written entry, or one the drain holds (`inFlight`), is undone by the
 * runner, as any other).
 */
export function queuedUndoTarget(
  plan: WakePlan,
  entries: readonly WakeQueueEntry[],
  written: PlanningSlice,
  inFlight: readonly string[] = [],
): string | null {
  if (plan.writes.length !== 1) return null;
  const [write] = plan.writes;
  if (write.op !== 'delete') return null;
  const entry = entries.find((e) => e.id === write.id);
  if (!entry || alreadyWritten(written, entry)) return null;
  // Handed to the page's drain and not acknowledged yet: it may be written right now, so it is undone as a written
  // entry (an undo entry the next drain applies), never removed from under the drain (design 51 D5).
  if (inFlight.includes(entry.id)) return null;
  return entry.id;
}

/* ---------- the two files of design 51 section 17.3.4 ---------- */

/** What an account key may be (design 51 section 3.6): 8-128 of `A-Z a-z 0-9 . _ : -`, never an e-mail or a name. */
export const ACCOUNT_KEY = /^[A-Za-z0-9._:-]{8,128}$/;

export const WAKE_SNAPSHOT_FORMAT = 'lotties-wake-snapshot';
export const WAKE_QUEUE_FORMAT = 'lotties-wake-queue';
export const WAKE_FILE_VERSION = 1;

/** Why the core may not write for this account now (the page's reasons to stop on Android, design 51 D4). */
export type WakeBlocked = 'no_baby' | 'role_cannot_log' | 'consent_required';
const BLOCKED: readonly WakeBlocked[] = ['no_baby', 'role_cannot_log', 'consent_required'];

/** `snapshot.json`: written by the page (`wakeWriteSnapshot`), read by the core. */
export interface WakeSnapshotFile {
  format: typeof WAKE_SNAPSHOT_FORMAT;
  version: typeof WAKE_FILE_VERSION;
  accountKey: string;
  /** Epoch ms, the page's clock when it wrote the file (the questions' answers say "as far as this phone knows" when old). */
  writtenAt: number;
  /** The person's policy "ask before every write" (design 51 D6). */
  confirmEveryWrite: boolean;
  /** Null, or why nothing may be written (then `slice` is null). */
  blocked: WakeBlocked | null;
  /** The selected baby's planning slice, `account` and `last.account` = the account key; null when blocked. */
  slice: PlanningSlice | null;
  /**
   * The voice phrases this page kept (docs/design/53-voice-synonym-catalog.md section 5.3), absent when it kept none.
   * Never makes the snapshot unreadable: a member that is not one is read as absent (`snapshotPhrasesOf`).
   */
  phrases?: WakeSnapshotPhrases;
}

/**
 * The snapshot's voice phrases (design 53 section 5.3): the entries the page kept with its full check (`applyPhrases`),
 * per wake language, as the document holds them (`id`, `phrase`, `intent`, `slots`, `trusted`: no family data), the
 * document's version and the page's core bundle id. The core uses them only when `bundle` is its own build and checks
 * them again cheaply (S1-S4, S6); else the built-in parser alone reads.
 */
export interface WakeSnapshotPhrases {
  /** The voice phrases document's version (a positive integer). */
  version: number;
  /** The wake core bundle the page was built with (wakeWord/core/coreBundle.ts `coreBundleId`). */
  bundle: string;
  /** Per wake language tag ("pt-BR", "en"), the kept entries; a language with none is absent. */
  entries: Partial<Record<'pt-BR' | 'en', unknown[]>>;
}

/** At most this many entries per language (design 53 section 3.2). */
const SNAPSHOT_PHRASES_PER_LANGUAGE = 200;
const BUNDLE_ID = /^[A-Za-z0-9._-]{1,64}$/;
const PHRASE_LANGUAGES: readonly string[] = ['pt-BR', 'en'];

/** The snapshot's `phrases` member read strictly, else null (then the built-in parser alone reads). */
export function snapshotPhrasesOf(value: unknown): WakeSnapshotPhrases | null {
  if (!isRecord(value) || !hasOnly(value, ['version', 'bundle', 'entries'])) return null;
  const version = member(value, 'version');
  const bundle = member(value, 'bundle');
  const entries = member(value, 'entries');
  if (typeof version !== 'number' || !Number.isSafeInteger(version) || version <= 0) return null;
  if (typeof bundle !== 'string' || !BUNDLE_ID.test(bundle)) return null;
  if (!isRecord(entries) || !hasOnly(entries, PHRASE_LANGUAGES)) return null;
  const read: WakeSnapshotPhrases['entries'] = {};
  for (const language of PHRASE_LANGUAGES as readonly ('pt-BR' | 'en')[]) {
    const list = member(entries, language);
    if (list === undefined) continue;
    if (!Array.isArray(list) || list.length > SNAPSHOT_PHRASES_PER_LANGUAGE) return null;
    read[language] = [...(list as unknown[])];
  }
  return { version, bundle, entries: read };
}

const SNAPSHOT_KEYS = [
  'format',
  'version',
  'accountKey',
  'writtenAt',
  'confirmEveryWrite',
  'blocked',
  'slice',
];

/**
 * The snapshot file read back strictly (design 51 section 17.3.4), else null: exactly its members, a slice of this
 * account key (its `account` and the undo slot's) when nothing blocks, no slice when something does.
 */
export function wakeSnapshotOf(value: unknown): WakeSnapshotFile | null {
  if (!isRecord(value) || !hasOnly(value, [...SNAPSHOT_KEYS, 'phrases'])) return null;
  if (!SNAPSHOT_KEYS.every((key) => Object.hasOwn(value, key))) return null;
  const { format, version, accountKey, writtenAt, confirmEveryWrite, blocked } = value;
  if (format !== WAKE_SNAPSHOT_FORMAT || version !== WAKE_FILE_VERSION) return null;
  if (typeof accountKey !== 'string' || !ACCOUNT_KEY.test(accountKey)) return null;
  if (!epoch(writtenAt) || typeof confirmEveryWrite !== 'boolean') return null;
  if (blocked !== null && !BLOCKED.includes(blocked as WakeBlocked)) return null;
  if (blocked !== null) {
    if (value.slice !== null) return null;
    return {
      format,
      version,
      accountKey,
      writtenAt,
      confirmEveryWrite,
      blocked: blocked as WakeBlocked,
      slice: null,
    };
  }
  const slice = planningSliceOf(value.slice);
  if (!slice || slice.account !== accountKey) return null;
  if (slice.last && slice.last.account !== accountKey) return null;
  // The voice phrases (design 53 section 5.3): a member that is not one is left out, never a bad snapshot.
  const phrases = Object.hasOwn(value, 'phrases') ? snapshotPhrasesOf(value.phrases) : null;
  return {
    format,
    version,
    accountKey,
    writtenAt,
    confirmEveryWrite,
    blocked: null,
    slice,
    ...(phrases ? { phrases } : {}),
  };
}

/** `queue.json`, written by native only: the envelope, its entries still unread (`queueEntryOf` reads each). */
export interface WakeQueueFile {
  format: typeof WAKE_QUEUE_FORMAT;
  version: typeof WAKE_FILE_VERSION;
  accountKey: string;
  entries: unknown[];
}

/** The queue file's envelope read strictly, else null (then nothing in it is read, written or acknowledged). */
export function wakeQueueFileOf(value: unknown): WakeQueueFile | null {
  if (!isRecord(value) || !hasOnly(value, ['format', 'version', 'accountKey', 'entries'])) {
    return null;
  }
  const { format, version, accountKey, entries } = value;
  if (format !== WAKE_QUEUE_FORMAT || version !== WAKE_FILE_VERSION) return null;
  if (typeof accountKey !== 'string' || !ACCOUNT_KEY.test(accountKey)) return null;
  if (!Array.isArray(entries)) return null;
  return { format, version, accountKey, entries: [...entries] };
}
