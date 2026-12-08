import { canLog } from '../baby/permissions';
import type { BabyRoutineDb } from '../db/database';
import {
  createEvent,
  deleteEvent,
  editEvent,
  pauseTimer,
  resumeTimer,
  type CommandOptions,
} from '../db/eventCommands';
import type { Baby, BabyEvent } from '../db/models';
import { eventsStartedSince, eventTypesFor, formulasFor, runningEvents } from '../db/queries';
import { DAY_MS } from '../now/eventFacts';
import { currentLocale } from '../i18n/i18n';
import { nativePlatform } from '../platform/nativeApp';
import { loadTimeBottles } from '../presets/timeBottlesStorage';
import type { UnitSystem } from '../units/system';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import type { SpeechLocale } from '../voice/numberWords';
import {
  LOOKBACK_DAYS,
  planHandsFree,
  sameJson,
  understand,
  type EntryKind,
  type HandsFreeContext,
  type HandsFreeOutcome,
  type HandsFreePlan,
  type Heard,
} from './handsFreeRules';
import { readLastWrite, rememberLastWrite } from './lastWrite';
import { loadMedicationFacts } from './medicationRead';
import { tapGate } from './tapRules';
import { drainCheck, type WakeQueueEntry } from './wakeQueue';
import {
  atSpokenMoment,
  liveSpokenMoment,
  planWake,
  samePlan,
  spokenMoment,
  understandWake,
  isMedicationDose,
  wakeTier,
  type WakePlan,
  type WakeRefusal,
  type WakeTier,
} from './wakeRules';
import type { SessionControl } from './wakeParser';
import { autoSignal, registerWrite } from '../voiceCheck/voiceCheckLedger';
import type { VoiceCheckAsked, VoiceCheckSource } from '../voiceCheck/voiceCheckModel';

/*
 * The only writer of hands-free (docs/design/49b-hands-free-logging.md section 4; the guard is
 * onlyWriter.test.ts): reads the baby's log from the local store, lets the pure command layer
 * (handsFreeRules.ts, then tapRules.ts `tapGate`) decide, and applies its writes with the same local commands a tap uses
 * (events + outbox, client GUIDs, idempotent upserts, soft delete; a pause or a resume is the app's
 * own Pause or Resume command and must write exactly the payload the rules checked), all in one
 * transaction, so it works offline and the sync sends it later. Nothing said is kept: the
 * alternatives are parsed here and dropped; nothing is logged.
 */

export interface HandsFreeRunContext {
  baby: Pick<Baby, 'id' | 'role' | 'userId'>;
  locale: SpeechLocale;
  units: UnitSystem;
  /** Default: the account's "Time bottle feedings" setting on this device. */
  timeBottles?: boolean;
  /**
   * The voice phrases this phone kept for `locale` (voice/phrases/phraseCache.ts `usablePhrases`, design 53); none
   * (the default): the built-in parser only.
   */
  phrases?: AppliedPhrases | null;
  /** Tests: the clock and the id source. */
  options?: CommandOptions;
}

export interface HandsFreeRun {
  outcome: HandsFreeOutcome;
  /** The entry an undo would remove now (the one this run created), else null. */
  createdId: string | null;
  /** The alternative of the n-best list the command came from (spoken runs). */
  index: number | null;
}

async function loadEvents(db: BabyRoutineDb, babyId: string, now: Date): Promise<BabyEvent[]> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS).toISOString();
  const byId = new Map<string, BabyEvent>();
  for (const event of [
    ...(await eventsStartedSince(db, babyId, since)),
    ...(await runningEvents(db, babyId)),
  ]) {
    byId.set(event.id, event);
  }
  return [...byId.values()];
}

/** What reading and writing need of a run context (the drain has no speech: no locale, no units). */
type RunScope = Pick<HandsFreeRunContext, 'baby' | 'timeBottles' | 'options'>;

/** The tables a hands-free read touches (a Dexie transaction must name each one). */
const readTables = (db: BabyRoutineDb) => [
  db.events,
  db.eventTypes,
  db.formulas,
  db.medications,
  db.prescriptions,
];

async function loadContext(db: BabyRoutineDb, run: RunScope, now: Date): Promise<HandsFreeContext> {
  const last = readLastWrite();
  const lastStored =
    last?.kind === 'created' ? ((await db.events.get(last.eventId)) ?? null) : null;
  const types = await eventTypesFor(db, run.baby.id);
  const events = await loadEvents(db, run.baby.id, now);
  return {
    baby: run.baby,
    types,
    events,
    formulas: await formulasFor(db, run.baby.id),
    timeBottles: run.timeBottles ?? loadTimeBottles(),
    now,
    account: db.name,
    last,
    lastStored,
    medication: await loadMedicationFacts(db, run.baby.id, types, events, now),
  };
}

interface Applied {
  createdId: string | null;
  entry: EntryKind | null;
  stamp: string | null;
}

async function apply(
  db: BabyRoutineDb,
  babyId: string,
  plan: HandsFreePlan,
  options: CommandOptions,
): Promise<Applied> {
  const applied: Applied = { createdId: null, entry: null, stamp: null };
  for (const write of plan.writes) {
    if (write.op === 'create') {
      const created = await createEvent(
        db,
        {
          babyId,
          typeId: write.typeId,
          startedAt: write.startedAt,
          endedAt: write.endedAt,
          payload: write.payload,
        },
        options,
      );
      if (write.undoable) {
        applied.createdId = created.id;
        applied.entry = write.undoable;
        applied.stamp = created.clientUpdatedAt ?? created.updatedAt;
      }
    } else if (write.op === 'stop') {
      await editEvent(db, write.id, { endedAt: write.endedAt, payload: write.payload }, options);
    } else if (write.op === 'pause' || write.op === 'resume') {
      const command = write.op === 'pause' ? pauseTimer : resumeTimer;
      const written = await command(db, write.id, options, write.updatedVia ?? undefined);
      // The tap's write is the one the rules checked, or nothing is written (the transaction rolls back).
      if (written.endedAt !== null || !sameJson(written.payload, write.payload)) {
        throw new Error('hands-free: the pause or resume differs from its plan');
      }
    } else {
      await deleteEvent(db, write.id, options);
    }
  }
  return applied;
}

/**
 * What the voice check ledger needs to know of an entry a run creates (docs/design/51-wake-word.md section 17.10): where
 * it came from, whether a spoken "sim" was asked and answered, and the language it was spoken in. Never words or values.
 */
interface CheckSeed {
  source: VoiceCheckSource;
  asked: VoiceCheckAsked;
  language: SpeechLocale;
}

interface RunOptions {
  /** The drain: the undo slot moves only to a write newer than the one it holds (never back). */
  onlyNewer?: boolean;
  /** The entry a run creates gets a row in the voice check ledger (the undo of an entry marks its row, always). */
  check?: CheckSeed;
}

/** Records the run in the voice check ledger: a row for the entry created, `undone` for the entries an undo removed. */
function recordCheck(
  account: string,
  plan: HandsFreePlan,
  applied: Applied,
  at: Date,
  seed: CheckSeed | undefined,
): void {
  try {
    if (plan.remember === 'undone') {
      for (const write of plan.writes) {
        if (write.op === 'delete') autoSignal(write.id, 'undone', at);
      }
    }
    // The voice check asks about the four kinds it knows; a medicine dose is not one of them (design 51 section 18.7).
    if (seed && applied.createdId && applied.entry && applied.entry !== 'medication') {
      registerWrite({
        eventId: applied.createdId,
        account,
        source: seed.source,
        platform: nativePlatform() ?? 'web',
        language: seed.language,
        entry: applied.entry,
        asked: seed.asked,
        spokenAt: at.toISOString(),
      });
    }
  } catch {
    // The check is optional: it never undoes or blocks what was written.
  }
}

async function run(
  db: BabyRoutineDb,
  context: RunScope,
  decide: (loaded: HandsFreeContext) => { plan: HandsFreePlan; index: number | null },
  { onlyNewer = false, check }: RunOptions = {},
): Promise<HandsFreeRun> {
  const now = context.options?.now?.() ?? new Date();
  const options: CommandOptions = { ...context.options, now: () => now };
  const result = await db.transaction('rw', [db.outbox, ...readTables(db)], async () => {
    const loaded = await loadContext(db, context, now);
    const { plan, index } = decide(loaded);
    return { plan, index, applied: await apply(db, context.baby.id, plan, options) };
  });
  const { plan, index, applied } = result;
  const at = now.toISOString();
  recordCheck(db.name, plan, applied, now, check);
  const base = { account: db.name, babyId: context.baby.id, at };
  const slot = readLastWrite();
  if (onlyNewer && slot && Date.parse(slot.at) > now.getTime()) {
    // A command spoken before the slot's write (drained late) never moves the slot back.
  } else if (plan.remember === 'created' && applied.createdId && applied.entry && applied.stamp) {
    rememberLastWrite({
      kind: 'created',
      ...base,
      eventId: applied.createdId,
      entry: applied.entry,
      stamp: applied.stamp,
    });
  } else if (
    plan.remember === 'stopped' ||
    plan.remember === 'paused' ||
    plan.remember === 'resumed'
  ) {
    rememberLastWrite({ kind: plan.remember, ...base });
  } else if (plan.remember === 'undone') {
    rememberLastWrite(null);
  }
  return { outcome: plan.outcome, createdId: applied.createdId, index };
}

/** What the phone heard, understood and carried out (or why nothing was written). */
export function runHeard(
  db: BabyRoutineDb,
  heard: Heard,
  context: HandsFreeRunContext,
): Promise<HandsFreeRun> {
  return run(
    db,
    context,
    (loaded) => {
      const understood = understand(heard, {
        locale: context.locale,
        units: context.units,
        events: loaded.events,
        types: loaded.types,
        phrases: context.phrases ?? null,
      });
      // No spoken "sim" in tap and speak: what the wake mode would ask about first is refused (tapRules.ts).
      return understood.ok
        ? {
            plan: tapGate(planHandsFree(understood.command, loaded), loaded, understood),
            index: understood.index,
          }
        : {
            plan: { outcome: understood.outcome, writes: [], remember: null },
            index: understood.index,
          };
    },
    { check: { source: 'tap', asked: 'none', language: context.locale } },
  );
}

/** One command without speech: the screen's Undo button (the same rules as a spoken "undo"). */
export function runCommand(
  db: BabyRoutineDb,
  command: HandsFreeCommand,
  context: HandsFreeRunContext,
): Promise<HandsFreeRun> {
  return run(db, context, (loaded) => ({ plan: planHandsFree(command, loaded), index: null }));
}

/* ---------- the wake word mode (docs/design/51-wake-word.md sections 3.4 to 3.6) ---------- */

/**
 * A wake command: what the Android service heard after the wake word, in the session's language. The entry's clock is
 * the spoken moment (`spokenAt`, epoch ms), never the moment the page plans it; the one entry a plan creates gets the
 * utterance id (`eventId`), so a replay is idempotent.
 */
export interface WakeRunContext extends Omit<HandsFreeRunContext, 'options'> {
  eventId: string;
  spokenAt: number;
  /** Heard while the wake threshold was raised: every write is tier B. */
  noisy: boolean;
  /** The person's policy "ask before every write" (design 51 section 17, D6): every write is tier B. */
  confirmEveryWrite?: boolean;
  /** `yes` when this write follows a spoken "sim" the person gave (voice check ledger, 17.10); default `none`. */
  asked?: Extract<VoiceCheckAsked, 'yes' | 'none'>;
  /** Tests: the page's clock (the plan's "is the spoken moment plausible" check). */
  plannedAt?: () => number;
}

/** What a wake utterance comes to, read on the local store and nothing written. */
export type WakeDecision =
  | { kind: 'session'; control: SessionControl }
  | { kind: 'refused'; outcome: WakeRefusal | { code: 'clock' } }
  | { kind: 'plan'; command: HandsFreeCommand; plan: WakePlan; tier: WakeTier };

/**
 * The spoken moment of a wake context, or null when native's clock cannot be right or the utterance is older than a
 * live one can be (`liveSpokenMoment`): nothing is planned.
 */
function momentOf(context: WakeRunContext): Date | null {
  return liveSpokenMoment(context.spokenAt, context.plannedAt?.() ?? Date.now());
}

/** The hands-free context at the spoken moment, read in one read-only transaction. */
async function readAt(
  db: BabyRoutineDb,
  context: WakeRunContext,
  moment: Date,
): Promise<HandsFreeContext> {
  return db.transaction('r', readTables(db), () => loadContext(db, context, moment));
}

/**
 * Understands and plans a wake utterance (wakeRules.ts `understandWake`, `planWake`, `wakeTier`) on the local store at
 * the spoken moment. Writes nothing: the host claims the utterance first and then calls `writeWake`.
 */
export async function planWakeHeard(
  db: BabyRoutineDb,
  heard: Heard,
  context: WakeRunContext,
): Promise<WakeDecision> {
  const moment = momentOf(context);
  if (!moment) return { kind: 'refused', outcome: { code: 'clock' } };
  const loaded = await readAt(db, context, moment);
  const understood = understandWake(heard, {
    locale: context.locale,
    units: context.units,
    events: loaded.events,
    types: loaded.types,
    phrases: context.phrases ?? null,
  });
  if (!understood.ok) return { kind: 'refused', outcome: understood.outcome };
  if ('session' in understood) return { kind: 'session', control: understood.session };
  const plan = planWake(understood.command, loaded);
  const tier = wakeTier(plan, loaded, {
    noisy: context.noisy,
    amountsAgree: understood.amountsAgree,
    // No punctuation can be relied on (voice/statementShape.ts), and a repeat asks first (wakeRules.ts `recentTwin`).
    statement: understood.statement,
    checkTwins: true,
    confirmEveryWrite: context.confirmEveryWrite === true,
    loose: understood.loose,
    addedPhrase: understood.addedPhrase === true,
  });
  return { kind: 'plan', command: understood.command, plan, tier };
}

/** The result of `writeWake`. */
export type WakeWrite =
  /** Written (after a granted claim). */
  | { status: 'written'; outcome: HandsFreeOutcome; createdId: string | null }
  /** The plan made again is not the expected one (another phone changed the log): nothing written. */
  | { status: 'changed'; claimed: boolean }
  /** Native refused the claim (late, another session, listen-only, the call failed): nothing written. */
  | { status: 'not_claimed' }
  /** An entry with the utterance id exists already (a replayed utterance): nothing written, nothing claimed. */
  | { status: 'replayed' };

class PlanChanged extends Error {}

/**
 * Writes a wake command (design 51 section 3.6, "What the web host calls", steps 5 and 6): plans it again on the
 * current data at the spoken moment, and only when that plan equals `expected` (the one answered or confirmed) asks
 * `claim`; only a granted claim writes, in one transaction that plans a third time and rolls back if the plan moved.
 * Clock = the spoken moment; the created entry's id = the utterance id. The writes are the plan's, applied as every
 * hands-free write is (`apply`).
 */
export async function writeWake(
  db: BabyRoutineDb,
  command: HandsFreeCommand,
  context: WakeRunContext,
  expected: WakePlan,
  claim: () => Promise<boolean>,
): Promise<WakeWrite> {
  const moment = momentOf(context);
  if (!moment) return { status: 'changed', claimed: false };
  // The utterance id is the entry's id: one that exists (even deleted by an undo) is never written again, so a
  // replayed utterance cannot revive an undone entry through the create's put.
  if (await db.events.get(context.eventId)) return { status: 'replayed' };
  const before = planWake(command, await readAt(db, context, moment));
  if (!samePlan(expected, before)) return { status: 'changed', claimed: false };
  if (before.writes.length === 0) return { status: 'changed', claimed: false };
  // A medicine dose is written only after the person's spoken "sim", whatever the caller decided (design 51 18.7).
  if (
    context.asked !== 'yes' &&
    before.writes.some((w) => w.op === 'create' && isMedicationDose(w))
  ) {
    return { status: 'changed', claimed: false };
  }
  if (!(await claim())) return { status: 'not_claimed' };
  let ids = 0;
  const options: CommandOptions = {
    now: () => moment,
    newId: () => {
      ids += 1;
      // A plan creates at most one entry; a second id would collide, so it rolls the whole write back.
      if (ids > 1) throw new Error('hands-free: a wake plan creates one entry at most');
      return context.eventId;
    },
  };
  try {
    const result = await run(
      db,
      { ...context, options },
      (loaded) => {
        const again = planWake(command, atSpokenMoment(loaded, moment));
        if (!samePlan(expected, again)) throw new PlanChanged();
        return { plan: again, index: null };
      },
      { check: { source: 'wake', asked: context.asked ?? 'none', language: context.locale } },
    );
    return { status: 'written', outcome: result.outcome, createdId: result.createdId };
  } catch (error) {
    if (error instanceof PlanChanged) return { status: 'changed', claimed: true };
    throw error;
  }
}

/* ---------- the iOS queue's drain (docs/design/51-wake-word.md section 17, D5) ---------- */

/** What the drain did with one queued entry (wakeWord/queueDrain.ts adds `failed`, `unreadable`). */
export type DrainVerdict =
  | 'written'
  | 'replayed'
  | 'changed'
  | 'needs_confirmation'
  | 'duplicate'
  | 'not_allowed'
  /** Spoken longer ago than `maxAgeMs` and not written before: never written now. */
  | 'expired';

const spokenIso = (spokenAt: number) => new Date(spokenAt).toISOString();

class DrainStop extends Error {
  constructor(readonly verdict: Exclude<DrainVerdict, 'written'>) {
    super(verdict);
  }
}

/**
 * Writes one entry of the iOS queue (design 51 D5), the runner's third entry point (only wakeWord/queueDrain.ts calls
 * it: onlyWriter.test.ts). In one transaction it loads the baby's log at the spoken moment, plans the parsed command
 * again (`planWake`), and writes only what the shared predicate (wakeQueue.ts `drainCheck`) passes: the outcome code and
 * target the phone said, the tier on these data covered by the entry's "sim", a repeat only when the question said so.
 * Clock = the spoken moment; the one entry a plan creates gets the entry id (`writeWake`'s rule), and an id that exists,
 * also deleted, is never written again (`replayed`: a crash between the write and the acknowledgement, or an entry the
 * person already undid, never writes twice or revives anything). The undo slot never moves back. Only the entries of
 * `context.accountKey` for a baby whose role can log are written (`not_allowed`). The caller drains only with a current
 * core consent (the shell is mounted only then, design 38).
 */
export async function drainWakeEntry(
  db: BabyRoutineDb,
  entry: WakeQueueEntry,
  context: {
    accountKey: string;
    units: UnitSystem;
    nowMs?: number;
    maxAgeMs?: number;
    /** The language the entry was spoken in, when known (voice check ledger); default the app's. */
    language?: SpeechLocale;
  },
): Promise<{ verdict: DrainVerdict; outcome: HandsFreeOutcome | null }> {
  if (entry.account !== context.accountKey) return { verdict: 'not_allowed', outcome: null };
  if (await db.events.get(entry.id)) return { verdict: 'replayed', outcome: null };
  // A plan that creates nothing (a stop, a pause, a resume, an undo) leaves its target edited at the spoken moment, to
  // the millisecond (the edit's client clock is the spoken moment): found so, it was written before a crash cut the
  // record. Another phone's edit carries that phone's clock and never looks like it.
  const reached = entry.target === null ? undefined : await db.events.get(entry.target);
  if (reached && (reached.clientUpdatedAt ?? reached.updatedAt) === spokenIso(entry.spokenAt)) {
    return { verdict: 'replayed', outcome: null };
  }
  const nowMs = context.nowMs ?? Date.now();
  if (context.maxAgeMs !== undefined && nowMs - entry.spokenAt > context.maxAgeMs) {
    return { verdict: 'expired', outcome: null };
  }
  const moment = spokenMoment(entry.spokenAt, nowMs);
  if (!moment) return { verdict: 'changed', outcome: null };
  const baby = await db.babies.get(entry.babyId);
  if (!baby || !canLog(baby)) return { verdict: 'not_allowed', outcome: null };
  let ids = 0;
  const options: CommandOptions = {
    now: () => moment,
    newId: () => {
      ids += 1;
      // A plan creates at most one entry; a second id would collide, so it rolls the whole write back.
      if (ids > 1) throw new Error('hands-free: a queued plan creates one entry at most');
      return entry.id;
    },
  };
  const scope: RunScope = { baby: { id: baby.id, role: baby.role, userId: baby.userId }, options };
  try {
    const result = await run(
      db,
      scope,
      (loaded) => {
        const plan = planWake(entry.command, atSpokenMoment(loaded, moment));
        const check = drainCheck(entry, plan, loaded);
        if (check !== 'written') throw new DrainStop(check);
        return { plan, index: null };
      },
      {
        onlyNewer: true,
        // The entry carries no language (never words): the app's own, as the phone's locked results are shown in.
        check: {
          source: 'wake',
          asked: entry.confirmedAt === null ? 'none' : 'yes',
          language: context.language ?? currentLocale(),
        },
      },
    );
    return { verdict: 'written', outcome: result.outcome };
  } catch (error) {
    if (error instanceof DrainStop) return { verdict: error.verdict, outcome: null };
    throw error;
  }
}
