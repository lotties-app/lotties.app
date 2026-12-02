import {
  clearStoredVoiceCheck,
  readStoredVoiceCheck,
  subscribeVoiceCheck,
  writeStoredVoiceCheck,
} from '../settings/voiceCheckStorage';
import {
  parseLedger,
  serializeLedger,
  summarize,
  uncheckedRows,
  withMissed,
  withRow,
  withSignal,
  withVerdict,
  type AutoSignal,
  type MissedRow,
  type NewVoiceCheckRow,
  type TapVerdict,
  type VoiceCheckEntry,
  type VoiceCheckLedger,
  type VoiceCheckRow,
  type VoiceCheckSummary,
} from './voiceCheckModel';

/*
 * The voice check ledger on this device (docs/design/51-wake-word.md section 17.10): thin storage calls over the pure
 * model (voiceCheckModel.ts). Every write reads the stored text, applies one pure change and stores the result only
 * when it changed; nothing here throws (storage may be unavailable: the check is optional). No clock of its own: the
 * callers give `now`, with the real clock as the default.
 */

// The same object for the same stored text (useSyncExternalStore needs a stable snapshot).
let cachedText: string | null = null;
let cachedLedger: VoiceCheckLedger = parseLedger(null);

/** The ledger as stored now (never null: an empty or unreadable text is an empty ledger). */
export function readLedger(): VoiceCheckLedger {
  const text = readStoredVoiceCheck();
  if (text !== cachedText) {
    cachedText = text;
    cachedLedger = parseLedger(text);
  }
  return cachedLedger;
}

export function subscribeLedger(listener: () => void): () => void {
  return subscribeVoiceCheck(listener);
}

/** Applies one pure change and stores it when it changed. Never throws (the check is optional), false then. */
function update(change: (ledger: VoiceCheckLedger) => VoiceCheckLedger): boolean {
  try {
    const before = readLedger();
    const after = change(before);
    if (after === before) return false;
    writeStoredVoiceCheck(serializeLedger(after));
    return true;
  } catch {
    return false;
  }
}

/**
 * Makes the `unchecked` row of an entry hands-free just wrote (source and `asked` are only known now), logged now.
 * Nothing (false) when the row is not valid, the entry has a row already (a replay never makes two), it was spoken in the
 * future, or it is older than all 500 rows kept and would be dropped at once. True when a row was made.
 */
export function registerWrite(row: NewVoiceCheckRow): boolean {
  return update((ledger) =>
    withRow(ledger, { ...row, loggedAt: row.loggedAt ?? new Date().toISOString() }),
  );
}

/**
 * The person's tap on an entry ("Right", "Wrong" and what it should have been, "Right kind, a value is wrong",
 * "Nothing, I did not ask for this"). Always replaces an automatic verdict and an earlier tap. `meant` is required
 * for `wrong_kind` (another kind than the one written) and ignored otherwise. True when the row changed.
 */
export function setVerdict(
  eventId: string,
  verdict: TapVerdict,
  meant?: VoiceCheckEntry,
  now: Date = new Date(),
): boolean {
  return update((ledger) => withVerdict(ledger, eventId, verdict, meant, now));
}

/**
 * An automatic signal on an entry: `undone` (the hands-free undo), `deleted` or `edited` (the person's own delete or
 * edit of a value, within 24 h of the spoken moment). Weaker than a tap: never overwrites one. Safe to call for any
 * entry (no row: nothing). True when the row changed.
 */
export function autoSignal(eventId: string, signal: AutoSignal, now: Date = new Date()): boolean {
  return update((ledger) => withSignal(ledger, eventId, signal, now));
}

/** "I spoke and nothing happened" (platform, language, when): no entry, no text, not whether the screen was locked. */
export function addMissed(missed: Omit<MissedRow, 'kind'>): boolean {
  return update((ledger) => withMissed(ledger, missed));
}

/** This account's unchecked entries of the last 7 days, newest first. */
export function listUnchecked(now: Date, account: string): VoiceCheckRow[] {
  return uncheckedRows(readLedger(), now, account);
}

/** The row of an entry, or null (not a hands-free entry, or too old to be kept). */
export function rowFor(eventId: string): VoiceCheckRow | null {
  return readLedger().rows.find((row) => row.eventId === eventId) ?? null;
}

/** The counts of the report for the stored ledger. */
export function summarizeLedger(): VoiceCheckSummary {
  return summarize(readLedger());
}

/** "Clear results" (sign-out and an account switch clear the same text through session/deviceState.ts). */
export function clearLedger(): void {
  clearStoredVoiceCheck();
}
