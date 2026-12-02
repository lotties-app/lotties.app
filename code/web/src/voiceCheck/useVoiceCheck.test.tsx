import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { DatabaseContext } from '../db/DatabaseContext';
import {
  useUncheckedVoiceEntries,
  useVoiceCheckLedger,
  useVoiceCheckRow,
  useVoiceCheckSummary,
} from './useVoiceCheck';
import { addMissed, autoSignal, clearLedger, registerWrite, setVerdict } from './voiceCheckLedger';
import type { NewVoiceCheckRow } from './voiceCheckModel';

/*
 * The hooks over the ledger (docs/design/51-wake-word.md section 17.10): they follow the stored ledger, hand back the
 * same object for the same text (no render loop), and the unchecked list is the signed-in account's own.
 */

const db = { name: 'acc' } as BabyRoutineDb;
const wrapper = ({ children }: { children: ReactNode }) => (
  <DatabaseContext.Provider value={db}>{children}</DatabaseContext.Provider>
);

const write = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `e-${n}`,
  account: 'acc',
  source: 'wake',
  platform: 'ios',
  language: 'en',
  entry: 'bottle',
  asked: 'yes',
  // Recent, so it is inside the 7 days whatever the day the suite runs.
  spokenAt: new Date(Date.now() - n * 60_000).toISOString(),
  ...extra,
});

beforeEach(() => clearLedger());
afterEach(() => clearLedger());

describe('useVoiceCheckRow', () => {
  it('follows one entry: none, unchecked, a signal, a tap', () => {
    const { result } = renderHook(() => useVoiceCheckRow('e-1'));
    expect(result.current).toBeNull();
    act(() => void registerWrite(write(1)));
    expect(result.current?.verdict).toBe('unchecked');
    act(() => void autoSignal('e-1', 'edited'));
    expect(result.current?.verdict).toBe('edited');
    act(() => void setVerdict('e-1', 'wrong_kind', 'sleep'));
    expect(result.current).toMatchObject({ verdict: 'wrong_kind', meant: 'sleep' });
  });

  it('gives null without an id and keeps its snapshot between renders', () => {
    registerWrite(write(1));
    const none = renderHook(() => useVoiceCheckRow(undefined));
    expect(none.result.current).toBeNull();
    const { result, rerender } = renderHook(() => useVoiceCheckRow('e-1'));
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it('follows another tab (a storage event)', () => {
    const { result } = renderHook(() => useVoiceCheckRow('e-1'));
    registerWrite(write(1));
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'lotties.voice-check.ledger' }));
    });
    expect(result.current).not.toBeNull();
  });
});

describe('useUncheckedVoiceEntries', () => {
  it("lists the account's unchecked entries newest first and drops one when it is checked", () => {
    registerWrite(write(3));
    registerWrite(write(1));
    registerWrite(write(2, { account: 'other' }));
    const { result, rerender } = renderHook(() => useUncheckedVoiceEntries(), { wrapper });
    expect(result.current.map((row) => row.eventId)).toEqual(['e-1', 'e-3']);
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    act(() => void setVerdict('e-1', 'right'));
    expect(result.current.map((row) => row.eventId)).toEqual(['e-3']);
  });

  it('is empty with nothing stored, and the same array while nothing changes', () => {
    const { result, rerender } = renderHook(() => useUncheckedVoiceEntries(), { wrapper });
    expect(result.current).toEqual([]);
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it('empties at sign-out (the ledger is cleared)', () => {
    registerWrite(write(1));
    const { result } = renderHook(() => useUncheckedVoiceEntries(), { wrapper });
    expect(result.current).toHaveLength(1);
    act(() => clearLedger());
    expect(result.current).toEqual([]);
  });
});

describe('useVoiceCheckSummary and useVoiceCheckLedger', () => {
  it('counts what is stored and updates with it', () => {
    const { result } = renderHook(() => useVoiceCheckSummary());
    expect(result.current.all.total).toBe(0);
    expect(result.current.checkRate).toBeNull();
    act(() => {
      registerWrite(write(1));
      registerWrite(write(2));
      setVerdict('e-1', 'right');
      addMissed({ platform: 'ios', language: 'en', at: new Date().toISOString(), locked: null });
    });
    expect(result.current.all).toMatchObject({ total: 2, checked: 1, right: 1, unchecked: 1 });
    expect(result.current.checkRate).toBe(0.5);
    expect(result.current.rightRateAmongChecked).toBe(1);
    expect(result.current.missed).toBe(1);
  });

  it('hands back the same summary object for the same stored text', () => {
    registerWrite(write(1));
    const { result, rerender } = renderHook(() => useVoiceCheckSummary());
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it('gives the whole ledger for the report', () => {
    registerWrite(write(1));
    addMissed({
      platform: 'android',
      language: 'pt-BR',
      at: new Date().toISOString(),
      locked: true,
    });
    const { result } = renderHook(() => useVoiceCheckLedger());
    expect(result.current.rows).toHaveLength(1);
    expect(result.current.missed).toHaveLength(1);
  });
});
