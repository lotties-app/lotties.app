import type {
  WakeLanguage,
  WakeMeters,
  WakePauseReason,
  WakeStopReason,
  WakeLastStopReason,
} from '../platform/wakeWordTypes';

/*
 * The listen-only soak's counters (docs/design/51-wake-word.md section 6.4, task T5): how long the phone listened, how
 * often it woke (engine spelling, confidence, partial or final) and what the parser would have done after each wake (a
 * code, never the words), the rejected candidates native reports, pauses and stops with their reason codes, errors, and
 * what native can measure of the battery and the CPU (section 6.5). No speech, no text, no audio: only times, counts,
 * codes and numbers. Kept on this phone for one account (the account key, as the wake choices) so a two-night soak
 * survives the app being closed; cleared by "Reset", opt-out, sign-out and an account switch (wakeSettings.ts
 * `clearWakeSettings`). Storage may be unavailable: then the counters live in memory only.
 */

const KEY = 'lotties.wake-word.soak';
const VERSION = 1;
/** Kept wake moments and stops (the newest win): enough for two nights with the TV on, small in storage. */
export const SOAK_WAKES_KEPT = 300;
export const SOAK_EVENTS_KEPT = 100;
export const SOAK_SESSIONS_KEPT = 30;

export interface SoakBattery {
  at: number;
  percent: number | null;
  charging: boolean | null;
}

export interface SoakWake {
  at: number;
  phrase: string | null;
  confidence: number | null;
  partial: boolean | null;
  /** What the parser would have done (`command bottle`, `not_understood question`), or how stage 2 ended. */
  outcome: string;
}

export interface SoakSession {
  /** Local serial within the soak. */
  n: number;
  /**
   * Native's random session id, kept on the phone only to recognise the same session after the page was closed and
   * opened again while listening went on; never in the report.
   */
  nativeId: string;
  language: WakeLanguage | null;
  startedAt: number;
  endedAt: number | null;
  stopReason: string | null;
  listeningMs: number;
  pausedMs: number;
  wakes: number;
  /** Native's count of rejected candidates for this session (null: not reported). */
  rejectedWakes: number | null;
  /** CPU time of the app process at the first and last status of the session (ms; null: not reported). */
  cpuStartMs: number | null;
  cpuLastMs: number | null;
  batteryStart: SoakBattery | null;
  batteryLast: SoakBattery | null;
}

export interface SoakEvent {
  at: number;
  /**
   * `pause`, `stop`, `last_stop` (how a session ended while the app was closed, from native), `start_error`, or
   * `page_gap`: the page was closed while the session went on (its time is not in the listening total).
   */
  kind: 'pause' | 'stop' | 'last_stop' | 'start_error' | 'page_gap';
  reason: string;
  /** For a pause, how long it lasted (null while it lasts). */
  durationMs: number | null;
}

export interface SoakCounters {
  version: number;
  /** When counting began (the first listen-only session after a reset); null: nothing counted yet. */
  since: number | null;
  updatedAt: number | null;
  listeningMs: number;
  pausedMs: Partial<Record<WakePauseReason, number>>;
  wakes: number;
  /** Per engine spelling: count, lowest and summed confidence, partial wakes. */
  bySpelling: Record<string, { count: number; min: number | null; sum: number; partial: number }>;
  /** Per would-be outcome code. */
  outcomes: Record<string, number>;
  errors: number;
  sessions: SoakSession[];
  events: SoakEvent[];
  wakeLog: SoakWake[];
}

export const emptySoak = (): SoakCounters => ({
  version: VERSION,
  since: null,
  updatedAt: null,
  listeningMs: 0,
  pausedMs: {},
  wakes: 0,
  bySpelling: {},
  outcomes: {},
  errors: 0,
  sessions: [],
  events: [],
  wakeLog: [],
});

/** Stop reasons that are failures rather than an ending (the person's, a limit, the battery, the page's own). */
export const ERROR_STOPS: ReadonlySet<string> = new Set<WakeStopReason | WakeLastStopReason>([
  'model_problem',
  'command_engine_unavailable',
  'microphone_denied',
  'notifications_denied',
  'audio_error',
  'error',
  'killed',
]);

const keepLast = <T>(list: T[], max: number) => {
  if (list.length > max) list.splice(0, list.length - max);
};

const battery = (meters: WakeMeters | null, at: number): SoakBattery | null =>
  meters && (meters.batteryPercent !== null || meters.charging !== null)
    ? { at, percent: meters.batteryPercent, charging: meters.charging }
    : null;

/** The counters of one soak, changed only through these methods (pure apart from the clock values given). */
export class Soak {
  data: SoakCounters;

  constructor(data: SoakCounters = emptySoak()) {
    this.data = data;
  }

  private touch(at: number): void {
    if (this.data.since === null) this.data.since = at;
    this.data.updatedAt = at;
  }

  private session(): SoakSession | null {
    const last = this.data.sessions.at(-1);
    return last && last.endedAt === null ? last : null;
  }

  /** The open session, if it is native's `nativeId` (the page came back while it ran). */
  openSession(nativeId: string): SoakSession | null {
    const session = this.session();
    return session && session.nativeId === nativeId ? session : null;
  }

  /** Closes a session left open by a page that went away (the app was closed or killed) at its last update. */
  closeStale(reason: string): void {
    const session = this.session();
    if (!session) return;
    session.endedAt = this.data.updatedAt ?? session.startedAt;
    session.stopReason = reason;
  }

  /** How a session ended while the app was closed (native's last stop): names the session closed as stale. */
  lastStop(at: number, reason: string): void {
    const last = this.data.sessions.at(-1);
    if (last && last.stopReason === 'app_closed') last.stopReason = reason;
    this.event({ at, kind: 'last_stop', reason, durationMs: null });
  }

  /** A listen-only session's first status was seen. */
  sessionStarted(
    at: number,
    nativeId: string,
    language: WakeLanguage | null,
    meters: WakeMeters | null,
  ): void {
    this.touch(at);
    this.sessionEnded(at, null);
    this.data.sessions.push({
      n: (this.data.sessions.at(-1)?.n ?? 0) + 1,
      nativeId,
      language,
      startedAt: at,
      endedAt: null,
      stopReason: null,
      listeningMs: 0,
      pausedMs: 0,
      wakes: 0,
      rejectedWakes: meters?.rejectedWakes ?? null,
      cpuStartMs: meters?.cpuMs ?? null,
      cpuLastMs: meters?.cpuMs ?? null,
      batteryStart: battery(meters, at),
      batteryLast: battery(meters, at),
    });
    keepLast(this.data.sessions, SOAK_SESSIONS_KEPT);
  }

  /** The session ended (a stop reason) or was replaced (null). */
  sessionEnded(at: number, reason: string | null): void {
    const session = this.session();
    if (!session) return;
    session.endedAt = at;
    session.stopReason = reason;
    this.touch(at);
  }

  /** Native's meters of the running session. */
  meters(at: number, meters: WakeMeters | null): void {
    const session = this.session();
    if (!session || !meters) return;
    if (meters.cpuMs !== null) {
      session.cpuStartMs ??= meters.cpuMs;
      session.cpuLastMs = meters.cpuMs;
    }
    if (meters.rejectedWakes !== null) session.rejectedWakes = meters.rejectedWakes;
    const now = battery(meters, at);
    if (now) {
      session.batteryStart ??= now;
      session.batteryLast = now;
    }
    this.touch(at);
  }

  listened(ms: number, at: number): void {
    if (!(ms > 0)) return;
    this.data.listeningMs += ms;
    const session = this.session();
    if (session) session.listeningMs += ms;
    this.touch(at);
  }

  paused(reason: WakePauseReason, ms: number, at: number): void {
    if (!(ms > 0)) return;
    this.data.pausedMs[reason] = (this.data.pausedMs[reason] ?? 0) + ms;
    const session = this.session();
    if (session) session.pausedMs += ms;
    this.touch(at);
  }

  wake(wake: SoakWake): void {
    this.data.wakes += 1;
    const session = this.session();
    if (session) session.wakes += 1;
    const key = wake.phrase ?? '?';
    const entry = (this.data.bySpelling[key] ??= { count: 0, min: null, sum: 0, partial: 0 });
    entry.count += 1;
    if (wake.confidence !== null) {
      entry.min = entry.min === null ? wake.confidence : Math.min(entry.min, wake.confidence);
      entry.sum += wake.confidence;
    }
    if (wake.partial === true) entry.partial += 1;
    this.data.outcomes[wake.outcome] = (this.data.outcomes[wake.outcome] ?? 0) + 1;
    this.data.wakeLog.push({ ...wake });
    keepLast(this.data.wakeLog, SOAK_WAKES_KEPT);
    this.touch(wake.at);
  }

  event(event: SoakEvent): void {
    if ((event.kind === 'stop' || event.kind === 'last_stop') && ERROR_STOPS.has(event.reason)) {
      this.data.errors += 1;
    }
    if (event.kind === 'start_error') this.data.errors += 1;
    this.data.events.push({ ...event });
    keepLast(this.data.events, SOAK_EVENTS_KEPT);
    this.touch(event.at);
  }

  /** Ends the open pause event with its duration. */
  pauseEnded(ms: number): void {
    const open = [...this.data.events]
      .reverse()
      .find((e) => e.kind === 'pause' && e.durationMs === null);
    if (open) open.durationMs = Math.max(0, Math.round(ms));
  }

  /** Native's rejected candidates over every session (null when no session reported them). */
  get rejectedWakes(): number | null {
    const known = this.data.sessions.filter((s) => s.rejectedWakes !== null);
    return known.length === 0 ? null : known.reduce((sum, s) => sum + (s.rejectedWakes ?? 0), 0);
  }

  /** CPU time of the app process over the soak's sessions (ms; null when none reported it). */
  get cpuMs(): number | null {
    const known = this.data.sessions.filter((s) => s.cpuStartMs !== null && s.cpuLastMs !== null);
    if (known.length === 0) return null;
    return known.reduce((sum, s) => sum + Math.max(0, (s.cpuLastMs ?? 0) - (s.cpuStartMs ?? 0)), 0);
  }

  get pausedTotalMs(): number {
    return Object.values(this.data.pausedMs).reduce((sum, ms) => sum + (ms ?? 0), 0);
  }

  get empty(): boolean {
    return this.data.since === null;
  }
}

/* ---- Storage: one account's counters on this phone (no speech in them). ---- */

function parse(text: string | null, owner: string): SoakCounters {
  if (text === null) return emptySoak();
  try {
    const value = JSON.parse(text) as { owner?: unknown; soak?: SoakCounters };
    if (value.owner !== owner || !value.soak || value.soak.version !== VERSION) return emptySoak();
    return { ...emptySoak(), ...value.soak };
  } catch {
    return emptySoak();
  }
}

export function readWakeSoak(owner: string): SoakCounters {
  try {
    return parse(window.localStorage.getItem(KEY), owner);
  } catch {
    return emptySoak();
  }
}

export function writeWakeSoak(owner: string, soak: SoakCounters): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify({ owner, soak }));
  } catch {
    // Storage unavailable or full: the counters stay in memory.
  }
}

let generation = 0;

/** Changes at every clear: a measurement holding counters from before a clear drops them (and never saves them). */
export function wakeSoakGeneration(): number {
  return generation;
}

/** Reset, opt-out, sign-out, account switch. */
export function clearWakeSoak(): void {
  generation += 1;
  try {
    window.localStorage.removeItem(KEY);
  } catch {
    // Nothing was saved.
  }
}
