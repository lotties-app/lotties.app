import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, pauseTimer, resumeTimer } from '../db/eventCommands';
import type { BabyRole, EventPayload } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { runCommand, runHeard, type HandsFreeRunContext } from './handsFreeRunner';
import { readLastWrite, rememberLastWrite } from './lastWrite';

/*
 * "Pausar" / "retomar" through the only writer of hands-free, over real local stores
 * (docs/design/49b-hands-free-logging.md section 4): the write is the app's own Pause or Resume (the
 * same payload as a tap on a twin store, plus the origin mark), goes through the outbox, keeps the
 * locks, and leaves nothing for "undo".
 */

const T0 = new Date('2026-11-28T10:00:00.000Z');
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

let db: BabyRoutineDb;
let twin: BabyRoutineDb;
let ids: number;

async function prepare(store: BabyRoutineDb) {
  await store.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await store.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
}

beforeEach(async () => {
  db = testDatabase();
  twin = testDatabase();
  ids = 0;
  rememberLastWrite(null);
  await prepare(db);
  await prepare(twin);
});

afterEach(async () => {
  rememberLastWrite(null);
  await db.delete();
  await twin.delete();
});

function context(minutes: number, role: BabyRole = 'Owner'): HandsFreeRunContext {
  return {
    baby: { id: BABY_ID, role, userId: 'me' },
    locale: 'pt-BR',
    units: 'metric',
    timeBottles: true,
    options: {
      now: () => at(minutes),
      newId: () => {
        ids += 1;
        return `hf-${ids}`;
      },
    },
  };
}

const say = (text: string, minutes: number, role?: BabyRole) =>
  runHeard(db, { alternatives: [text], confidences: [0.9] }, context(minutes, role));

/** The same running timer in both stores, made by someone in the app (no origin mark). */
async function timer(id: string, typeId: string, payload: EventPayload, createdBy = 'other') {
  for (const store of [db, twin]) {
    await createEvent(
      store,
      { babyId: BABY_ID, typeId, startedAt: at(-20).toISOString(), endedAt: null, payload },
      { now: () => at(-20), newId: () => id },
    );
    await store.events.update(id, { createdBy });
  }
}

describe('pause and resume by voice write what the tap writes', () => {
  it('a bottle: the same payload as the Pause tap, plus updated_via, through the outbox', async () => {
    await timer('bottle', FEEDING_TYPE.id, { method: 'bottle', amount_ml: 120 });
    const run = await say('pausar a mamadeira', 0);
    expect(run.outcome).toMatchObject({ code: 'timer_paused', timer: 'bottle' });
    expect(run.createdId).toBeNull();
    const tapped = await pauseTimer(twin, 'bottle', { now: () => at(0) });
    const spoken = await db.events.get('bottle');
    expect(spoken?.payload).toEqual({ ...tapped.payload, updated_via: 'handsfree' });
    expect(spoken?.payload.segments).toBeDefined();
    expect(spoken?.endedAt).toBeNull();
    const mutations = await db.outbox.toArray();
    expect(mutations.at(-1)).toMatchObject({ kind: 'upsert', entityId: 'bottle' });
    expect(readLastWrite()).toMatchObject({ kind: 'paused', babyId: BABY_ID });

    const resumed = await say('retomar a mamadeira', 3);
    expect(resumed.outcome).toMatchObject({ code: 'timer_resumed', timer: 'bottle' });
    const tappedResume = await resumeTimer(twin, 'bottle', { now: () => at(3) });
    expect((await db.events.get('bottle'))?.payload).toEqual({
      ...tappedResume.payload,
      updated_via: 'handsfree',
    });
    expect(readLastWrite()).toMatchObject({ kind: 'resumed' });
  });

  it('a breastfeed: pause then resume moves its side clock like the tap', async () => {
    const payload = { method: 'breast', side: 'right', side_since: at(-20).toISOString() };
    await timer('nursing', FEEDING_TYPE.id, payload, 'me');
    await say('pausa a mamada', 0);
    await say('continuar a mamada', 4);
    await pauseTimer(twin, 'nursing', { now: () => at(0) });
    const tapped = await resumeTimer(twin, 'nursing', { now: () => at(4) });
    expect((await db.events.get('nursing'))?.payload).toEqual({
      ...tapped.payload,
      updated_via: 'handsfree',
    });
    expect(tapped.payload.side_since).toBe(at(-16).toISOString());
  });

  it('the entry it created keeps only its via, and undo then refuses (it never reverts a pause)', async () => {
    const started = await say('mamadeira de 120', 0);
    expect(started.outcome.code).toBe('bottle_started');
    expect((await say('pausar', 2)).outcome.code).toBe('timer_paused');
    const paused = await db.events.get('hf-1');
    expect(paused?.payload.via).toBe('handsfree');
    expect(paused?.payload).not.toHaveProperty('updated_via');
    expect((await runCommand(db, { kind: 'undo' }, context(3))).outcome.code).toBe('undo_pause');
    expect((await say('retomar', 4)).outcome.code).toBe('timer_resumed');
    expect((await say('desfazer', 5)).outcome.code).toBe('undo_pause');
    expect((await db.events.get('hf-1'))?.deletedAt).toBeNull();
  });

  it('reads the store at the moment it runs: a pause synced from another phone is seen', async () => {
    await timer('nap', SLEEP_TYPE.id, { kind: 'nap' });
    // Another phone paused it after this screen last showed it running.
    await pauseTimer(db, 'nap', { now: () => at(-1) });
    const before = await db.outbox.count();
    const run = await say('pausar o sono', 0);
    expect(run.outcome).toEqual({
      code: 'already_paused',
      timer: 'sleep',
      at: at(-1).toISOString(),
    });
    expect(await db.outbox.count()).toBe(before);
  });

  it('keeps the locks: a Caregiver cannot pause someone else breastfeed; nothing is queued', async () => {
    await timer('nursing', FEEDING_TYPE.id, {
      method: 'breast',
      side: 'left',
      side_since: at(-20).toISOString(),
    });
    const before = await db.outbox.count();
    expect((await say('pausar a mamada', 0, 'Caregiver')).outcome.code).toBe('locked');
    expect((await say('pausar a mamada', 0, 'Viewer')).outcome.code).toBe('not_allowed');
    expect(await db.outbox.count()).toBe(before);
    expect((await db.events.get('nursing'))?.payload).not.toHaveProperty('paused_at');
  });

  it('never resumes a stopped entry, and "parou de mamar" still stops a paused breastfeed', async () => {
    await timer(
      'nursing',
      FEEDING_TYPE.id,
      {
        method: 'breast',
        side: 'left',
        side_since: at(-20).toISOString(),
      },
      'me',
    );
    await say('pausar a mamada', 0);
    // A bare "parou" never stops (the strict rules of tap and speak, design 49b section 3a).
    expect((await say('parou', 4)).outcome).toEqual({
      code: 'not_understood',
      reason: 'bare_stop',
    });
    const stop = await say('parou de mamar', 5);
    expect(stop.outcome.code).toBe('nursing_stopped');
    const stopped = await db.events.get('nursing');
    expect(stopped?.endedAt).toBe(at(5).toISOString());
    expect(stopped?.payload).not.toHaveProperty('paused_at');
    expect((await say('retomar a mamada', 6)).outcome.code).toBe('pause_nothing_running');
    expect((await db.events.get('nursing'))?.endedAt).toBe(at(5).toISOString());
  });
});
