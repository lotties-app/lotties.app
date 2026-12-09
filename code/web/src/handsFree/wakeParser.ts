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
  holdsNumberOrDoseVerb,
  parseCommandStrict,
  type StrictParseResult,
  type StrictReason,
} from '../voice/strictParser';
import {
  phraseReading,
  type AppliedPhrases,
  type PhraseReading,
} from '../voice/phrases/phraseReading';
import {
  decideTapAlternatives,
  tapPhrasedReadingOf,
  tapReadingOf,
  type TapWordReason,
} from '../voice/tapParser';
import { tokenize } from '../voice/tokens';
import { committedWakeWords, wakeKey, type WakeLexicon, type WakeWords } from './wakeLexicon';
import { statementShaped } from '../voice/statementShape';
import { pooledIntent } from './wakeIntent';
import { medicationCommandOf } from './wakeMedication';
import { brokenBottle, commonAmountChoice } from './wakeBottle';
import type { UnitSystem } from '../units/system';

/*
 * The parser of the wake word mode (docs/design/51-wake-word.md sections 4.1, 4.4, 5.1 and 16): what the command
 * recogniser heard after the wake word to one command, a session control, or the reason nothing may be done. Pure, no
 * I/O, no clock; the text is dropped by the caller. The wake form ("lótis", "peça ao lótis para", "marque", "anote
 * que"; "Lotties", "ask Lotties to", "can you log", "note that") is a filler only at the start; "pare de ouvir" /
 * "pausa a escuta" / "stop listening" / "pause listening" are session controls; everything else is the strict parser
 * (voice/strictParser.ts: the tap parser, unchanged, plus the refusals a command said without a tap needs), with the
 * wake spellings out of its vocabulary, and its n-best rule (the best alternative decides, any medicine, negation or
 * disagreeing alternative refuses).
 *
 * English reads every alternative exactly as English tap and speak does (voice/tapParser.ts `tapReadingOf`: the strict
 * reading, `englishReading`, then `tapRefusal`) and decides the n-best list by tap and speak's rules
 * (`decideTapAlternatives`: no leniency for an unexplained word, the noise rule). Only the bottle limits differ: where
 * tap and speak refuses a bottle of 20 ml or less, above 300 ml or one the list disagrees on, the wake mode asks for a
 * spoken "yes" (tier B, handsFree/wakeRules.ts). pt-BR keeps the strict reading and n-best rule it had.
 *
 * When the n-best rule refuses only for fragments, near words or a list that says one thing in pieces, the evidence of
 * the whole list is pooled (wakeIntent.ts, design 51 section 18): a question it reads is answered, a write it reads is
 * `loose` and always asks for a spoken "sim"; an exact strict match is never changed by it.
 *
 * pt-BR bottles (wakeBottle.ts, design 51 section 18.9): a complete bottle with only broken pieces of itself under it
 * ("mamadeira de cento e vinte e", "mamadeira cinco e vinte") is read `loose`; complete readings that disagree on the
 * amount ask about the one common amount among them when the best one's is not common.
 *
 * A medicine (design 51 section 18.7): the strict rule refuses every medicine word (`medication`); only when every
 * alternative says exactly one of the wake mode's medicine sentences (wakeMedication.ts: "dei o remédio", "tem algum
 * remédio para dar"...) is that refusal replaced by the medicine command, never by the pooled reading (it vetoes every
 * medicine word), and a dose is always asked about first (wakeRules.ts).
 */

export type WakeReason = NotUnderstoodReason | StrictReason | TapWordReason;

export type SessionControl = 'stop' | 'pause';

export type WakeParseResult =
  | Exclude<StrictParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: WakeReason }
  | { outcome: 'session'; control: SessionControl };

interface Item {
  raw: string;
  key: string;
}

export interface StrippedWake {
  /** What follows the wake form, as the recogniser wrote it. */
  rest: string;
  /** A spelling of the wake word was at the start. */
  wake: boolean;
  /** A request verb was at the start ("marque", "peça ao lótis para anotar", "can you log"). */
  verb: boolean;
}

const startsWith = (keys: readonly string[], at: number, words: readonly string[]) =>
  words.length > 0 && words.every((word, offset) => keys[at + offset] === word);

/** How many words of the wake word stand at `at`: a spelling (1), a wake phrase of several words, or none (0). */
function wakeWordAt(keys: readonly string[], at: number, wake: WakeLexicon): number {
  if (wake.spellings.has(keys[at] ?? '')) return 1;
  return wake.sequences.find((words) => startsWith(keys, at, words))?.length ?? 0;
}

/** How many words a request verb takes at `at`: "para" / "to" + an infinitive (2), a request verb (1), or none (0). */
function verbAt(keys: readonly string[], at: number, wake: WakeLexicon): number {
  if (wake.linkers.has(keys[at] ?? '') && wake.infinitives.has(keys[at + 1] ?? '')) return 2;
  return wake.verbs.has(keys[at] ?? '') ? 1 : 0;
}

/** Where the polite words at `at` end ("can you", "please"), whether or not a request verb follows. */
function afterPolite(keys: readonly string[], at: number, wake: WakeLexicon): number {
  const ask = wake.politeAsks.find((form) => startsWith(keys, at, form));
  const next = at + (ask?.length ?? 0);
  return wake.politeWords.has(keys[next] ?? '') ? next + 1 : next;
}

/**
 * Strips the wake form at the start only: [opener] [ask form] spelling(s), then (English) "can you" / "please" only
 * right before a request verb, then "para"/"pra"/"to" + an infinitive request verb or a request verb, then "que" /
 * "that". Anything later stays (a spelling after the start is not a command word).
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
      (form) => startsWith(keys, from, form) && wakeWordAt(keys, from + form.length, wake) > 0,
    );
  const opener = wake.openers.has(keys[0] ?? '');
  if (opener && (askAt(1) || wakeWordAt(keys, 1, wake) > 0)) at = 1;
  const ask = askAt(at);
  if (ask) at += ask.length;
  for (let n = wakeWordAt(keys, at, wake); n > 0; n = wakeWordAt(keys, at, wake)) {
    at += n;
    found = true;
  }
  const polite = afterPolite(keys, at, wake);
  const verbWords = verbAt(keys, polite, wake);
  const verb = verbWords > 0;
  if (verb) at = polite + verbWords;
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
  /** What follows the wake form (the noise rule of the English n-best list reads it). */
  text: string;
  /** Worded as a statement that could be a question without its mark (voice/statementShape.ts). */
  statement: boolean;
  /** The voice phrase that read the words (design 53 section 2.5), and the built-in reading it replaced. */
  phrase?: { reading: PhraseReading; builtIn: WakeParseResult };
}

/** The command reading of what follows the wake form: strict; English also through tap and speak's English rules. */
function commandReading(rest: string, context: ParseContext, words: WakeWords): WakeParseResult {
  const strict = parseCommandStrict(rest, context, { exclude: words.wake.spellings });
  if (context.locale !== 'en') return strict;
  // tapReadingOf never refuses for a bottle limit (that is parseTapAlternatives over the list): here those are tier B.
  return tapReadingOf(rest, strict, context);
}

/**
 * `commandReading` with the voice phrases a phone kept (docs/design/53-voice-synonym-catalog.md section 2.5): only a
 * teachable refusal of the built-in reading is read by a phrase; English through tap and speak's reading.
 */
function phrasedReading(
  rest: string,
  context: ParseContext,
  words: WakeWords,
  phrases: AppliedPhrases,
): { result: WakeParseResult; phrase: PhraseReading | null } {
  const strict = parseCommandStrict(rest, context, { exclude: words.wake.spellings });
  if (context.locale === 'en') return tapPhrasedReadingOf(rest, strict, context, phrases);
  const phrase = phraseReading(rest, strict, phrases, context);
  return phrase ? { result: phrase.result, phrase } : { result: strict, phrase: null };
}

function parseDetailed(
  text: string,
  context: ParseContext,
  words: WakeWords,
  phrases: AppliedPhrases | null = null,
): Detailed {
  const lexicon = LEXICONS[context.locale];
  const { rest, verb } = stripWakeForm(text, context.locale, words.wake);
  const tap = parseCommand(rest, context);
  const statement = statementShaped(rest, context.locale, verb);
  const isUnit = (word: string | undefined) =>
    word !== undefined && (Object.hasOwn(lexicon.volumeUnits, word) || lexicon.timeUnits.has(word));
  const tokenized = tokenize(rest, context.locale, isUnit);
  if (tokenized.words.length === 0) return { result: refuse('empty'), tap, text: rest, statement };
  // Recognisers rarely write "?" (Vosk never): the mark refuses when present, `statement` covers its absence.
  const control = tokenized.questionMark ? null : sessionControl(tokenized.words, words.wake);
  if (control) return { result: { outcome: 'session', control }, tap, text: rest, statement };
  if (phrases === null) {
    return { result: commandReading(rest, context, words), tap, text: rest, statement };
  }
  const read = phrasedReading(rest, context, words, phrases);
  if (read.phrase === null) return { result: read.result, tap, text: rest, statement };
  const builtIn = commandReading(rest, context, words);
  // A phrase's bottle amount counts in the n-best amounts as a built-in one does.
  const phrase = { reading: read.phrase, builtIn };
  return { result: read.result, tap: read.phrase.result, text: rest, statement, phrase };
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
  /**
   * Some alternative is worded as a statement that could be a question by intonation ("ela dormiu", "she woke up"):
   * a write then needs a spoken "sim" (tier B `may_be_question`, voice/statementShape.ts).
   */
  statement: boolean;
  /**
   * The command was read by pooling the evidence of the whole list (wakeIntent.ts) or, pt-BR, as a bottle over broken
   * pieces of itself (wakeBottle.ts rule A), not by the strict n-best rule: a write then always needs a spoken "sim"
   * (tier B `heard_loosely`); a question is answered.
   */
  loose: boolean;
  /**
   * Some alternative was read through a voice phrase that writes and is not trusted yet (design 53 section 2.5): a
   * write then needs a spoken "sim" (tier B `added_phrase`). Present only when true.
   */
  addedPhrase?: true;
}

/** Strict refusals of the whole list that the pooled reading may look past (design 51 section 18). */
const POOLABLE: ReadonlySet<string> = new Set([
  'alternatives_disagree',
  'fragment',
  'unknown_word',
  'no_intent',
  'question',
  'cut_short',
]);

const junk = (result: ParseResult) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'no_intent' || result.reason === 'empty');

/**
 * pt-BR: the strict n-best rule, then (fix round 2 of docs/design/49b section 3c) a later alternative the parser v0
 * reads no command in but that holds a number or a dose verb is a sentence of its own, not noise, and refuses a command
 * (["mamadeira de 120", "madeira de 2 metros"] wrote the bottle at tier A): tap and speak's noise rule, its number part.
 */
function withoutNumberNoise(read: readonly Detailed[]) {
  const decided = decideAlternatives(read);
  if (decided.result.outcome !== 'command') return decided;
  const sentence = read.findIndex(
    (alt, i) => i > 0 && junk(alt.tap) && holdsNumberOrDoseVerb(alt.text, 'pt-BR'),
  );
  if (sentence < 0) return decided;
  return { ...decided, result: refuse('alternatives_disagree'), index: sentence };
}

/**
 * pt-BR: `withoutNumberNoise`, then the two bottle rules of wakeBottle.ts (design 51 section 18.9): a list refused
 * only for broken pieces of the best bottle reads that bottle `loose` (always asked first), and a bottle whose
 * complete readings disagree on the amount may be asked about with the one common amount among them.
 */
function decidePortuguese(read: readonly Detailed[], units: UnitSystem, words: WakeWords) {
  const decided = withoutNumberNoise(read);
  const alternatives = read.map((r) => ({ ...r, phrased: r.phrase !== undefined }));
  const disagree =
    decided.result.outcome === 'not_understood' &&
    decided.result.reason === 'alternatives_disagree';
  const broken = disagree ? brokenBottle(alternatives, words.wake.spellings) : null;
  const chosen = broken
    ? {
        ...decided,
        result: { outcome: 'command' as const, command: broken },
        index: 0,
        loose: true,
      }
    : { ...decided, loose: false };
  const { result } = chosen;
  if (result.outcome !== 'command' || result.command.kind !== 'bottle') return chosen;
  const common = commonAmountChoice(alternatives, result.command, units);
  if (!common) return chosen;
  return {
    ...chosen,
    result: { outcome: 'command' as const, command: common.command },
    index: common.index,
  };
}

/**
 * The n-best list, best first, to one result: the strict n-best rule (voice/strictParser.ts `decideAlternatives`)
 * over the wake readings, with pt-BR's bottle rules (`decidePortuguese`); English by tap and speak's n-best rules
 * (`decideTapAlternatives`). The best alternative decides; a medicine or a negation anywhere, or another alternative
 * that is a different command or a reason to do nothing, refuses.
 */
export function parseWakeAlternatives(
  alternatives: readonly string[],
  context: ParseContext,
  words: WakeWords = committedWakeWords(context.locale),
  phrases: AppliedPhrases | null = null,
): WakeAlternativesResult {
  const read = alternatives.map((text) => parseDetailed(text, context, words, phrases));
  const decided = {
    ...(context.locale === 'en'
      ? { ...decideTapAlternatives(read, 'en'), loose: false }
      : decidePortuguese(read, context.units, words)),
    ...(read.some((r) => r.phrase?.reading.addedPhrase) ? { addedPhrase: true as const } : {}),
  };
  const statement = read.some((reading) => reading.statement);
  const strict = decided.result as WakeParseResult;
  if (strict.outcome === 'not_understood' && strict.reason === 'medication') {
    const medicine = medicationCommandOf(
      read.map((reading) => reading.text),
      context.locale,
    );
    if (medicine) {
      const result: WakeParseResult = { outcome: 'command', command: medicine };
      return { ...decided, result, index: 0, statement, loose: false };
    }
  }
  if (strict.outcome !== 'not_understood' || !POOLABLE.has(strict.reason)) {
    return { ...decided, result: strict, statement };
  }
  // The pooled reading never uses phrases (design 53 section 2.5 point 4): it reads the built-in readings.
  const builtIn = read.map((r) => (r.phrase ? { ...r, result: r.phrase.builtIn } : r));
  const pooled = pooledIntent(builtIn, context.locale, words.wake.spellings, (text) =>
    commandReading(text, context, words),
  );
  if (!pooled) return { ...decided, result: strict, statement, loose: false };
  const result: WakeParseResult = { outcome: 'command', command: pooled.command };
  return { ...decided, result, index: pooled.index, statement, loose: true };
}
