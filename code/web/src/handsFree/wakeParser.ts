import {
  parseCommand,
  type NotUnderstoodReason,
  type ParseContext,
  type ParseResult,
} from '../voice/commandParser';
import { LEXICONS } from '../voice/lexicon';
import type { SpeechLocale } from '../voice/numberWords';
import { tokenize } from '../voice/tokens';
import { committedWakeWords, wakeKey, type WakeLexicon, type WakeWords } from './wakeLexicon';

/*
 * The parser of the wake word mode (docs/design/51-wake-word.md sections 4.1, 4.4 and 5, step 1): what the command
 * recogniser heard after "lótis" to one command, a session control, or the reason nothing may be done. Pure, no I/O,
 * no clock; the text is dropped by the caller. It is the tap and speak parser (voice/commandParser.ts, unchanged) plus,
 * because a false wake from the TV or the room is worse than a miss:
 * - the wake form ("lótis", "peça ao lótis para", "marque", "anote que") is a filler only at the start;
 * - every other form of the request verbs ("o lótis marcou a fralda") is a report;
 * - a description (a copula "é", "está", "tá", a gerund or participle: "ela está dormindo") is a `state`;
 * - a command never starts with "de", "da", "do"... (`fragment`): that is the rest of "lotes de fralda" on TV;
 * - every word must be a command word (`unknown_word`): names, places, objects, medicines the medicine list lacks;
 * - a bottle needs "mamadeira" or a milk word, so "dei 5 ml" (a dose) is never a bottle (`bottle_word`);
 * - "desfazer" goes only with "isso", "o último registro"... (no subject: "ela desfaz isso" is a statement);
 * - "pare de ouvir" / "pausa a escuta" are session controls (`session`), checked before anything else is logged.
 * Every refusal of the tap parser (negation, question, report, another time, plan, medicine, two commands, unclear
 * number) stays, and wins.
 */

/** Refusals of the wake mode only. */
export type WakeOnlyReason = 'unknown_word' | 'state' | 'bottle_word' | 'fragment';
export type WakeReason = NotUnderstoodReason | WakeOnlyReason;

export type SessionControl = 'stop' | 'pause';

export type WakeParseResult =
  | Exclude<ParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: WakeReason }
  | { outcome: 'session'; control: SessionControl };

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

/** "é" with its accent (the recogniser writes it; normalized it would be "e", "and"). */
const COPULA_E = /(^|[^\p{L}])é($|[^\p{L}])/u;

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

/** The parser's refusals that already say why nothing is logged (they win over the wake checks). */
const isFinalRefusal = (result: ParseResult) =>
  result.outcome === 'not_understood' && result.reason !== 'no_intent' && result.reason !== 'empty';

const refuse = (reason: WakeReason): WakeParseResult => ({ outcome: 'not_understood', reason });

/** The wake-only checks of a result that would do something (a command or a question about the amount). */
function closedVocabulary(
  result: Exclude<ParseResult, { outcome: 'not_understood' }>,
  words: readonly string[],
  numbers: number,
  context: ParseContext,
  { wake, vocabulary }: WakeWords,
): WakeParseResult {
  if (words.some((word) => !vocabulary.has(word))) return refuse('unknown_word');
  const lexicon = LEXICONS[context.locale];
  if (result.outcome === 'command' && result.command.kind === 'undo') {
    if (!words.every((word) => lexicon.undo.has(word) || wake.undoWords.has(word))) {
      return refuse('undo_alone');
    }
  }
  // Two commands said as one: a stop with anything but its own object, or two diapers ("fralda de cocô e fralda de
  // xixi" is never one mixed diaper; "terminou a mamadeira de 120" is never a new bottle).
  const stopWord = words.some((word) => lexicon.bareStop.has(word) || wake.bareStopVerbs.has(word));
  const isStop =
    result.outcome === 'ambiguous' ||
    (result.outcome === 'command' &&
      (result.command.kind === 'nursing_stop' || result.command.kind === 'sleep_end'));
  if (result.outcome !== 'needs_amount' && stopWord && !isStop) return refuse('conflict');
  if (words.filter((word) => lexicon.diaper.has(word)).length > 1) return refuse('conflict');
  // A bare stop needs a stop verb: "pronto", "fim", "done" alone are what anyone says to anyone.
  const bare = words.every((word) => lexicon.fillers.has(word) || lexicon.bareStop.has(word));
  if (isStop && bare && !words.some((word) => wake.bareStopVerbs.has(word))) {
    return refuse('no_intent');
  }
  const bottle =
    (result.outcome === 'command' && result.command.kind === 'bottle') ||
    result.outcome === 'out_of_range';
  if (bottle && numbers > 0 && !words.some((word) => wake.bottleWords.has(word))) {
    return refuse('bottle_word');
  }
  return result;
}

interface Detailed {
  result: WakeParseResult;
  /** The amount the tap parser reads after the wake form (a bottle or an amount out of range), else null. */
  amountMl: number | null;
}

function tapAmount(result: ParseResult): number | null {
  if (result.outcome === 'out_of_range') return result.amountMl;
  if (result.outcome === 'command' && result.command.kind === 'bottle') {
    return result.command.amountMl;
  }
  return null;
}

function parseDetailed(text: string, context: ParseContext, words: WakeWords): Detailed {
  const lexicon = LEXICONS[context.locale];
  const { rest } = stripWakeForm(text, context.locale, words.wake);
  const isUnit = (word: string | undefined) =>
    word !== undefined && (Object.hasOwn(lexicon.volumeUnits, word) || lexicon.timeUnits.has(word));
  const tokenized = tokenize(rest, context.locale, isUnit);
  if (tokenized.words.length === 0) return { result: refuse('empty'), amountMl: null };
  if (words.wake.fragmentStarts.has(tokenized.words[0])) {
    return { result: refuse('fragment'), amountMl: null };
  }
  const control = tokenized.questionMark ? null : sessionControl(tokenized.words, words.wake);
  if (control) return { result: { outcome: 'session', control }, amountMl: null };
  const parsed = parseCommand(rest, context);
  const done = (result: WakeParseResult): Detailed => ({ result, amountMl: tapAmount(parsed) });
  if (isFinalRefusal(parsed)) return done(parsed);
  // The two questions only read: a description in them ("when was the last feed") is not a write.
  const asks = parsed.outcome === 'command' && parsed.command.kind.startsWith('ask_');
  if (!asks && tokenized.words.some((word) => words.wake.requestReports.has(word))) {
    return done(refuse('report'));
  }
  // "mamou" names a feed that went by: with an amount it is a bottle, with anything else a report ("acordou e mamou").
  const pastFeed =
    parsed.outcome === 'command' &&
    !asks &&
    parsed.command.kind !== 'bottle' &&
    tokenized.words.some((word) => lexicon.pastFeed.has(word));
  if (pastFeed) return done(refuse('report'));
  const described =
    !asks &&
    (COPULA_E.test(rest.toLowerCase().normalize('NFC')) ||
      tokenized.words.some((word) => words.wake.states.has(word)));
  if (described) return done(refuse('state'));
  if (parsed.outcome === 'not_understood') return done(parsed);
  const numbers = tokenized.tokens.filter((token) => token.value !== undefined).length;
  const plain = tokenized.tokens
    .filter((token) => token.value === undefined)
    .map((token) => token.text);
  return done(closedVocabulary(parsed, plain, numbers, context, words));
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
   * Every bottle amount the alternatives name (as tap and speak reads each one: a bottle or an amount out of range,
   * whatever the wake checks say), in ml: more than one value means the n-best list disagrees on the amount (tier B,
   * design 51 section 4.3).
   */
  amountsMl: number[];
}

const keepsLooking = (result: WakeParseResult) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'no_intent' || result.reason === 'empty');

/**
 * The n-best list, best first, to one result, as tap and speak walks it (voice/commandParser.ts parseAlternatives):
 * the first alternative that is a command, a session control or a reason to do nothing; only alternatives with no
 * command words at all are skipped. The amounts of every alternative are returned for the tier.
 */
export function parseWakeAlternatives(
  alternatives: readonly string[],
  context: ParseContext,
  words: WakeWords = committedWakeWords(context.locale),
): WakeAlternativesResult {
  const detailed = alternatives.map((text) => parseDetailed(text, context, words));
  const results = detailed.map((d) => d.result);
  const amountsMl = [
    ...new Set(
      detailed.map((d) => d.amountMl).filter((amount): amount is number => amount !== null),
    ),
  ];
  const index = results.findIndex((result) => !keepsLooking(result));
  if (index >= 0) return { result: results[index], index, amountsMl };
  if (results.length === 0) return { result: refuse('empty'), index: null, amountsMl };
  return { result: results[0], index: 0, amountsMl };
}
