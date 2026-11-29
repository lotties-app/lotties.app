import type { WakeLanguage } from '../handsFree/wakeConfig';
import type { WakeCommandEngine } from '../platform/wakeWordTypes';

/*
 * The guided wake test of the Android app (docs/design/51-wake-word.md section 6.3, task T5): fixed prompts shown one at
 * a time, each scored on whether the wake word fired, with the engine's spelling, its confidence, partial or final, the
 * latency from the step's start, what stage 2 recognised and what the parser would have done. The model and its prompt
 * ids are those of the iPhone prototype (code/mobile/ios/WakeSpike, LottiesWakeSpikeCore GuidedTest.swift, branch
 * feat/ios-spike-en), so one analysis reads both reports (format `lotties-wake-guided` version 1, wakeReport.ts).
 *
 * Pure state in memory: the measurement (wakeMeasure.ts) feeds it wakes and command ends from a listen-only session,
 * which can log nothing and say nothing. The recognised text is kept only while `includeText` is on; turning it off
 * forgets every text this run kept. Nothing here stores or sends anything.
 */

export type GuidedKind = 'wake' | 'command' | 'negative' | 'silence';

export interface GuidedPrompt {
  id: string;
  kind: GuidedKind;
  /** What the tester says, in the test's language (for the silence step, a short description). Test material. */
  say: string;
  /** The length of a timed step (silence or TV), else null. */
  seconds: number | null;
}

export const GUIDED_SILENCE_SECONDS = 60;

const p = (id: string, kind: GuidedKind, say: string): GuidedPrompt => ({
  id,
  kind,
  say,
  seconds: kind === 'silence' ? GUIDED_SILENCE_SECONDS : null,
});

/*
 * The prompts of the iPhone prototype, same ids, kinds and words (the tester says the wake word as a person would; the
 * engine spellings are data and show only in the results). These are test material in the language spoken, not
 * interface text: they are not translated.
 */
const PORTUGUESE: readonly GuidedPrompt[] = [
  p('w1', 'wake', 'lótis'),
  p('w2', 'wake', 'lótis'),
  p('w3', 'wake', 'lótis'),
  p('w4', 'wake', 'lótis'),
  p('w5', 'wake', 'lótis'),
  p('w6', 'wake', 'peça ao lótis'),
  p('c1', 'command', 'lótis, fralda de xixi'),
  p('c2', 'command', 'lótis, fralda suja'),
  p('c3', 'command', 'lótis, mamadeira de 120 ml'),
  p('c4', 'command', 'lótis, mamadeira de 4 onças'),
  p('c5', 'command', 'lótis, ela dormiu'),
  p('c6', 'command', 'lótis, ela acordou'),
  p('c7', 'command', 'lótis, começou no peito esquerdo'),
  p('c8', 'command', 'lótis, parou de mamar'),
  p('c9', 'command', 'lótis, quando foi a última mamada?'),
  p('c10', 'command', 'lótis, quanto leite hoje?'),
  p('n1', 'negative', 'lotes de terreno'),
  p('n2', 'negative', 'loteria'),
  p('n3', 'negative', 'olha o pote'),
  p('n4', 'negative', 'a flor de lótus'),
  p('n5', 'negative', 'comprei um lote'),
  p('s1', 'silence', 'silêncio ou TV'),
];

const ENGLISH: readonly GuidedPrompt[] = [
  p('w1', 'wake', 'Lotties'),
  p('w2', 'wake', 'Lotties'),
  p('w3', 'wake', 'Lotties'),
  p('w4', 'wake', 'Lotties'),
  p('w5', 'wake', 'Lotties'),
  p('w6', 'wake', 'hey Lotties'),
  p('c1', 'command', 'Lotties, wet diaper'),
  p('c2', 'command', 'Lotties, dirty diaper'),
  p('c3', 'command', 'Lotties, bottle of 120 milliliters'),
  p('c4', 'command', 'Lotties, bottle of 4 ounces'),
  p('c5', 'command', 'Lotties, she fell asleep'),
  p('c6', 'command', 'Lotties, she woke up'),
  p('c7', 'command', 'Lotties, start nursing'),
  p('c8', 'command', 'Lotties, stop nursing'),
  p('c9', 'command', 'hey Lotties, when was the last feed?'),
  p('c10', 'command', 'ask Lotties how much milk today'),
  p('n1', 'negative', 'lots of fun'),
  p('n2', 'negative', "that's a lot easier"),
  p('n3', 'negative', 'a lottery ticket'),
  p('n4', 'negative', 'the lot is full'),
  p('n5', 'negative', 'a latte, please'),
  p('s1', 'silence', 'silence or TV'),
];

export function guidedPrompts(language: WakeLanguage): readonly GuidedPrompt[] {
  return language === 'en' ? ENGLISH : PORTUGUESE;
}

export const shouldWake = (kind: GuidedKind): boolean => kind === 'wake' || kind === 'command';

/** What the app knows when a step starts. */
export interface GuidedContext {
  /** Stage 2's engine of the session (`system`, `vosk`), or `unknown` before native said. */
  commandMode: string;
  /** The session's phase (listening, paused...). */
  listeningState: string;
}

export interface GuidedWake {
  at: number;
  /** The configured engine spelling that fired (from the wake list, never free text); null until native said. */
  phrase: string | null;
  confidence: number | null;
  /** Null when this build's service did not say. */
  partial: boolean | null;
  /** From the start of the step (the tester's reaction time included). */
  latencyMs: number;
  /** The keyguard showed at the wake (native); null when unknown. */
  screenLocked: boolean | null;
  /** The page's visibility at the wake: `visible` or `hidden` (app in the background or screen off). */
  appState: string | null;
}

/**
 * What the parser would have done with what stage 2 heard (wakeParser `parseWakeAlternatives`, with no running timer
 * and the person's units): codes and numbers only, never the words. Nothing was planned on the log and nothing written.
 */
export interface GuidedParse {
  /** `command`, `session`, `needs_amount`, `out_of_range`, `ambiguous`, `not_understood`. */
  outcome: string;
  /** For a command: its kind (`bottle`, `diaper`, ...); for a session control: `pause` or `stop`. */
  kind: string | null;
  /** The not-understood reason. */
  reason: string | null;
  /** A bottle's amount (or an out-of-range amount), in ml. */
  amountMl: number | null;
  /** Other slots as short codes (`side left`, `diaper wet`, `content formula`, `target sleep`). */
  detail: string | null;
  /** Every alternative named the same bottle amount (or none). */
  amountsAgree: boolean;
  /** The alternative that decided (0 = best), null for an empty list. */
  index: number | null;
}

export type GuidedCommandReason =
  /** Stage 2 heard something: the utterance reached the page. */
  | 'final'
  /** Stage 2 ran and heard nothing. */
  | 'timeout_empty'
  /** No command started after the wake (silence). */
  | 'no_speech';

export interface GuidedCommand {
  reason: GuidedCommandReason;
  durationMs: number;
  /** What stage 2 recognised (the best alternative): only while "include recognised text" is on. */
  text: string | null;
  /** Every alternative, best first: only while "include recognised text" is on. */
  alternatives: string[] | null;
  confidences: (number | null)[];
  engine: WakeCommandEngine | null;
  audioPath: string | null;
  noisy: boolean | null;
  /** The person paused after the wake word (the wake tone would have played). */
  paused: boolean | null;
  parse: GuidedParse | null;
}

export const recognisedSomething = (command: GuidedCommand): boolean => command.reason === 'final';

export type GuidedOutcome = 'hit' | 'miss' | 'false_wake' | 'quiet' | 'skipped';

export interface GuidedStep {
  seq: number;
  promptId: string;
  kind: GuidedKind;
  expected: string;
  shouldWake: boolean;
  attempt: number;
  startedAt: number;
  context: GuidedContext;
  endedAt: number | null;
  skipped: boolean;
  /** The first wake of the step. */
  wake: GuidedWake | null;
  /** Wakes after the first one during the same step. */
  extraWakes: number;
  /** Stage 2 after the first wake. */
  command: GuidedCommand | null;
}

export const stepRunning = (step: GuidedStep): boolean => step.endedAt === null;

export function stepOutcome(step: GuidedStep): GuidedOutcome {
  if (step.skipped) return 'skipped';
  if (step.shouldWake) return step.wake ? 'hit' : 'miss';
  return step.wake ? 'false_wake' : 'quiet';
}

/** A wake during a must-not-wake step, or while no step was running. */
export interface GuidedFalseWake {
  at: number;
  /** The step it happened in; null between steps. */
  promptId: string | null;
  phrase: string | null;
  confidence: number | null;
  partial: boolean | null;
  command: GuidedCommand | null;
}

export interface GuidedSummary {
  wakeSteps: number;
  hits: number;
  misses: number;
  negativeSteps: number;
  falseWakeSteps: number;
  falseWakes: number;
  skipped: number;
  /** Hits after which stage 2 recognised something. */
  commandsRecognised: number;
  medianLatencyMs: number | null;
}

/** A wake as the measurement reports it. */
export interface WakeInput {
  at: number;
  phrase: string | null;
  confidence: number | null;
  partial: boolean | null;
  screenLocked: boolean | null;
  appState: string | null;
}

/** The end of stage 2 after a wake, as the measurement reports it (text dropped here unless `includeText`). */
export interface CommandInput {
  reason: GuidedCommandReason;
  durationMs: number;
  alternatives?: readonly string[];
  confidences?: readonly (number | null)[];
  engine?: WakeCommandEngine | null;
  audioPath?: string | null;
  noisy?: boolean | null;
  paused?: boolean | null;
  parse?: GuidedParse | null;
}

/**
 * One guided test in one language. Steps run one at a time: `begin` starts the prompt at `index`; `next`, `repeat` and
 * `skip` end the running step and start the following (or the same) prompt at once, so a step's clock starts when its
 * prompt is shown (as the iPhone prototype).
 */
export class GuidedRun {
  readonly language: WakeLanguage;
  readonly prompts: readonly GuidedPrompt[];
  readonly startedAt: number;
  includeText: boolean;
  /** The prompt the running step shows, or the next one to start. */
  index = 0;
  current: GuidedStep | null = null;
  /** Finished steps, in order. */
  readonly steps: GuidedStep[] = [];
  readonly falseWakes: GuidedFalseWake[] = [];
  endedAt: number | null = null;

  private nextSeq = 1;
  private readonly attempts = new Map<string, number>();
  /** Where the next command end goes: the step whose first wake started stage 2, and/or a false wake entry. */
  private commandStepSeq: number | null = null;
  private commandFalseWake: number | null = null;

  constructor(language: WakeLanguage, startedAt: number, includeText: boolean) {
    this.language = language;
    this.prompts = guidedPrompts(language);
    this.startedAt = startedAt;
    this.includeText = includeText;
  }

  get currentPrompt(): GuidedPrompt | null {
    return this.prompts[this.index] ?? null;
  }

  get ended(): boolean {
    return this.endedAt !== null;
  }

  /** Nothing left to start (every prompt done) or ended by the tester. */
  get finished(): boolean {
    return this.ended || (this.current === null && this.index >= this.prompts.length);
  }

  /** Starts the prompt at `index`. False when a step is running, the test ended or no prompt is left. */
  begin(context: GuidedContext, at: number): boolean {
    const prompt = this.currentPrompt;
    if (this.ended || this.current !== null || !prompt) return false;
    const attempt = (this.attempts.get(prompt.id) ?? 0) + 1;
    this.attempts.set(prompt.id, attempt);
    this.current = {
      seq: this.nextSeq,
      promptId: prompt.id,
      kind: prompt.kind,
      expected: prompt.say,
      shouldWake: shouldWake(prompt.kind),
      attempt,
      startedAt: at,
      context,
      endedAt: null,
      skipped: false,
      wake: null,
      extraWakes: 0,
      command: null,
    };
    this.nextSeq += 1;
    return true;
  }

  /** Next: ends the running step and starts the following prompt. */
  next(context: GuidedContext, at: number): void {
    if (!this.current) return;
    this.finishCurrent(at, false);
    this.index += 1;
    this.begin(context, at);
  }

  /** Repeat: ends the running step (it stays in the results) and starts the same prompt again. */
  repeat(context: GuidedContext, at: number): void {
    if (!this.current) return;
    this.finishCurrent(at, false);
    this.begin(context, at);
  }

  /** Skip: ends the running step as skipped and starts the following prompt. */
  skip(context: GuidedContext, at: number): void {
    if (!this.current) return;
    this.finishCurrent(at, true);
    this.index += 1;
    this.begin(context, at);
  }

  /** Listening stopped: the running step ends as it is; `begin` continues with the following prompt. */
  pause(at: number): void {
    if (!this.current) return;
    this.finishCurrent(at, false);
    this.index += 1;
  }

  /** The tester ended the test (or it was replaced by a new one). */
  end(at: number): void {
    if (this.ended) return;
    this.pause(at);
    this.endedAt = at;
  }

  wake(input: WakeInput): void {
    this.commandStepSeq = null;
    this.commandFalseWake = null;
    if (this.ended) return;
    const step = this.current;
    const falseWake = (promptId: string | null) => {
      this.falseWakes.push({
        at: input.at,
        promptId,
        phrase: input.phrase,
        confidence: input.confidence,
        partial: input.partial,
        command: null,
      });
      this.commandFalseWake = this.falseWakes.length - 1;
    };
    if (!step) {
      falseWake(null);
      return;
    }
    if (step.wake === null) {
      step.wake = {
        at: input.at,
        phrase: input.phrase,
        confidence: input.confidence,
        partial: input.partial,
        latencyMs: Math.max(0, Math.round(input.at - step.startedAt)),
        screenLocked: input.screenLocked,
        appState: input.appState,
      };
      this.commandStepSeq = step.seq;
    } else {
      step.extraWakes += 1;
    }
    if (!step.shouldWake) falseWake(step.promptId);
  }

  /** Native named the spelling only with the utterance (an older service): fill in the wake it belongs to. */
  fillWake(phrase: string, confidence: number, partial: boolean | null): void {
    const fill = (wake: {
      phrase: string | null;
      confidence: number | null;
      partial: boolean | null;
    }) => {
      if (wake.phrase !== null) return;
      wake.phrase = phrase;
      wake.confidence = confidence;
      wake.partial = partial;
    };
    const step = this.stepOf(this.commandStepSeq);
    if (step?.wake) fill(step.wake);
    const index = this.commandFalseWake;
    if (index !== null && this.falseWakes[index]) fill(this.falseWakes[index]);
  }

  /** Whether a command end is still expected for the last wake (a step or a false wake waits for it). */
  get awaitingCommand(): boolean {
    return this.commandStepSeq !== null || this.commandFalseWake !== null;
  }

  /**
   * The end of stage 2 after the last wake: goes to the step (and false wake) that wake belonged to, even when the
   * tester already moved on. The text is kept only while `includeText` is on.
   */
  commandEnded(input: CommandInput): void {
    const keep = this.includeText;
    const alternatives = input.alternatives ?? [];
    const command: GuidedCommand = {
      reason: input.reason,
      durationMs: Math.max(0, Math.round(input.durationMs)),
      text: keep && alternatives[0] ? alternatives[0] : null,
      alternatives: keep && alternatives.length > 0 ? [...alternatives] : null,
      confidences: [...(input.confidences ?? [])],
      engine: input.engine ?? null,
      audioPath: input.audioPath ?? null,
      noisy: input.noisy ?? null,
      paused: input.paused ?? null,
      parse: input.parse ?? null,
    };
    const step = this.stepOf(this.commandStepSeq);
    if (step && step.command === null) step.command = command;
    const index = this.commandFalseWake;
    if (index !== null && this.falseWakes[index] && this.falseWakes[index].command === null) {
      this.falseWakes[index].command = { ...command };
    }
    this.commandStepSeq = null;
    this.commandFalseWake = null;
  }

  /** Turning it off forgets every recognised text this run kept. */
  setIncludeText(on: boolean): void {
    this.includeText = on;
    if (on) return;
    const forget = (command: GuidedCommand | null) => {
      if (!command) return;
      command.text = null;
      command.alternatives = null;
    };
    for (const step of this.allSteps) forget(step.command);
    for (const wake of this.falseWakes) forget(wake.command);
  }

  /** The finished steps and the running one. */
  get allSteps(): GuidedStep[] {
    return this.current ? [...this.steps, this.current] : [...this.steps];
  }

  /** Whether any recognised text is held. */
  get holdsText(): boolean {
    const has = (command: GuidedCommand | null) =>
      command !== null && (command.text !== null || command.alternatives !== null);
    return this.allSteps.some((s) => has(s.command)) || this.falseWakes.some((w) => has(w.command));
  }

  /** Counts the finished steps only: a running step has no score yet. */
  get summary(): GuidedSummary {
    const done = this.steps;
    const wakeSteps = done.filter((s) => s.shouldWake && !s.skipped);
    const hits = wakeSteps.filter((s) => s.wake !== null);
    const negatives = done.filter((s) => !s.shouldWake && !s.skipped);
    const latencies = hits.map((s) => s.wake?.latencyMs ?? 0).sort((a, b) => a - b);
    return {
      wakeSteps: wakeSteps.length,
      hits: hits.length,
      misses: wakeSteps.length - hits.length,
      negativeSteps: negatives.length,
      falseWakeSteps: negatives.filter((s) => s.wake !== null).length,
      falseWakes: this.falseWakes.length,
      skipped: done.filter((s) => s.skipped).length,
      commandsRecognised: hits.filter((s) => s.command !== null && recognisedSomething(s.command))
        .length,
      medianLatencyMs: latencies.length === 0 ? null : latencies[Math.floor(latencies.length / 2)],
    };
  }

  private stepOf(seq: number | null): GuidedStep | null {
    if (seq === null) return null;
    if (this.current?.seq === seq) return this.current;
    return this.steps.find((s) => s.seq === seq) ?? null;
  }

  private finishCurrent(at: number, skipped: boolean): void {
    const step = this.current;
    if (!step) return;
    step.endedAt = at;
    step.skipped = skipped;
    this.steps.push(step);
    this.current = null;
  }
}
