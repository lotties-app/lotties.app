import { useRef, useState, useSyncExternalStore } from 'react';
import { useDatabase } from '../db/DatabaseContext';
import type { Baby } from '../db/models';
import { runCommand, runHeard, type HandsFreeRunContext } from '../handsFree/handsFreeRunner';
import type { HandsFreeOutcome } from '../handsFree/handsFreeRules';
import { readLastWrite, subscribeLastWrite } from '../handsFree/lastWrite';
import type { SpeechErrorCode } from '../platform/speechTypes';
import { currentUnitSystem } from '../units/state';
import { useVoicePhrases } from '../voice/phrases/useVoicePhrases';
import type { WakeLoan } from '../wakeWord/wakeLoan';
import type { VoiceLab } from './useVoiceLab';
import { useWakeMicHold } from './useWakeMicHold';

/** Results shown at once (gone when the page closes; never exported). */
const KEPT = 5;

/**
 * The microphone of a running wake word session, lent for one command (the lock screen widget's Speak,
 * docs/design/51-wake-word.md section 18.11, T13). Only a build with VITE_WAKE_WORD loads the wake chunk (lazy, behind
 * the inline comparison); every other build has no session, so the microphone is free (undefined).
 */
async function borrowWakeMicrophone(): Promise<WakeLoan | undefined> {
  if (import.meta.env.VITE_WAKE_WORD !== 'true') return;
  try {
    const { borrowWakeMicrophone: borrow } = await import('../wakeWord/wakeLoan');
    return await borrow();
  } catch {
    // The wake chunk did not load: whether a session holds the microphone is unknown, so do not listen.
    return { kind: 'busy' };
  }
}

/** One result of "Speak" on screen (memory only). */
export interface HandsFreeEntry {
  /** Keeps the list stable while it scrolls. */
  id: number;
  /** What the phone heard (the alternative the command came from); null for the Undo button. */
  heard: string | null;
  /** The engine heard no text (no speech, no match...). */
  error: SpeechErrorCode | null;
  outcome: HandsFreeOutcome | null;
  /** The entry this result created, which the Undo button may remove while it is the last one. */
  createdId: string | null;
  at: Date;
}

/**
 * "Speak", the real mode of the hands-free page (docs/design/49b-hands-free-logging.md section 6): what
 * the phone heard goes to the hands-free runner, the only writer, which logs it at once or says why
 * not. The results stay in this page's memory (the last five); the Undo button runs the same "undo" as
 * the spoken one. Nothing is logged to the console or the app's log.
 */
export function useHandsFree(
  lab: VoiceLab,
  baby: Pick<Baby, 'id' | 'role' | 'userId'> | undefined,
) {
  const db = useDatabase();
  const [entries, setEntries] = useState<HandsFreeEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  // The widget's one command is running (the wake session paused for it, the listen, giving it back).
  const [lending, setLending] = useState(false);
  const lendingNow = useRef(false);
  const counter = useRef(0);
  const last = useSyncExternalStore(subscribeLastWrite, readLastWrite, readLastWrite);
  // A running wake word session holds the microphone: Speak stays off meanwhile (docs/design/51-wake-word.md).
  const wakeHold = useWakeMicHold();
  // The voice phrases (design 53): tap and speak reads only questions and trusted phrases from them.
  const phrases = useVoicePhrases(lab.settings.locale);

  const add = (entry: Omit<HandsFreeEntry, 'id' | 'at'>) => {
    counter.current += 1;
    const next = { ...entry, id: counter.current, at: new Date() };
    setEntries((all) => [next, ...all].slice(0, KEPT));
  };

  const context = (forBaby: NonNullable<typeof baby>): HandsFreeRunContext => ({
    baby: forBaby,
    locale: lab.settings.locale,
    units: currentUnitSystem(),
    ...(phrases === null ? {} : { phrases }),
  });

  async function guarded(work: () => Promise<void>) {
    setBusy(true);
    setFailed(false);
    try {
      await work();
    } catch {
      // The transaction rolled back: nothing was written. Nothing said is logged anywhere.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  /** One listen and what the runner does with it (Speak and the widget's Speak). */
  async function listenAndRun(forBaby: NonNullable<typeof baby>) {
    const heard = await lab.hearFree();
    if (!heard) return;
    if (!heard.listen) {
      add({ heard: null, error: heard.error, outcome: null, createdId: null });
      return;
    }
    const { alternatives, confidences } = heard.listen;
    await guarded(async () => {
      const run = await runHeard(db, { alternatives, confidences }, context(forBaby));
      const text = alternatives[run.index ?? 0]?.trim() ?? '';
      add({ heard: text, error: null, outcome: run.outcome, createdId: run.createdId });
    });
  }

  async function speak() {
    if (!baby || busy || wakeHold.active) return;
    await listenAndRun(baby);
  }

  /**
   * The lock screen widget's Speak (docs/design/51-wake-word.md section 18.11, T13): one command, as Speak, also while
   * a wake word session runs: the session pauses for it (never two listeners at once) and listens again afterwards,
   * whatever happens (the result, an error, Cancel, the app going to the background, the page closing). A session the
   * person paused stays paused; one that did not pause keeps the microphone, and nothing is heard here.
   */
  async function speakOnce() {
    if (!baby || busy || lendingNow.current) return;
    lendingNow.current = true;
    setLending(true);
    let loan: WakeLoan | undefined;
    try {
      loan = await borrowWakeMicrophone();
      if (loan?.kind !== 'busy') await listenAndRun(baby);
    } finally {
      if (loan?.kind === 'lent') await loan.giveBack();
      lendingNow.current = false;
      setLending(false);
    }
  }

  async function undo() {
    if (!baby || busy) return;
    await guarded(async () => {
      const run = await runCommand(db, { kind: 'undo' }, context(baby));
      add({ heard: null, error: null, outcome: run.outcome, createdId: null });
    });
  }

  /** The entry the Undo button removes: what hands-free last created here, for this baby. */
  const undoableId =
    last?.kind === 'created' && last.account === db.name && last.babyId === baby?.id
      ? last.eventId
      : null;

  return { entries, speak, speakOnce, lending, undo, busy, failed, undoableId, wakeHold };
}

export type HandsFree = ReturnType<typeof useHandsFree>;
