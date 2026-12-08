import {
  readStoredHandsFreeWrite,
  subscribeHandsFreeWrite,
  writeStoredHandsFreeWrite,
} from '../settings/handsFreeLastWrite';
import type { EntryKind, LastWrite } from './handsFreeRules';

/*
 * What hands-free last wrote on this device (docs/design/49b-hands-free-logging.md section 4, rule 3):
 * the entry an "undo" may remove, or that the last thing was a stop, a pause or a resume (nothing to
 * undo). Kept per account in this device's storage (settings/handsFreeLastWrite.ts), so undo survives
 * the app being closed or killed within its 60 minutes; cleared at sign-out, on an account switch and when hands-free is turned
 * off. It holds ids, times and the edit stamp only, never what was said. Anything stored that is not a
 * valid write reads as none: "nothing to undo".
 */

const ENTRIES: ReadonlySet<string> = new Set<EntryKind>([
  'bottle',
  'nursing',
  'sleep',
  'diaper',
  'medication',
]);

const isText = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isInstant = (value: unknown): value is string =>
  isText(value) && Number.isFinite(Date.parse(value));

/** The stored text as a write, or null when it is missing, corrupt or of an unknown shape. */
export function parseLastWrite(text: string | null): LastWrite | null {
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { kind, account, babyId, at } = record;
  if (!isText(account) || !isText(babyId) || !isInstant(at)) return null;
  if (kind === 'stopped' || kind === 'paused' || kind === 'resumed') {
    return { kind, account, babyId, at };
  }
  if (kind !== 'created') return null;
  const { eventId, entry, stamp } = record;
  if (!isText(eventId) || !isText(entry) || !ENTRIES.has(entry) || !isInstant(stamp)) return null;
  return { kind, account, babyId, at, eventId, entry: entry as EntryKind, stamp };
}

/** Only the fields of a write, in a fixed order (nothing else ever reaches storage). */
function serialize(write: LastWrite): string {
  const base = { kind: write.kind, account: write.account, babyId: write.babyId, at: write.at };
  return JSON.stringify(
    write.kind === 'created'
      ? { ...base, eventId: write.eventId, entry: write.entry, stamp: write.stamp }
      : base,
  );
}

// The same object for the same stored text (useSyncExternalStore needs a stable snapshot).
let cachedText: string | null = null;
let cachedWrite: LastWrite | null = null;

export function readLastWrite(): LastWrite | null {
  const text = readStoredHandsFreeWrite();
  if (text !== cachedText) {
    cachedText = text;
    cachedWrite = parseLastWrite(text);
  }
  return cachedWrite;
}

/** Replaces the slot (null: nothing to undo, e.g. right after an undo). */
export function rememberLastWrite(next: LastWrite | null): void {
  writeStoredHandsFreeWrite(next === null ? null : serialize(next));
}

export function subscribeLastWrite(listener: () => void): () => void {
  return subscribeHandsFreeWrite(listener);
}
