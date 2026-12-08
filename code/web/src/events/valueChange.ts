import type { BabyEvent, EventPayload } from '../db/models';
import { ASSISTANT_KEYS } from './assistantOrigin';

/*
 * Whether saving an entry changed a value the person could have meant differently: its type, its times or a payload
 * value. Notes and the origin members (`via`, `updated_via`, a delete request) are not values. Used for the voice
 * check's automatic "edited" signal (docs/design/51-wake-word.md section 17.10), so opening and saving an entry
 * unchanged records nothing.
 */

export type EntryValues = Pick<BabyEvent, 'typeId' | 'startedAt' | 'endedAt' | 'payload'>;

const MINUTE_MS = 60_000;

const sameInstant = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (a == null || b == null) return (a ?? null) === (b ?? null);
  // The form sets minutes: seconds the sheet drops on save are not a change the person made.
  return Math.floor(Date.parse(a) / MINUTE_MS) === Math.floor(Date.parse(b) / MINUTE_MS);
};

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    const members = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(record[key])}`);
    return `{${members.join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const withoutOrigin = (payload: EventPayload): EventPayload =>
  Object.fromEntries(Object.entries(payload).filter(([key]) => !ASSISTANT_KEYS.includes(key)));

export function valuesChanged(before: EntryValues, after: EntryValues): boolean {
  return (
    before.typeId !== after.typeId ||
    !sameInstant(before.startedAt, after.startedAt) ||
    !sameInstant(before.endedAt, after.endedAt) ||
    stable(withoutOrigin(before.payload)) !== stable(withoutOrigin(after.payload))
  );
}
