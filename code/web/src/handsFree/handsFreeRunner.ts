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
import { loadTimeBottles } from '../presets/timeBottlesStorage';
import type { UnitSystem } from '../units/system';
import type { HandsFreeCommand } from '../voice/commandParser';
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
import { tapGate } from './tapRules';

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

async function loadContext(
  db: BabyRoutineDb,
  run: HandsFreeRunContext,
  now: Date,
): Promise<HandsFreeContext> {
  const last = readLastWrite();
  const lastStored =
    last?.kind === 'created' ? ((await db.events.get(last.eventId)) ?? null) : null;
  return {
    baby: run.baby,
    types: await eventTypesFor(db, run.baby.id),
    events: await loadEvents(db, run.baby.id, now),
    formulas: await formulasFor(db, run.baby.id),
    timeBottles: run.timeBottles ?? loadTimeBottles(),
    now,
    account: db.name,
    last,
    lastStored,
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

async function run(
  db: BabyRoutineDb,
  context: HandsFreeRunContext,
  decide: (loaded: HandsFreeContext) => { plan: HandsFreePlan; index: number | null },
): Promise<HandsFreeRun> {
  const now = context.options?.now?.() ?? new Date();
  const options: CommandOptions = { ...context.options, now: () => now };
  const result = await db.transaction(
    'rw',
    [db.events, db.outbox, db.eventTypes, db.formulas],
    async () => {
      const loaded = await loadContext(db, context, now);
      const { plan, index } = decide(loaded);
      return { plan, index, applied: await apply(db, context.baby.id, plan, options) };
    },
  );
  const { plan, index, applied } = result;
  const at = now.toISOString();
  const base = { account: db.name, babyId: context.baby.id, at };
  if (plan.remember === 'created' && applied.createdId && applied.entry && applied.stamp) {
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
  return run(db, context, (loaded) => {
    const understood = understand(heard, {
      locale: context.locale,
      units: context.units,
      events: loaded.events,
      types: loaded.types,
    });
    // No spoken "sim" in tap and speak: what the wake mode would ask about first is refused (tapRules.ts).
    return understood.ok
      ? {
          plan: tapGate(planHandsFree(understood.command, loaded), loaded, understood.amountsAgree),
          index: understood.index,
        }
      : {
          plan: { outcome: understood.outcome, writes: [], remember: null },
          index: understood.index,
        };
  });
}

/** One command without speech: the screen's Undo button (the same rules as a spoken "undo"). */
export function runCommand(
  db: BabyRoutineDb,
  command: HandsFreeCommand,
  context: HandsFreeRunContext,
): Promise<HandsFreeRun> {
  return run(db, context, (loaded) => ({ plan: planHandsFree(command, loaded), index: null }));
}
