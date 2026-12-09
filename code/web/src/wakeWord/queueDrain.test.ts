import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, deleteEvent, pauseTimer, resumeTimer } from '../db/eventCommands';
import { clearTimeBottles, storeTimeBottles } from '../presets/timeBottlesStorage';
import type { BabyEvent, BabyRole } from '../db/models';
import { drainWakeEntry } from '../handsFree/handsFreeRunner';
import { readLastWrite, rememberLastWrite } from '../handsFree/lastWrite';
import { WAKE_FILE_VERSION, WAKE_QUEUE_FORMAT, type WakeQueueEntry } from '../handsFree/wakeQueue';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { withTold } from '../test/handsFreeContexts';
import { buildWakeSnapshot } from '../handsFree/wakeSnapshot';
import type { HandsFreeCommand } from '../voice/commandParser';
import { addLockedResults, readDrainedIds, readLockedResults } from './lockedResults';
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
  written: string[][] = [];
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
  ackQueue(_accountKey: string, ids: string[], written: string[]): Promise<number> {
    if (this.failAck) return Promise.reject(new Error('bridge gone'));
    this.acks.push(ids);
    this.written.push(written);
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
    told: '',
    ...extra,
  };
}

/**
 * The entries as the core appends them: `told` from the snapshot the page would write now (buildWakeSnapshot on this
 * store, so the drain's inputs and the snapshot's are the same reads).
 */
async function tell(entries: WakeQueueEntry[], nowMs = NOW): Promise<WakeQueueEntry[]> {
  const file = await buildWakeSnapshot(db, {
    accountKey: key,
    baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
    consentOk: true,
    units: 'metric',
    confirmEveryWrite: false,
    nowMs,
  });
  if (!file.slice) throw new Error('blocked');
  return withTold(file.slice, entries);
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

const drain = (queue: FakeQueue, accountKey = key, nowMs = NOW) =>
  drainWakeQueue(db, queue, accountKey, 'metric', { now: () => nowMs });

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
  clearTimeBottles();
  rememberLastWrite(null);
  clearWakeSettings();
  await db.delete();
});

describe('written', () => {
  it('writes the parsed command at its spoken moment with the entry id, then remembers and acknowledges it', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'diaper', diaper: 'wet' })]);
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
    // The Live Activity's "logged" (design 51 T11): only what is in the log.
    expect(queue.written).toEqual([[ID(1)]]);
    expect(readLockedResults(key)).toEqual([]);
  });

  it('drains oldest first: a queued "acordou" stops the sleep a queued "dormiu" started', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      queued(2, 10, { kind: 'sleep_end' }, { target: ID(1) }),
      queued(1, 40, { kind: 'sleep_start' }),
    ]);
    expect(await drain(queue)).toMatchObject({ written: 2, listed: 0 });
    const sleep = await db.events.get(ID(1));
    expect(sleep?.endedAt).toBe(new Date(ago(10)).toISOString());
    // The wake-up marker the stop writes is the second entry's one created entry.
    expect((await db.events.get(ID(2)))?.payload).toMatchObject({ kind: 'woke_up' });
  });

  it('never applies the policy "ask before every write": an entry spoken with it off is written after it was turned on', async () => {
    writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, confirmEveryWrite: true });
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 5, { kind: 'bottle', amountMl: 120, content: null })]);
    expect(await drain(queue)).toMatchObject({ written: 1, listed: 0 });
  });

  it('undoes a written entry when the undo was confirmed, and the slot points at the drained entry first', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      queued(1, 20, { kind: 'diaper', diaper: 'dirty' }),
      confirmed(queued(2, 15, { kind: 'undo' }, { target: ID(1) }), ['undo', 'always_ask']),
    ]);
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
    queue.entries = await tell([queued(1, 30, { kind: 'diaper', diaper: 'wet' })]);
    expect(await drain(queue)).toMatchObject({ written: 1 });
    expect(readLastWrite()).toEqual(newer);
  });
});

describe('replayed: a crash between the write and the acknowledgement never writes twice', () => {
  it('finds the id in the drained list, then in the store, and acknowledges it without writing', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'bottle', amountMl: 90, content: null })]);
    queue.failAck = true;
    await expect(drain(queue)).rejects.toThrow('bridge gone');
    expect(await db.events.count()).toBe(1);
    queue.failAck = false;
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 0 });
    // The device storage lost the list too: the store's id is enough.
    queue.entries = await tell([queued(1, 10, { kind: 'bottle', amountMl: 90, content: null })]);
    clearWakeSettings();
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 0 });
    expect(await db.events.count()).toBe(1);
    expect(await db.outbox.count()).toBe(1);
  });

  it('never revives an entry the person undid or deleted meanwhile', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'diaper', diaper: 'both' })]);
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
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      confirmed(queued(1, 10, { kind: 'sleep_end' }, { target: sleep.id }), ['others_entry']),
    ]);
    await db.events.update(sleep.id, { endedAt: new Date(ago(20)).toISOString() });
    expect(await drain(queue)).toEqual({ written: 0, listed: 1, remaining: 0 });
    expect(readLockedResults(key)).toEqual([
      { id: ID(1), spokenAt: ago(10), command: { kind: 'sleep_end' }, verdict: 'changed' },
    ]);
    expect(await db.events.get(ID(1))).toBeUndefined();
  });

  it('changed: the plan now reaches another entry than the one the phone said', async () => {
    const sleep = await tapped(SLEEP_TYPE.id, 90, { kind: 'nap' }, false);
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      confirmed(queued(1, 10, { kind: 'sleep_end' }, { target: ID(99) }), ['others_entry']),
    ]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect((await db.events.get(sleep.id))?.endedAt).toBeNull();
  });

  it('needs_confirmation: a stop of someone else\'s sleep without a "sim"', async () => {
    const sleep = await tapped(SLEEP_TYPE.id, 90, { kind: 'nap' }, false);
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'sleep_end' }, { target: sleep.id })]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('needs_confirmation');
    expect((await db.events.get(sleep.id))?.endedAt).toBeNull();
  });

  it('duplicate: a "sim" that did not name the repeat never writes it; one that did, does', async () => {
    await tapped(DIAPER_TYPE.id, 11, { content: 'WET' });
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      confirmed(queued(1, 10, { kind: 'diaper', diaper: 'wet' }), ['always_ask']),
    ]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('duplicate');
    queue.entries = await tell([
      confirmed(queued(2, 10, { kind: 'diaper', diaper: 'wet' }), ['duplicate', 'always_ask']),
    ]);
    expect(await drain(queue)).toMatchObject({ written: 1, listed: 0 });
  });

  it('not_allowed: a role that cannot log, or a baby that is gone', async () => {
    await setBaby('Viewer');
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'diaper', diaper: 'wet' })]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    await db.babies.delete(BABY_ID);
    queue.entries = await tell([queued(2, 10, { kind: 'diaper', diaper: 'wet' })]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key).map((r) => r.verdict)).toEqual(['not_allowed', 'not_allowed']);
    expect(await db.events.count()).toBe(0);
  });

  it('expired: spoken more than 48 hours before the drain', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 48 * 60 + 1, { kind: 'diaper', diaper: 'wet' })]);
    expect(await drain(queue)).toMatchObject({ written: 0, listed: 1 });
    expect(readLockedResults(key)[0].verdict).toBe('expired');
  });

  it("failed: the write threw three times in this page's life; kept queued until then", async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([queued(1, 10, { kind: 'diaper', diaper: 'wet' })]);
    vi.spyOn(db, 'transaction').mockRejectedValue(new Error('disk'));
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(await drain(queue)).toEqual({ written: 0, listed: 1, remaining: 0 });
    expect(readLockedResults(key)[0].verdict).toBe('failed');
  });

  it('keeps at most one row per entry and holds the parsed command only, never words', async () => {
    const queue = new FakeQueue(key);
    queue.entries = await tell([
      queued(1, 49 * 60, { kind: 'bottle', amountMl: 120, content: 'formula' }),
    ]);
    await drain(queue);
    queue.entries = await tell([
      queued(1, 49 * 60, { kind: 'bottle', amountMl: 120, content: 'formula' }),
    ]);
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
    const [one, two] = await tell([
      queued(1, 10, { kind: 'diaper', diaper: 'wet' }),
      queued(2, 10, { kind: 'diaper', diaper: 'wet' }),
    ]);
    queue.entries = [
      { ...one, text: 'fralda de xixi' },
      { ...two, account: 'another-account-key' },
      { kind: 'no id' },
    ];
    expect(await drain(queue)).toEqual({ written: 0, listed: 0, remaining: 1 });
    expect(queue.acks).toEqual([[ID(1), ID(2)]]);
    expect(queue.written).toEqual([[]]);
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
    queue.entries = await tell([
      queued(1, 10, { kind: 'diaper', diaper: 'wet' }),
      queued(2, 5, { kind: 'bottle', amountMl: 150, content: null }),
    ]);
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

/* ---------- fix round 1 ---------- */

/** 15:00 local time (a nap by the clock in any time zone), the drain a few minutes later. */
const DAY = new Date(2026, 10, 29, 15, 0).getTime();
const before = (minutes: number) => DAY - minutes * MIN;
const iso = (ms: number) => new Date(ms).toISOString();

function spoken(
  n: number,
  minutesBefore: number,
  command: HandsFreeCommand,
  extra: Partial<WakeQueueEntry> = {},
) {
  return { ...queued(n, 0, command, extra), spokenAt: before(minutesBefore) };
}

/** An entry another phone logged (its own clock, its own person). */
async function fromAnotherPhone(
  typeId: string,
  startedAt: number,
  endedAt: number | null,
  payload: BabyEvent['payload'],
): Promise<BabyEvent> {
  return createEvent(
    db,
    {
      babyId: BABY_ID,
      typeId,
      startedAt: iso(startedAt),
      endedAt: endedAt === null ? null : iso(endedAt),
      payload,
    },
    { now: () => new Date(startedAt + 7) },
  );
}

/** Tells the entry on the snapshot now, lets `change` happen (another phone, synced), then drains. */
async function drained(
  entries: WakeQueueEntry[],
  change: () => Promise<unknown> = async () => undefined,
) {
  const queue = new FakeQueue(key);
  queue.entries = await tell(entries, DAY);
  await change();
  const result = await drain(queue, key, DAY + 3 * MIN);
  return { result, rows: readLockedResults(key) };
}

const writtenOnce = { written: 1, listed: 0, remaining: 0 };
const listedChanged = (rows: { verdict: string }[]) => rows.map((r) => r.verdict);

async function formula(id: string, current: boolean) {
  await db.formulas.put({
    id,
    babyId: BABY_ID,
    name: `Formula ${id}`,
    brand: null,
    stage: null,
    notes: null,
    startedOn: null,
    isCurrent: current,
    archived: false,
    createdBy: 'me',
    createdAt: iso(before(600)),
    updatedAt: iso(before(600)),
  });
}

describe('fix round 1, item 1: the drain writes only what the person was told (every write code)', () => {
  it('bottle_logged: the same formula writes; another current formula synced meanwhile is changed', async () => {
    await formula('f1', true);
    const bottle = () => spoken(1, 5, { kind: 'bottle', amountMl: 120, content: 'formula' });
    expect((await drained([bottle()])).result).toEqual(writtenOnce);
    expect((await db.events.get(ID(1)))?.payload).toMatchObject({ formula_id: 'f1' });
    const other = { ...bottle(), id: ID(2) };
    const { result, rows } = await drained([other], async () => {
      await formula('f1', false);
      await formula('f2', true);
    });
    expect(result).toMatchObject({ written: 0, listed: 1 });
    expect(listedChanged(rows)).toEqual(['changed']);
  });

  it('bottle_started: "Time bottle feedings" is read the same way; turned off meanwhile is changed', async () => {
    storeTimeBottles(true);
    expect(
      (
        await drained([
          spoken(
            1,
            5,
            { kind: 'bottle', amountMl: 90, content: null },
            { preOutcome: 'bottle_started' },
          ),
        ])
      ).result,
    ).toEqual(writtenOnce);
    expect((await db.events.get(ID(1)))?.endedAt).toBeNull();
    const { result } = await drained(
      [
        spoken(
          2,
          4,
          { kind: 'bottle', amountMl: 90, content: null },
          { preOutcome: 'bottle_started' },
        ),
      ],
      async () => storeTimeBottles(false),
    );
    expect(result).toMatchObject({ written: 0, listed: 1 });
  });

  it("nursing_started: told the left side; another phone's left-side feed synced, so the drain would start the right: changed", async () => {
    await fromAnotherPhone(FEEDING_TYPE.id, before(180), before(160), {
      method: 'breast',
      side: 'right',
      last_side: 'right',
    });
    const start = () =>
      spoken(1, 5, { kind: 'nursing_start', side: null }, { preOutcome: 'nursing_started' });
    const { result, rows } = await drained([start()], () =>
      fromAnotherPhone(FEEDING_TYPE.id, before(60), before(40), {
        method: 'breast',
        side: 'left',
        last_side: 'left',
      }),
    );
    expect(result).toMatchObject({ written: 0, listed: 1 });
    expect(listedChanged(rows)).toEqual(['changed']);
    expect(await db.events.get(ID(1))).toBeUndefined();
    // Unchanged: the side told is the side written.
    expect((await drained([{ ...start(), id: ID(2) }])).result).toEqual(writtenOnce);
    expect((await db.events.get(ID(2)))?.payload).toMatchObject({ side: 'right' });
  });

  it('nursing_stopped: another phone paused and resumed the feed meanwhile (other seconds): changed; untouched: written', async () => {
    const feed = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: FEEDING_TYPE.id,
        startedAt: iso(before(30)),
        endedAt: null,
        payload: { method: 'breast', side: 'left', side_since: iso(before(30)), via: 'handsfree' },
      },
      { now: () => new Date(before(30)) },
    );
    const stop = () =>
      spoken(1, 5, { kind: 'nursing_stop' }, { preOutcome: 'nursing_stopped', target: feed.id });
    const { result } = await drained([stop()], async () => {
      await pauseTimer(db, feed.id, { now: () => new Date(before(20)) });
      await resumeTimer(db, feed.id, { now: () => new Date(before(15)) });
    });
    expect(result).toMatchObject({ written: 0, listed: 1 });
    const again = await drained([{ ...stop(), id: ID(2) }]);
    expect(again.rows, JSON.stringify(again.rows)).toHaveLength(1);
    expect(again.result).toEqual(writtenOnce);
  });

  it('sleep_started: told a nap at 15:00; a bed-time marker synced meanwhile makes it the night: changed', async () => {
    const start = () => spoken(1, 5, { kind: 'sleep_start' });
    const { result, rows } = await drained([start()], () =>
      fromAnotherPhone(SLEEP_TYPE.id, before(30), before(30), { kind: 'bed_time' }),
    );
    expect(result).toMatchObject({ written: 0, listed: 1 });
    expect(listedChanged(rows)).toEqual(['changed']);
    await db.events.clear();
    expect((await drained([{ ...start(), id: ID(2) }])).result).toEqual(writtenOnce);
    expect((await db.events.get(ID(2)))?.payload).toMatchObject({ kind: 'nap' });
  });

  it('sleep_ended: another phone paused the sleep meanwhile (another length, another payload): changed; untouched: written', async () => {
    const nap = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: SLEEP_TYPE.id,
        startedAt: iso(before(60)),
        endedAt: null,
        payload: { kind: 'nap', via: 'handsfree' },
      },
      { now: () => new Date(before(60)) },
    );
    const stop = () => spoken(1, 5, { kind: 'sleep_end' }, { target: nap.id });
    const { result } = await drained([stop()], async () => {
      await pauseTimer(db, nap.id, { now: () => new Date(before(20)) });
      await resumeTimer(db, nap.id, { now: () => new Date(before(10)) });
    });
    expect(result).toMatchObject({ written: 0, listed: 1 });
    expect((await drained([{ ...stop(), id: ID(2) }])).result).toEqual(writtenOnce);
  });

  it('diaper_logged: nothing derived can differ; written', async () => {
    expect((await drained([spoken(1, 5, { kind: 'diaper', diaper: 'both' })])).result).toEqual(
      writtenOnce,
    );
  });

  it('undone: the entry was edited by another phone meanwhile: changed; untouched: written', async () => {
    await drained([spoken(1, 20, { kind: 'diaper', diaper: 'wet' })]);
    const undo = () => ({
      ...spoken(2, 10, { kind: 'undo' }, { target: ID(1) }),
      tier: 'B' as const,
      asked: ['undo' as const],
      confirmedAt: before(10) + 3000,
    });
    const { result } = await drained([undo()], () =>
      db.events.update(ID(1), {
        payload: { content: 'MIXED', via: 'handsfree' },
        clientUpdatedAt: iso(before(8)),
      }),
    );
    expect(result).toMatchObject({ written: 0, listed: 1 });
    await db.events.update(ID(1), {
      payload: { content: 'WET', via: 'handsfree' },
      clientUpdatedAt: iso(before(20)),
    });
    expect((await drained([{ ...undo(), id: ID(3) }])).result).toEqual(writtenOnce);
    expect((await db.events.get(ID(1)))?.deletedAt).not.toBeNull();
  });

  it('timer_paused: written over another phone earlier pause and resume (the pause changes only its own members); timer_resumed: another phone paused again meanwhile (another paused time): changed; untouched: written', async () => {
    const nap = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: SLEEP_TYPE.id,
        startedAt: iso(before(60)),
        endedAt: null,
        payload: { kind: 'nap', via: 'handsfree' },
      },
      { now: () => new Date(before(60)) },
    );
    const pause = (n: number) =>
      spoken(
        n,
        5,
        { kind: 'pause', target: 'sleep' },
        { preOutcome: 'timer_paused', target: nap.id },
      );
    const { result } = await drained([pause(1)], async () => {
      await pauseTimer(db, nap.id, { now: () => new Date(before(30)) });
      await resumeTimer(db, nap.id, { now: () => new Date(before(20)) });
    });
    expect(result).toEqual(writtenOnce);
    // The other phone's paused time is kept; the pause starts at the spoken moment.
    expect((await db.events.get(nap.id))?.payload).toMatchObject({
      paused_seconds: 600,
      paused_at: iso(before(5)),
    });
    const resume = (n: number) =>
      spoken(
        n,
        2,
        { kind: 'resume', target: 'sleep' },
        { preOutcome: 'timer_resumed', target: nap.id },
      );
    const changed = await drained([resume(3)], async () => {
      await resumeTimer(db, nap.id, { now: () => new Date(before(4)) });
      await pauseTimer(db, nap.id, { now: () => new Date(before(3)) });
    });
    expect(changed.result).toMatchObject({ written: 0, listed: 1 });
    expect((await drained([resume(4)])).result).toEqual(writtenOnce);
  });

  it("is not changed by what was never told: sync metadata, the server echo of an own entry, the person's units", async () => {
    const nap = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: SLEEP_TYPE.id,
        startedAt: iso(before(60)),
        endedAt: null,
        payload: { kind: 'nap', via: 'handsfree' },
      },
      { now: () => new Date(before(60)) },
    );
    const queue = new FakeQueue(key);
    const [stop] = await tell([spoken(1, 5, { kind: 'sleep_end' }, { target: nap.id })], DAY);
    queue.entries = [stop];
    // The sync echoed it: server time, the person's id; nothing she was told.
    await db.events.update(nap.id, { updatedAt: iso(DAY + MIN), createdBy: 'me' });
    expect(await drain(queue, key, DAY + 3 * MIN)).toEqual(writtenOnce);
    const file = await buildWakeSnapshot(db, {
      accountKey: key,
      baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
      consentOk: true,
      units: 'us',
      confirmEveryWrite: true,
      nowMs: DAY,
    });
    queue.entries = withTold(file.slice!, [
      spoken(2, 4, { kind: 'bottle', amountMl: 118, content: null }),
    ]);
    expect(await drain(queue, key, DAY + 3 * MIN)).toEqual(writtenOnce);
  });
});

describe('fix round 1, item 2: a crash between the write and its record never lists an applied entry', () => {
  async function crashAfterWrite(entry: WakeQueueEntry) {
    // The write landed; the page died before rememberDrained and the acknowledgement.
    expect(
      (await drainWakeEntry(db, entry, { accountKey: key, units: 'metric', nowMs: DAY + MIN }))
        .verdict,
    ).toBe('written');
    const queue = new FakeQueue(key);
    queue.entries = [entry];
    const events = await db.events.count();
    const result = await drain(queue, key, DAY + 3 * MIN);
    expect(await db.events.count()).toBe(events);
    return result;
  }

  async function running(payload: BabyEvent['payload'], typeId = SLEEP_TYPE.id) {
    return createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId,
        startedAt: iso(before(60)),
        endedAt: null,
        payload: { ...payload, via: 'handsfree' },
      },
      { now: () => new Date(before(60)) },
    );
  }

  it.each([
    ['a pause', 'pause'],
    ['a resume', 'resume'],
    ['a breastfeed stop', 'nursing_stop'],
    ['a sleep end', 'sleep_end'],
    ['an undo', 'undo'],
  ] as const)('%s comes out replayed, with no row', async (_, kind) => {
    let entry: WakeQueueEntry;
    if (kind === 'pause' || kind === 'resume') {
      const nap = await running({ kind: 'nap' });
      if (kind === 'resume') await pauseTimer(db, nap.id, { now: () => new Date(before(30)) });
      [entry] = await tell(
        [
          spoken(
            1,
            5,
            { kind, target: 'sleep' },
            { preOutcome: kind === 'pause' ? 'timer_paused' : 'timer_resumed', target: nap.id },
          ),
        ],
        DAY,
      );
    } else if (kind === 'nursing_stop') {
      const feed = await running(
        { method: 'breast', side: 'left', side_since: iso(before(60)) },
        FEEDING_TYPE.id,
      );
      [entry] = await tell(
        [spoken(1, 5, { kind }, { preOutcome: 'nursing_stopped', target: feed.id })],
        DAY,
      );
    } else if (kind === 'sleep_end') {
      const nap = await running({ kind: 'nap' });
      [entry] = await tell([spoken(1, 5, { kind }, { target: nap.id })], DAY);
    } else {
      await drained([spoken(9, 20, { kind: 'diaper', diaper: 'wet' })]);
      [entry] = await tell(
        [
          {
            ...spoken(1, 5, { kind: 'undo' }, { target: ID(9) }),
            tier: 'B',
            asked: ['undo'],
            confirmedAt: before(5) + 2000,
          },
        ],
        DAY,
      );
    }
    const before0 = readLockedResults(key).length;
    expect(await crashAfterWrite(entry)).toEqual({ written: 0, listed: 0, remaining: 0 });
    expect(readLockedResults(key)).toHaveLength(before0);
  });

  it('never masks a real change: another phone stopped the sleep first (its own clock): changed', async () => {
    const nap = await running({ kind: 'nap' });
    const [stop] = await tell([spoken(1, 5, { kind: 'sleep_end' }, { target: nap.id })], DAY);
    await db.events.update(nap.id, {
      endedAt: iso(before(7)),
      clientUpdatedAt: iso(before(7) + 1),
    });
    const queue = new FakeQueue(key);
    queue.entries = [stop];
    expect(await drain(queue, key, DAY + 3 * MIN)).toMatchObject({ written: 0, listed: 1 });
  });
});

describe('fix round 1, item 3: no stale row for an entry written later', () => {
  it('a row of an earlier drain whose ack failed goes when the entry is written or found written', async () => {
    const [diaper] = await tell([spoken(1, 5, { kind: 'diaper', diaper: 'wet' })], DAY);
    addLockedResults(key, [
      { id: diaper.id, spokenAt: diaper.spokenAt, command: diaper.command, verdict: 'changed' },
    ]);
    const queue = new FakeQueue(key);
    queue.entries = [diaper];
    expect(await drain(queue, key, DAY + MIN)).toEqual(writtenOnce);
    expect(readLockedResults(key)).toEqual([]);
    addLockedResults(key, [
      { id: diaper.id, spokenAt: diaper.spokenAt, command: diaper.command, verdict: 'changed' },
    ]);
    queue.entries = [diaper];
    expect(await drain(queue, key, DAY + MIN)).toEqual({ written: 0, listed: 0, remaining: 0 });
    expect(readLockedResults(key)).toEqual([]);
  });
});

describe("fix round 2: another phone's edit the command never reads or told never blocks it, and is kept", () => {
  type Kind = 'sleep' | 'nursing' | 'bottle';
  const START: Record<Kind, { typeId: string; payload: BabyEvent['payload'] }> = {
    sleep: { typeId: SLEEP_TYPE.id, payload: { kind: 'night', via: 'handsfree' } },
    nursing: {
      typeId: FEEDING_TYPE.id,
      payload: { method: 'breast', side: 'left', side_since: '', via: 'handsfree' },
    },
    bottle: {
      typeId: FEEDING_TYPE.id,
      payload: { method: 'bottle', amount_ml: 150, via: 'handsfree' },
    },
  };
  /** The other phone's change: a place, the family's words and (for a sleep) the kind, before the spoken moment. */
  const EDIT: Record<Kind, BabyEvent['payload']> = {
    sleep: { kind: 'nap', location: 'crib', mood: 'calm' },
    nursing: { location: 'sofa', mood: 'calm' },
    bottle: { location: 'car', bottle_note: 'warm', mood: 'calm' },
  };

  async function running(kind: Kind, paused: boolean) {
    const { typeId, payload } = START[kind];
    const startedAt = before(120);
    const created = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId,
        startedAt: iso(startedAt),
        endedAt: null,
        payload: kind === 'nursing' ? { ...payload, side_since: iso(startedAt) } : payload,
      },
      { now: () => new Date(startedAt) },
    );
    if (paused) await pauseTimer(db, created.id, { now: () => new Date(before(40)) });
    return created.id;
  }

  const CASES: [string, Kind, HandsFreeCommand, WakeQueueEntry['preOutcome'], boolean][] = [
    ['sleep stop ("acordou")', 'sleep', { kind: 'sleep_end' }, 'sleep_ended', false],
    ['sleep pause', 'sleep', { kind: 'pause', target: 'sleep' }, 'timer_paused', false],
    ['sleep resume', 'sleep', { kind: 'resume', target: 'sleep' }, 'timer_resumed', true],
    ['breastfeed stop', 'nursing', { kind: 'nursing_stop' }, 'nursing_stopped', false],
    ['breastfeed pause', 'nursing', { kind: 'pause', target: 'nursing' }, 'timer_paused', false],
    ['breastfeed resume', 'nursing', { kind: 'resume', target: 'nursing' }, 'timer_resumed', true],
    ['timed bottle pause', 'bottle', { kind: 'pause', target: 'bottle' }, 'timer_paused', false],
    ['timed bottle resume', 'bottle', { kind: 'resume', target: 'bottle' }, 'timer_resumed', true],
  ];

  it.each(CASES)(
    "%s: written, the other phone's values kept",
    async (_, kind, command, preOutcome, paused) => {
      const id = await running(kind, paused);
      const asked = {
        tier: 'B' as const,
        asked: ['always_ask' as const],
        confirmedAt: before(5) + 3000,
      };
      const { result } = await drained(
        [spoken(1, 5, command, { preOutcome, target: id, ...asked })],
        async () => {
          const stored = await db.events.get(id);
          await db.events.update(id, {
            payload: { ...stored?.payload, ...EDIT[kind] },
            clientUpdatedAt: iso(before(8)),
            updatedAt: iso(before(8)),
          });
        },
      );
      expect(result).toEqual(writtenOnce);
      const after = await db.events.get(id);
      expect(after?.payload).toMatchObject(EDIT[kind]);
      expect(after?.clientUpdatedAt).toBe(iso(before(5)));
    },
  );

  it('the told length of a sleep still blocks: another phone moved its start (another length): changed', async () => {
    const id = await running('sleep', false);
    const { result } = await drained(
      [spoken(1, 5, { kind: 'sleep_end' }, { target: id })],
      async () => {
        await db.events.update(id, { startedAt: iso(before(90)), clientUpdatedAt: iso(before(8)) });
      },
    );
    expect(result).toMatchObject({ written: 0, listed: 1 });
  });

  it('an entry already written is found written before it is called expired', async () => {
    const [diaper] = await tell([spoken(1, 5, { kind: 'diaper', diaper: 'wet' })], DAY);
    expect(
      (await drainWakeEntry(db, diaper, { accountKey: key, units: 'metric', nowMs: DAY + MIN }))
        .verdict,
    ).toBe('written');
    const queue = new FakeQueue(key);
    queue.entries = [diaper];
    expect(await drain(queue, key, DAY + 49 * 60 * MIN)).toEqual({
      written: 0,
      listed: 0,
      remaining: 0,
    });
    expect(readLockedResults(key)).toEqual([]);
  });
});
