import { flOzToMl } from '../../units/convert';
import {
  BOTTLE_MAX_ML,
  BOTTLE_MIN_ML,
  type HandsFreeCommand,
  type ParseContext,
} from '../commandParser';
import { LEXICONS, type VolumeUnit } from '../lexicon';
import type { SpeechLocale } from '../numberWords';
import { tokenized } from '../strictParser';
import type { Tokenized } from '../tokens';
import { phraseCommand, type PhraseIntent, type PhraseSlots } from './phraseIntents';
import { AMOUNT_KEY, AMOUNT_SLOT } from './phraseWords';

/*
 * How a heard sentence matches a voice phrase (docs/design/53-voice-synonym-catalog.md sections 2.4 and 2.5 point 2):
 * the sentence is tokenized as the parsers tokenize it (voice/strictParser.ts `tokenized`: normalized, numbers read,
 * "leite materno" joined), and its words must equal the phrase's, nothing before, between or after. An `{amount}` slot
 * matches exactly one number token (digits or number words, the reader the built-in bottle uses), optionally followed
 * by one volume unit word of the lexicon; a unit written in the phrase right after the slot is required instead.
 * The amount follows the built-in rules (voice/commandParser.ts `bottleCommand`): a bare number is ml in the metric
 * system and fl oz in the US one, a said unit wins, storage is ml, outside 1-500 ml the outcome is `out_of_range`.
 * The question mark rule (no "?" for a phrase that writes) is the caller's (phraseGate.ts `phraseReading`). Pure.
 */

export interface CompiledPhrase {
  locale: SpeechLocale;
  /** The phrase's tokens before the slot (all of them for a phrase without one). */
  before: readonly string[];
  amount: boolean;
  /** A unit the phrase fixes right after the slot (a token of the lexicon's `volumeUnits`), else null. */
  unit: string | null;
  /** The phrase's tokens after the slot (and its fixed unit). */
  after: readonly string[];
  /** `before`, `#`, `after` (a fixed unit left out): equal keys may match the same words (S4, S5). */
  matchKey: string;
}

/** A word the tokenizer keeps as it is and no lexicon knows: where the slot stands while the phrase is tokenized. */
const SLOT_WORD = 'zzlottiesamountzz';

/** A phrase already checked by S2 (phraseWords.ts `phraseFormProblem`) to the tokens it matches. */
export function compilePhrase(phrase: string, locale: SpeechLocale): CompiledPhrase {
  const text = phrase
    .split(' ')
    .map((word) => (word === AMOUNT_SLOT ? SLOT_WORD : word))
    .join(' ');
  const words = tokenized(text, locale).tokens.map((token) =>
    token.value === undefined ? token.text : AMOUNT_KEY,
  );
  const at = words.indexOf(SLOT_WORD);
  if (at < 0) {
    return {
      locale,
      before: words,
      amount: false,
      unit: null,
      after: [],
      matchKey: words.join(' '),
    };
  }
  const before = words.slice(0, at);
  const next = words[at + 1];
  const unit =
    next !== undefined && Object.hasOwn(LEXICONS[locale].volumeUnits, next) ? next : null;
  const after = words.slice(at + (unit === null ? 1 : 2));
  const matchKey = [...before, AMOUNT_KEY, ...after].join(' ');
  return { locale, before, amount: true, unit, after, matchKey };
}

/** The key a heard sentence (tokenized) may match: numbers as `#`, a unit right after a number left out. */
export function heardKey(t: Tokenized, locale: SpeechLocale): string {
  const units = LEXICONS[locale].volumeUnits;
  const out: string[] = [];
  t.tokens.forEach((token, i) => {
    if (token.value !== undefined) out.push(AMOUNT_KEY);
    else if (!(Object.hasOwn(units, token.text) && t.tokens[i - 1]?.value !== undefined)) {
      out.push(token.text);
    }
  });
  return out.join(' ');
}

/** What a matched slot said: the number and the unit word heard (or fixed by the phrase), if any. */
export interface SlotHeard {
  value: number;
  unit: VolumeUnit | null;
}

const sameWords = (tokens: Tokenized['tokens'], from: number, words: readonly string[]) =>
  words.every(
    (word, k) => tokens[from + k]?.value === undefined && tokens[from + k]?.text === word,
  );

/**
 * Whether the tokenized sentence is exactly the phrase: null when not, else the slot (`value: 0, unit: null` for a
 * phrase without one). A number the tokenizer could not read (`invalidNumber`) never matches.
 */
export function matchTokens(compiled: CompiledPhrase, t: Tokenized): SlotHeard | null {
  if (t.invalidNumber) return null;
  const { tokens } = t;
  const { before, after } = compiled;
  if (!compiled.amount) {
    return tokens.length === before.length && sameWords(tokens, 0, before)
      ? { value: 0, unit: null }
      : null;
  }
  if (!sameWords(tokens, 0, before)) return null;
  const number = tokens[before.length];
  if (number?.value === undefined) return null;
  const units = LEXICONS[compiled.locale].volumeUnits;
  const next = tokens[before.length + 1];
  const saidUnit =
    next !== undefined && next.value === undefined && Object.hasOwn(units, next.text)
      ? next.text
      : null;
  if (compiled.unit !== null && saidUnit !== compiled.unit) return null;
  const rest = before.length + 1 + (saidUnit === null ? 0 : 1);
  if (tokens.length !== rest + after.length || !sameWords(tokens, rest, after)) return null;
  return { value: number.value, unit: saidUnit === null ? null : units[saidUnit] };
}

/** The bottle amount in ml as the built-in bottle reads it (voice/commandParser.ts `bottleCommand`). */
export function amountMlOf(slot: SlotHeard, context: Pick<ParseContext, 'units'>): number {
  const unit = slot.unit ?? (context.units === 'us' ? 'oz' : 'ml');
  if (unit === 'oz') return flOzToMl(slot.value);
  return Math.round(unit === 'l' ? slot.value * 1000 : slot.value);
}

/** A phrase's result: the command, or a bottle amount outside 1-500 ml (writes nothing). */
export type PhraseResult =
  { outcome: 'command'; command: HandsFreeCommand } | { outcome: 'out_of_range'; amountMl: number };

/** The result an entry gives for a matched slot. */
export function phraseResult(
  intent: PhraseIntent,
  slots: PhraseSlots,
  slot: SlotHeard,
  compiled: CompiledPhrase,
  context: Pick<ParseContext, 'units'>,
): PhraseResult {
  if (!compiled.amount) return { outcome: 'command', command: phraseCommand(intent, slots) };
  const amountMl = amountMlOf(slot, context);
  if (amountMl < BOTTLE_MIN_ML || amountMl > BOTTLE_MAX_ML)
    return { outcome: 'out_of_range', amountMl };
  return { outcome: 'command', command: phraseCommand(intent, slots, amountMl) };
}

/** `text` tokenized for matching (the same tokenizer as the parsers). */
export const tokenizedForMatch = (text: string, locale: SpeechLocale): Tokenized =>
  tokenized(text, locale);
