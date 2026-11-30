import type { WakeLanguage } from '../handsFree/wakeConfig';
import { parseWakeAlternatives } from '../handsFree/wakeParser';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { UnitSystem } from '../units/system';
import type {
  WakeLastStop,
  WakePauseReason,
  WakePhase,
  WakeStatus,
  WakeUtterance,
} from '../platform/wakeWordTypes';
import {
  GuidedRun,
  type CommandInput,
  type GuidedCommandReason,
  type GuidedContext,
  type GuidedParse,
  type WakeInput,
} from './wakeGuided';
import {
  clearWakeSoak,
  readWakeSoak,
  Soak,
  wakeSoakGeneration,
  writeWakeSoak,
  type SoakCounters,
} from './wakeSoak';

/*
 * The measurement of the wake word mode on Android (docs/design/51-wake-word.md sections 6.3 to 6.5, task T5): the
 * guided wake test and the listen-only soak counters, fed by the wake host with the statuses of this account's sessions
 * and with the utterances of listen-only sessions only (wakeHost.ts calls `utterance` from its listen-only branch, which
 * answers `ignored` and can reach no writer). Nothing here writes an entry, plans on the log, speaks or calls the
 * network: it imports neither the hands-free runner nor the local store (wakeMeasure.test.ts walks its imports). What
 * the parser would have done is computed with the pure wake parser, with no running timer.
 *
 * A wake is seen from native's `lastWake` (a new time is a new wake), or, from an older service, when a session leaves
 * `listening` for the wake phases; its end is the utterance (stage 2 heard something) or the return to listening
 * without one. The guided runs stay in memory (recognised text only while the tester's switch is on); the soak
 * counters (no speech) are stored per account on this phone.
 */

/** The phases of a wake cycle (after the wake word, until the spotter listens again). */
const CYCLE: ReadonlySet<WakePhase> = new Set<WakePhase>([
  'wake_heard',
  'command',
  'waiting_page',
  'writing',
  'answering',
  'confirming',
]);
/** The phases in which the microphone listens (for the listening time). */
const LISTENING: ReadonlySet<WakePhase> = new Set<WakePhase>(['listening', ...CYCLE]);

const holdsMicrophone = (phase: WakePhase) => phase !== 'off' && phase !== 'stopped';

/** How often the listening time is added up and saved while a soak session runs. */
export const SOAK_FLUSH_MS = 60_000;

/** What the parser would have done with `alternatives` (codes and numbers only). */
export function wouldDo(
  alternatives: readonly string[],
  language: WakeLanguage,
  units: UnitSystem,
): GuidedParse {
  const { result, index, amountsMl } = parseWakeAlternatives(alternatives, {
    locale: language,
    units,
    running: {},
  });
  const base: GuidedParse = {
    outcome: result.outcome,
    kind: null,
    reason: null,
    amountMl: null,
    detail: null,
    amountsAgree: amountsMl.length <= 1,
    index,
  };
  switch (result.outcome) {
    case 'command':
      return { ...base, ...describeCommand(result.command) };
    case 'session':
      return { ...base, kind: result.control };
    case 'out_of_range':
      return { ...base, amountMl: result.amountMl };
    case 'not_understood':
      return { ...base, reason: result.reason };
    default:
      return base;
  }
}

function describeCommand(
  command: HandsFreeCommand,
): Pick<GuidedParse, 'kind' | 'amountMl' | 'detail'> {
  const details: string[] = [];
  let amountMl: number | null = null;
  for (const [key, value] of Object.entries(command)) {
    if (key === 'kind' || value === null || value === undefined) continue;
    if (key === 'amountMl' && typeof value === 'number') amountMl = value;
    else details.push(`${key} ${String(value)}`);
  }
  return { kind: command.kind, amountMl, detail: details.length > 0 ? details.join(', ') : null };
}

/** A short code of what the parser would have done (`command bottle`, `not_understood question`). */
export function outcomeCode(parse: GuidedParse): string {
  return [parse.outcome, parse.kind ?? parse.reason].filter(Boolean).join(' ');
}

const STAGE_TWO_CODES: Record<Exclude<GuidedCommandReason, 'final'>, string> = {
  timeout_empty: 'nothing_heard',
  no_speech: 'no_command',
};

interface Tracked {
  id: string;
  language: WakeLanguage | null;
  phase: WakePhase;
  reason: WakeStatus['reason'];
  /** The time the listening total was counted up to. */
  accruedTo: number;
  pausedAt: number | null;
  /** Counted in the soak (it was not started for, or during, a guided test). */
  soak: boolean;
  engine: string;
}

interface Cycle {
  wake: WakeInput;
  /** Counted in the soak (no guided test ran at the wake). */
  soak: boolean;
  commandAt: number | null;
  /** An utterance was sent (the phase reached `waiting_page`): its arrival ends the cycle. */
  sent: boolean;
}

export interface WakeMeasureOptions {
  /** The account key the soak is stored under. */
  owner: string;
  /** Tests: the clock and the page's visibility. */
  now?: () => number;
  visibility?: () => string | null;
  /** Tests: no interval timer. */
  timers?: boolean;
}

export class WakeMeasure {
  private readonly o: WakeMeasureOptions;
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private tracked: Tracked | null = null;
  private cycle: Cycle | null = null;
  private lastWakeAt: number | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private seenFirstStatus = false;
  private generation = wakeSoakGeneration();
  /** Every guided run of this app session (memory only), the newest last. */
  readonly runs: GuidedRun[] = [];
  /** The running guided test started the listening session itself (its End stops it again). */
  private ownsSession = false;
  soak: Soak;

  constructor(options: WakeMeasureOptions) {
    this.o = options;
    this.soak = new Soak(readWakeSoak(options.owner));
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private visibility(): string | null {
    if (this.o.visibility) return this.o.visibility();
    return typeof document === 'undefined' ? null : document.visibilityState;
  }

  /* ---- For the screens. ---- */

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Changes on every update (useSyncExternalStore). */
  snapshot = (): number => this.version;

  /** The counters were cleared on this phone (reset, opt-out, sign-out, account switch): drop the ones held here. */
  private sync(): void {
    const now = wakeSoakGeneration();
    if (now === this.generation) return;
    this.generation = now;
    this.soak = new Soak();
    if (this.tracked) this.tracked.soak = false;
  }

  private save(): void {
    this.sync();
    if (this.soak.empty) return;
    writeWakeSoak(this.o.owner, this.soak.data);
  }

  private changed(save = true): void {
    if (save) this.save();
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /** The guided run in progress (started, not ended), if any. */
  get active(): GuidedRun | null {
    const last = this.runs.at(-1);
    return last && !last.ended ? last : null;
  }

  /** The listen-only session being measured runs now. */
  get listening(): boolean {
    return this.tracked !== null && holdsMicrophone(this.tracked.phase);
  }

  private context(): GuidedContext {
    return {
      commandMode: this.tracked?.engine ?? 'unknown',
      listeningState: this.tracked?.phase ?? 'off',
    };
  }

  /** Starts a guided run (ending the one before). The soak does not count while it runs. */
  startGuided(language: WakeLanguage, includeText: boolean): GuidedRun {
    const at = this.now();
    this.accrue(at);
    this.active?.end(at);
    const run = new GuidedRun(language, at, includeText);
    // The first prompt shows once the session listens (a step's clock starts with its prompt).
    if (this.tracked && LISTENING.has(this.tracked.phase)) run.begin(this.context(), at);
    this.runs.push(run);
    this.changed();
    return run;
  }

  guidedNext(): void {
    this.active?.next(this.context(), this.now());
    this.changed(false);
  }

  guidedRepeat(): void {
    this.active?.repeat(this.context(), this.now());
    this.changed(false);
  }

  guidedSkip(): void {
    this.active?.skip(this.context(), this.now());
    this.changed(false);
  }

  /** The guided test's own start of a listen-only session succeeded (End stops that session again). */
  guidedStartedSession(started: boolean): void {
    this.ownsSession = started && this.active !== null;
  }

  /** Ends the guided run; true when it had started the listening session itself (the caller stops it). */
  endGuided(): boolean {
    const at = this.now();
    this.active?.end(at);
    if (this.tracked) this.tracked.accruedTo = Math.max(this.tracked.accruedTo, at);
    const owned = this.ownsSession;
    this.ownsSession = false;
    this.changed(false);
    return owned;
  }

  /** Turning it off forgets every recognised text of every run. */
  setIncludeText(on: boolean): void {
    for (const run of this.runs) if (!run.ended || !on) run.setIncludeText(on);
    this.changed(false);
  }

  /** Forgets every guided run (and the text they held). */
  clearGuided(): void {
    this.runs.length = 0;
    this.cycle = null;
    this.changed(false);
  }

  /** Opt-out: every guided run and the soak counters go, and nothing more is counted for the running session. */
  forgetAll(): void {
    this.runs.length = 0;
    this.cycle = null;
    clearWakeSoak();
    this.sync();
    this.changed(false);
  }

  /** Starts the counters again; a listen-only session running now is counted from this moment. */
  resetSoak(): void {
    clearWakeSoak();
    this.sync();
    const tracked = this.tracked;
    if (tracked && holdsMicrophone(tracked.phase) && this.active === null) {
      const at = this.now();
      this.soak.sessionStarted(at, tracked.id, tracked.language, null);
      tracked.soak = true;
      tracked.accruedTo = at;
    }
    this.changed();
  }

  /** A start the person asked for failed (its code only). */
  startError(code: string, listenOnly: boolean): void {
    this.sync();
    if (!listenOnly || this.active) return;
    this.soak.event({ at: this.now(), kind: 'start_error', reason: code, durationMs: null });
    this.changed();
  }

  /** Adds up the listening time and saves (the interval timer, and before a report is made). */
  flush(): void {
    this.accrue(this.now());
    this.changed();
  }

  dispose(): void {
    this.sync();
    this.accrue(this.now());
    this.save();
    this.stopTimer();
    this.runs.length = 0;
    this.listeners.clear();
  }

  /* ---- From the host. ---- */

  /** How a session ended while the app was closed (read once at mount). */
  lastStop(lastStop: WakeLastStop): void {
    this.sync();
    if (this.soak.empty) return;
    this.soak.lastStop(lastStop.stoppedAt, lastStop.reason);
    this.changed();
  }

  status(status: WakeStatus): void {
    this.sync();
    const now = this.now();
    const at = Math.min(status.since ?? now, now);
    const first = !this.seenFirstStatus;
    this.seenFirstStatus = true;
    const ours = status.listenOnly && status.sessionId !== null;
    const tracked = this.tracked;
    // The measured session ended, or another one (or one that logs) took its place.
    if (tracked && (!ours || tracked.id !== status.sessionId)) this.closeTracked(at, null);
    if (first) this.closeStaleSoak(status);
    if (!ours) {
      this.changed();
      return;
    }
    if (!this.tracked) {
      if (!holdsMicrophone(status.phase)) {
        this.changed(false);
        return;
      }
      this.open(status, at);
    }
    this.transition(status, at, now);
    this.changed();
  }

  /** An utterance of a listen-only session (the host's listen-only branch only). */
  utterance(u: WakeUtterance, units: UnitSystem): void {
    this.sync();
    const tracked = this.tracked;
    if (!tracked || u.sessionId !== tracked.id) return;
    const parse = wouldDo(u.alternatives, u.language, units);
    let cycle = this.cycle;
    if (!cycle) {
      // The wake was not seen (an older service, or a missed status): it is the utterance's own.
      this.wake({
        at: u.spokenAt,
        phrase: u.wake.phrase,
        confidence: u.wake.confidence,
        partial: u.wake.partial,
        screenLocked: null,
        appState: this.visibility(),
      });
      cycle = this.cycle as Cycle | null;
      if (!cycle) return;
    }
    if (cycle.wake.phrase === null) {
      cycle.wake.phrase = u.wake.phrase;
      cycle.wake.confidence = u.wake.confidence;
      cycle.wake.partial = u.wake.partial;
      this.active?.fillWake(u.wake.phrase, u.wake.confidence, u.wake.partial);
    }
    const from = cycle.commandAt ?? cycle.wake.at;
    this.endCycle(
      {
        reason: 'final',
        durationMs: Math.max(0, this.now() - from),
        alternatives: u.alternatives,
        confidences: u.confidences,
        engine: u.engine,
        audioPath: u.audioPath,
        noisy: u.noisy,
        paused: u.paused,
        parse,
      },
      outcomeCode(parse),
    );
    this.changed();
  }

  /* ---- Inside. ---- */

  private counting(): boolean {
    return this.tracked !== null && this.tracked.soak && this.active === null;
  }

  private open(status: WakeStatus, at: number): void {
    const resumed = this.soak.openSession(status.sessionId as string);
    if (!resumed) {
      if (this.active === null) {
        this.soak.sessionStarted(at, status.sessionId as string, status.language, status.meters);
      }
    } else {
      // The page came back while the session went on: the time it was away is not counted, but said.
      const away = this.soak.data.updatedAt ?? at;
      this.soak.event({
        at: away,
        kind: 'page_gap',
        reason: 'page_closed',
        durationMs: Math.max(0, this.now() - away),
      });
    }
    this.tracked = {
      id: status.sessionId as string,
      language: status.language,
      phase: status.phase,
      reason: status.reason,
      accruedTo: resumed ? this.now() : at,
      pausedAt: status.phase === 'paused' ? at : null,
      soak: resumed !== null || this.active === null,
      engine: status.commandEngine ?? 'unknown',
    };
    // A wake from before the page measured this session is not counted.
    this.lastWakeAt = status.lastWake?.at ?? null;
    this.startTimer();
  }

  /** A soak session the page left open (the app was closed or killed): ended at its last update. */
  private closeStaleSoak(status: WakeStatus): void {
    const open = this.soak.data.sessions.at(-1);
    if (!open || open.endedAt !== null) return;
    if (status.sessionId !== null && open.nativeId === status.sessionId) return;
    this.soak.closeStale('app_closed');
  }

  private transition(status: WakeStatus, at: number, now: number): void {
    const tracked = this.tracked;
    if (!tracked) return;
    this.accrue(at);
    const previous = tracked.phase;
    if (previous === 'paused' && status.phase !== 'paused' && tracked.pausedAt !== null) {
      if (this.counting()) this.soak.pauseEnded(at - tracked.pausedAt);
      tracked.pausedAt = null;
    }
    if (status.phase === 'paused' && previous !== 'paused') {
      tracked.pausedAt = at;
      if (this.counting()) {
        this.soak.event({ at, kind: 'pause', reason: String(status.reason), durationMs: null });
      }
    }
    tracked.phase = status.phase;
    tracked.reason = status.reason;
    if (status.commandEngine) tracked.engine = status.commandEngine;
    if (this.counting()) this.soak.meters(now, status.meters);

    const moment = status.lastWake;
    if (moment && moment.at !== this.lastWakeAt) {
      this.lastWakeAt = moment.at;
      this.wake({
        at: moment.at,
        phrase: moment.phrase,
        confidence: moment.confidence,
        partial: moment.partial,
        screenLocked: moment.screenLocked,
        appState: this.visibility(),
      });
    } else if (!moment && !CYCLE.has(previous) && CYCLE.has(status.phase) && !this.cycle) {
      this.wake({
        at,
        phrase: null,
        confidence: null,
        partial: null,
        screenLocked: null,
        appState: this.visibility(),
      });
    }

    const cycle = this.cycle;
    if (cycle) {
      if (status.phase === 'command' && cycle.commandAt === null) cycle.commandAt = at;
      if (status.phase === 'waiting_page') cycle.sent = true;
      if (!CYCLE.has(status.phase) && !cycle.sent) this.endQuiet(at);
    }
    if (status.phase === 'stopped') {
      this.closeTracked(at, status);
      return;
    }
    // Listening (again): a guided run waiting for it shows its next prompt.
    const run = this.active;
    if (status.phase === 'listening' && run && !run.current && !run.finished) {
      run.begin(this.context(), now);
    }
  }

  private wake(input: WakeInput): void {
    // A new wake ends the cycle before it (its utterance never came).
    if (this.cycle) this.endQuiet(input.at);
    this.cycle = { wake: { ...input }, soak: this.counting(), commandAt: null, sent: false };
    this.active?.wake(input);
  }

  /** The cycle ended without an utterance. */
  private endQuiet(at: number): void {
    const cycle = this.cycle;
    if (!cycle) return;
    const reason: GuidedCommandReason = cycle.commandAt !== null ? 'timeout_empty' : 'no_speech';
    const from = cycle.commandAt ?? cycle.wake.at;
    this.endCycle(
      { reason, durationMs: Math.max(0, at - from) },
      cycle.sent ? 'not_received' : STAGE_TWO_CODES[reason],
    );
  }

  private endCycle(input: CommandInput, code: string): void {
    const cycle = this.cycle;
    this.cycle = null;
    if (!cycle) return;
    if (this.active?.awaitingCommand) this.active.commandEnded(input);
    if (cycle.soak && this.tracked?.soak) {
      this.soak.wake({
        at: cycle.wake.at,
        phrase: cycle.wake.phrase,
        confidence: cycle.wake.confidence,
        partial: cycle.wake.partial,
        outcome: code,
      });
    }
  }

  private accrue(at: number): void {
    const tracked = this.tracked;
    if (!tracked || at <= tracked.accruedTo) return;
    const ms = at - tracked.accruedTo;
    tracked.accruedTo = at;
    if (!this.counting()) return;
    if (LISTENING.has(tracked.phase)) this.soak.listened(ms, at);
    else if (tracked.phase === 'paused' && tracked.reason) {
      this.soak.paused(tracked.reason as WakePauseReason, ms, at);
    }
  }

  private closeTracked(at: number, status: WakeStatus | null): void {
    const tracked = this.tracked;
    if (!tracked) return;
    this.accrue(at);
    if (this.cycle) this.endQuiet(at);
    const reason = status?.phase === 'stopped' ? String(status.reason) : null;
    if (tracked.soak && this.active === null) {
      if (reason) this.soak.event({ at, kind: 'stop', reason, durationMs: null });
      if (status) this.soak.meters(this.now(), status.meters);
      this.soak.sessionEnded(at, reason ?? 'replaced');
    }
    // Listening stopped: the running step ends as it is (the tester continues after a new start).
    this.active?.pause(at);
    this.tracked = null;
    this.stopTimer();
  }

  private startTimer(): void {
    if (this.timer || this.o.timers === false || typeof setInterval !== 'function') return;
    this.timer = setInterval(() => this.flush(), SOAK_FLUSH_MS);
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

export type { SoakCounters };
