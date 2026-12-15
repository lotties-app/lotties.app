import { waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { BabyRole } from '../db/models';
import { rememberLastWrite } from '../handsFree/lastWrite';
import type { WakeQueueEntry } from '../handsFree/wakeQueue';
import { buildWakeSnapshot } from '../handsFree/wakeSnapshot';
import { DIAPER_TYPE, FEEDING_TYPE, MEDICATION_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { withTold } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { FakeIosWakePlatform } from './fakeWakePlatform';
import { IosQueueHost, settleWakeQueue } from './iosQueueHost';
import { readLockedResults } from './lockedResults';
import { resetDrainFailures } from './queueDrain';
import { wakeAccountKey, type WakeAppState } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * The page side of the iOS queue (docs/design/51-wake-word.md section 17, D4 and D5) over a real local store and a fake
 * iOS service: other accounts' folders go at mount, the snapshot's triggers and its account key, the drain on a queue
 * event, on visibility and at mount, never without a current consent, and the settle sign-out waits for.
 */

const MIN = 60_000;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OTHER = 'affffffffffffffffffffffffffffffffffffffff';

let db: BabyRoutineDb;
let key: string;
let fake: FakeIosWakePlatform;
let app: WakeAppState;
let hosts: IosQueueHost[];
let visibility: DocumentVisibilityState;

function setVisibility(state: DocumentVisibilityState) {
  visibility = state;
  document.dispatchEvent(new Event('visibilitychange'));
}

function host(): IosQueueHost {
  const made = new IosQueueHost({
    platform: fake,
    db,
    accountKey: key,
    app: () => app,
    debounceMs: 10,
    visible: () => visibility === 'visible',
  });
  hosts.push(made);
  return made;
}

function optIn(patch: Partial<typeof DEFAULT_WAKE_SETTINGS> = {}) {
  writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, ...patch });
}

async function setBaby(role: BabyRole = 'Owner') {
  await db.babies.put({ id: BABY_ID, name: 'Lia', birthDate: '2026-08-01', role, userId: 'me' });
}

/** A tier A entry as the core appends it (its `told` from the snapshot of this store). */
async function entry(
  n: number,
  command: HandsFreeCommand,
  minutesAgo = 1,
): Promise<WakeQueueEntry> {
  const now = Date.now();
  const file = await buildWakeSnapshot(db, {
    accountKey: key,
    baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
    consentOk: true,
    units: 'metric',
    confirmEveryWrite: false,
    nowMs: now,
  });
  if (!file.slice) throw new Error('blocked');
  const [told] = withTold(file.slice, [
    {
      id: ID(n),
      account: key,
      babyId: BABY_ID,
      spokenAt: now - minutesAgo * MIN,
      command,
      tier: 'A',
      confirmedAt: null,
      preOutcome: command.kind === 'diaper' ? 'diaper_logged' : 'sleep_started',
      asked: [],
      target: null,
      told: '',
    },
  ]);
  return told;
}

const lastSnapshot = () => fake.snapshots[fake.snapshots.length - 1]?.snapshot;

beforeEach(async () => {
  db = testDatabase();
  key = wakeAccountKey(db.name);
  fake = new FakeIosWakePlatform();
  hosts = [];
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  });
  app = { baby: { id: BABY_ID, role: 'Owner', userId: 'me' }, consentOk: true, units: 'metric' };
  resetDrainFailures();
  rememberLastWrite(null);
  clearWakeSettings();
  await setBaby();
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
});

afterEach(async () => {
  for (const made of hosts) made.dispose();
  Reflect.deleteProperty(document, 'visibilityState');
  rememberLastWrite(null);
  clearWakeSettings();
  await db.delete();
});

describe('mount', () => {
  it('deletes the other accounts first, then drains and writes the snapshot under the account key', async () => {
    optIn();
    fake.queues.set(OTHER, [{ id: 'x' }]);
    fake.enqueue(key, [await entry(1, { kind: 'diaper', diaper: 'wet' })]);
    await host().mount();
    expect(fake.calls[0]).toBe(`clearOthers ${key}`);
    expect(fake.queues.has(OTHER)).toBe(false);
    expect(await db.events.get(ID(1))).toMatchObject({ typeId: DIAPER_TYPE.id });
    expect(fake.acks).toEqual([{ accountKey: key, ids: [ID(1)], written: [ID(1)] }]);
    const snapshot = lastSnapshot();
    expect(fake.snapshots.every((s) => s.accountKey === key)).toBe(true);
    expect(snapshot).toMatchObject({ accountKey: key, confirmEveryWrite: true, blocked: null });
    expect(snapshot?.slice).toMatchObject({ account: key });
    // The device database name never leaves the page.
    expect(JSON.stringify(fake.snapshots)).not.toContain(db.name);
  });

  it('writes no snapshot while the mode is off for this account', async () => {
    await host().mount();
    expect(fake.snapshots).toEqual([]);
    expect(fake.calls).toContain(`clearOthers ${key}`);
  });

  it('writes a blocked snapshot without a current consent, without a baby, or for a role that cannot log', async () => {
    optIn();
    app = { ...app, consentOk: false };
    const made = host();
    await made.mount();
    expect(lastSnapshot()).toMatchObject({ blocked: 'consent_required', slice: null });
    app = { ...app, consentOk: true, baby: null };
    await made.writeSnapshotNow();
    expect(lastSnapshot()).toMatchObject({ blocked: 'no_baby', slice: null });
    app = { ...app, baby: { id: BABY_ID, role: 'Viewer', userId: 'me' } };
    await made.writeSnapshotNow();
    expect(lastSnapshot()).toMatchObject({ blocked: 'role_cannot_log', slice: null });
  });
});

describe('snapshot triggers', () => {
  it('rewrites the snapshot after a change of the log, the undo slot or the policy (debounced)', async () => {
    optIn();
    await host().mount();
    const before = fake.snapshots.length;
    await createEvent(db, {
      babyId: BABY_ID,
      typeId: DIAPER_TYPE.id,
      startedAt: new Date().toISOString(),
      endedAt: new Date().toISOString(),
      payload: { content: 'WET' },
    });
    await waitFor(() => expect(fake.snapshots.length).toBeGreaterThan(before));
    expect(lastSnapshot()?.slice?.events.length).toBe(1);

    const afterLog = fake.snapshots.length;
    optIn({ confirmEveryWrite: false });
    await waitFor(() => expect(lastSnapshot()?.confirmEveryWrite).toBe(false));
    expect(fake.snapshots.length).toBeGreaterThan(afterLog);

    const afterPolicy = fake.snapshots.length;
    rememberLastWrite({
      kind: 'stopped',
      account: db.name,
      babyId: BABY_ID,
      at: new Date().toISOString(),
    });
    await waitFor(() => expect(fake.snapshots.length).toBeGreaterThan(afterPolicy));
  });

  it('rewrites the snapshot when a prescription or a medicine changes (design 51 section 18.7)', async () => {
    optIn();
    await db.eventTypes.put(MEDICATION_TYPE);
    await host().mount();
    const medicines = () => lastSnapshot()?.slice?.medication.medicines.length;
    await waitFor(() => expect(medicines()).toBe(0));
    await db.medications.put({
      id: 'm1',
      babyId: BABY_ID,
      name: 'Xarope',
      defaultDosage: null,
      notes: null,
      isUsual: false,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const before = fake.snapshots.length;
    await db.prescriptions.put({
      id: 'p1',
      babyId: BABY_ID,
      medicationId: 'm1',
      status: 'active',
      kind: 'asNeeded',
      dose: { amount: 2.5, unit: 'ml', perKg: false, roundingStep: null },
      timesOfDay: null,
      everyMinutes: null,
      dayParts: null,
      dayPartReminders: null,
      minIntervalMinutes: null,
      maxDosesPer24h: null,
      indication: null,
      intervalGroup: null,
      startDate: '2020-01-01',
      endDate: null,
      prescriber: null,
      instructions: null,
      createdBy: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      deletedAt: null,
    });
    await waitFor(() => expect(fake.snapshots.length).toBeGreaterThan(before));
    await waitFor(() => expect(medicines()).toBe(1));
    // Stopping it (an update, the row count unchanged) rewrites it too.
    const running = fake.snapshots.length;
    await db.prescriptions.update('p1', { status: 'stopped' });
    await waitFor(() => expect(fake.snapshots.length).toBeGreaterThan(running));
    await waitFor(() => expect(medicines()).toBe(0));
  });

  it('writes at once when the page is hidden', async () => {
    optIn();
    await host().mount();
    const before = fake.snapshots.length;
    setVisibility('hidden');
    await waitFor(() => expect(fake.snapshots.length).toBe(before + 1));
  });

  it('follows the app state the shell reports (changed)', async () => {
    optIn();
    const made = host();
    await made.mount();
    app = { ...app, baby: null };
    made.changed();
    await waitFor(() => expect(lastSnapshot()?.blocked).toBe('no_baby'));
  });
});

describe('drain triggers', () => {
  it("drains on this account's queue event while visible, and not another account's", async () => {
    optIn();
    await host().mount();
    const reads = fake.reads;
    fake.enqueue(OTHER, [{ id: 'other' }]);
    expect(fake.reads).toBe(reads);
    fake.enqueue(key, [await entry(2, { kind: 'diaper', diaper: 'dirty' })]);
    await waitFor(async () => expect(await db.events.get(ID(2))).toBeTruthy());
    expect(fake.queues.get(key)).toEqual([]);
  });

  it('waits while the page is hidden and drains when it becomes visible', async () => {
    optIn();
    await host().mount();
    visibility = 'hidden';
    fake.enqueue(key, [await entry(3, { kind: 'diaper', diaper: 'wet' })]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await db.events.get(ID(3))).toBeUndefined();
    setVisibility('visible');
    await waitFor(async () => expect(await db.events.get(ID(3))).toBeTruthy());
  });

  it('drains on pageshow', async () => {
    optIn();
    await host().mount();
    visibility = 'hidden';
    fake.enqueue(key, [await entry(4, { kind: 'diaper', diaper: 'wet' })]);
    visibility = 'visible';
    window.dispatchEvent(new Event('pageshow'));
    await waitFor(async () => expect(await db.events.get(ID(4))).toBeTruthy());
  });

  it('never drains without a current consent; drains once it is current again', async () => {
    optIn();
    app = { ...app, consentOk: false };
    const made = host();
    fake.enqueue(key, [await entry(5, { kind: 'diaper', diaper: 'wet' })]);
    await made.mount();
    fake.enqueue(key, []);
    expect(fake.reads).toBe(0);
    expect(await db.events.get(ID(5))).toBeUndefined();
    app = { ...app, consentOk: true };
    made.changed();
    await waitFor(async () => expect(await db.events.get(ID(5))).toBeTruthy());
  });

  it('reports what a drain listed (not written)', async () => {
    optIn();
    const results: { written: number; listed: number }[] = [];
    const made = new IosQueueHost({
      platform: fake,
      db,
      accountKey: key,
      app: () => app,
      debounceMs: 10,
      visible: () => true,
      onDrained: (result) => results.push(result),
    });
    hosts.push(made);
    // Spoken more than 48 hours ago: expired, listed.
    fake.enqueue(key, [await entry(6, { kind: 'diaper', diaper: 'wet' }, 49 * 60)]);
    await made.mount();
    expect(results).toEqual([{ written: 0, listed: 1, remaining: 0 }]);
    expect(readLockedResults(key).map((row) => row.verdict)).toEqual(['expired']);
  });
});

describe('settleWakeQueue (sign-out)', () => {
  it('drains the mounted host now, so the outbox count includes the entry', async () => {
    optIn();
    await host().mount();
    visibility = 'hidden';
    fake.enqueue(key, [await entry(7, { kind: 'diaper', diaper: 'wet' })]);
    await settleWakeQueue();
    expect(await db.events.get(ID(7))).toBeTruthy();
    expect(await db.outbox.count()).toBe(1);
  });

  it('starts no drain without a current consent, nor after the shell unmounted', async () => {
    optIn();
    const made = host();
    await made.mount();
    visibility = 'hidden';
    fake.enqueue(key, [await entry(8, { kind: 'diaper', diaper: 'wet' })]);
    app = { ...app, consentOk: false };
    await settleWakeQueue();
    expect(await db.events.get(ID(8))).toBeUndefined();
    app = { ...app, consentOk: true };
    made.dispose();
    await settleWakeQueue();
    expect(await db.events.get(ID(8))).toBeUndefined();
  });
});
