import type { WakeLanguage } from '../handsFree/wakeConfig';
import type { UnitSystem } from '../units/system';
import type { WakeLastStop, WakeStatus } from '../platform/wakeWordTypes';
import type { PhraseCounts } from '../voice/phrases/phraseCache';
import {
  countersText,
  cycleJson,
  cycleLines,
  cyclesHoldText,
  type WakeCycleLog,
} from './wakeCycles';
import {
  recognisedSomething,
  stepOutcome,
  stepRunning,
  type GuidedCommand,
  type GuidedFalseWake,
  type GuidedParse,
  type GuidedRun,
  type GuidedStep,
} from './wakeGuided';
import type { Soak, SoakBattery, SoakSession } from './wakeSoak';

/*
 * The wake word report the tester previews, copies or shares (docs/design/51-wake-word.md section 6.6, task T5): a
 * readable summary followed by the same data as JSON, format `lotties-wake-guided` version 1, the format of the iPhone
 * prototype's report (code/mobile/ios/WakeSpike, `GuidedReport`), so one analysis reads both: the same top-level keys
 * (`format`, `version`, `meta`, `codes`, `runs`), the same step and summary fields, ISO times without milliseconds,
 * sorted keys, absent values left out. Android adds fields (the parser's would-be outcome, the n-best list, the engine)
 * and a `soak` object; a reader of the iPhone file ignores them.
 *
 * It holds: the app version and build, the phone model and Android version the WebView reports, the language and units,
 * the state codes, the guided runs (prompts, wakes, spellings, confidences, latencies, stage 2's outcome and what the
 * parser would have done) and the soak counters. Recognised text only for guided steps (and false wakes during a guided
 * test), and only while the tester's switch was on. Never audio, an account, a member, a baby, a session id or the
 * device's name. The technical file is in English, as the iPhone prototype's; the screens around it are translated.
 *
 * On the iPhone wake test build (design 51 17.11) the same report also carries the cycle log native keeps: after each
 * wake, the phase trail, the tone, stage 2's text and n-best, the core's decision, the question, the answer heard and
 * the outcome, with the session's last saved counters. That text was heard near the phone: the preview warns.
 *
 * With voice phrases (docs/design/53-voice-synonym-catalog.md section 5.5) it adds the list's version and how many
 * entries this phone kept and dropped, and how many extra grammar phrases native dropped: counts only, no phrase.
 */

export const REPORT_FORMAT = 'lotties-wake-guided';
export const REPORT_VERSION = 1;

export type ReportPlatform = 'android' | 'ios';

export interface ReportDevice {
  /** The phone model as the WebView's user agent gives it (may be reduced to a placeholder); null when absent. */
  model: string | null;
  android: string | null;
  /** The iOS version of an iPhone's WebView ("18.2"); absent or null elsewhere. */
  ios?: string | null;
}

export interface ReportInput {
  runs: readonly GuidedRun[];
  soak: Soak;
  status: WakeStatus | null;
  lastStop: WakeLastStop | null;
  language: WakeLanguage | null;
  units: UnitSystem;
  generatedAt: number;
  build: { version: string; commit: string };
  device: ReportDevice;
  /** Where the report is made (the header and `meta.platform`); Android when absent. */
  platform?: ReportPlatform;
  /** The iPhone wake test build's cycle log (wakeCycles.ts); absent on Android. */
  cycles?: WakeCycleLog | null;
  /** The voice phrases the session read with (design 53 section 5.5): version and counts, never a phrase. */
  phrases?: PhraseCounts | null;
}

export interface WakeReport {
  /** The summary, then the JSON block. */
  text: string;
  json: string;
  /** Recognised text of a guided step, or of the cycle log, is in it (the preview warns). */
  holdsText: boolean;
}

/**
 * The phone model and Android version from a user agent ("Linux; Android 14; Pixel 7 Build/..."), or, on an iPhone
 * ("iPhone; CPU iPhone OS 18_2 like Mac OS X"), the iOS version (the model is not in it).
 */
export function deviceFromUserAgent(userAgent: string): ReportDevice {
  const iphone = /\((iPhone|iPad|iPod);[^)]*?OS (\d+(?:_\d+)*)/.exec(userAgent);
  if (iphone) {
    return { model: iphone[1], android: null, ios: iphone[2].replace(/_/g, '.') };
  }
  const android = /Android (\d+(?:\.\d+)*)/.exec(userAgent)?.[1] ?? null;
  const model =
    /Android [^;)]*;\s*([^;)]+?)(?:\s+Build\/[^;)]*)?(?:;|\))/.exec(userAgent)?.[1] ?? null;
  return { model: model && model !== 'wv' ? model.trim() : null, android };
}

export const isoTime = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function duration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

const conf = (value: number | null) => (value === null ? '?' : value.toFixed(2));
const percent = (part: number, whole: number) => Math.floor((part * 100) / whole);

/** Sorted keys, values that are null or undefined left out of objects (as Swift's JSONEncoder writes optionals). */
export function stableJson(value: unknown): string {
  const clean = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(clean);
    if (item && typeof item === 'object') {
      return Object.fromEntries(
        Object.keys(item as Record<string, unknown>)
          .sort()
          .filter((key) => (item as Record<string, unknown>)[key] != null)
          .map((key) => [key, clean((item as Record<string, unknown>)[key])]),
      );
    }
    return item;
  };
  return JSON.stringify(clean(value), null, 2);
}

/* ---- The guided runs. ---- */

export function parseText(parse: GuidedParse | null): string {
  if (!parse) return '-';
  const parts = [parse.outcome, parse.kind, parse.reason];
  if (parse.amountMl !== null) parts.push(`${parse.amountMl} ml`);
  if (parse.detail) parts.push(`(${parse.detail})`);
  if (!parse.amountsAgree) parts.push('[amounts disagree]');
  return parts.filter(Boolean).join(' ');
}

function describe(command: GuidedCommand): string {
  let text = `${command.reason} ${command.durationMs} ms`;
  if (command.engine) text += ` ${command.engine}`;
  if (command.audioPath && command.audioPath !== 'ours') text += ` audio ${command.audioPath}`;
  if (command.noisy) text += ' noisy';
  if (command.text !== null) text += ` "${command.text}"`;
  if (command.alternatives && command.alternatives.length > 1) {
    text += ` (+${command.alternatives.length - 1} alt: ${command.alternatives
      .slice(1)
      .map((alt) => `"${alt}"`)
      .join(', ')})`;
  }
  if (command.parse) text += ` -> would: ${parseText(command.parse)}`;
  return text;
}

function stepLine(step: GuidedStep): string {
  const parts = [
    `${step.seq} ${step.promptId} ${step.kind} #${step.attempt}: ${stepRunning(step) ? 'running' : stepOutcome(step)}`,
  ];
  const wake = step.wake;
  parts.push(
    wake
      ? `${wake.phrase ?? '?'} ${conf(wake.confidence)} ${
          wake.partial === null ? 'final/partial ?' : wake.partial ? 'partial' : 'final'
        } ${wake.latencyMs} ms${step.extraWakes > 0 ? ` +${step.extraWakes} more` : ''}`
      : 'no wake',
  );
  parts.push(step.command ? describe(step.command) : '-');
  const locked = wake?.screenLocked ?? null;
  parts.push(
    `${locked === null ? 'lock unknown' : locked ? 'locked' : 'unlocked'}, ${
      wake?.appState ?? 'app ?'
    }, ${step.context.listeningState}, ${step.context.commandMode}`,
  );
  return parts.join(' | ');
}

export function guidedLines(runs: readonly GuidedRun[]): string[] {
  if (runs.length === 0) return ['guided test: not run'];
  const lines: string[] = [];
  for (const run of runs) {
    const summary = run.summary;
    lines.push(
      `guided test ${run.language}: started ${isoTime(run.startedAt)}, ${
        run.endedAt === null ? 'not ended' : `ended ${isoTime(run.endedAt)}`
      }, recognised text included: ${run.includeText ? 'yes' : 'no'}`,
    );
    const rate = summary.wakeSteps === 0 ? '' : ` (${percent(summary.hits, summary.wakeSteps)}%)`;
    const latency =
      summary.medianLatencyMs === null
        ? ''
        : `; median latency from step start ${summary.medianLatencyMs} ms`;
    lines.push(
      `  should wake ${summary.wakeSteps}: hit ${summary.hits}, miss ${summary.misses}${rate}${latency}; ` +
        `stage 2 recognised something after ${summary.commandsRecognised} of ${summary.hits} hits`,
    );
    lines.push(
      `  must not wake ${summary.negativeSteps}: woke on ${summary.falseWakeSteps}; ` +
        `false wakes in all ${summary.falseWakes}; skipped ${summary.skipped}`,
    );
    const misses = run.steps
      .filter((s) => stepOutcome(s) === 'miss')
      .map((s) => `${s.promptId} "${s.expected}"`);
    if (misses.length > 0) lines.push(`  misses: ${misses.join(', ')}`);
    lines.push(
      '  steps (n id kind attempt: outcome | spelling conf final/partial latency | stage 2 -> would | screen, app, state, engine):',
    );
    for (const step of run.allSteps) lines.push(`  ${stepLine(step)}`);
    if (run.falseWakes.length > 0) {
      lines.push('  false wakes:');
      for (const wake of run.falseWakes) lines.push(`  ${falseWakeLine(wake)}`);
    }
  }
  return lines;
}

function falseWakeLine(wake: GuidedFalseWake): string {
  let text = `${isoTime(wake.at)} ${wake.promptId ?? 'between steps'} ${wake.phrase ?? '?'} ${conf(
    wake.confidence,
  )} ${wake.partial === null ? '?' : wake.partial ? 'partial' : 'final'}`;
  if (wake.command) text += ` | ${describe(wake.command)}`;
  return text;
}

const commandJson = (command: GuidedCommand | null) =>
  command && {
    reason: command.reason,
    durationMs: command.durationMs,
    recognisedSomething: recognisedSomething(command),
    text: command.text,
    alternatives: command.alternatives,
    confidences: command.confidences,
    engine: command.engine,
    audioPath: command.audioPath,
    noisy: command.noisy,
    paused: command.paused,
    parse: command.parse,
  };

function runJson(run: GuidedRun) {
  return {
    language: run.language,
    startedAt: isoTime(run.startedAt),
    endedAt: run.endedAt === null ? null : isoTime(run.endedAt),
    includeText: run.includeText,
    summary: run.summary,
    steps: run.allSteps.map((step) => ({
      seq: step.seq,
      promptId: step.promptId,
      kind: step.kind,
      expected: step.expected,
      shouldWake: step.shouldWake,
      attempt: step.attempt,
      outcome: stepRunning(step) ? 'running' : stepOutcome(step),
      startedAt: isoTime(step.startedAt),
      endedAt: step.endedAt === null ? null : isoTime(step.endedAt),
      woke: step.wake !== null,
      spelling: step.wake?.phrase,
      confidence: step.wake?.confidence,
      partial: step.wake?.partial,
      latencyMs: step.wake?.latencyMs,
      extraWakes: step.extraWakes,
      command: commandJson(step.command),
      commandMode: step.context.commandMode,
      listeningState: step.context.listeningState,
      screenLocked: step.wake?.screenLocked,
      appState: step.wake?.appState,
    })),
    falseWakes: run.falseWakes.map((wake) => ({
      at: isoTime(wake.at),
      promptId: wake.promptId,
      spelling: wake.phrase,
      confidence: wake.confidence,
      partial: wake.partial,
      command: commandJson(wake.command),
    })),
  };
}

/* ---- The soak. ---- */

const batteryText = (battery: SoakBattery | null) =>
  battery
    ? `${battery.percent === null ? '?' : `${battery.percent}%`} (${
        battery.charging === null ? 'charging ?' : battery.charging ? 'charging' : 'not charging'
      }) at ${isoTime(battery.at)}`
    : 'not reported';

/** Battery points used per listening hour over the sessions that ran unplugged from start to end. */
function batteryPerHour(
  sessions: readonly SoakSession[],
): { points: number; hours: number } | null {
  let points = 0;
  let ms = 0;
  for (const s of sessions) {
    const start = s.batteryStart;
    const last = s.batteryLast;
    if (!start || !last || start.percent === null || last.percent === null) continue;
    if (start.charging !== false || last.charging !== false || s.listeningMs <= 0) continue;
    points += start.percent - last.percent;
    ms += s.listeningMs;
  }
  return ms > 0 ? { points, hours: ms / 3_600_000 } : null;
}

export function soakLines(soak: Soak): string[] {
  const d = soak.data;
  if (d.since === null) return ['soak (listen only): nothing counted yet'];
  const hours = d.listeningMs / 3_600_000;
  const perHour = (n: number) => (hours > 0 ? (n / hours).toFixed(2) : '?');
  const paused = Object.entries(d.pausedMs)
    .map(([reason, ms]) => `${reason} ${duration(ms ?? 0)}`)
    .join(', ');
  const lines = [
    `soak (listen only: nothing logged, nothing spoken; not counted while a guided test runs):`,
    `  since ${isoTime(d.since)}, updated ${d.updatedAt === null ? '?' : isoTime(d.updatedAt)}, sessions ${d.sessions.length}`,
    `  listening ${duration(d.listeningMs)}, paused ${duration(soak.pausedTotalMs)}${paused ? ` (${paused})` : ''}`,
    `  wakes ${d.wakes} (${perHour(d.wakes)} per listening hour); rejected candidates ${
      soak.rejectedWakes === null
        ? 'not reported'
        : `${soak.rejectedWakes} (${perHour(soak.rejectedWakes)} per hour)`
    }; errors ${d.errors}`,
  ];
  for (const [spelling, entry] of Object.entries(d.bySpelling).sort(([a], [b]) =>
    a.localeCompare(b),
  )) {
    const known = entry.min === null ? 0 : entry.count;
    lines.push(
      `  ${spelling}: ${entry.count} (confidence min ${conf(entry.min)}, mean ${
        known > 0 ? (entry.sum / known).toFixed(2) : '?'
      }, partial ${entry.partial})`,
    );
  }
  const outcomes = Object.entries(d.outcomes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([code, n]) => `${code} ${n}`);
  lines.push(
    `  after a wake, the parser would have: ${outcomes.length > 0 ? outcomes.join(', ') : '-'}`,
  );
  const cpu = soak.cpuMs;
  lines.push(
    `  CPU of the app process: ${
      cpu === null
        ? 'not reported'
        : `${(cpu / 1000).toFixed(1)} s (${hours > 0 ? (cpu / 1000 / hours).toFixed(1) : '?'} s per listening hour)`
    }`,
  );
  const first = d.sessions.find((s) => s.batteryStart)?.batteryStart ?? null;
  const last = [...d.sessions].reverse().find((s) => s.batteryLast)?.batteryLast ?? null;
  lines.push(`  battery first ${batteryText(first)}, last ${batteryText(last)}`);
  const rate = batteryPerHour(d.sessions);
  lines.push(
    `  battery per listening hour, unplugged sessions only: ${
      rate
        ? `${(rate.points / rate.hours).toFixed(2)} points over ${rate.hours.toFixed(2)} h`
        : 'not measurable'
    }`,
  );
  lines.push(
    '  sessions (n language: start - end reason | listening, paused | wakes, rejected | cpu | battery):',
  );
  for (const s of d.sessions) {
    lines.push(
      `  ${s.n} ${s.language ?? '?'}: ${isoTime(s.startedAt)} - ${
        s.endedAt === null ? 'running' : `${isoTime(s.endedAt)} ${s.stopReason ?? ''}`.trim()
      } | ${duration(s.listeningMs)}, ${duration(s.pausedMs)} | ${s.wakes}, ${s.rejectedWakes ?? '?'} | ${
        s.cpuStartMs === null || s.cpuLastMs === null
          ? '?'
          : `${((s.cpuLastMs - s.cpuStartMs) / 1000).toFixed(1)} s`
      } | ${batteryText(s.batteryStart)} -> ${batteryText(s.batteryLast)}`,
    );
  }
  if (d.events.length > 0) {
    lines.push('  pauses, stops, gaps, errors:');
    for (const e of d.events) {
      lines.push(
        `  ${isoTime(e.at)} ${e.kind} ${e.reason}${e.durationMs === null ? '' : ` ${duration(e.durationMs)}`}`,
      );
    }
  }
  if (d.wakeLog.length > 0) {
    lines.push('  wakes (time spelling conf final/partial -> outcome):');
    for (const w of d.wakeLog) {
      lines.push(
        `  ${isoTime(w.at)} ${w.phrase ?? '?'} ${conf(w.confidence)} ${
          w.partial === null ? '?' : w.partial ? 'partial' : 'final'
        } -> ${w.outcome}`,
      );
    }
  }
  return lines;
}

function soakJson(soak: Soak) {
  const d = soak.data;
  if (d.since === null) return null;
  const hours = d.listeningMs / 3_600_000;
  const rate = batteryPerHour(d.sessions);
  const battery = (b: SoakBattery | null) => b && { ...b, at: isoTime(b.at) };
  return {
    since: isoTime(d.since),
    updatedAt: d.updatedAt === null ? null : isoTime(d.updatedAt),
    listeningMs: Math.round(d.listeningMs),
    pausedMs: d.pausedMs,
    wakes: d.wakes,
    wakesPerListeningHour: hours > 0 ? Number((d.wakes / hours).toFixed(3)) : null,
    rejectedWakes: soak.rejectedWakes,
    errors: d.errors,
    bySpelling: Object.fromEntries(
      Object.entries(d.bySpelling).map(([spelling, e]) => [
        spelling,
        {
          count: e.count,
          minConfidence: e.min,
          meanConfidence: e.min === null ? null : Number((e.sum / e.count).toFixed(3)),
          partial: e.partial,
        },
      ]),
    ),
    outcomes: d.outcomes,
    cpuMs: soak.cpuMs,
    batteryPointsPerListeningHour: rate ? Number((rate.points / rate.hours).toFixed(3)) : null,
    sessions: d.sessions.map((s) => ({
      n: s.n,
      language: s.language,
      startedAt: isoTime(s.startedAt),
      endedAt: s.endedAt === null ? null : isoTime(s.endedAt),
      stopReason: s.stopReason,
      listeningMs: Math.round(s.listeningMs),
      pausedMs: Math.round(s.pausedMs),
      wakes: s.wakes,
      rejectedWakes: s.rejectedWakes,
      cpuMs: s.cpuStartMs === null || s.cpuLastMs === null ? null : s.cpuLastMs - s.cpuStartMs,
      batteryStart: battery(s.batteryStart),
      batteryLast: battery(s.batteryLast),
    })),
    events: d.events.map((e) => ({ ...e, at: isoTime(e.at) })),
    wakeLog: d.wakeLog.map((w) => ({ ...w, at: isoTime(w.at) })),
  };
}

/* ---- The whole report. ---- */

export function stateCodes(status: WakeStatus | null, lastStop: WakeLastStop | null): string[] {
  const codes = [
    status
      ? `state ${status.phase}${status.reason ? ` ${status.reason}` : ''}, command engine ${
          status.commandEngine ?? '?'
        }, speech ${status.speech}, listen only ${status.listenOnly ? 'yes' : 'no'}, night ${status.night ? 'yes' : 'no'}`
      : 'state unknown',
  ];
  const diagnostic = status?.diagnostic;
  if (diagnostic) {
    // iOS counters (N1): numbers and codes only.
    const db = (value: number | null) => (value === null ? 'none' : `${value} dBFS`);
    codes.push(
      `recogniser fed ${diagnostic.spotterFedMs} ms of ${diagnostic.audioFedMs} ms audio, armed ${diagnostic.spotArms}, last feed ${
        diagnostic.lastSpotFeedAtMs === null
          ? 'none'
          : `${diagnostic.lastSpotFeedAtMs} ms into the session`
      }, session ${diagnostic.sessionMs} ms, stalled ${diagnostic.stalled ? 'yes' : 'no'}, audio mode ${diagnostic.audioMode ?? '?'}`,
      `recogniser input (last 5 s) peak ${db(diagnostic.inputPeakDb)}, rms ${db(diagnostic.inputRmsDb)}, silent chunks ${diagnostic.silentChunks} of ${diagnostic.audioChunks}, results partial ${diagnostic.spotterPartials} final ${diagnostic.spotterFinals}, rejected wakes ${diagnostic.rejectedWakes}`,
    );
  }
  if (diagnostic?.cycles) {
    // F1 (iOS): stage 2, the core's decisions and the yes/no stage of the running session, counts only.
    codes.push(`session counters: ${countersText(diagnostic.cycles)}`);
  }
  const wake = status?.lastWake;
  if (wake) {
    codes.push(
      `last wake ${isoTime(wake.at)} ${wake.phrase} ${conf(wake.confidence)} ${
        wake.partial ? 'partial' : 'final'
      }, ${wake.screenLocked === null ? 'lock unknown' : wake.screenLocked ? 'locked' : 'unlocked'}`,
    );
  }
  if (status?.extraDropped !== undefined) {
    codes.push(`voice phrase grammar extras dropped by the model ${status.extraDropped}`);
  }
  const ios = iosSessionCodes(status);
  if (ios) codes.push(ios);
  if (status && status.missingWords.length > 0) {
    codes.push(`words missing from the model: ${status.missingWords.join(' ')}`);
  }
  if (status) {
    for (const [language, model] of Object.entries(status.models)) {
      codes.push(`model ${language} ${model.state}${model.problem ? ` ${model.problem}` : ''}`);
    }
  }
  if (lastStop)
    codes.push(`last stop while closed ${isoTime(lastStop.stoppedAt)} ${lastStop.reason}`);
  return codes;
}

/** iOS (design 51 D7 and T11): the voice's quality (never its name), "Beep when listening" and the Live Activity. */
function iosSessionCodes(status: WakeStatus | null): string | null {
  if (!status) return null;
  const { voiceQuality, beepOnWake, liveActivity } = status;
  if (voiceQuality === undefined && beepOnWake === undefined && liveActivity === undefined)
    return null;
  return `voice quality ${voiceQuality ?? '?'}, beep when listening ${
    beepOnWake === undefined ? '?' : beepOnWake ? 'on' : 'off'
  }, live activity ${liveActivity ?? '?'}`;
}

/** The voice phrases line (design 53 section 5.5): counts only. */
export function phraseCodes(phrases: PhraseCounts | null | undefined): string[] {
  if (!phrases) return [];
  return [
    `voice phrases version ${phrases.version}, kept ${phrases.kept}, dropped ${phrases.dropped}`,
  ];
}

export function buildReport(input: ReportInput): WakeReport {
  const platform = input.platform ?? 'android';
  const ios = platform === 'ios';
  const cycles = input.cycles ?? null;
  const cyclesText = cycles !== null && cyclesHoldText(cycles);
  const holdsText = input.runs.some((run) => run.holdsText) || cyclesText;
  const codes = [...stateCodes(input.status, input.lastStop), ...phraseCodes(input.phrases)];
  const generated = isoTime(input.generatedAt);
  const meta = {
    platform,
    device: input.device.model ?? '?',
    ...(ios ? { ios: input.device.ios ?? '?' } : { android: input.device.android ?? '?' }),
    app: input.build.version,
    build: input.build.commit || '?',
    language: input.language ?? '?',
    units: input.units,
    generated,
  };
  const json = stableJson({
    format: REPORT_FORMAT,
    version: REPORT_VERSION,
    meta,
    codes,
    runs: input.runs.map(runJson),
    soak: soakJson(input.soak),
    cycleLog: cycleJson(cycles),
  });
  const lines = [
    `Lotties wake word report (${ios ? 'iPhone' : 'Android'})`,
    `generated ${generated}`,
    ios
      ? `device ${meta.device} iOS ${input.device.ios ?? '?'} (as the WebView reports it)`
      : `device ${meta.device} Android ${input.device.android ?? '?'} (as the WebView reports it)`,
    `app ${meta.app} build ${meta.build}`,
    `language ${meta.language}, units ${meta.units}`,
    ...codes,
  ];
  if (input.runs.some((run) => run.holdsText)) {
    lines.push(
      'NOTE: this report includes text recognised during guided test steps (the tester turned it on); anyone speaking nearby may be in it.',
    );
  }
  if (cyclesText) {
    lines.push(
      'NOTE: this report includes what the recognisers heard after each wake (wake test build only); anyone speaking nearby may be in it.',
    );
  }
  if (cycles !== null) lines.push('', ...cycleLines(cycles));
  lines.push('', ...guidedLines(input.runs), '', ...soakLines(input.soak), '');
  lines.push(`---- JSON (${REPORT_FORMAT} ${REPORT_VERSION}) ----`, json);
  return { text: lines.join('\n'), json, holdsText };
}
