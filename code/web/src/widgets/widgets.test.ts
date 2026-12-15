import { beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import {
  DIAPER_TYPE,
  FEEDING_TYPE,
  NAIL_TRIM_TYPE,
  SLEEP_TYPE,
  TUMMY_TIME_TYPE,
} from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { drainOutbox, parseOutbox, type OutboxEntry } from './outbox';
import { buildSnapshot } from './snapshot';
import type { WidgetBridge } from './widgetBridge';

const NOW = new Date('2026-10-31T12:00:00.000Z');

async function seeded(): Promise<BabyRoutineDb> {
  const db = testDatabase();
  await db.babies.put({ id: BABY_ID, name: 'Lia', birthDate: '2026-08-01', role: 'Owner' });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  return db;
}

function fakeBridge(entries: unknown[]): WidgetBridge & { text: string[]; removed: string[] } {
  const bridge = {
    text: [] as string[],
    removed: [] as string[],
    writeSnapshot: async (json: string) => void bridge.text.push(json),
    readOutbox: async () => JSON.stringify(entries),
    removeOutbox: async (ids: string[]) => void bridge.removed.push(...ids),
    clearAll: async () => undefined,
    diagnose: async () => 'test',
    probe: async () => 'test',
  };
  return bridge;
}

const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({
  id: crypto.randomUUID(),
  babyId: BABY_ID,
  type: 'diaper',
  occurredAt: '2026-10-31T11:30:00.000Z',
  payload: { kind: 'wet' },
  source: 'siri',
  ...over,
});

describe('parseOutbox', () => {
  it('keeps well-formed entries and drops the rest', () => {
    const good = entry();
    const text = JSON.stringify([good, { id: 1 }, null, { ...good, type: 'bogus' }]);
    expect(parseOutbox(text)).toEqual([good]);
    expect(parseOutbox('not json')).toEqual([]);
    expect(parseOutbox('{}')).toEqual([]);
  });
});

describe('buildSnapshot', () => {
  let db: BabyRoutineDb;
  beforeEach(async () => {
    db = await seeded();
  });

  it('carries the next nap window from the last predictions the app fetched', async () => {
    const { writeCachedPredictions } = await import('../predictions/predictionsCache');
    await db.events.put(
      ev(
        's1',
        SLEEP_TYPE.id,
        '2026-10-31T09:30:00.000Z',
        { kind: 'nap' },
        '2026-10-31T10:40:00.000Z',
      ),
    );
    writeCachedPredictions(BABY_ID, {
      fetchedAt: NOW.getTime(),
      data: {
        babyId: BABY_ID,
        generatedAt: NOW.toISOString(),
        insufficientData: [],
        predictions: [
          {
            typeKey: 'sleep',
            nextStart: {
              earliest: '2026-10-31T12:30:00.000Z',
              expected: '2026-10-31T12:45:00.000Z',
              latest: '2026-10-31T13:00:00.000Z',
            },
            expectedDuration: { minutes: 70, sampleCount: 12 },
            confidence: 'Medium',
            sampleCount: 12,
            reason: 'Median gap',
            basis: { kind: 'AwakeWindow', medianGapMinutes: 110, lookBackDays: 7 },
          },
        ],
      },
    });

    const snapshot = await buildSnapshot(db, BABY_ID, NOW);

    expect(snapshot.babies[0].nextNap).toEqual({
      earliest: '2026-10-31T12:30:00.000Z',
      expected: '2026-10-31T12:45:00.000Z',
      latest: '2026-10-31T13:00:00.000Z',
    });
  });

  it('lists each baby with the last feed and diaper as facts', async () => {
    await db.events.bulkPut([
      ev('f1', FEEDING_TYPE.id, '2026-10-31T09:00:00.000Z', { method: 'bottle', amount_ml: 120 }),
      ev('d1', DIAPER_TYPE.id, '2026-10-31T10:00:00.000Z', { content: 'WET' }),
    ]);
    const snapshot = await buildSnapshot(db, BABY_ID, NOW);
    expect(snapshot).toMatchObject({ version: 1, signedIn: true, selectedBabyId: BABY_ID });
    expect(snapshot.hideNamesOnLockScreen).toBe(true);
    expect(snapshot.babies[0]).toMatchObject({
      id: BABY_ID,
      name: 'Lia',
      lastFeed: { at: '2026-10-31T09:00:00.000Z', kind: 'bottle', amountMl: 120 },
      lastDiaper: { at: '2026-10-31T10:00:00.000Z', kind: 'wet' },
    });
  });

  it('says asleep while a sleep timer runs', async () => {
    await db.events.put(ev('s1', SLEEP_TYPE.id, '2026-10-31T11:00:00.000Z', {}, null));
    const [baby] = (await buildSnapshot(db, null, NOW)).babies;
    expect(baby.sleep?.state).toBe('asleep');
  });
});

describe('drainOutbox', () => {
  it('writes a diaper and a bottle as local events and removes the entries', async () => {
    const db = await seeded();
    const diaper = entry();
    const bottle = entry({ type: 'feed', payload: { kind: 'bottle', amountMl: 90 } });
    const bridge = fakeBridge([diaper, bottle]);
    expect(await drainOutbox(db, bridge)).toBe(2);
    const events = await db.events.toArray();
    expect(events.map((e) => e.id).sort()).toEqual([diaper.id, bottle.id].sort());
    expect(events.find((e) => e.id === diaper.id)?.payload).toMatchObject({ content: 'WET' });
    expect(bridge.removed.sort()).toEqual([diaper.id, bottle.id].sort());
  });

  it('does not log an entry twice when the removal was lost', async () => {
    const db = await seeded();
    const e = entry();
    await drainOutbox(db, fakeBridge([e]));
    const again = fakeBridge([e]);
    expect(await drainOutbox(db, again)).toBe(0);
    expect(await db.events.count()).toBe(1);
    expect(again.removed).toEqual([e.id]);
  });

  it('drops an entry for an unknown baby', async () => {
    const db = await seeded();
    const bridge = fakeBridge([entry({ babyId: 'nobody' })]);
    expect(await drainOutbox(db, bridge)).toBe(0);
    expect(await db.events.count()).toBe(0);
    expect(bridge.removed).toHaveLength(1);
  });

  it('writes sleep start and end', async () => {
    const db = await seeded();
    await drainOutbox(
      db,
      fakeBridge([entry({ type: 'sleep_start', occurredAt: '2026-10-31T10:00:00.000Z' })]),
    );
    expect((await buildSnapshot(db, null, NOW)).babies[0].sleep?.state).toBe('asleep');
    await drainOutbox(
      db,
      fakeBridge([entry({ type: 'sleep_end', occurredAt: '2026-10-31T11:00:00.000Z' })]),
    );
    expect((await buildSnapshot(db, null, NOW)).babies[0].sleep?.state).toBe('awake');
  });
  it('keeps both the fell-asleep marker and the sleep timer of one sleep start', async () => {
    const db = await seeded();
    const start = entry({ type: 'sleep_start', occurredAt: '2026-10-31T10:00:00.000Z' });
    await drainOutbox(db, fakeBridge([start]));
    const events = await db.events.toArray();
    expect(events).toHaveLength(2);
    const marker = events.find((e) => e.payload.kind === 'fell_asleep');
    const timer = events.find((e) => e.endedAt === null);
    expect(marker).toMatchObject({ id: start.id, endedAt: start.occurredAt });
    expect(timer).toBeDefined();
    expect(timer?.id).not.toBe(start.id);
    // Both reach the server: one upsert per id.
    const queued = (await db.outbox.toArray()).map((m) => m.entityId);
    expect(queued.sort()).toEqual(events.map((e) => e.id).sort());
  });

  it('gives a sleep start the same ids on every device state it is applied to', async () => {
    const start = entry({ type: 'sleep_start', occurredAt: '2026-10-31T10:00:00.000Z' });
    const ids = async () => {
      window.localStorage.clear();
      const db = await seeded();
      await drainOutbox(db, fakeBridge([start]));
      return (await db.events.toArray()).map((e) => e.id).sort();
    };
    expect(await ids()).toEqual(await ids());
  });

  it('replays a sleep start without writing anything when the drained memory was lost', async () => {
    const db = await seeded();
    const start = entry({ type: 'sleep_start', occurredAt: '2026-10-31T10:00:00.000Z' });
    await drainOutbox(db, fakeBridge([start]));
    // Woken up since: the replay must not start the timer again.
    await drainOutbox(
      db,
      fakeBridge([entry({ type: 'sleep_end', occurredAt: '2026-10-31T11:00:00.000Z' })]),
    );
    const before = await db.events.toArray();
    const queued = await db.outbox.count();
    window.localStorage.clear();
    const again = fakeBridge([start]);
    expect(await drainOutbox(db, again)).toBe(0);
    expect(await db.events.toArray()).toEqual(before);
    expect(await db.outbox.count()).toBe(queued);
    expect(again.removed).toEqual([start.id]);
  });

  describe('a replayed sleep end of a night', () => {
    const END = '2026-10-31T09:00:00.000Z';

    /** A night stopped by a `sleep_end` entry, then the drained memory is lost. */
    async function nightEnded() {
      window.localStorage.clear();
      const db = await seeded();
      await db.events.put(
        ev('night-1', SLEEP_TYPE.id, '2026-10-31T00:00:00.000Z', { kind: 'night' }, null),
      );
      const end = entry({ type: 'sleep_end', occurredAt: END });
      expect(await drainOutbox(db, fakeBridge([end]))).toBe(1);
      const marker = (await db.events.toArray()).find((e) => e.payload.kind === 'woke_up')!;
      // The night's own wake-up id, not the entry's: editing or deleting the night follows it.
      expect(marker.id).not.toBe(end.id);
      window.localStorage.clear();
      return { db, end, marker };
    }

    async function expectNoWrite(db: BabyRoutineDb, end: OutboxEntry) {
      const before = await db.events.toArray();
      const queued = await db.outbox.count();
      const again = fakeBridge([end]);
      expect(await drainOutbox(db, again)).toBe(0);
      expect(await db.events.toArray()).toEqual(before);
      expect(await db.outbox.count()).toBe(queued);
      expect(again.removed).toEqual([end.id]);
    }

    it('logs no second wake-up', async () => {
      const { db, end } = await nightEnded();
      await expectNoWrite(db, end);
    });

    it('leaves a sleep started since running, and takes the entry out', async () => {
      const { db, end } = await nightEnded();
      await db.events.put(
        ev('nap-1', SLEEP_TYPE.id, '2026-10-31T10:00:00.000Z', { kind: 'nap' }, null),
      );
      await expectNoWrite(db, end);
    });

    it('does not bring back a wake-up deleted since', async () => {
      const { db, end, marker } = await nightEnded();
      await db.events.put({ ...marker, deletedAt: '2026-10-31T09:05:00.000Z' });
      await expectNoWrite(db, end);
    });

    it('recognizes a wake-up moved since, before it synced', async () => {
      const { db, end, marker } = await nightEnded();
      const moved = '2026-10-31T09:10:00.000Z';
      await db.events.put({ ...marker, startedAt: moved, endedAt: moved });
      await expectNoWrite(db, end);
    });

    it('recognizes the synced wake-up, whose creation time is the server clock', async () => {
      const { db, end, marker } = await nightEnded();
      await db.events.put({ ...marker, createdAt: '2026-10-31T09:00:07.000Z' });
      await db.outbox.clear();
      // The widget may write whole seconds.
      await expectNoWrite(db, { ...end, occurredAt: '2026-10-31T09:00:00Z' });
    });

    it('still logs the wake-up of a later sleep end', async () => {
      const { db } = await nightEnded();
      await db.events.put(
        ev('nap-1', SLEEP_TYPE.id, '2026-10-31T10:00:00.000Z', { kind: 'nap' }, null),
      );
      const later = entry({ type: 'sleep_end', occurredAt: '2026-10-31T10:45:00.000Z' });
      expect(await drainOutbox(db, fakeBridge([later]))).toBe(1);
      expect((await db.events.get('nap-1'))?.endedAt).toBe(later.occurredAt);
      expect((await db.events.get(later.id))?.payload).toMatchObject({ kind: 'woke_up' });
    });
  });

  it('writes an instant activity and a running one, and drops an unknown key', async () => {
    const db = await seeded();
    await db.eventTypes.bulkPut([NAIL_TRIM_TYPE, TUMMY_TIME_TYPE]);
    const nails = entry({ type: 'activity', payload: { kind: 'nail_trim' } });
    const tummy = entry({ type: 'activity', payload: { kind: 'tummy_time' } });
    const bogus = entry({ type: 'activity', payload: { kind: 'drop_table' } });
    const bridge = fakeBridge([nails, tummy, bogus]);
    expect(await drainOutbox(db, bridge)).toBe(2);
    const events = await db.events.toArray();
    expect(events.find((e) => e.id === nails.id)?.endedAt).toBe(nails.occurredAt);
    expect(events.find((e) => e.id === tummy.id)?.endedAt).toBeNull();
    expect(bridge.removed).toHaveLength(3);
    const snapshot = await buildSnapshot(db, null, NOW);
    expect(snapshot.babies[0].lastActivity).toEqual({
      nail_trim: nails.occurredAt,
      tummy_time: tummy.occurredAt,
    });
  });
  it('pauses, resumes and stops the bottle that is running, and shows it in the snapshot', async () => {
    const db = await seeded();
    await db.events.put(
      ev('bottle-1', FEEDING_TYPE.id, '2026-10-31T11:40:00.000Z', { method: 'bottle', amount_ml: 90 }, null),
    );
    const snapshot = await buildSnapshot(db, null, NOW);
    expect(snapshot.babies[0].runningFeed).toMatchObject({
      kind: 'bottle',
      paused: false,
      elapsedSeconds: 1200,
    });
    const at = (time: string, type: OutboxEntry['type']) =>
      entry({ type, occurredAt: `2026-10-31T${time}.000Z`, payload: {} });
    await drainOutbox(db, fakeBridge([at('11:50:00', 'feed_pause')]));
    // The widget's pause never asks: its stretch keeps the time, the level stays unknown (design 44).
    expect((await db.events.get('bottle-1'))?.payload).toMatchObject({
      paused_at: '2026-10-31T11:50:00.000Z',
      segments: '90>?@600+0',
    });
    await drainOutbox(db, fakeBridge([at('11:55:00', 'feed_resume')]));
    expect((await db.events.get('bottle-1'))?.payload).not.toHaveProperty('paused_at');
    await drainOutbox(db, fakeBridge([at('11:58:00', 'feed_stop')]));
    const stopped = await db.events.get('bottle-1');
    expect(stopped?.endedAt).toBe('2026-10-31T11:58:00.000Z');
    expect(stopped?.payload).toMatchObject({
      segments: '90>?@600+0;?>0@180+900',
      pause_count: 1,
      paused_seconds: 300,
    });
  });

  it('starts a breastfeed on the chosen side', async () => {
    const db = await seeded();
    await drainOutbox(
      db,
      fakeBridge([entry({ type: 'feed', payload: { kind: 'breast', side: 'right' } })]),
    );
    const [event] = await db.events.toArray();
    expect(event.endedAt).toBeNull();
    expect(JSON.stringify(event.payload)).toContain('right');
  });
});

function ev(
  id: string,
  typeId: string,
  startedAt: string,
  payload: Record<string, unknown>,
  endedAt: string | null = startedAt,
) {
  return {
    id,
    babyId: BABY_ID,
    typeId,
    startedAt,
    endedAt,
    payload,
    deletedAt: null,
    createdAt: startedAt,
    updatedAt: startedAt,
    clientUpdatedAt: startedAt,
    createdByUserId: 'u1',
  } as never;
}
