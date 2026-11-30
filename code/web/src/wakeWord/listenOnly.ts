import type { WakeUtterance, WakeWordPlatform } from '../platform/wakeWordTypes';

/*
 * The listen-only soak's answer (docs/design/51-wake-word.md section 6.4): whatever was heard, the page answers
 * `ignored` (native says nothing and refuses every claim anyway). This module can reach no writer: it imports neither
 * the hands-free runner nor the local store (wakeHost.test.ts and handsFree/onlyWriter.test.ts read its source), so a
 * listen-only session can never log, whatever the plugin answers. The soak's counters are task T5.
 */

/** Answers an utterance of a listen-only session: silence, nothing written. */
export async function answerListenOnly(
  platform: Pick<WakeWordPlatform, 'answer'>,
  utterance: WakeUtterance,
): Promise<void> {
  await platform.answer({
    id: utterance.id,
    sessionId: utterance.sessionId,
    accountKey: utterance.accountKey,
    kind: 'ignored',
  });
}
