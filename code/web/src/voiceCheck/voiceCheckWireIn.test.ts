import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import {
  drainWakeEntry,
  planWakeHeard,
  runCommand,
  runHeard,
  writeWake,
  type WakeRunContext,
} from '../handsFree/handsFreeRunner';
import { rememberLastWrite } from '../handsFree/lastWrite';
import type { WakeQueueEntry } from '../handsFree/wakeQueue';
import { clearAccountDeviceState } from '../session/deviceState';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { withTold } from '../test/handsFreeContexts';
import { buildWakeSnapshot } from '../handsFree/wakeSnapshot';
import { wakeAccountKey } from '../wakeWord/wakeHost';
import { autoSignal, clearLedger, readLedger, rowFor } from './voiceCheckLedger';

/*
 * Where the voice check ledger is fed (docs/design/51-wake-word.md section 17.10): the runner records a row when
 * hands-free creates an entry (tap and speak, the Android wake write, the iOS queue's drain) and marks `undone` when an
 * undo removes it; a replay never makes a second row; sign-out clears the ledger and switching hands-free off keeps it.
 */

const NOW = new Date('2026-12-01T10:00:00.000Z').getTime();
const MIN = 60_000;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: BabyRoutineDb;
let key: string;
let ids: number;

beforeEach(async () => {
  db = testDatabase();
  key = wakeAccountKey(db.name);
  ids = 0;
  clearLedger();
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
  clearLedger();
  rememberLastWrite(null);
  writeVoiceTestOptIn(false);
  await db.delete();
});

const baby = { id: BABY_ID, role: 'Owner' as const, userId: 'me' };

function queued(
  n: number,
  minutesAgo: number,
  extra: Partial<WakeQueueEntry> = {},
): WakeQueueEntry {
  return {
    id: ID(n),
    account: key,
    babyId: BABY_ID,
    spokenAt: NOW - minutesAgo * MIN,
    command: { kind: 'diaper', diaper: 'wet' },
    tier: 'A',
    confirmedAt: null,
    preOutcome: 'diaper_logged',
    asked: [],
    target: null,
    told: '',
    ...extra,
  };
}

async function told(entries: WakeQueueEntry[]): Promise<WakeQueueEntry[]> {
  const file = await buildWakeSnapshot(db, {
    accountKey: key,
    baby,
    consentOk: true,
    units: 'metric',
    confirmEveryWrite: false,
    nowMs: NOW,
  });
  if (!file.slice) throw new Error('blocked');
  return withTold(file.slice, entries);
}

const drain = (entry: WakeQueueEntry, language?: 'en' | 'pt-BR') =>
  drainWakeEntry(db, entry, {
    accountKey: key,
    units: 'metric',
    nowMs: NOW,
    ...(language ? { language } : {}),
  });

describe('the iOS queue drain', () => {
  it('registers one unchecked wake row for an entry it writes, with no words and no values', async () => {
    const [entry] = await told([queued(1, 10)]);
    expect((await drain(entry as WakeQueueEntry, 'pt-BR')).verdict).toBe('written');
    expect(readLedger().rows).toEqual([
      {
        eventId: ID(1),
        account: db.name,
        source: 'wake',
        platform: 'web',
        language: 'pt-BR',
        entry: 'diaper',
        asked: 'none',
        verdict: 'unchecked',
        spokenAt: new Date(NOW - 10 * MIN).toISOString(),
        loggedAt: expect.any(String),
      },
    ]);
  });

  it('takes `asked` from the "sim" an entry carries', async () => {
    const [entry] = await told([
      queued(1, 10, { tier: 'B', asked: ['always_ask'], confirmedAt: NOW - 10 * MIN + 4000 }),
    ]);
    expect((await drain(entry as WakeQueueEntry, 'en')).verdict).toBe('written');
    expect(rowFor(ID(1))).toMatchObject({ asked: 'yes', language: 'en', source: 'wake' });
  });

  it('an entry the drain writes long after it was spoken still counts a delete a minute later (the window runs from the write)', async () => {
    // Spoken 30 h before the drain (the drain accepts up to 48 h): 24 h from the speech is long past.
    const [entry] = await told([queued(1, 30 * 60)]);
    expect((await drain(entry as WakeQueueEntry)).verdict).toBe('written');
    const row = rowFor(ID(1));
    expect(Date.parse(row?.loggedAt ?? '')).toBeGreaterThan(Date.parse(row?.spokenAt ?? ''));
    expect(autoSignal(ID(1), 'deleted', new Date(Date.parse(row?.loggedAt ?? '') + 60_000))).toBe(
      true,
    );
    expect(rowFor(ID(1))?.verdict).toBe('deleted');
  });

  it('a replayed entry makes no second row', async () => {
    const [entry] = await told([queued(1, 10)]);
    expect((await drain(entry as WakeQueueEntry)).verdict).toBe('written');
    expect((await drain(entry as WakeQueueEntry)).verdict).toBe('replayed');
    expect(readLedger().rows).toHaveLength(1);
  });

  it('an entry that is not written makes no row', async () => {
    const [entry] = await told([queued(1, 10)]);
    const result = await drain({ ...(entry as WakeQueueEntry), account: 'someone' });
    expect(result.verdict).toBe('not_allowed');
    expect(readLedger().rows).toEqual([]);
  });

  it('a drained undo marks the entry it removed `undone`', async () => {
    const entries = await told([
      queued(1, 20),
      queued(2, 15, {
        command: { kind: 'undo' },
        preOutcome: 'undone',
        tier: 'B',
        asked: ['undo', 'always_ask'],
        confirmedAt: NOW - 15 * MIN + 4000,
        target: ID(1),
      }),
    ]);
    for (const entry of entries) expect((await drain(entry)).verdict).toBe('written');
    expect(rowFor(ID(1))?.verdict).toBe('undone');
    expect(readLedger().rows).toHaveLength(1);
  });
});

describe('tap and speak', () => {
  const run = (text: string, locale: 'en' | 'pt-BR' = 'en') =>
    runHeard(
      db,
      { alternatives: [text], confidences: [0.9] },
      {
        baby,
        locale,
        units: 'metric',
        timeBottles: false,
        options: {
          now: () => new Date(NOW),
          newId: () => {
            ids += 1;
            return `hf-${ids}`;
          },
        },
      },
    );

  it('registers a tap row for what it writes, never for a command that writes nothing', async () => {
    expect((await run('wet diaper')).outcome.code).toBe('diaper_logged');
    expect(readLedger().rows).toEqual([
      {
        eventId: 'hf-1',
        account: db.name,
        source: 'tap',
        platform: 'web',
        language: 'en',
        entry: 'diaper',
        asked: 'none',
        verdict: 'unchecked',
        spokenAt: new Date(NOW).toISOString(),
        loggedAt: expect.any(String),
      },
    ]);
    await run('what is the weather');
    expect(readLedger().rows).toHaveLength(1);
  });

  it('a spoken undo marks the entry `undone`; so does the Undo button', async () => {
    await run('wet diaper');
    expect((await run('undo')).outcome.code).toBe('undone');
    expect(rowFor('hf-1')?.verdict).toBe('undone');
    await run('fralda de xixi', 'pt-BR');
    expect(rowFor('hf-2')?.language).toBe('pt-BR');
    const button = await runCommand(
      db,
      { kind: 'undo' },
      {
        baby,
        locale: 'pt-BR',
        units: 'metric',
        timeBottles: false,
        options: { now: () => new Date(NOW + MIN) },
      },
    );
    expect(button.outcome.code).toBe('undone');
    expect(rowFor('hf-2')?.verdict).toBe('undone');
  });
});

describe('the Android wake write', () => {
  const context = (extra: Partial<WakeRunContext> = {}): WakeRunContext => ({
    baby,
    locale: 'pt-BR',
    units: 'metric',
    timeBottles: false,
    eventId: ID(7),
    spokenAt: NOW - MIN,
    noisy: false,
    plannedAt: () => NOW,
    ...extra,
  });

  async function write(extra: Partial<WakeRunContext> = {}) {
    const ctx = context(extra);
    const decision = await planWakeHeard(
      db,
      { alternatives: ['fralda de xixi'], confidences: [0.9] },
      ctx,
    );
    if (decision.kind !== 'plan') throw new Error('not a plan');
    return writeWake(db, decision.command, ctx, decision.plan, () => Promise.resolve(true));
  }

  it('registers a wake row, `asked` none by default and yes after a "sim"', async () => {
    expect((await write()).status).toBe('written');
    expect(rowFor(ID(7))).toMatchObject({
      source: 'wake',
      asked: 'none',
      language: 'pt-BR',
      entry: 'diaper',
    });
    clearLedger();
    await db.events.clear();
    expect((await write({ asked: 'yes' })).status).toBe('written');
    expect(rowFor(ID(7))?.asked).toBe('yes');
  });

  it('a replayed utterance makes no second row', async () => {
    expect((await write()).status).toBe('written');
    expect((await write()).status).toBe('replayed');
    expect(readLedger().rows).toHaveLength(1);
  });
});

describe('clearing', () => {
  it('sign-out clears the ledger, and switching hands-free off keeps it', async () => {
    writeVoiceTestOptIn(true);
    const [entry] = await told([queued(1, 10)]);
    await drain(entry as WakeQueueEntry);
    expect(readLedger().rows).toHaveLength(1);
    writeVoiceTestOptIn(false);
    expect(readLedger().rows).toHaveLength(1);
    clearAccountDeviceState();
    expect(readLedger().rows).toEqual([]);
  });
});
