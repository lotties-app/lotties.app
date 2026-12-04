import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { rememberLastWrite } from '../handsFree/lastWrite';
import type { WakeQueueEntry } from '../handsFree/wakeQueue';
import * as snapshotModule from '../handsFree/wakeSnapshot';
import { clearTimeBottles, storeTimeBottles } from '../presets/timeBottlesStorage';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { withTold } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { FakeIosWakePlatform } from './fakeWakePlatform';
import { IosQueueHost, settleWakeQueue } from './iosQueueHost';
import { resetDrainFailures } from './queueDrain';
import { WakeController } from './wakeController';
import { wakeAccountKey, type WakeAppState } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * P3 fix round 1 (docs/design/51-wake-word.md section 17, D4): the iOS controller and queue host without React.
 * R1: sign-out and opt-out stop the session first, wait for a drain in flight and drain again, so nothing queued is
 * deleted unread. R3: no snapshot is written after the account's folder was deleted. R2: a host disposed while it
 * mounts never arms. M1: "Time bottle feedings" rewrites the snapshot. M2: opt-out raises no notice for rows it deletes.
 */

let hold: Promise<void> | null = null;
vi.mock('../handsFree/wakeSnapshot', async (original) => {
  const actual = await original<typeof import('../handsFree/wakeSnapshot')>();
  return {
    ...actual,
    buildWakeSnapshot: async (...args: Parameters<typeof actual.buildWakeSnapshot>) => {
      if (hold) await hold;
      return actual.buildWakeSnapshot(...args);
    },
  };
});

const MIN = 60_000;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: BabyRoutineDb;
let key: string;
let fake: FakeIosWakePlatform;
let app: WakeAppState;
let made: { dispose: () => unknown }[];

function deferred() {
  let release: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

function controller(): WakeController {
  const c = new WakeController({
    platform: fake,
    db,
    app: () => app,
    modelOrigin: 'https://lotties.test',
    appLanguage: () => 'pt-BR',
    recordConsent: () => undefined,
    queue: { debounceMs: 10, visible: () => true },
  });
  made.push(c);
  return c;
}

const optIn = () => writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true });

async function entry(
  n: number,
  command: HandsFreeCommand,
  minutesAgo = 1,
): Promise<WakeQueueEntry> {
  const now = Date.now();
  const file = await snapshotModule.buildWakeSnapshot(db, {
    accountKey: key,
    baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
    consentOk: true,
    units: 'metric',
    confirmEveryWrite: false,
    nowMs: now,
  });
  if (!file.slice) throw new Error('blocked');
  return withTold(file.slice, [
    {
      id: ID(n),
      account: key,
      babyId: BABY_ID,
      spokenAt: now - minutesAgo * MIN,
      command,
      tier: 'A',
      confirmedAt: null,
      preOutcome: 'diaper_logged',
      asked: [],
      target: null,
      told: '',
    },
  ])[0];
}

/** Records `readQueue` in the call list; the first read after `gateNextRead` waits for its release. */
let nextReadGate: Promise<void> | null = null;
function recordReads() {
  const original = fake.readQueue.bind(fake);
  fake.readQueue = async (accountKey: string) => {
    fake.calls.push('readQueue');
    const text = await original(accountKey);
    const gate = nextReadGate;
    nextReadGate = null;
    if (gate) await gate;
    return text;
  };
}

beforeEach(async () => {
  db = testDatabase();
  key = wakeAccountKey(db.name);
  fake = new FakeIosWakePlatform();
  made = [];
  hold = null;
  nextReadGate = null;
  app = { baby: { id: BABY_ID, role: 'Owner', userId: 'me' }, consentOk: true, units: 'metric' };
  resetDrainFailures();
  rememberLastWrite(null);
  clearWakeSettings();
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  recordReads();
});

afterEach(async () => {
  hold = null;
  for (const item of made) await item.dispose();
  clearTimeBottles();
  clearWakeSettings();
  await db.delete();
});

describe('R1: nothing queued is deleted unread', () => {
  it('sign-out settle stops the session, waits for the drain in flight, then drains what came after it', async () => {
    optIn();
    const c = controller();
    await c.mount();
    fake.running(key, 'pt-BR');
    const gate = deferred();
    nextReadGate = gate.promise;
    // A drain reads the file holding only the first entry ...
    fake.enqueue(key, [await entry(1, { kind: 'diaper', diaper: 'wet' })]);
    await waitFor(() => expect(fake.calls.filter((call) => call === 'readQueue').length).toBe(2));
    // ... and a second command is queued after it read.
    fake.appendQuietly(key, [await entry(2, { kind: 'diaper', diaper: 'dirty' }, 0.5)]);
    const settled = settleWakeQueue();
    gate.release();
    await settled;
    const stop = fake.calls.indexOf('stop user');
    expect(stop).toBeGreaterThan(-1);
    // The fresh read comes after the stop: nothing could be queued after it.
    expect(fake.calls.lastIndexOf('readQueue')).toBeGreaterThan(stop);
    expect(await db.events.get(ID(1))).toBeTruthy();
    expect(await db.events.get(ID(2))).toBeTruthy();
    expect(fake.queues.get(key)).toEqual([]);
    expect(await db.outbox.count()).toBe(2);
  });

  it('opt-out stops first, then drains, then deletes', async () => {
    optIn();
    const c = controller();
    await c.mount();
    fake.running(key, 'pt-BR');
    fake.appendQuietly(key, [await entry(3, { kind: 'diaper', diaper: 'wet' })]);
    await c.optOut();
    const order = fake.calls.filter(
      (call) =>
        call === 'stop opted_out' ||
        call === 'readQueue' ||
        call === 'deleteModel' ||
        call.startsWith('clearAccount'),
    );
    expect(order.slice(order.indexOf('stop opted_out'))).toEqual([
      'stop opted_out',
      'readQueue',
      'deleteModel',
      `clearAccount ${key}`,
    ]);
    expect(await db.events.get(ID(3))).toBeTruthy();
  });

  it('without a current consent the folder goes without a drain (D4)', async () => {
    optIn();
    const c = controller();
    await c.mount();
    app = { ...app, consentOk: false };
    fake.appendQuietly(key, [await entry(4, { kind: 'diaper', diaper: 'wet' })]);
    const reads = fake.calls.filter((call) => call === 'readQueue').length;
    await c.optOut();
    expect(fake.calls.filter((call) => call === 'readQueue').length).toBe(reads);
    expect(fake.cleared).toEqual([key]);
    expect(await db.events.get(ID(4))).toBeUndefined();
  });
});

describe('R3: no snapshot after the folder was deleted', () => {
  it('a snapshot being built while the mode is turned off is never written after wakeClearAccount', async () => {
    optIn();
    const c = controller();
    await c.mount();
    const gate = deferred();
    hold = gate.promise;
    // A write starts (the page is hidden) and waits in its build ...
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    Reflect.deleteProperty(document, 'visibilityState');
    const before = fake.calls.filter((call) => call === 'writeSnapshot').length;
    setTimeout(() => {
      hold = null;
      gate.release();
    }, 30);
    // ... while the person turns the mode off.
    await c.optOut();
    await new Promise((resolve) => setTimeout(resolve, 60));
    const cleared = fake.calls.indexOf(`clearAccount ${key}`);
    expect(cleared).toBeGreaterThan(-1);
    expect(fake.calls.slice(cleared)).not.toContain('writeSnapshot');
    expect(fake.calls.filter((call) => call === 'writeSnapshot').length).toBe(before);
  });
});

describe('R2: disposed during its mount, never armed', () => {
  it('the controller stops where it is: no clear, no listener, no settle reaches it', async () => {
    optIn();
    const gate = deferred();
    const status = fake.status.bind(fake);
    fake.status = async () => {
      await gate.promise;
      return status();
    };
    const c = controller();
    const mounting = c.mount();
    await c.dispose();
    gate.release();
    await mounting;
    expect(fake.calls.some((call) => call.startsWith('clearOthers'))).toBe(false);
    expect(fake.queueListenerCount()).toBe(0);
    fake.appendQuietly(key, [await entry(5, { kind: 'diaper', diaper: 'wet' })]);
    await settleWakeQueue();
    expect(fake.calls).not.toContain('readQueue');
  });

  it('the queue host disposed while it clears other accounts registers nothing and never becomes active', async () => {
    optIn();
    const gate = deferred();
    const clearOthers = fake.clearOthers.bind(fake);
    fake.clearOthers = async (accountKey: string) => {
      await gate.promise;
      return clearOthers(accountKey);
    };
    const host = new IosQueueHost({ platform: fake, db, accountKey: key, app: () => app });
    made.push(host);
    const mounting = host.mount();
    host.dispose();
    gate.release();
    await mounting;
    expect(fake.queueListenerCount()).toBe(0);
    await host.mount();
    expect(fake.queueListenerCount()).toBe(0);
    fake.enqueue(key, [await entry(6, { kind: 'diaper', diaper: 'wet' })]);
    await settleWakeQueue();
    expect(fake.calls).not.toContain('readQueue');
    expect(fake.snapshots).toEqual([]);
  });
});

describe('M1 and M2', () => {
  it('"Time bottle feedings" rewrites the snapshot', async () => {
    optIn();
    const c = controller();
    await c.mount();
    // Let the live query's first answer and its debounced write pass first.
    await new Promise((resolve) => setTimeout(resolve, 60));
    const before = fake.snapshots.length;
    storeTimeBottles(true);
    await waitFor(() => expect(fake.snapshots.length).toBeGreaterThan(before));
  });

  it('opt-out raises no "not logged" notice for the rows it deletes', async () => {
    optIn();
    const c = controller();
    await c.mount();
    let seen = 0;
    c.subscribe(() => {
      seen = Math.max(seen, c.snapshot().lockedNotice);
    });
    // Spoken 49 hours ago: the last drain lists it (expired), and opt-out deletes the list.
    fake.appendQuietly(key, [await entry(7, { kind: 'diaper', diaper: 'wet' }, 49 * 60)]);
    await c.optOut();
    expect(seen).toBe(0);
    expect(c.snapshot().lockedNotice).toBe(0);
  });
});
