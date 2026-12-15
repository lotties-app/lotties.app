import { wakeWordPlatform } from '../platform/wakeWord';
import type { WakeStatus, WakeWordPlatform } from '../platform/wakeWordTypes';
import { phaseHoldsMicrophone } from './wakeActivity';
import {
  currentWakeController,
  subscribeWakeController,
  type WakeController,
} from './wakeController';

/*
 * The microphone lent by a running wake session for one tap-and-speak command (docs/design/51-wake-word.md section
 * 18.11, T13: the lock screen widget's Speak). The session pauses (the person's pause: native closes the microphone
 * before it answers), the page listens once, and the session listens again: never two listeners at once, never a
 * session left paused for its 30 minutes. A session the person paused stays paused; one that cannot be paused keeps the
 * microphone and the page does not listen.
 */

/** What the loan needs of the account's controller (WakeController has it). */
export interface WakeLender {
  readonly accountKey: string;
  /** Native's status now, asked (not the last event); null when the call failed. */
  readStatus(): Promise<WakeStatus | null>;
  /** The person's pause; native's answer (null when the call failed). */
  pause(): Promise<WakeStatus | null>;
  /** The end of the person's pause; native's answer (null when the call failed). */
  resume(): Promise<WakeStatus | null>;
}

export type WakeLoan =
  /** No session of this phone holds the microphone (or the person paused it): listen, nothing to give back. */
  | { kind: 'free' }
  /** The session paused for this command: listen, then `giveBack` (always, also after an error or a cancel). */
  | { kind: 'lent'; giveBack: () => Promise<void> }
  /** A session holds the microphone and did not pause: do not listen. */
  | { kind: 'busy' };

const FREE: WakeLoan = { kind: 'free' };
const BUSY: WakeLoan = { kind: 'busy' };

const pausedByPerson = (status: WakeStatus) =>
  status.phase === 'paused' && status.reason === 'user';

/** Pauses `lender`'s running session for one command, if it holds the microphone. Never rejects. */
export async function lendMicrophone(lender: WakeLender): Promise<WakeLoan> {
  const before = await lender.readStatus().catch(() => null);
  if (!before) return BUSY;
  if (!phaseHoldsMicrophone(before.phase)) return FREE;
  // Another account's session (the host stops it at mount): it cannot be lent.
  if (before.accountKey !== lender.accountKey) return BUSY;
  if (pausedByPerson(before)) return FREE;
  const sessionId = before.sessionId;
  const paused = await lender.pause().catch(() => null);
  if (!paused) return BUSY;
  if (!phaseHoldsMicrophone(paused.phase)) return FREE;
  if (paused.sessionId !== sessionId || !pausedByPerson(paused)) return BUSY;
  let given = false;
  return {
    kind: 'lent',
    giveBack: async () => {
      if (given) return;
      given = true;
      // At most two tries: a resume native ignored (still the person's pause) is asked once more. A resume that
      // failed (another app holds the audio) is native's interruption pause, which it retries on its own (D8).
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const now = await lender.readStatus().catch(() => null);
        // Stopped, resumed or replaced meanwhile (by the person or native): nothing of ours to give back. Unknown (the
        // call failed): resume anyway (native ignores a resume of a session that is not the person's pause).
        if (now && (now.sessionId !== sessionId || !pausedByPerson(now))) return;
        const resumed = await lender.resume().catch(() => null);
        if (resumed && (resumed.sessionId !== sessionId || !pausedByPerson(resumed))) return;
      }
    },
  };
}

/** Waits up to `ms` for the account's controller (the wake host registers it once mounted). */
function registeredController(ms: number): Promise<WakeController | null> {
  const now = currentWakeController();
  if (now || ms <= 0) return Promise.resolve(now);
  return new Promise((resolve) => {
    const done = (controller: WakeController | null) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(controller);
    };
    const unsubscribe = subscribeWakeController(() => {
      const controller = currentWakeController();
      if (controller) done(controller);
    });
    const timer = setTimeout(() => done(currentWakeController()), ms);
  });
}

export interface BorrowOptions {
  platform?: () => WakeWordPlatform | null;
  /** How long to wait for the controller when native says a session holds the microphone. */
  waitMs?: number;
}

/**
 * The loan for the hands-free page (voiceLab/useHandsFree.ts, through a lazy import): through the account's controller,
 * or, before the wake host registered it, after asking native whether a session holds the microphone at all (a cold
 * start from the widget has none, and must not wait). Never rejects.
 */
export async function borrowWakeMicrophone(options: BorrowOptions = {}): Promise<WakeLoan> {
  const { platform = wakeWordPlatform, waitMs = 4_000 } = options;
  const controller = currentWakeController();
  if (controller) return lendMicrophone(controller);
  const native = platform();
  if (!native) return FREE;
  const status = await native.status().catch(() => null);
  if (!status) return BUSY;
  if (!status.available || !phaseHoldsMicrophone(status.phase)) return FREE;
  const later = await registeredController(waitMs);
  return later ? lendMicrophone(later) : BUSY;
}
