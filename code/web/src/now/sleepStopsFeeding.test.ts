import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isRunningControlChange } from '../baby/permissions';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, pauseTimer, resumeTimer } from '../db/eventCommands';
import type { BabyRole } from '../db/models';
import { PresetAlreadyRunningError, runPreset, undoPreset } from '../presets/actions';
import { BUILT_IN_TYPES, SLEEP, presetById } from '../presets/presetFixtures';
import { FEEDING_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { pausedPayload } from '../timers/pausePayload';
import { startNursing } from './nursing';
import { runSleepAction } from './sleepToggle';
import { createEventStoppingFeeding, startsSleep } from './sleepStopsFeeding';
import { isShiftable, shiftEventStart } from './timeShift';

const TYPES = [...BUILT_IN_TYPES.filter((type) => type.key !== 'feeding'), FEEDING_TYPE];

let db: BabyRoutineDb;
beforeEach(async () => {
  db = testDatabase();
  await db.eventTypes.bulkPut(TYPES);
  await db.babies.put({ id: BABY_ID, name: 'Lia', birthDate: '2026-08-01', role: 'Owner' });
});
afterEach(async () => {
  await db.delete();
});

const at = (h: number, m = 0, s = 0) => new Date(2026, 9, 21, h, m, s);
const ctx = (now: Date) => ({ babyId: BABY_ID, options: { now: () => now } });
const load = async (id: string) => (await db.events.get(id))!;
const asRole = (role: BabyRole, userId = 'u-me') =>
  db.babies.put({ id: BABY_ID, name: 'Lia', birthDate: '2026-08-01', role, userId });

async function startBottle(now: Date, extra: Record<string, unknown> = {}, createdBy?: string) {
  const created = await createEvent(
    db,
    {
      babyId: BABY_ID,
      typeId: FEEDING_TYPE.id,
      startedAt: now.toISOString(),
      payload: { method: 'bottle', ...extra },
    },
    { now: () => now },
  );
  if (createdBy) await db.events.put({ ...created, createdBy });
  return created;
}

async function nursing(now: Date) {
  const token = await startNursing(db, {
    babyId: BABY_ID,
    types: TYPES,
    options: { now: () => now },
  });
  return load(token.createdIds[0]);
}

describe('a starting sleep stops the running feeding timers and pauses the bottles', () => {
  it('a nap timer stops a nursing session at the nap start, closing its seconds, and says so', async () => {
    const feed = await nursing(at(12, 0));

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 20)));

    const stopped = await load(feed.id);
    expect(stopped.endedAt).toBe(at(12, 20).toISOString());
    expect(stopped.payload).toMatchObject({
      method: 'breast',
      side: 'left',
      breast_left_seconds: 20 * 60,
      ended_by: 'sleep',
    });
    expect(stopped.payload).not.toHaveProperty('side_since');
    const nap = await load(token.createdIds[0]);
    expect(nap).toMatchObject({
      typeId: SLEEP,
      endedAt: null,
      startedAt: at(12, 20).toISOString(),
    });
    expect(token.edited).toHaveLength(1);
    expect(token.edited?.[0]).toMatchObject({ id: feed.id, stops: true });
  });

  it('a bottle timer is paused at the nap start, writing what the Pause tap writes (no ended_by)', async () => {
    const bottle = await startBottle(at(12, 0), {
      bottle_feeding_type: 'formula',
      amount_ml: 120,
    });
    const before = await load(bottle.id);

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    const paused = await load(bottle.id);
    expect(paused.endedAt).toBeNull();
    expect(paused.payload).toEqual(pausedPayload(before, FEEDING_TYPE, at(12, 10).getTime()));
    expect(paused.payload).toMatchObject({
      paused_at: at(12, 10).toISOString(),
      segments: '120>?@600+0',
    });
    expect(paused.payload).not.toHaveProperty('ended_by');
    expect(token.edited).toEqual([
      expect.objectContaining({ id: bottle.id, pauses: true, before: expect.anything() }),
    ]);
    expect(token.edited?.[0]).not.toHaveProperty('stops');
  });

  it('the pause equals the Pause tap on a bottle paused and resumed before', async () => {
    const tapped = await startBottle(at(12, 0), { amount_ml: 120 });
    const bySleep = await startBottle(at(12, 0), { amount_ml: 120 });
    for (const id of [tapped.id, bySleep.id]) {
      await pauseTimer(db, id, { now: () => at(12, 4) });
      await resumeTimer(db, id, { now: () => at(12, 6) });
    }
    await pauseTimer(db, tapped.id, { now: () => at(12, 15) });

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 15)));

    expect((await load(bySleep.id)).payload).toEqual((await load(tapped.id)).payload);
    expect((await load(bySleep.id)).endedAt).toBeNull();
  });

  it('an already paused bottle is left as it is (no second pause, no stop)', async () => {
    const bottle = await startBottle(at(12, 0), { amount_ml: 120, amount_drunk_ml: 60 });
    await pauseTimer(db, bottle.id, { now: () => at(12, 5) });
    const paused = await load(bottle.id);
    const queued = await db.outbox.count();

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 15)));

    expect(await load(bottle.id)).toEqual(paused);
    expect(token.edited).toBeUndefined();
    // Only the nap was queued.
    expect(await db.outbox.count()).toBe(queued + 1);
  });

  it('a nursing session stops and a bottle pauses in the same sleep start', async () => {
    const feed = await nursing(at(12, 0));
    const bottle = await startBottle(at(12, 5));

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 20)));

    expect((await load(feed.id)).payload).toMatchObject({ ended_by: 'sleep' });
    expect((await load(feed.id)).endedAt).toBe(at(12, 20).toISOString());
    expect((await load(bottle.id)).endedAt).toBeNull();
    expect((await load(bottle.id)).payload.paused_at).toBe(at(12, 20).toISOString());
    expect(token.edited?.map((e) => [e.id, e.stops ?? false, e.pauses ?? false])).toEqual(
      expect.arrayContaining([
        [feed.id, true, false],
        [bottle.id, false, true],
      ]),
    );
  });

  it('a solid feeding still stops with ended_by', async () => {
    const solid = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: FEEDING_TYPE.id,
        startedAt: at(12, 0).toISOString(),
        payload: { method: 'solid' },
      },
      { now: () => at(12, 0) },
    );

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    expect((await load(solid.id)).endedAt).toBe(at(12, 10).toISOString());
    expect((await load(solid.id)).payload).toMatchObject({ ended_by: 'sleep' });
  });

  it('Fell asleep (the Now toggle) stops the feeding as well', async () => {
    const feed = await nursing(at(13, 0));

    await runSleepAction(db, 'fell_asleep', {
      babyId: BABY_ID,
      types: TYPES,
      options: { now: () => at(13, 12) },
    });

    expect((await load(feed.id)).payload).toMatchObject({ ended_by: 'sleep' });
    expect((await load(feed.id)).endedAt).toBe(at(13, 12).toISOString());
  });

  it('Bedtime, Night waking and Wake-up are not a sleep starting: the feeding keeps running', async () => {
    const feed = await nursing(at(2, 0));

    await runPreset(db, presetById('bedtime', TYPES), ctx(at(2, 5)));
    await runPreset(db, presetById('night_waking', TYPES), ctx(at(2, 6)));
    await runPreset(db, presetById('wake_up', TYPES), ctx(at(2, 7)));

    expect((await load(feed.id)).endedAt).toBeNull();
  });

  it('a nap that cannot start (one already runs) leaves the feeding alone', async () => {
    await runPreset(db, presetById('nap', TYPES), ctx(at(10, 0)));
    const feed = await nursing(at(10, 30));

    await expect(runPreset(db, presetById('nap', TYPES), ctx(at(10, 40)))).rejects.toBeInstanceOf(
      PresetAlreadyRunningError,
    );

    expect((await load(feed.id)).endedAt).toBeNull();
  });

  it('Undo reopens the feeding with its earlier payload and removes the nap', async () => {
    const feed = await nursing(at(12, 0));
    const before = await load(feed.id);

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 20)));
    await undoPreset(db, token, { now: () => at(12, 21) });

    const reopened = await load(feed.id);
    expect(reopened.endedAt).toBeNull();
    expect(reopened.payload).toEqual(before.payload);
    expect((await load(token.createdIds[0])).deletedAt).not.toBeNull();
  });

  it('Undo un-pauses the bottle: running, with its earlier payload', async () => {
    const bottle = await startBottle(at(12, 0), { amount_ml: 120 });
    await pauseTimer(db, bottle.id, { now: () => at(12, 3) });
    await resumeTimer(db, bottle.id, { now: () => at(12, 5) });
    const before = await load(bottle.id);

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 20)));
    await undoPreset(db, token, { now: () => at(12, 21) });

    const restored = await load(bottle.id);
    expect(restored.endedAt).toBeNull();
    expect(restored.payload).toEqual(before.payload);
    expect((await load(token.createdIds[0])).deletedAt).not.toBeNull();
  });

  it('queues the stop as one idempotent upsert carrying ended_by', async () => {
    const feed = await nursing(at(12, 0));

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    const upserts = (await db.outbox.toArray()).filter((m) => m.entityId === feed.id);
    expect(upserts.map((m) => m.kind)).toEqual(['upsert', 'upsert']);
    const last = upserts.at(-1)!.payload as { endedAt: string; payload: Record<string, unknown> };
    expect(last.endedAt).toBe(at(12, 10).toISOString());
    expect(last.payload).toMatchObject({ ended_by: 'sleep' });
  });

  it('queues the pause as one idempotent upsert of the running bottle', async () => {
    const bottle = await startBottle(at(12, 0));

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    const upserts = (await db.outbox.toArray()).filter((m) => m.entityId === bottle.id);
    expect(upserts.map((m) => m.kind)).toEqual(['upsert', 'upsert']);
    const last = upserts.at(-1)!.payload as {
      endedAt: string | null;
      payload: Record<string, unknown>;
    };
    expect(last.endedAt).toBeNull();
    expect(last.payload).toMatchObject({ paused_at: at(12, 10).toISOString() });
    expect(last.payload).not.toHaveProperty('ended_by');
  });

  it('does not touch a feeding that started after the sleep start', async () => {
    const later = await startBottle(at(15, 0));

    await createEventStoppingFeeding(db, {
      babyId: BABY_ID,
      typeId: SLEEP,
      startedAt: at(14, 0).toISOString(),
      endedAt: at(14, 40).toISOString(),
      payload: { kind: 'nap' },
    });

    expect((await load(later.id)).endedAt).toBeNull();
    expect((await load(later.id)).payload).not.toHaveProperty('paused_at');
  });
});

describe('the time-shift chips move the pause with the sleep start', () => {
  it('-10 min re-pauses the bottle 10 minutes earlier, and Undo still un-pauses it', async () => {
    const bottle = await startBottle(at(12, 0), { amount_ml: 120 });
    const before = await load(bottle.id);
    const token = await runSleepAction(db, 'fell_asleep', {
      babyId: BABY_ID,
      types: TYPES,
      options: { now: () => at(12, 30) },
    });
    expect(isShiftable(token)).toBe(true);

    const shifted = await shiftEventStart(db, token, 10, { now: () => at(12, 31) });

    const paused = await load(bottle.id);
    expect(paused.endedAt).toBeNull();
    expect(paused.payload).toMatchObject({
      paused_at: at(12, 20).toISOString(),
      segments: '120>?@1200+0',
    });

    await undoPreset(db, shifted, { now: () => at(12, 32) });
    expect((await load(bottle.id)).payload).toEqual(before.payload);
  });
});

describe('the event sheet path (createEventStoppingFeeding)', () => {
  const sleepInput = (payload: Record<string, unknown>, startedAt = at(16, 0)) => ({
    babyId: BABY_ID,
    typeId: SLEEP,
    startedAt: startedAt.toISOString(),
    endedAt: null,
    payload,
  });

  it('a manual nap or night stops the running feeding at its start', async () => {
    const feed = await nursing(at(15, 40));

    await createEventStoppingFeeding(db, sleepInput({ kind: 'nap' }), { now: () => at(16, 1) });

    const stopped = await load(feed.id);
    expect(stopped.endedAt).toBe(at(16, 0).toISOString());
    expect(stopped.payload).toMatchObject({ ended_by: 'sleep', breast_left_seconds: 20 * 60 });
  });

  it('a manual past nap pauses a running bottle at the nap start', async () => {
    const bottle = await startBottle(at(15, 30), { amount_ml: 120 });

    await createEventStoppingFeeding(db, sleepInput({ kind: 'nap' }), { now: () => at(16, 30) });

    const paused = await load(bottle.id);
    expect(paused.endedAt).toBeNull();
    expect(paused.payload).toMatchObject({
      paused_at: at(16, 0).toISOString(),
      segments: '120>?@1800+0',
    });
    expect(paused.clientUpdatedAt).toBe(at(16, 30).toISOString());
  });

  it('never places the pause before the bottle’s last resume', async () => {
    const bottle = await startBottle(at(15, 30), { amount_ml: 120 });
    await pauseTimer(db, bottle.id, { now: () => at(15, 50) });
    await resumeTimer(db, bottle.id, { now: () => at(16, 10) });

    await createEventStoppingFeeding(db, sleepInput({ kind: 'nap' }), { now: () => at(16, 20) });

    // The nap was entered for 16:00, but she drank until 15:50 and again from 16:10.
    const paused = await load(bottle.id);
    expect(paused.payload).toMatchObject({
      paused_at: at(16, 10).toISOString(),
      paused_seconds: 20 * 60,
      segments: '120>?@1200+0;?>?@0+2400',
    });
  });

  it.each(['bed_time', 'woke_up', 'fell_asleep', 'night_waking'])(
    'a %s sleep event leaves the feeding running',
    async (kind) => {
      const feed = await startBottle(at(15, 40));

      await createEventStoppingFeeding(db, sleepInput({ kind }));

      expect((await load(feed.id)).endedAt).toBeNull();
      expect((await load(feed.id)).payload).not.toHaveProperty('paused_at');
    },
  );

  it('an event of another type leaves the feeding running', async () => {
    const feed = await startBottle(at(15, 40));

    await createEventStoppingFeeding(db, {
      babyId: BABY_ID,
      typeId: 'type-bath',
      startedAt: at(16, 0).toISOString(),
      endedAt: at(16, 10).toISOString(),
    });

    expect((await load(feed.id)).endedAt).toBeNull();
  });
});

describe('startsSleep', () => {
  it('is a built-in sleep nap or night (a missing kind is a nap)', () => {
    const sleep = { key: 'sleep', babyId: null };
    expect(startsSleep(sleep, { kind: 'nap' })).toBe(true);
    expect(startsSleep(sleep, { kind: 'night' })).toBe(true);
    expect(startsSleep(sleep, {})).toBe(true);
    expect(startsSleep(sleep, { kind: 'night_waking' })).toBe(false);
    expect(startsSleep({ key: 'sleep', babyId: BABY_ID }, { kind: 'nap' })).toBe(false);
    expect(startsSleep({ key: 'bath', babyId: null }, {})).toBe(false);
    expect(startsSleep(undefined, {})).toBe(false);
  });
});

describe('roles (rules unchanged)', () => {
  it('a Caregiver stops her own nursing session', async () => {
    await asRole('Caregiver');
    const mine = await nursing(at(12, 0));

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    expect((await load(mine.id)).payload).toMatchObject({ ended_by: 'sleep' });
  });

  it('a Caregiver pauses someone else’s bottle (a change the server lets her make)', async () => {
    await asRole('Caregiver');
    const bottle = await startBottle(at(12, 0), { amount_ml: 120 }, 'u-ana');
    const stored = await load(bottle.id);

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    const paused = await load(bottle.id);
    expect(paused.endedAt).toBeNull();
    expect(paused.payload.paused_at).toBe(at(12, 10).toISOString());
    expect(isRunningControlChange(stored, paused, at(12, 10).getTime())).toBe(true);
  });

  it('a Caregiver’s Undo of a pause on someone else’s bottle resumes it at the pause start, never rewriting its history', async () => {
    await asRole('Caregiver');
    const bottle = await startBottle(at(12, 0), { amount_ml: 120 }, 'u-ana');
    await pauseTimer(db, bottle.id, { now: () => at(12, 3) });
    await resumeTimer(db, bottle.id, { now: () => at(12, 5) });
    const before = await load(bottle.id);

    const token = await runPreset(db, presetById('nap', TYPES), ctx(at(12, 20)));
    const paused = await load(bottle.id);
    await undoPreset(db, token, { now: () => at(12, 21) });

    // Restoring the earlier payload would drop a stretch: the server refuses that from her.
    const restore = { ...paused, payload: before.payload };
    expect(isRunningControlChange(paused, restore, at(12, 21).getTime())).toBe(false);

    const after = await load(bottle.id);
    expect(after.endedAt).toBeNull();
    expect(after.payload).not.toHaveProperty('paused_at');
    // No time lost: the pause it got lasted nothing; the stretch it closed stays.
    expect(after.payload.paused_seconds).toBe(before.payload.paused_seconds);
    expect(after.payload.pause_count).toBe(Number(before.payload.pause_count) + 1);
    expect(after.payload.segments).toBe(paused.payload.segments);
    expect(isRunningControlChange(paused, after, at(12, 21).getTime())).toBe(true);
    expect(isRunningControlChange(before, after, at(12, 21).getTime())).toBe(true);
  });

  it('a Caregiver leaves someone else’s nursing session running', async () => {
    await asRole('Caregiver');
    const other = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: FEEDING_TYPE.id,
        startedAt: at(12, 0).toISOString(),
        payload: { method: 'breast', side: 'left', side_since: at(12, 0).toISOString() },
      },
      { now: () => at(12, 0) },
    );
    await db.events.put({ ...other, createdBy: 'u-ana' });

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    expect((await load(other.id)).endedAt).toBeNull();
  });

  it('an Owner pauses the bottle someone else started', async () => {
    const other = await startBottle(at(12, 0), {}, 'u-ana');

    await runPreset(db, presetById('nap', TYPES), ctx(at(12, 10)));

    expect((await load(other.id)).payload).toMatchObject({ paused_at: at(12, 10).toISOString() });
  });
});
