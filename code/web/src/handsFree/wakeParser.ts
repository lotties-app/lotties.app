import {
  parseCommand,
  type NotUnderstoodReason,
  type ParseContext,
  type ParseResult,
} from '../voice/commandParser';
import { LEXICONS } from '../voice/lexicon';
import type { SpeechLocale } from '../voice/numberWords';
import {
  decideAlternatives,
  parseCommandStrict,
  type StrictParseResult,
  type StrictReason,
} from '../voice/strictParser';
import { tokenize } from '../voice/tokens';
import { committedWakeWords, wakeKey, type WakeLexicon, type WakeWords } from './wakeLexicon';

/*
 * The parser of the wake word mode (docs/design/51-wake-word.md sections 4.1, 4.4 and 5.1): what the command
 * recogniser heard after "lótis" to one command, a session control, or the reason nothing may be done. Pure, no I/O,
 * no clock; the text is dropped by the caller. The wake form ("lótis", "peça ao lótis para", "marque", "anote que")
 * is a filler only at the start; "pare de ouvir" / "pausa a escuta" are session controls; everything else is the strict
 * parser (voice/strictParser.ts: the tap parser, unchanged, plus the refusals a command said without a tap needs),
 * with the wake spellings out of its vocabulary, and its n-best rule (the best alternative decides, any medicine,
 * negation or disagreeing alternative refuses).
 */

export type WakeReason = NotUnderstoodReason | StrictReason;

export type SessionControl = 'stop' | 'pause';

export type WakeParseResult = StrictParseResult | { outcome: 'session'; control: SessionControl };

interface Item {
  raw: string;
  key: string;
}

export interface StrippedWake {
  /** What follows the wake form, as the recogniser wrote it. */
  rest: string;
  /** A spelling of "lótis" was at the start. */
  wake: boolean;
  /** A request verb was at the start ("marque", "peça ao lótis para anotar"). */
  verb: boolean;
}

const startsWith = (keys: readonly string[], at: number, words: readonly string[]) =>
  words.length > 0 && words.every((word, offset) => keys[at + offset] === word);

/**
 * Strips the wake form at the start only: [ask form] spelling(s), then "para"/"pra" + an infinitive request verb or a
 * request verb, then "que". Anything later stays (a spelling after the start is not a command word).
 */
export function stripWakeForm(text: string, locale: SpeechLocale, wake: WakeLexicon): StrippedWake {
  const items: Item[] = text
    .split(/\s+/)
    .filter(Boolean)
    .map((raw) => ({ raw, key: wakeKey(raw, locale) }));
  // Punctuation alone ("," or "-") between the parts of the wake form is skipped there, kept in the rest.
  const words = items.filter((item) => item.key !== '');
  const keys = words.map((item) => item.key);
  let at = 0;
  let found = false;
  const askAt = (from: number) =>
    wake.askForms.find(
      (form) => startsWith(keys, from, form) && wake.spellings.has(keys[from + form.length] ?? ''),
    );
  const opener = wake.openers.has(keys[0] ?? '');
  if (opener && (askAt(1) || wake.spellings.has(keys[1] ?? ''))) at = 1;
  const ask = askAt(at);
  if (ask) at += ask.length;
  while (wake.spellings.has(keys[at] ?? '')) {
    at += 1;
    found = true;
  }
  let verb = false;
  if (wake.linkers.has(keys[at] ?? '') && wake.infinitives.has(keys[at + 1] ?? '')) {
    at += 2;
    verb = true;
  } else if (wake.verbs.has(keys[at] ?? '')) {
    at += 1;
    verb = true;
  }
  if (verb && wake.verbLinks.has(keys[at] ?? '')) at += 1;
  if (at === 0) return { rest: text, wake: false, verb: false };
  const firstKept = words[at];
  const restItems = firstKept ? items.slice(items.indexOf(firstKept)) : [];
  // A question mark stuck to a stripped word ("lótis?") belongs to what was said.
  const question = /[?¿]/.test(
    items
      .slice(0, firstKept ? items.indexOf(firstKept) : items.length)
      .map((i) => i.raw)
      .join(' '),
  );
  const rest = restItems.map((item) => item.raw).join(' ');
  return { rest: question && rest !== '' ? `${rest}?` : rest, wake: found, verb };
}

function sessionControl(words: readonly string[], wake: WakeLexicon): SessionControl | null {
  const only = (seqs: readonly (readonly string[])[]) =>
    seqs.some((seq) => {
      const rest = words.filter((word) => !wake.sessionFillers.has(word));
      return rest.length === seq.length && seq.every((word, i) => rest[i] === word);
    });
  if (only(wake.stopListening)) return 'stop';
  if (only(wake.pauseListening)) return 'pause';
  return null;
}

const refuse = (reason: WakeReason): WakeParseResult => ({ outcome: 'not_understood', reason });

interface Detailed {
  result: WakeParseResult;
  /** How tap and speak reads what follows the wake form. */
  tap: ParseResult;
}

function parseDetailed(text: string, context: ParseContext, words: WakeWords): Detailed {
  const lexicon = LEXICONS[context.locale];
  const { rest } = stripWakeForm(text, context.locale, words.wake);
  const tap = parseCommand(rest, context);
  const isUnit = (word: string | undefined) =>
    word !== undefined && (Object.hasOwn(lexicon.volumeUnits, word) || lexicon.timeUnits.has(word));
  const tokenized = tokenize(rest, context.locale, isUnit);
  if (tokenized.words.length === 0) return { result: refuse('empty'), tap };
  const control = tokenized.questionMark ? null : sessionControl(tokenized.words, words.wake);
  if (control) return { result: { outcome: 'session', control }, tap };
  return { result: parseCommandStrict(rest, context, { exclude: words.wake.spellings }), tap };
}

/** One recognised sentence after the wake word to a command, a session control, or why nothing is done. */
export function parseWakeCommand(
  text: string,
  context: ParseContext,
  words: WakeWords = committedWakeWords(context.locale),
): WakeParseResult {
  return parseDetailed(text, context, words).result;
}

export interface WakeAlternativesResult {
  result: WakeParseResult;
  /** The alternative that gave the result (null: the list was empty). */
  index: number | null;
  /**
   * Every bottle amount the alternatives name (as tap and speak reads each one), in ml: more than one value means the
   * n-best list disagrees on the amount (tier B, design 51 section 4.3).
   */
  amountsMl: number[];
}

/**
 * The n-best list, best first, to one result: the strict n-best rule (voice/strictParser.ts `decideAlternatives`)
 * over the wake readings. The best alternative decides; a medicine or a negation anywhere, or another alternative that
 * is a different command or a reason to do nothing, refuses.
 */
export function parseWakeAlternatives(
  alternatives: readonly string[],
  context: ParseContext,
  words: WakeWords = committedWakeWords(context.locale),
): WakeAlternativesResult {
  return decideAlternatives(alternatives.map((text) => parseDetailed(text, context, words)));
}
