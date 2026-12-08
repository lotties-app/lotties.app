import { understand } from '../handsFree/handsFreeRules';
import { committedWakeWords } from '../handsFree/wakeLexicon';
import { stripWakeForm } from '../handsFree/wakeParser';
import {
  CONFIRM_BOTTLE_ABOVE_ML,
  CONFIRM_BOTTLE_UP_TO_ML,
  understandWake,
  type TierReason,
} from '../handsFree/wakeRules';
import type { UnitSystem } from '../units/system';
import { isReadOnlyCommand, type HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import {
  phrasesForTap,
  type AppliedPhrase,
  type AppliedPhrases,
} from '../voice/phrases/phraseReading';
import { matchTokens, tokenizedForMatch } from '../voice/phrases/phraseMatch';

/*
 * The admin screen's "try this phrase" (docs/design/53-voice-synonym-catalog.md section 6): what this build's parser
 * does with one sentence, after the wake word or in tap and speak, with the draft's kept phrases, on a synthetic empty
 * context (no baby, no entries, nothing running). Pure: the text is never sent, stored or logged. It cannot say what a
 * real log would change (a stop of someone else's timer, a repeat): that needs a baby's entries.
 */

export type TryMode = 'wake' | 'tap';

export interface TryInput {
  text: string;
  language: SpeechLocale;
  mode: TryMode;
  units: UnitSystem;
  /** The draft's kept entries for `language` (null: the built-in parser only). */
  phrases: AppliedPhrases | null;
}

export type TryOutcome =
  /** A question: answered at once, nothing written. */
  | { kind: 'answers'; command: HandsFreeCommand }
  /** Written at once (tier A; with "ask before logging" on, the default, the wake mode still asks). */
  | { kind: 'writes'; command: HandsFreeCommand }
  /** Written only after a spoken "yes" (the wake mode's tier B), with why. */
  | { kind: 'asks'; command: HandsFreeCommand; reasons: TierReason[] }
  /** A session control of the wake mode ("pare de ouvir"). */
  | { kind: 'session'; control: string }
  /** Nothing done: the code of the refusal (a parser reason, `needs_amount`, `out_of_range`...). */
  | { kind: 'refuses'; reason: string; amountMl?: number };

export interface TryResult {
  outcome: TryOutcome;
  /** The kept draft entry that read the words, or null when the built-in parser did. */
  phrase: AppliedPhrase | null;
}

const heardOf = (text: string) => ({ alternatives: [text], confidences: [null] });

const EMPTY = { events: [], types: [] } as const;

/**
 * Why the wake mode would ask before writing, from what the parser read (the log-dependent reasons left out). It mirrors
 * `wakeTier` (handsFree/wakeRules.ts, which the core calls) without a log to plan on; `tryPhrase.test.ts` fails when
 * the two drift.
 */
export function wakeAskReasons(
  command: HandsFreeCommand,
  signals: { amountsAgree: boolean; statement: boolean; loose: boolean; addedPhrase?: true },
): TierReason[] {
  const reasons: TierReason[] = [];
  if (command.kind === 'undo') reasons.push('undo');
  if (command.kind === 'bottle') {
    if (command.amountMl > CONFIRM_BOTTLE_ABOVE_ML) reasons.push('large_bottle');
    if (command.amountMl <= CONFIRM_BOTTLE_UP_TO_ML) reasons.push('small_bottle');
    if (!signals.amountsAgree) reasons.push('amounts_disagree');
  }
  if (signals.statement) reasons.push('may_be_question');
  if (signals.loose) reasons.push('heard_loosely');
  if (command.kind === 'log_medication') reasons.push('medication');
  if (signals.addedPhrase) reasons.push('added_phrase');
  return reasons;
}

function wakeOutcome(input: TryInput): TryOutcome {
  const read = understandWake(heardOf(input.text), {
    locale: input.language,
    units: input.units,
    ...EMPTY,
    phrases: input.phrases,
  });
  if (!read.ok) {
    const refusal = read.outcome;
    if (refusal.code === 'not_understood') return { kind: 'refuses', reason: refusal.reason };
    if (refusal.code === 'out_of_range')
      return { kind: 'refuses', reason: refusal.code, amountMl: refusal.amountMl };
    return { kind: 'refuses', reason: refusal.code };
  }
  if ('session' in read) return { kind: 'session', control: read.session };
  if (isReadOnlyCommand(read.command)) return { kind: 'answers', command: read.command };
  const reasons = wakeAskReasons(read.command, read);
  return reasons.length > 0
    ? { kind: 'asks', command: read.command, reasons }
    : { kind: 'writes', command: read.command };
}

function tapOutcome(input: TryInput): TryOutcome {
  const read = understand(heardOf(input.text), {
    locale: input.language,
    units: input.units,
    ...EMPTY,
    phrases: input.phrases,
  });
  if (!read.ok) {
    const refusal = read.outcome;
    if (refusal.code === 'not_understood') return { kind: 'refuses', reason: refusal.reason };
    if (refusal.code === 'out_of_range')
      return { kind: 'refuses', reason: refusal.code, amountMl: refusal.amountMl };
    return { kind: 'refuses', reason: refusal.code };
  }
  if (isReadOnlyCommand(read.command)) return { kind: 'answers', command: read.command };
  return { kind: 'writes', command: read.command };
}

const outcomeOf = (input: TryInput) =>
  input.mode === 'wake' ? wakeOutcome(input) : tapOutcome(input);

/** The kept entry the words match exactly (what follows the wake form, in the wake mode). */
function matchingEntry(input: TryInput, phrases: AppliedPhrases | null): AppliedPhrase | null {
  if (phrases === null) return null;
  const rest =
    input.mode === 'wake'
      ? stripWakeForm(input.text, input.language, committedWakeWords(input.language).wake).rest
      : input.text;
  const tokens = tokenizedForMatch(rest, input.language);
  return phrases.entries.find((entry) => matchTokens(entry.compiled, tokens) !== null) ?? null;
}

/** What the parser does with `input.text`, and whether a draft phrase or the built-in parser read it. */
export function tryPhrase(input: TryInput): TryResult {
  const outcome = outcomeOf(input);
  const usable = input.mode === 'tap' ? phrasesForTap(input.phrases) : input.phrases;
  const entry = matchingEntry(input, usable);
  if (entry === null) return { outcome, phrase: null };
  // The phrase read the words only when the result differs from the built-in parser's.
  const builtIn = outcomeOf({ ...input, phrases: null });
  const same = JSON.stringify(builtIn) === JSON.stringify(outcome);
  return { outcome, phrase: same ? null : entry };
}
