import type { ConsentStatus } from './ConsentContext';

/*
 * The core consent's status outside React (ConsentProvider publishes it in a layout effect, so it is current before any
 * timer of the same commit runs). For code that must know why the shell went away after it unmounted, where the context
 * can no longer be read: the wake word host stops listening when the consent stopped being current
 * (docs/design/51-wake-word.md section 17, D4). Memory only.
 */

/** Null until a ConsentProvider published one (pages and tests without the provider). */
let status: ConsentStatus | null = null;

export function publishConsentStatus(next: ConsentStatus | null): void {
  status = next;
}

export function currentConsentStatus(): ConsentStatus | null {
  return status;
}
