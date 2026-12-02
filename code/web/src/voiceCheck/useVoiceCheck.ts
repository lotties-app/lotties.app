import { useSyncExternalStore } from 'react';
import { useDatabase } from '../db/DatabaseContext';
import { readLedger, subscribeLedger } from './voiceCheckLedger';
import {
  summarize,
  uncheckedRows,
  type VoiceCheckLedger,
  type VoiceCheckRow,
  type VoiceCheckSummary,
} from './voiceCheckModel';

/*
 * Hooks over the voice check ledger (docs/design/51-wake-word.md section 17.10). Every snapshot is the same object for
 * the same stored text (and, for the list, the same account and hour), as useSyncExternalStore needs; they update when
 * the ledger changes here or in another tab. The ledger holds nothing but the closed fields of voiceCheckModel.ts.
 */

const HOUR_MS = 60 * 60_000;

/** The whole ledger (rows and missed rows), for the report and the "Clear results" state. */
export function useVoiceCheckLedger(): VoiceCheckLedger {
  return useSyncExternalStore(subscribeLedger, readLedger, readLedger);
}

/** The row of a hands-free entry (verdict, source, asked...), or null when the entry has none (not hands-free, too old). */
export function useVoiceCheckRow(eventId: string | null | undefined): VoiceCheckRow | null {
  const ledger = useVoiceCheckLedger();
  if (!eventId) return null;
  return ledger.rows.find((row) => row.eventId === eventId) ?? null;
}

let unchecked: {
  ledger: VoiceCheckLedger;
  account: string;
  hour: number;
  rows: VoiceCheckRow[];
} | null = null;

/** This account's unchecked entries of the last 7 days, newest first (the same array until the ledger or the hour changes). */
function uncheckedSnapshot(account: string): VoiceCheckRow[] {
  const ledger = readLedger();
  const now = Date.now();
  const hour = Math.floor(now / HOUR_MS);
  if (
    !unchecked ||
    unchecked.ledger !== ledger ||
    unchecked.account !== account ||
    unchecked.hour !== hour
  ) {
    unchecked = { ledger, account, hour, rows: uncheckedRows(ledger, new Date(now), account) };
  }
  return unchecked.rows;
}

/** The unchecked voice entries of the signed-in account: the count is the badge, the rows are the list. */
export function useUncheckedVoiceEntries(): VoiceCheckRow[] {
  const account = useDatabase().name;
  return useSyncExternalStore(
    subscribeLedger,
    () => uncheckedSnapshot(account),
    () => uncheckedSnapshot(account),
  );
}

let summary: { ledger: VoiceCheckLedger; value: VoiceCheckSummary } | null = null;

function summarySnapshot(): VoiceCheckSummary {
  const ledger = readLedger();
  if (!summary || summary.ledger !== ledger) summary = { ledger, value: summarize(ledger) };
  return summary.value;
}

/** The counts and the two rates of the report (voiceCheckModel.ts `summarize`). */
export function useVoiceCheckSummary(): VoiceCheckSummary {
  return useSyncExternalStore(subscribeLedger, summarySnapshot, summarySnapshot);
}
