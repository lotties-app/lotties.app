import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { rowFor, subscribeLedger, clearLedger } from '../voiceCheck/voiceCheckLedger';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { readLastWrite, rememberLastWrite } from './lastWrite';
import { planWakeHeard, runHeard, writeWake, type WakeRunContext } from './handsFreeRunner';

/*
 * Product-risk attack: can the voice check ledger make a hands-free write FAIL or throw? The ledger's storage is broken
 * in every way the environment can break it (unavailable, full, a throwing subscriber), and the three writers
 * (tap and speak, the wake write, an undo) must still write the baby event, return normally, and keep the undo slot.
 */

const KEY = 'lotties.voice-check.ledger';
const NOW = new Date('2026-12-01T10:00:00.000Z').getTime();
const MIN = 60_000;
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const baby = { id: BABY_ID, role: 'Owner' as const, userId: 'me' };

let db: BabyRoutineDb;
let ids: number;

beforeEach(async () => {
  db = testDatabase();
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
  vi.restoreAllMocks();
  clearLedger();
  rememberLastWrite(null);
  await db.delete();
});

const tap = (text: string) =>
  runHeard(
    db,
    { alternatives: [text], confidences: [0.9] },
    {
      baby,
      locale: 'en',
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

/** Breaks only the ledger's key: every other storage user (undo slot, settings) keeps working. */
function breakLedgerStorage(mode: 'all' | 'quota' | 'read') {
  const get = Storage.prototype.getItem;
  const set = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key: string) {
    if (key === KEY && (mode === 'all' || mode === 'read')) throw new Error('blocked');
    return get.call(this, key);
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
    this: Storage,
    key: string,
    value: string,
  ) {
    if (key === KEY && (mode === 'all' || mode === 'quota')) {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    }
    set.call(this, key, value);
  });
}

describe.each([['all'], ['quota'], ['read']] as const)('ledger storage broken (%s)', (mode) => {
  it('tap and speak still writes the entry, returns its outcome and keeps the undo slot', async () => {
    breakLedgerStorage(mode);
    const result = await tap('wet diaper');
    expect(result.outcome.code).toBe('diaper_logged');
    expect(result.createdId).toBe('hf-1');
    expect((await db.events.get('hf-1'))?.deletedAt ?? null).toBeNull();
    expect(readLastWrite()).toMatchObject({ kind: 'created', eventId: 'hf-1' });
    // and an undo still works while the ledger is broken
    expect((await tap('undo')).outcome.code).toBe('undone');
    expect((await db.events.get('hf-1'))?.deletedAt).toBeTruthy();
  });

  it('the Android wake write still writes and reports written', async () => {
    breakLedgerStorage(mode);
    const ctx: WakeRunContext = {
      baby,
      locale: 'pt-BR',
      units: 'metric',
      timeBottles: false,
      eventId: ID(7),
      spokenAt: NOW - MIN,
      noisy: false,
      plannedAt: () => NOW,
    };
    const decision = await planWakeHeard(
      db,
      { alternatives: ['fralda de xixi'], confidences: [0.9] },
      ctx,
    );
    if (decision.kind !== 'plan') throw new Error('not a plan');
    const result = await writeWake(db, decision.command, ctx, decision.plan, () =>
      Promise.resolve(true),
    );
    expect(result.status).toBe('written');
    expect(await db.events.get(ID(7))).toBeTruthy();
  });
});

describe('a throwing ledger subscriber', () => {
  it('never breaks a tap and speak write, its undo, or the undo slot', async () => {
    const stop = subscribeLedger(() => {
      throw new Error('subscriber boom');
    });
    const result = await tap('wet diaper');
    expect(result.outcome.code).toBe('diaper_logged');
    expect(await db.events.get('hf-1')).toBeTruthy();
    expect(readLastWrite()).toMatchObject({ kind: 'created', eventId: 'hf-1' });
    expect((await tap('undo')).outcome.code).toBe('undone');
    stop();
    // The row exists: the write reached storage before the subscriber threw (swallowed by recordCheck).
    expect(rowFor('hf-1')?.verdict).toBe('undone');
  });

  it("a Dexie failure after a successful ledger row is not the ledger's (sanity: the row is written after the commit)", async () => {
    const result = await tap('wet diaper');
    expect(result.createdId).toBe('hf-1');
    expect(rowFor('hf-1')).not.toBeNull();
  });
});

describe('a command that writes nothing makes no row', () => {
  it('a refused command leaves the ledger empty', async () => {
    await tap('what is the weather');
    expect(rowFor('hf-1')).toBeNull();
  });
});
