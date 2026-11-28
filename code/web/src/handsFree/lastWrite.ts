import type { LastWrite } from './handsFreeRules';

/*
 * What hands-free last wrote on this device (docs/design/49b-hands-free-logging.md section 4, rule 3):
 * the entry an "undo" may remove, or that the last thing was a stop (nothing to undo). In memory only,
 * for this app session: closing the app, signing out or reloading forgets it, so an undo can only ever
 * reach an entry made a moment ago on this phone. It holds ids and times, never what was said.
 */

let last: LastWrite | null = null;
const listeners = new Set<() => void>();

export function readLastWrite(): LastWrite | null {
  return last;
}

/** Replaces the slot (null: nothing to undo, e.g. right after an undo). */
export function rememberLastWrite(next: LastWrite | null): void {
  last = next;
  for (const listener of listeners) listener();
}

export function subscribeLastWrite(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
