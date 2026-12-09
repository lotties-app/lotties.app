import { readCycleCounters } from '../platform/wakeWord';

/*
 * The iPhone wake test build's cycle log (docs/design/51-wake-word.md 17.11, owner decision 2026-12-04): after each
 * wake, native records what happened and what the recognisers heard (the phase trail, the tone, the speech start,
 * stage 2's n-best text, the core's decision, the question, the "answer now" cue, the answer heard and the outcome), in
 * `cycles.json` of the account's folder (code/mobile/ios/Wake, `CycleLog`): the last 20 cycles of the last 24 h, with
 * the session's last diagnostic, deleted with the folder at sign-out, opt-out and account switch. The page reads it
 * only to build the wake report the person previews and shares. It holds TEXT heard near the phone (never audio, never
 * a sentence the phone said): the preview warns. Read strictly: anything not of this format or this account is empty.
 */

export const CYCLE_LOG_FORMAT = 'lotties-wake-cycles';
export const CYCLE_LOG_VERSION = 1;
const MAX_CYCLES = 20;
const MAX_STEPS = 40;
const MAX_TEXTS = 5;
const MAX_TEXT = 200;

export interface WakeCycleStep {
  step: string;
  /** Ms since the wake was reported. */
  ms: number;
}

export interface WakeCycleDecision {
  kind: string;
  code: string | null;
}

export interface WakeCycleAnswer {
  /** As the yes/no recogniser gave it (`[unk]` kept); empty when nothing counted. */
  text: string;
  /** The core's reading: yes, no, none (null: not read). */
  reading: string | null;
  /** The first counted word began this long after the answer window opened (150 ms after the cue ended). */
  afterOpenMs: number | null;
  /** Words heard too soon after the cue (not counted). */
  early: string | null;
  windowOpened: boolean;
}

export interface WakeCycle {
  wakeAt: number;
  heardAt: number;
  endedAt: number;
  phrase: string;
  confidence: number | null;
  partial: boolean;
  screenLocked: boolean | null;
  listenOnly: boolean;
  night: boolean;
  voice: boolean;
  steps: WakeCycleStep[];
  tone: boolean;
  /** `none`, `unk_only` or `words`. */
  speech: string;
  /** Stage 2's n-best texts. */
  heard: string[];
  /** `text`, `empty`, `nothing`, or null. */
  result: string | null;
  rewakes: number;
  decide: WakeCycleDecision | null;
  confirmDecide: WakeCycleDecision | null;
  /** `spoken`, `cut`, `unheard`, or null (none asked). */
  question: string | null;
  /** `played`, `failed`, or null. */
  cue: string | null;
  answer: WakeCycleAnswer | null;
  outcome: string;
  code: string | null;
}

/** The session's last saved diagnostic (its session id is not read: the report never holds one). */
export interface SavedWakeDiagnostic {
  savedAt: number;
  language: string;
  running: boolean;
  stopReason: string | null;
  listenOnly: boolean;
  night: boolean;
  counters: Record<string, number>;
  spotter: Record<string, number>;
  stalled: boolean;
  audioMode: string;
  /** The session's voice quality (design 51 D7) and Live Activity state (T11); null from an older build. */
  voiceQuality: string | null;
  liveActivity: string | null;
  lastWake: {
    phrase: string;
    confidence: number | null;
    partial: boolean;
    at: number;
    screenLocked: boolean | null;
  } | null;
}

export interface WakeCycleLog {
  cycles: WakeCycle[];
  diagnostic: SavedWakeDiagnostic | null;
}

export const EMPTY_CYCLE_LOG: WakeCycleLog = { cycles: [], diagnostic: null };

type Loose = Record<string, unknown>;
const loose = (value: unknown): Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Loose) : {};
const CODE = /^[a-z][a-z0-9_]{0,39}$/;
const code = (value: unknown): string | null =>
  typeof value === 'string' && CODE.test(value) ? value : null;
const time = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.floor(value) : null;
const whole = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null;
const unit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
/** Heard text: a string, cut to a sane length (it is shown, never interpreted). */
const heardText = (value: unknown): string | null =>
  typeof value === 'string' ? value.slice(0, MAX_TEXT) : null;

function readDecision(raw: unknown): WakeCycleDecision | null {
  const d = loose(raw);
  const kind = code(d.kind);
  return kind ? { kind, code: code(d.code) } : null;
}

function readAnswer(raw: unknown): WakeCycleAnswer | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const a = loose(raw);
  const early = heardText(a.early);
  return {
    text: heardText(a.text) ?? '',
    reading: code(a.reading),
    afterOpenMs: whole(a.afterOpenMs),
    early: early ? early : null,
    windowOpened: a.windowOpened === true,
  };
}

function readCycle(raw: unknown): WakeCycle | null {
  const c = loose(raw);
  const wakeAt = time(c.wakeAt);
  const heardAt = time(c.heardAt);
  const endedAt = time(c.endedAt);
  const outcome = code(c.outcome);
  if (wakeAt === null || heardAt === null || endedAt === null || !outcome) return null;
  const steps = Array.isArray(c.steps)
    ? c.steps
        .slice(0, MAX_STEPS)
        .map((item) => {
          const s = loose(item);
          const step = code(s.step);
          const ms = whole(s.ms);
          return step && ms !== null ? { step, ms } : null;
        })
        .filter((item): item is WakeCycleStep => item !== null)
    : [];
  const heard = Array.isArray(c.heard)
    ? c.heard
        .slice(0, MAX_TEXTS)
        .map(heardText)
        .filter((item): item is string => item !== null && item.length > 0)
    : [];
  return {
    wakeAt,
    heardAt,
    endedAt,
    phrase: typeof c.phrase === 'string' ? c.phrase.slice(0, 40) : '?',
    confidence: unit(c.confidence),
    partial: c.partial === true,
    screenLocked: flag(c.screenLocked),
    listenOnly: c.listenOnly === true,
    night: c.night === true,
    voice: c.voice === true,
    steps,
    tone: c.tone === true,
    speech: code(c.speech) ?? 'none',
    heard,
    result: code(c.result),
    rewakes: whole(c.rewakes) ?? 0,
    decide: readDecision(c.decide),
    confirmDecide: readDecision(c.confirmDecide),
    question: code(c.question),
    cue: code(c.cue),
    answer: readAnswer(c.answer),
    outcome,
    code: code(c.code),
  };
}

function readNumbers(raw: unknown): Record<string, number> {
  const numbers: Record<string, number> = {};
  for (const [key, value] of Object.entries(loose(raw)).slice(0, 64)) {
    if (
      /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(key) &&
      typeof value === 'number' &&
      Number.isFinite(value)
    ) {
      numbers[key] = Math.round(value);
    }
  }
  return numbers;
}

function readSaved(raw: unknown): SavedWakeDiagnostic | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const d = loose(raw);
  const savedAt = time(d.savedAt);
  if (savedAt === null) return null;
  const wake = loose(d.lastWake);
  const wakeAt = time(wake.at);
  return {
    savedAt,
    language: typeof d.language === 'string' ? d.language.slice(0, 8) : '?',
    running: d.running === true,
    stopReason: code(d.stopReason),
    listenOnly: d.listenOnly === true,
    night: d.night === true,
    counters: readCycleCounters(d.counters) ?? {},
    spotter: readNumbers(d.spotter),
    stalled: d.stalled === true,
    audioMode: code(d.audioMode) ?? '?',
    voiceQuality: code(d.voiceQuality),
    liveActivity: code(d.liveActivity),
    lastWake:
      wakeAt === null
        ? null
        : {
            phrase: typeof wake.phrase === 'string' ? wake.phrase.slice(0, 40) : '?',
            confidence: unit(wake.confidence),
            partial: wake.partial === true,
            at: wakeAt,
            screenLocked: flag(wake.screenLocked),
          },
  };
}

/** The cycle log native handed (its text or parsed JSON) for `accountKey`; empty when it is not one. */
export function readCycleLog(raw: unknown, accountKey: string): WakeCycleLog {
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return EMPTY_CYCLE_LOG;
    }
  }
  const file = loose(value);
  if (
    file.format !== CYCLE_LOG_FORMAT ||
    file.version !== CYCLE_LOG_VERSION ||
    file.accountKey !== accountKey ||
    !Array.isArray(file.cycles)
  ) {
    return EMPTY_CYCLE_LOG;
  }
  const cycles = file.cycles
    .map(readCycle)
    .filter((cycle): cycle is WakeCycle => cycle !== null)
    .slice(-MAX_CYCLES);
  return { cycles, diagnostic: readSaved(file.diagnostic) };
}

/** Whether any cycle holds text a recogniser heard (the preview warns). */
export function cyclesHoldText(log: WakeCycleLog): boolean {
  return log.cycles.some(
    (cycle) =>
      cycle.heard.length > 0 ||
      (cycle.answer !== null && (cycle.answer.text.length > 0 || cycle.answer.early !== null)),
  );
}

/* ---- The report's lines (English, as the rest of the technical file). ---- */

const iso = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const quote = (text: string) => `"${text}"`;

/** `wakes 3, stage2_began 4, ...`: every counter that is not zero, in the order native sent them. */
export function countersText(counters: Record<string, number> | null | undefined): string {
  if (!counters) return 'not reported';
  const parts = Object.entries(counters)
    .filter(([, n]) => n > 0)
    .map(([key, n]) => `${key} ${n}`);
  return parts.length > 0 ? parts.join(', ') : 'all zero';
}

function cycleLine(cycle: WakeCycle, n: number): string[] {
  const locked =
    cycle.screenLocked === null ? 'lock unknown' : cycle.screenLocked ? 'locked' : 'unlocked';
  const lines = [
    `  ${n} ${iso(cycle.wakeAt)} ${cycle.phrase} ${
      cycle.confidence === null ? '?' : cycle.confidence.toFixed(2)
    } ${cycle.partial ? 'partial' : 'final'}, ${locked}${cycle.listenOnly ? ', LISTEN ONLY' : ''}${
      cycle.night ? ', night' : ''
    }${cycle.voice ? '' : ', no voice'} -> ${cycle.outcome}${cycle.code ? ` ${cycle.code}` : ''}`,
    `    trail ${cycle.steps.map((s) => `${s.step}+${s.ms}`).join(' ')}`,
  ];
  const stage2 = [
    `tone ${cycle.tone ? 'played' : 'no'}`,
    `speech ${cycle.speech}`,
    `result ${cycle.result ?? '-'}`,
  ];
  if (cycle.rewakes > 0) stage2.push(`rewakes ${cycle.rewakes}`);
  stage2.push(`heard ${cycle.heard.length > 0 ? cycle.heard.map(quote).join(' | ') : '-'}`);
  lines.push(`    ${stage2.join(', ')}`);
  if (cycle.decide || cycle.question || cycle.answer) {
    const decide = (d: WakeCycleDecision | null) =>
      d ? `${d.kind}${d.code ? ` ${d.code}` : ''}` : '-';
    const parts = [`decide ${decide(cycle.decide)}`];
    if (cycle.question) parts.push(`question ${cycle.question}`);
    if (cycle.cue) parts.push(`cue ${cycle.cue}`);
    if (cycle.answer) {
      const a = cycle.answer;
      parts.push(
        `answer ${a.text ? quote(a.text) : 'nothing counted'} read ${a.reading ?? '-'}${
          a.afterOpenMs === null ? '' : ` ${a.afterOpenMs} ms after the window opened`
        }${a.early ? `, too soon after the beep ${quote(a.early)}` : ''}${
          a.windowOpened ? '' : ', window never opened'
        }`,
      );
    }
    if (cycle.confirmDecide) parts.push(`after yes ${decide(cycle.confirmDecide)}`);
    lines.push(`    ${parts.join(', ')}`);
  }
  return lines;
}

/** The cycle log part of the report's text. */
export function cycleLines(log: WakeCycleLog | null): string[] {
  if (!log) return [];
  const lines: string[] = [];
  const saved = log.diagnostic;
  if (saved) {
    lines.push(
      `last saved diagnostic ${iso(saved.savedAt)} (session ${
        saved.running ? 'running' : `stopped ${saved.stopReason ?? '?'}`
      }, ${saved.language}${saved.listenOnly ? ', LISTEN ONLY' : ''}${saved.night ? ', night' : ''}, audio mode ${saved.audioMode}${
        saved.stalled ? ', stalled' : ''
      }${saved.voiceQuality ? `, voice ${saved.voiceQuality}` : ''}${
        saved.liveActivity ? `, live activity ${saved.liveActivity}` : ''
      })`,
      `  counters: ${countersText(saved.counters)}`,
      `  recogniser: ${countersText(saved.spotter)}`,
    );
    if (saved.lastWake) {
      const w = saved.lastWake;
      lines.push(
        `  last wake ${iso(w.at)} ${w.phrase} ${w.confidence === null ? '?' : w.confidence.toFixed(2)} ${
          w.partial ? 'partial' : 'final'
        }, ${w.screenLocked === null ? 'lock unknown' : w.screenLocked ? 'locked' : 'unlocked'}`,
      );
    }
  }
  if (log.cycles.length === 0) {
    lines.push('wake cycles (last 20, 24 h): none');
    return lines;
  }
  lines.push(
    `wake cycles (last ${log.cycles.length}, oldest first; trail = step+ms after the wake; text is what the recognisers heard):`,
  );
  log.cycles.forEach((cycle, index) => lines.push(...cycleLine(cycle, index + 1)));
  return lines;
}

/** The cycle log part of the report's JSON (times as ISO, the rest as read). */
export function cycleJson(log: WakeCycleLog | null) {
  if (!log) return null;
  return {
    diagnostic: log.diagnostic && {
      ...log.diagnostic,
      savedAt: iso(log.diagnostic.savedAt),
      lastWake: log.diagnostic.lastWake && {
        ...log.diagnostic.lastWake,
        at: iso(log.diagnostic.lastWake.at),
      },
    },
    cycles: log.cycles.map((cycle) => ({
      ...cycle,
      wakeAt: iso(cycle.wakeAt),
      heardAt: iso(cycle.heardAt),
      endedAt: iso(cycle.endedAt),
    })),
  };
}
