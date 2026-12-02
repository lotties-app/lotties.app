import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAccountDeviceState } from '../session/deviceState';
import { readStoredVoiceCheck, writeStoredVoiceCheck } from '../settings/voiceCheckStorage';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import {
  addMissed,
  autoSignal,
  clearLedger,
  listUnchecked,
  readLedger,
  registerWrite,
  rowFor,
  setVerdict,
  subscribeLedger,
  summarizeLedger,
} from './voiceCheckLedger';
import type { NewVoiceCheckRow } from './voiceCheckModel';

/*
 * The ledger over this device's storage (docs/design/51-wake-word.md section 17.10): the same pure rules through the
 * stored text, a restart, another tab, unavailable storage, and the places that clear it (sign-out and account switch)
 * and the one that does not (hands-free opt-out).
 */

const KEY = 'lotties.voice-check.ledger';
const T0 = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

const write = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `e-${n}`,
  account: 'acc',
  source: 'tap',
  platform: 'web',
  language: 'en',
  entry: 'diaper',
  asked: 'none',
  spokenAt: at(n).toISOString(),
  ...extra,
});

beforeEach(() => clearLedger());
afterEach(() => {
  clearLedger();
  writeVoiceTestOptIn(false);
  vi.restoreAllMocks();
});

describe('the ledger in storage', () => {
  it('registers an unchecked row once and reads it back after a restart', () => {
    expect(registerWrite(write(1))).toBe(true);
    expect(registerWrite(write(1, { entry: 'sleep' }))).toBe(false);
    expect(rowFor('e-1')).toMatchObject({ verdict: 'unchecked', entry: 'diaper', source: 'tap' });
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    expect(stored.rows).toHaveLength(1);
    expect(rowFor('e-2')).toBeNull();
  });

  it('applies a tap, then refuses an automatic signal over it, and lets another tap change it', () => {
    registerWrite(write(1));
    expect(autoSignal('e-1', 'edited', at(5))).toBe(true);
    expect(rowFor('e-1')?.verdict).toBe('edited');
    expect(setVerdict('e-1', 'wrong_kind', 'sleep', at(6))).toBe(true);
    expect(rowFor('e-1')).toMatchObject({ verdict: 'wrong_kind', meant: 'sleep' });
    expect(autoSignal('e-1', 'deleted', at(7))).toBe(false);
    expect(setVerdict('e-1', 'right', undefined, at(8))).toBe(true);
    expect(rowFor('e-1')).toMatchObject({ verdict: 'right', checkedAt: at(8).toISOString() });
    expect(rowFor('e-1')?.meant).toBeUndefined();
  });

  it('is safe to signal an entry that has no row (any event, hands-free or not)', () => {
    expect(autoSignal('someone-elses', 'deleted', at(1))).toBe(false);
    expect(setVerdict('someone-elses', 'right')).toBe(false);
    expect(readStoredVoiceCheck()).toBeNull();
  });

  it("lists this account's unchecked entries newest first and the summary follows the rows", () => {
    registerWrite(write(1));
    registerWrite(write(2));
    registerWrite(write(3, { account: 'other' }));
    setVerdict('e-1', 'right', undefined, at(9));
    expect(listUnchecked(at(10), 'acc').map((row) => row.eventId)).toEqual(['e-2']);
    addMissed({ platform: 'android', language: 'pt-BR', at: at(11).toISOString(), locked: true });
    const summary = summarizeLedger();
    expect(summary.all).toMatchObject({ total: 3, checked: 1, right: 1, unchecked: 2 });
    expect(summary.missed).toBe(1);
    expect(summary.checkRate).toBeCloseTo(1 / 3);
    expect(summary.rightRateAmongChecked).toBe(1);
  });

  it('reads the same object for the same stored text and a new one after a change', () => {
    registerWrite(write(1));
    const first = readLedger();
    expect(readLedger()).toBe(first);
    setVerdict('e-1', 'right', undefined, at(2));
    expect(readLedger()).not.toBe(first);
  });

  it('notifies subscribers here and for a storage event of another tab', () => {
    const listener = vi.fn();
    const stop = subscribeLedger(listener);
    registerWrite(write(1));
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(listener).toHaveBeenCalledTimes(2);
    window.dispatchEvent(new StorageEvent('storage', { key: 'other-key' }));
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    registerWrite(write(2));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('reads corrupt storage as an empty ledger and writes over it', () => {
    writeStoredVoiceCheck('{not json');
    expect(readLedger().rows).toEqual([]);
    expect(registerWrite(write(1))).toBe(true);
    expect(rowFor('e-1')).not.toBeNull();
  });

  it('does not throw when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => registerWrite(write(1))).not.toThrow();
    expect(rowFor('e-1')).toBeNull();
    expect(() => clearLedger()).not.toThrow();
  });
});

describe('what clears it', () => {
  it('sign-out and an account switch (the account device state) clear it', () => {
    registerWrite(write(1));
    addMissed({ platform: 'ios', language: 'en', at: at(1).toISOString(), locked: false });
    clearAccountDeviceState();
    expect(readStoredVoiceCheck()).toBeNull();
    expect(readLedger()).toEqual({ rows: [], missed: [] });
  });

  it('"Clear results" clears it', () => {
    registerWrite(write(1));
    clearLedger();
    expect(rowFor('e-1')).toBeNull();
  });

  it('switching hands-free off keeps it (the person may still want to share)', () => {
    writeVoiceTestOptIn(true);
    registerWrite(write(1));
    writeVoiceTestOptIn(false);
    expect(rowFor('e-1')).not.toBeNull();
  });
});
