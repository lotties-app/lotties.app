import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, deleteEvent } from '../db/eventCommands';
import type { BabyEvent, BabyRole } from '../db/models';
import { drainWakeEntry } from '../handsFree/handsFreeRunner';
import { readLastWrite, rememberLastWrite } from '../handsFree/lastWrite';
import { WAKE_FILE_VERSION, WAKE_QUEUE_FORMAT, type WakeQueueEntry } from '../handsFree/wakeQueue';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import type { HandsFreeCommand } from '../voice/commandParser';
import { readDrainedIds, readLockedResults } from './lockedResults';
import { drainWakeQueue, resetDrainFailures, type WakeQueueIo } from './queueDrain';
import { wakeAccountKey } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * The drain of the iOS queue over a real local store (docs/design/51-wake-word.md section 17, D5): every verdict, a
 * crash between the write and the acknowledgement, an undone entry never revived, the order by spoken moment, the
 * undo slot never moved back, only this account, the policy never applied, one drain at a time.
 */

const NOW = new Date('2026-11-29T03:00:00.000Z').getTime();
const MIN = 60_000;
const ago = (minutes: number) => NOW - minutes * MIN;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: BabyRoutineDb;
let key: string;

/** Native's queue file in memory: reads give its text, acknowledgements remove ids. */
class FakeQueue implements WakeQueueIo {
  entries: unknown[] = [];
  reads = 0;
  acks: string[][] = [];
  failAck = false;
  constructor(readonly accountKey: string) {}
  readQueue(accountKey: string): Promise<unknown> {
    this.reads += 1;
    if (accountKey !== this.accountKey) return Promise.resolve(null);
    return Promise.resolve(
      JSON.stringify({
        format: WAKE_QUEUE_FORMAT,
        version: WAKE_FILE_VERSION,
        accountKey,
        entries: this.entries,
      }),
    );
  }
  ackQueue(_accountKey: string, ids: string[]): Promise<number> {
    if (this.failAck) return Promise.reject(new Error('bridge gone'));
    this.acks.push(ids);
    this.entries = this.entries.filter((e) => !ids.includes((e as { id: string }).id));
    return Promise.resolve(this.entries.length);
  }
}

const SAID: Partial<Record<HandsFreeCommand['kind'], WakeQueueEntry['preOutcome']>> = {
  bottle: 'bottle_logged',
  sleep_start: 'sleep_started',
  sleep_end: 'sleep_ended',
  diaper: 'diaper_logged',
  undo: 'undone',
};

function queued(
  n: number,
  minutesAgo: number,
  command: HandsFreeCommand,
  extra: Partial<WakeQueueEntry> = {},
): WakeQueueEntry {
  return {
    id: ID(n),
    account: key,
    babyId: BABY_ID,
    spokenAt: ago(minutesAgo),
    command,
    tier: 'A',
    confirmedAt: null,
    preOutcome: SAID[command.kind] ?? 'sleep_started',
    asked: [],
    target: null,
    ...extra,
  };
}

const confirmed = (entry: WakeQueueEntry, asked: WakeQueueEntry['asked']): WakeQueueEntry => ({
  ...entry,
  tier: 'B',
  asked,
  confirmedAt: entry.spokenAt + 4000,
});

async function setBaby(role: BabyRole = 'Owner') {
  await db.babies.put({ id: BABY_ID, name: 'Lia', birthDate: '2026-08-01', role, userId: 'me' });
}

/** An entry a person tapped (another origin), `minutesAgo`. */
async function tapped(
  typeId: string,
  minutesAgo: number,
  payload: BabyEvent['payload'],
  ended = true,
): Promise<BabyEvent> {
  const at = new Date(ago(minutesAgo)).toISOString();
  return createEvent(
    db,
    { babyId: BABY_ID, typeId, startedAt: at, endedAt: ended ? at : null, payload },
    { now: () => new Date(ago(minutesAgo)) },
  );
}

const drain = (queue: FakeQueue, accountKey = key) =>
  drainWakeQueue(db, queue, accountKey, 'metric', { now: () => NOW });

beforeEach(async () => {
  db = testDatabase();
  key = wakeAccountKey(db.name);
  resetDrainFailures();
  rememberLastWrite(null);
  clearWakeSettings();
  await setBaby();
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  rememberLastWrite(null);
  clearWakeSettings();
  await db.delete();
});

describe('written', () => {
  it('writes the parsed command at its spoken moment with the entry id, then remembers and acknowledges it', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(queue)).toEqual({ written: 1, listed: 0, remaining: 0 });
    const spoken = new Date(ago(10)).toISOString();
    expect(await db.events.get(ID(1))).toMatchObject({
      typeId: DIAPER_TYPE.id,
      startedAt: spoken,
      clientUpdatedAt: spoken,
      payload: { content: 'WET', via: 'handsfree' },
      deletedAt: null,
    });
    const [mutation] = await db.outbox.toArray();
    expect(mutation).toMatchObject({ kind: 'upsert', entityId: ID(1) });
    expect(readDrainedIds(key)).toEqual([ID(1)]);
    expect(queue.acks).toEqual([[ID(1)]]);
    expect(readLockedResults(key)).toEqual([]);
  });

  it('drains oldest first: a queued "acordou" stops the sleep a queued "dormiu" started', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [
      queued(2, 10, { kind: 'sleep_end' }, { target: ID(1) }),
      queued(1, 40, { kind: 'sleep_start' }),
    ];
    expect(await drain(queue)).toMatchObject({ written: 2, listed: 0 });
    const sleep = await db.events.get(ID(1));
    expect(sleep?.endedAt).toBe(new Date(ago(10)).toISOString());
    // The wake-up marker the stop writes is the second entry's one created entry.
    expect((await db.events.get(ID(2)))?.payload).toMatchObject({ kind: 'woke_up' });
  });

  it('never applies the policy "ask before every write": an entry spoken with it off is written after it was turned on', async () => {
    writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, confirmEveryWrite: true });
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 5, { kind: 'bottle', amountMl: 120, content: null })];
    expect(await drain(queue)).toMatchObject({ written: 1, listed: 0 });
  });

  it('undoes a written entry when the undo was confirmed, and the slot points at the drained entry first', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [
      queued(1, 20, { kind: 'diaper', diaper: 'dirty' }),
      confirmed(queued(2, 15, { kind: 'undo' }, { target: ID(1) }), ['undo', 'always_ask']),
    ];
    expect(await drain(queue)).toMatchObject({ written: 2, listed: 0 });
    expect((await db.events.get(ID(1)))?.deletedAt).not.toBeNull();
    expect(readLastWrite()).toBeNull();
  });

  it('never moves the undo slot back to a command spoken before the slot', async () => {
    const newer = {
      kind: 'stopped' as const,
      account: db.name,
      babyId: BABY_ID,
      at: new Date(ago(1)).toISOString(),
    };
    rememberLastWrite(newer);
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 30, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(queue)).toMatchObject({ written: 1 });
    expect(readLastWrite()).toEqual(newer);
  });
});

describe('replayed: a crash between the write and the acknowledgement never writes twice', () => {
  it('finds the id in the drained list, then in the store, and acknowledges it without writing', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'bottle', amountMl: 90, content: null })];
    queue.failAck = true;
    await expect(drain(queue)).rejects.toThrow('bridge gone');
    expect(await db.events.count()).toBe(1);
    queue.failAck = false;
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 0 });
    // The device storage lost the list too: the store's id is enough.
    queue.entries = [queued(1, 10, { kind: 'bottle', amountMl: 90, content: null })];
    clearWakeSettings();
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 0 });
    expect(await db.events.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it('never revives an entry the person undid or deleted meanwhile', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'diaper', diaper: 'both' })];
    queue.failAck = true;
    await expect(drain(queue)).rejects.toThrow();
    await deleteEvent(db, ID(1), { now: () => new Date(ago(2)) });
    clearWakeSettings();
    queue.failAck = false;
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 0 });
    expect((await db.events.get(ID(1)))?.deletedAt).not.toBeNull();
  });
});

describe('not written, listed for the person', () => {
  it('changed: another phone stopped that sleep meanwhile', async () => {
    const sleep = await tapped(SLEEP_TYPE.id, 90, { kind: 'nap' }, false);
    await db.events.update(sleep.id, { endedAt: new Date(ago(20)).toISOString() });
    const queue = new FakeQueue(key);
    queue.entries = [
      confirmed(queued(1, 10, { kind: 'sleep_end' }, { target: sleep.id }), ['others_entry']),
    ];
    expect(await drain(queue)).toEqual({ written: 0, listed: 1, remaining: 0 });
    expect(readLockedResults(key)).toEqual([
      { id: ID(1), spokenAt: ago(10), command: { kind: 'sleep_end' }, verdict: 'changed' },
    ]);
    expect(await db.events.get(ID(1))).toBeUndefined();
  });

  it('changed: the plan now reaches another entry than the one the phone said', async () => {
    const sleep = await tapped(SLEEP_TYPE.id, 90, { kind: 'nap' }, false);
    const queue = new FakeQueue(key);
    queue.entries = [
      confirmed(queued(1, 10, { kind: 'sleep_end' }, { target: ID(99) }), ['others_entry']),
    ];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect((await db.events.get(sleep.id))?.endedAt).toBeNull();
  });

  it('needs_confirmation: a stop of someone else\'s sleep without a "sim"', async () => {
    const sleep = await tapped(SLEEP_TYPE.id, 90, { kind: 'nap' }, false);
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'sleep_end' }, { target: sleep.id })];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('needs_confirmation');
    expect((await db.events.get(sleep.id))?.endedAt).toBeNull();
  });

  it('duplicate: a "sim" that did not name the repeat never writes it; one that did, does', async () => {
    await tapped(DIAPER_TYPE.id, 11, { content: 'WET' });
    const queue = new FakeQueue(key);
    queue.entries = [confirmed(queued(1, 10, { kind: 'diaper', diaper: 'wet' }), ['always_ask'])];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('duplicate');
    queue.entries = [
      confirmed(queued(2, 10, { kind: 'diaper', diaper: 'wet' }), ['duplicate', 'always_ask']),
    ];
    expect(await drain(queue)).toMatchObject({ written: 1, listed: 0 });
  });

  it('not_allowed: a role that cannot log, or a baby that is gone', async () => {
    await setBaby('Viewer');
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    await db.babies.delete(BABY_ID);
    queue.entries = [queued(2, 10, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key).map((r) => r.verdict)).toEqual(['not_allowed', 'not_allowed']);
    expect(await db.events.count()).toBe(0);
  });

  it('expired: spoken more than 48 hours before the drain', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 48 * 60 + 1, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('expired');
  });

  it("failed: the write threw three times in this page's life; kept queued until then", async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 10, { kind: 'diaper', diaper: 'wet' })];
    vi.spyOn(db, 'transaction').mockRejectedValue(new Error('disk'));
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(await drain(queue)).toEqual({ written: 0, listed: 1, remaining: 0 });
    expect(readLockedResults(key)[0].verdict).toBe('failed');
  });

  it('keeps at most one row per entry and holds the parsed command only, never words', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [queued(1, 49 * 60, { kind: 'bottle', amountMl: 120, content: 'formula' })];
    await drain(queue);
    queue.entries = [queued(1, 49 * 60, { kind: 'bottle', amountMl: 120, content: 'formula' })];
    clearWakeSettings();
    await drain(queue);
    const rows = readLockedResults(key);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0]).sort()).toEqual(['command', 'id', 'spokenAt', 'verdict']);
  });
});

describe('only this account, only entries of this format', () => {
  it('unreadable: acknowledged when it has an id, never written or listed', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [
      { ...queued(1, 10, { kind: 'diaper', diaper: 'wet' }), text: 'fralda de xixi' },
      queued(2, 10, { kind: 'diaper', diaper: 'wet' }, { account: 'another-account-key' }),
      { kind: 'no id' },
    ];
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(queue.acks).toEqual([[ID(1), ID(2)]]);
    expect(await db.events.count()).toBe(0);
  });

  it("never reads another account's queue", async () => {
    const other = new FakeQueue('a0000000000000000000000000000000000000000');
    other.entries = [queued(1, 10, { kind: 'diaper', diaper: 'wet' })];
    expect(await drain(other, other.accountKey)).toEqual({ written: 0, listed: 0, remaining: 0 });
    expect(other.reads).toBe(0);
    expect(await db.events.count()).toBe(0);
  });

  it('runs one drain at a time: two at once write each entry once', async () => {
    const queue = new FakeQueue(key);
    queue.entries = [
      queued(1, 10, { kind: 'diaper', diaper: 'wet' }),
      queued(2, 5, { kind: 'bottle', amountMl: 150, content: null }),
    ];
    const [first, second] = await Promise.all([drain(queue), drain(queue)]);
    expect(first.written + second.written).toBe(2);
    expect(await db.events.count()).toBe(2);
    expect(await db.outbox.count()).toBe(2);
  });
});

describe('drainWakeEntry', () => {
  it("refuses another account's entry and a spoken moment after the page's clock", async () => {
    const entry = queued(1, 10, { kind: 'diaper', diaper: 'wet' });
    expect(
      await drainWakeEntry(
        db,
        { ...entry, account: 'someone' },
        { accountKey: key, units: 'metric', nowMs: NOW },
      ),
    ).toEqual({ verdict: 'not_allowed', outcome: null });
    expect(
      await drainWakeEntry(
        db,
        { ...entry, spokenAt: NOW + 10 * MIN },
        { accountKey: key, units: 'metric', nowMs: NOW },
      ),
    ).toEqual({ verdict: 'changed', outcome: null });
    expect(await db.events.count()).toBe(0);
  });
});
