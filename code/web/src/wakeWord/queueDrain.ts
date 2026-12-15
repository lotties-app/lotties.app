import type { BabyRoutineDb } from '../db/database';
import { drainWakeEntry, type DrainVerdict } from '../handsFree/handsFreeRunner';
import { queueEntryOf, wakeQueueFileOf, type WakeQueueEntry } from '../handsFree/wakeQueue';
import type { UnitSystem } from '../units/system';
import {
  addLockedResults,
  forgetLockedResults,
  readDrainedIds,
  rememberDrained,
  type LockedResult,
  type LockedVerdict,
} from './lockedResults';
import { wakeAccountKey } from './wakeHost';

/*
 * The drain of the iOS queue (docs/design/51-wake-word.md section 17, D4 and D5): the page reads native's queue of
 * parsed commands for this account, and the runner (handsFreeRunner.ts `drainWakeEntry`, its third entry point and
 * this file its only caller, onlyWriter.test.ts) plans each again on the real data at its spoken moment and writes it
 * or says why not. Oldest first, one drain at a time. A written id is remembered (lockedResults.ts) before it is
 * acknowledged, so a crash in between never writes it twice; every entry not written is listed for the person ("Said
 * while the phone was locked"), except one already written (`replayed`) and one that is not an entry (`unreadable`,
 * only counted). Only the entries of this phone's current account are read; the caller drains only with a current
 * core consent (the shell is mounted only then). Nothing heard is here: entries hold parsed commands only.
 */

/** What the page reads and acknowledges through the bridge (platform/wakeWordIos.ts implements it, P3). */
export interface WakeQueueIo {
  /** The queue file of `accountKey`, as JSON text or already parsed; the drain reads it strictly. */
  readQueue(accountKey: string): Promise<unknown>;
  /**
   * Removes these entry ids from the queue; resolves with the count left. `written`: those of them that are in the log
   * (the Live Activity's "logged", design 51 T11).
   */
  ackQueue(accountKey: string, ids: string[], written: string[]): Promise<number>;
}

export type QueueVerdict = DrainVerdict | 'failed' | 'unreadable';

/** An entry spoken longer ago than this is not written (`expired`). */
export const DRAIN_MAX_AGE_MS = 48 * 60 * 60_000;
/** The write threw this many times in this page's life: it is given up (`failed`). */
export const DRAIN_MAX_FAILURES = 3;

export interface DrainResult {
  written: number;
  /** Entries listed for the person (not written). */
  listed: number;
  /** Entries left in the queue (native's count after the acknowledgement). */
  remaining: number;
}

const failures = new Map<string, number>();
let running: Promise<unknown> = Promise.resolve();

/** Tests: forget the failure counts of this page's life. */
export function resetDrainFailures(): void {
  failures.clear();
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function parsed(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return null;
  }
}

const LISTED: ReadonlySet<QueueVerdict> = new Set<LockedVerdict>([
  'changed',
  'needs_confirmation',
  'duplicate',
  'not_allowed',
  'expired',
  'failed',
]);

async function drainOnce(
  db: BabyRoutineDb,
  io: WakeQueueIo,
  accountKey: string,
  units: UnitSystem,
  nowMs: () => number,
): Promise<DrainResult> {
  // Only the account this phone's store belongs to: another account's queue is never read here.
  if (accountKey !== wakeAccountKey(db.name)) return { written: 0, listed: 0, remaining: 0 };
  const file = wakeQueueFileOf(parsed(await io.readQueue(accountKey)));
  // A file that is not a queue of this account: nothing in it is read, written or acknowledged.
  if (!file || file.accountKey !== accountKey) return { written: 0, listed: 0, remaining: 0 };

  const acknowledged: string[] = [];
  const rows: LockedResult[] = [];
  const done: string[] = [];
  // The same entries as `done`, spelled as the file spells them (what native acknowledges by).
  const inLog: string[] = [];
  // Each readable entry with the id as the file spells it (native removes by that spelling).
  const readable: { entry: WakeQueueEntry; fileId: string }[] = [];
  for (const raw of file.entries) {
    const entry = queueEntryOf(raw);
    const id = (raw as { id?: unknown } | null)?.id;
    if (entry && entry.account === accountKey) {
      readable.push({ entry, fileId: id as string });
    } else if (typeof id === 'string' && id !== '') {
      // Not an entry of this format (or of another account): never written, removed (`unreadable`, not listed).
      acknowledged.push(id);
    }
  }
  readable.sort((a, b) => a.entry.spokenAt - b.entry.spokenAt || byText(a.entry.id, b.entry.id));

  let written = 0;
  const drained = new Set(readDrainedIds(accountKey));
  for (const { entry, fileId } of readable) {
    let verdict: QueueVerdict;
    if (drained.has(entry.id)) {
      verdict = 'replayed';
    } else {
      try {
        // The runner finds an entry already written before it calls one expired (fix round 2).
        const context = { accountKey, units, nowMs: nowMs(), maxAgeMs: DRAIN_MAX_AGE_MS };
        verdict = (await drainWakeEntry(db, entry, context)).verdict;
        failures.delete(entry.id);
      } catch {
        const count = (failures.get(entry.id) ?? 0) + 1;
        failures.set(entry.id, count);
        if (count < DRAIN_MAX_FAILURES) continue; // left in the queue: tried again at the next drain
        failures.delete(entry.id);
        verdict = 'failed';
      }
    }
    if (verdict === 'written' || verdict === 'replayed') {
      done.push(entry.id);
      inLog.push(fileId);
    }
    if (verdict === 'written') {
      written += 1;
      rememberDrained(accountKey, entry.id);
      drained.add(entry.id);
    }
    if (LISTED.has(verdict)) {
      rows.push({
        id: entry.id,
        spokenAt: entry.spokenAt,
        command: entry.command,
        verdict: verdict as LockedVerdict,
      });
    }
    acknowledged.push(fileId);
  }
  // The rows are kept before native forgets the entries; a written entry keeps no row of an earlier drain.
  forgetLockedResults(accountKey, done);
  addLockedResults(accountKey, rows);
  const left = file.entries.length - acknowledged.length;
  const remaining =
    acknowledged.length > 0 ? await io.ackQueue(accountKey, acknowledged, inLog) : left;
  return { written, listed: rows.length, remaining };
}

/**
 * Drains this account's queue (design 51 D5): one drain at a time on this page (a second call waits for the first),
 * oldest entry first. Resolves with the counts; rejects only when reading or acknowledging through the bridge fails
 * (nothing is lost: written ids are remembered, the rest stays queued).
 */
export function drainWakeQueue(
  db: BabyRoutineDb,
  io: WakeQueueIo,
  accountKey: string,
  units: UnitSystem,
  options: { now?: () => number } = {},
): Promise<DrainResult> {
  const nowMs = options.now ?? (() => Date.now());
  const next = running.then(
    () => drainOnce(db, io, accountKey, units, nowMs),
    () => drainOnce(db, io, accountKey, units, nowMs),
  );
  running = next.catch(() => undefined);
  return next;
}
