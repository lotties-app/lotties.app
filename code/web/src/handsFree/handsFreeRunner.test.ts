import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, editEvent } from '../db/eventCommands';
import type { BabyRole } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { runCommand, runHeard, type HandsFreeRunContext } from './handsFreeRunner';
import { readLastWrite, rememberLastWrite } from './lastWrite';

/*
 * The only writer of hands-free (docs/design/49b-hands-free-logging.md section 4) over a real local store:
 * what it writes goes through the events + outbox path of a tap, offline, and the undo rules hold
 * across commands.
 */

const T0 = new Date('2026-11-28T10:00:00.000Z');
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

let db: BabyRoutineDb;
let ids: number;

beforeEach(async () => {
  db = testDatabase();
  ids = 0;
  rememberLastWrite(null);
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
});

afterEach(async () => {
  rememberLastWrite(null);
  await db.delete();
});

function context(minutes: number, role: BabyRole = 'Owner'): HandsFreeRunContext {
  return {
    baby: { id: BABY_ID, role, userId: 'me' },
    locale: 'pt-BR',
    units: 'metric',
    timeBottles: false,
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
const undo = (minutes: number, role?: BabyRole) =>
  runCommand(db, { kind: 'undo' }, context(minutes, role));
const live = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

describe('runHeard', () => {
  it('logs a bottle offline through the local store and the outbox, marked handsfree', async () => {
    const run = await say('mamadeira de 120 ml', 0);
    expect(run.outcome.code).toBe('bottle_logged');
    expect(run.createdId).toBe('hf-1');
    const stored = await db.events.get('hf-1');
    expect(stored).toMatchObject({
      typeId: FEEDING_TYPE.id,
      startedAt: T0.toISOString(),
      endedAt: T0.toISOString(),
      payload: { method: 'bottle', amount_ml: 120, via: 'handsfree' },
      createdBy: null,
    });
    const [mutation] = await db.outbox.toArray();
    expect(mutation).toMatchObject({ kind: 'upsert', entityId: 'hf-1' });
    expect(mutation.payload).toMatchObject({ payload: { via: 'handsfree' } });
  });

  it('writes nothing for what it does not log', async () => {
    for (const text of [
      'mamadeira',
      'dei o remédio',
      'apagar o último registro',
      'não dormiu',
      'parou',
    ]) {
      expect((await say(text, 0)).createdId).toBeNull();
    }
    const unsure = await runHeard(
      db,
      { alternatives: ['fralda de xixi'], confidences: [0.2] },
      context(0),
    );
    expect(unsure.outcome.code).toBe('low_confidence');
    expect(await db.events.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('writes nothing for the sentences that wrote before the strict rules, with timers running', async () => {
    for (const [typeId, payload, id] of [
      [FEEDING_TYPE.id, { method: 'breast', side: 'left', side_since: at(-10).toISOString() }, 'n'],
      [SLEEP_TYPE.id, { kind: 'nap' }, 's'],
    ] as const) {
      await createEvent(
        db,
        { babyId: BABY_ID, typeId, startedAt: at(-10).toISOString(), endedAt: null, payload },
        { now: () => at(-10), newId: () => id },
      );
    }
    const before = { events: await db.events.count(), outbox: await db.outbox.count() };
    for (const text of [
      '5 ml de novalgina',
      'dei 120 ml de amoxicilina',
      'dei 5 ml de novalgina',
      'deu 2 puffs de aerolin',
      'dei 10 ml de soro',
      'deu 38 graus',
      'o papai acordou',
      'o cachorro fez xixi no tapete',
      'pronto',
      'mamadeira de 120 com zorvatex',
      'dei 30 ml de zorvatex',
      'mamadeira de 20',
    ]) {
      const run = await say(text, 0);
      expect(run.createdId, text).toBeNull();
      expect(run.outcome.code, text).toBe('not_understood');
    }
    expect(await db.events.count()).toBe(before.events);
    expect(await db.outbox.count()).toBe(before.outbox);
    expect((await db.events.get('n'))?.endedAt).toBeNull();
    expect((await db.events.get('s'))?.endedAt).toBeNull();
  });

  it('writes nothing for a Viewer, but answers her question', async () => {
    expect((await say('fralda de xixi', 0, 'Viewer')).outcome.code).toBe('not_allowed');
    expect((await say('quando foi a última mamada', 0, 'Viewer')).outcome.code).toBe('no_feeds');
    expect(await db.events.count()).toBe(0);
  });

  it('stops a sleep a person started: updated_via, the pause folded, a woke_up marker', async () => {
    const started = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: SLEEP_TYPE.id,
        startedAt: at(-60).toISOString(),
        endedAt: null,
        payload: { kind: 'nap', paused_at: at(-10).toISOString() },
      },
      { now: () => at(-60), newId: () => 'person-sleep' },
    );
    const run = await say('fim do sono', 0);
    expect(run.outcome).toMatchObject({ code: 'sleep_ended', minutes: 50 });
    const stopped = await db.events.get(started.id);
    expect(stopped?.endedAt).toBe(T0.toISOString());
    expect(stopped?.payload).toEqual({
      kind: 'nap',
      paused_seconds: 600,
      pause_count: 1,
      updated_via: 'handsfree',
    });
    const marker = (await live()).find((e) => e.payload.kind === 'woke_up');
    expect(marker).toMatchObject({
      startedAt: T0.toISOString(),
      endedAt: T0.toISOString(),
      payload: { kind: 'woke_up', via: 'handsfree' },
    });
    expect(readLastWrite()).toMatchObject({ kind: 'stopped' });
  });
});

describe('undo', () => {
  it('soft-deletes its last entry, queues the delete, and then has nothing to undo', async () => {
    await say('fralda de cocô', 0);
    const run = await undo(5);
    expect(run.outcome).toMatchObject({ code: 'undone', entry: 'diaper' });
    expect((await db.events.get('hf-1'))?.deletedAt).toBe(at(5).toISOString());
    expect((await db.outbox.toArray()).map((m) => m.kind)).toEqual(['upsert', 'delete']);
    expect((await say('desfazer', 6)).outcome.code).toBe('nothing_to_undo');
  });

  it('never walks back to an older entry', async () => {
    await say('fralda de xixi', 0);
    await say('mamadeira de 90', 1);
    expect((await say('desfazer', 2)).outcome.code).toBe('undone');
    expect((await undo(3)).outcome.code).toBe('nothing_to_undo');
    expect((await live()).map((e) => e.id)).toEqual(['hf-1']);
  });

  it('refuses after a person edited the entry, and after 60 minutes', async () => {
    await say('mamadeira de 120', 0);
    await editEvent(
      db,
      'hf-1',
      { payload: { method: 'bottle', amount_ml: 150, via: 'handsfree' } },
      { now: () => at(1) },
    );
    expect((await undo(2)).outcome.code).toBe('undo_edited');
    expect((await db.events.get('hf-1'))?.deletedAt).toBeNull();

    await say('fralda de xixi', 10);
    expect((await undo(71)).outcome.code).toBe('undo_expired');
    expect((await db.events.get('hf-2'))?.deletedAt).toBeNull();
  });

  it('never reverts a stop, nor the entry before it', async () => {
    await say('início do sono', 0);
    await say('fim do sono', 30);
    expect((await undo(31)).outcome.code).toBe('undo_stop');
    expect((await live()).every((e) => e.deletedAt === null)).toBe(true);
    expect(await live()).toHaveLength(2);
  });

  it('only for the account that made it on this device', async () => {
    await say('fralda de xixi', 0);
    const last = readLastWrite();
    if (last?.kind !== 'created') throw new Error('expected a created entry');
    rememberLastWrite({ ...last, account: 'another-account' });
    expect((await undo(1)).outcome.code).toBe('nothing_to_undo');
    expect((await db.events.get('hf-1'))?.deletedAt).toBeNull();
  });

  it('refuses a Viewer, even for an entry she could see', async () => {
    await say('fralda de xixi', 0);
    expect((await undo(1, 'Viewer')).outcome.code).toBe('not_allowed');
    expect((await db.events.get('hf-1'))?.deletedAt).toBeNull();
  });

  it('survives the app being closed and opened again within the 60 minutes', async () => {
    await say('mamadeira de 90', 0);
    // A restart: every module is loaded afresh; only the device's storage and the local store remain.
    vi.resetModules();
    const fresh = await import('./handsFreeRunner');
    const run = await fresh.runCommand(db, { kind: 'undo' }, context(45));
    expect(run.outcome.code).toBe('undone');
    expect((await db.events.get('hf-1'))?.deletedAt).toBe(at(45).toISOString());
    // One level, after the restart too.
    expect((await fresh.runCommand(db, { kind: 'undo' }, context(46))).outcome.code).toBe(
      'nothing_to_undo',
    );
  });

  it('after a restart still refuses past 60 minutes, after a stop, and on corrupt stored data', async () => {
    await say('fralda de xixi', 0);
    vi.resetModules();
    const late = await import('./handsFreeRunner');
    expect((await late.runCommand(db, { kind: 'undo' }, context(61))).outcome.code).toBe(
      'undo_expired',
    );

    await say('início do sono', 62);
    await say('fim do sono', 90);
    vi.resetModules();
    const afterStop = await import('./handsFreeRunner');
    expect((await afterStop.runCommand(db, { kind: 'undo' }, context(91))).outcome.code).toBe(
      'undo_stop',
    );

    await say('fralda de cocô', 92);
    window.localStorage.setItem('lotties.hands-free.last-write', '{"kind":"created","eventId":');
    expect((await undo(93)).outcome.code).toBe('nothing_to_undo');
    // Diaper, sleep, wake-up marker, diaper: nothing was removed.
    expect(await live()).toHaveLength(4);
  });
});
