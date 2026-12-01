import type { BabyRoutineDb } from '../db/database';
import { createEvent, editEvent, finishEvent, type CommandOptions } from '../db/eventCommands';
import { EventAlreadyStoppedError, EventDeletedError, EventNotFoundError } from '../db/errors';
import type { BabyEvent, EventPayload, EventType } from '../db/models';
import { eventsStartedSince, runningEvents } from '../db/queries';
import {
  PresetAlreadyRunningError,
  PresetNotRunnableError,
  type UndoToken,
} from '../presets/actions';
import { setOwn } from '../util/ownProperty';
import { readPause } from '../timers/pauseMath';
import { DAY_MS, typeForKey } from './eventFacts';
import {
  closeSegment,
  currentSide,
  isNursingEvent,
  otherSide,
  SIDE_SINCE_KEY,
  stoppedNursingPayload,
  suggestedStartSide,
  type BreastSide,
} from './nursingFacts';

/*
 * Nursing sessions with live left/right timers (docs/design/01-ux-strategy.md flow 1, 03 section 3): the commands that
 * start, switch and stop a session. The pure part (payload members, clocks, suggested side, stopped payload) is in
 * nursingFacts.ts and re-exported here.
 */

export {
  currentSide,
  isNursingEvent,
  LAST_SIDE_KEY,
  nursingElapsed,
  otherSide,
  parseBreastSide,
  secondsKeyOf,
  SIDE_SINCE_KEY,
  stoppedNursingPayload,
  suggestedStartSide,
  type BreastSide,
  type NursingElapsed,
  type StartSideSuggestion,
} from './nursingFacts';

export interface NursingContext {
  babyId: string;
  types: readonly EventType[];
  /** `options.now` is the tap moment. */
  options?: CommandOptions;
}

function feedingTypeId(types: readonly EventType[]): string {
  const type = typeForKey(types, 'feeding');
  if (!type) throw new PresetNotRunnableError('nursing');
  return type.id;
}

function tapMoment(options: CommandOptions = {}) {
  const when = options.now?.() ?? new Date();
  return { when, iso: when.toISOString(), options: { ...options, now: () => when } };
}

/**
 * Starts a nursing session on `side` (default: opposite to where the last feed ended). Throws
 * `PresetAlreadyRunningError` while one runs, `PresetNotRunnableError` without the feeding type.
 */
export async function startNursing(
  db: BabyRoutineDb,
  ctx: NursingContext & { side?: BreastSide },
): Promise<UndoToken> {
  const typeId = feedingTypeId(ctx.types);
  const { when, iso, options } = tapMoment(ctx.options);
  const created = await db.transaction('rw', db.events, db.outbox, async () => {
    const running = (await runningEvents(db, ctx.babyId)).find((e) => isNursingEvent(e, typeId));
    if (running) throw new PresetAlreadyRunningError('nursing', running.id);
    const recent = await eventsStartedSince(
      db,
      ctx.babyId,
      new Date(when.getTime() - 7 * DAY_MS).toISOString(),
    );
    const side = ctx.side ?? suggestedStartSide(recent, typeId).side;
    const payload: EventPayload = { method: 'breast', side };
    setOwn<unknown>(payload, SIDE_SINCE_KEY, iso);
    return createEvent(
      db,
      { babyId: ctx.babyId, typeId, startedAt: iso, endedAt: null, payload },
      options,
    );
  });
  return { babyId: ctx.babyId, createdIds: [created.id], stopped: [], at: iso, shiftMinutes: 0 };
}

async function loadRunning(db: BabyRoutineDb, id: string): Promise<BabyEvent> {
  const event = await db.events.get(id);
  if (!event) throw new EventNotFoundError(id);
  if (event.deletedAt) throw new EventDeletedError(id);
  if (event.endedAt !== null) throw new EventAlreadyStoppedError(id);
  return event;
}

function editedToken(
  babyId: string,
  before: BabyEvent,
  after: BabyEvent,
  iso: string,
  stops: boolean,
) {
  return {
    babyId,
    createdIds: [],
    stopped: [],
    at: iso,
    shiftMinutes: 0,
    edited: [
      {
        id: before.id,
        before: { startedAt: before.startedAt, endedAt: before.endedAt, payload: before.payload },
        stamp: after.clientUpdatedAt ?? after.updatedAt,
        ...(stops ? { stops: true } : {}),
      },
    ],
  } satisfies UndoToken;
}

/**
 * Closes the open segment and continues on `to` (default: the other side). Tapping the side that
 * already runs changes nothing (an empty token).
 */
export async function switchSide(
  db: BabyRoutineDb,
  eventId: string,
  options: CommandOptions = {},
  to?: BreastSide,
): Promise<UndoToken> {
  const { when, iso, options: at } = tapMoment(options);
  return db.transaction('rw', db.events, db.outbox, async () => {
    const event = await loadRunning(db, eventId);
    const side = currentSide(event);
    const target = to ?? otherSide(side);
    if (target === side) return { babyId: event.babyId, createdIds: [], stopped: [], at: iso };
    const payload = closeSegment(event, when);
    setOwn<unknown>(payload, 'side', target);
    // Paused: the new segment starts at the pause point (resuming moves it forward by the pause).
    setOwn<unknown>(payload, SIDE_SINCE_KEY, readPause(event.payload).pausedAt ?? iso);
    const after = await editEvent(db, eventId, { payload }, at);
    return editedToken(event.babyId, event, after, iso, false);
  });
}

/** Closes the open segment and stops the session; undo re-opens it with the earlier payload. */
export async function stopNursing(
  db: BabyRoutineDb,
  eventId: string,
  options: CommandOptions = {},
): Promise<UndoToken> {
  const { iso, options: at } = tapMoment(options);
  return db.transaction('rw', db.events, db.outbox, async () => {
    const event = await loadRunning(db, eventId);
    const end = iso < event.startedAt ? event.startedAt : iso;
    const after = await finishEvent(db, eventId, stoppedNursingPayload(event, end), end, at);
    return editedToken(event.babyId, event, after, iso, true);
  });
}
