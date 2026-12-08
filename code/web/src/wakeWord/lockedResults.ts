import { queuedCommandOf } from '../handsFree/wakeQueue';
import type { HandsFreeCommand } from '../voice/commandParser';

/*
 * What the iOS queue's drain keeps on this phone (docs/design/51-wake-word.md section 17, D5), per account (the opaque
 * account key), in this device's storage:
 * - the ids it wrote (`lotties.wake-word.drained`, the last 200, as the widget drain): written, then remembered here,
 *   and only then acknowledged, so an entry written before a crash is never written again;
 * - the "Said while the phone was locked" rows (`lotties.wake-word.locked`, at most 50, newest kept): every drained
 *   entry that was not written, with its spoken moment, the parsed command (kind and slots, never words) and why, kept
 *   until the person dismisses it.
 * Both are cleared with the wake choices (wakeSettings.ts `clearWakeSettings`: sign-out, opt-out, account switch).
 * Storage may be unavailable: reads then give nothing. Where and how the list shows is the screens' (P3).
 */

const DRAINED_KEY = 'lotties.wake-word.drained';
const LOCKED_KEY = 'lotties.wake-word.locked';

/** How many written ids are remembered. */
export const DRAINED_KEPT = 200;
/** How many rows the list keeps (the newest by spoken moment). */
export const LOCKED_KEPT = 50;

/** Why a drained entry was not written (the drain's verdicts that list it). */
export type LockedVerdict =
  'changed' | 'needs_confirmation' | 'duplicate' | 'not_allowed' | 'expired' | 'failed';

const LOCKED_VERDICTS: readonly LockedVerdict[] = [
  'changed',
  'needs_confirmation',
  'duplicate',
  'not_allowed',
  'expired',
  'failed',
];

export interface LockedResult {
  /** The queue entry id. */
  id: string;
  /** Epoch ms of the spoken moment. */
  spokenAt: number;
  command: HandsFreeCommand;
  verdict: LockedVerdict;
}

type Loose = Record<string, unknown>;
const isRecord = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function readStored(key: string, owner: string): unknown[] {
  try {
    const text = window.localStorage.getItem(key);
    if (text === null) return [];
    const value: unknown = JSON.parse(text);
    if (!isRecord(value) || value.owner !== owner || !Array.isArray(value.items)) return [];
    return value.items as unknown[];
  } catch {
    return [];
  }
}

function writeStored(key: string, owner: string, items: unknown[]): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ owner, items }));
  } catch {
    // Storage unavailable: nothing is kept (the drain then relies on the event ids it finds in the store).
  }
}

const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/* ---------- the drained ids ---------- */

export function readDrainedIds(owner: string): string[] {
  return readStored(DRAINED_KEY, owner).filter((id): id is string => typeof id === 'string');
}

/** Remembers that the drain wrote `id` (before it is acknowledged); keeps the last `DRAINED_KEPT`. */
export function rememberDrained(owner: string, id: string): void {
  const ids = readDrainedIds(owner).filter((kept) => kept !== id);
  ids.push(id);
  writeStored(DRAINED_KEY, owner, ids.slice(-DRAINED_KEPT));
}

/* ---------- "Said while the phone was locked" ---------- */

function rowOf(value: unknown): LockedResult | null {
  if (!isRecord(value)) return null;
  const { id, spokenAt, verdict } = value;
  const command = queuedCommandOf(value.command);
  if (typeof id !== 'string' || id === '' || typeof spokenAt !== 'number') return null;
  if (!Number.isFinite(spokenAt) || !command) return null;
  if (!LOCKED_VERDICTS.includes(verdict as LockedVerdict)) return null;
  return { id, spokenAt, command, verdict: verdict as LockedVerdict };
}

/** The rows of `owner`, newest first. */
export function readLockedResults(owner: string): LockedResult[] {
  return readStored(LOCKED_KEY, owner)
    .map(rowOf)
    .filter((row): row is LockedResult => row !== null)
    .sort((a, b) => b.spokenAt - a.spokenAt);
}

/** Adds rows (one per entry id: a later verdict for the same id replaces the earlier), newest `LOCKED_KEPT` kept. */
export function addLockedResults(owner: string, rows: readonly LockedResult[]): void {
  if (rows.length === 0) return;
  const byId = new Map(readLockedResults(owner).map((row) => [row.id, row]));
  for (const row of rows) {
    byId.set(row.id, {
      id: row.id,
      spokenAt: row.spokenAt,
      command: row.command,
      verdict: row.verdict,
    });
  }
  const kept = [...byId.values()].sort((a, b) => b.spokenAt - a.spokenAt).slice(0, LOCKED_KEPT);
  writeStored(LOCKED_KEY, owner, kept);
  notify();
}

/** Entries the drain wrote or found written: no "not written" row of theirs may stay (an earlier drain's ack failed). */
export function forgetLockedResults(owner: string, ids: readonly string[]): void {
  if (ids.length === 0) return;
  const rows = readLockedResults(owner);
  const kept = rows.filter((row) => !ids.includes(row.id));
  if (kept.length === rows.length) return;
  writeStored(LOCKED_KEY, owner, kept);
  notify();
}

/** The person dismissed one row (`id`), or all of them (no id). */
export function dismissLockedResults(owner: string, id?: string): void {
  const kept = id === undefined ? [] : readLockedResults(owner).filter((row) => row.id !== id);
  writeStored(LOCKED_KEY, owner, kept);
  notify();
}

export function subscribeLockedResults(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Sign-out, opt-out, account switch (through `clearWakeSettings`): both lists go. */
export function clearLockedState(): void {
  try {
    window.localStorage.removeItem(DRAINED_KEY);
    window.localStorage.removeItem(LOCKED_KEY);
  } catch {
    // Nothing was saved.
  }
  notify();
}
