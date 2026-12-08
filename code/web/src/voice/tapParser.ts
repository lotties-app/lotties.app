import {
  isReadOnlyCommand,
  parseCommand,
  READ_ONLY_KINDS,
  type NotUnderstoodReason,
  type ParseContext,
  type ParseResult,
} from './commandParser';
import { LEXICONS } from './lexicon';
import type { SpeechLocale } from './numberWords';
import {
  BOTTLE_ASK_ABOVE_ML,
  BOTTLE_ASK_UP_TO_ML,
  decideAlternatives,
  holdsNumberOrDoseVerb,
  parseCommandStrict,
  tokenized,
  type Alternative,
  type Decidable,
  type Decided,
  type StrictParseResult,
  type StrictReason,
} from './strictParser';
import { statementShaped } from './statementShape';
import { strictWords } from './strictLexicon';
import { FORMULA } from './tokens';
import { phraseReading, type AppliedPhrases, type PhraseReading } from './phrases/phraseReading';
import { mlToFlOz } from '../units/convert';
import type { UnitSystem } from '../units/system';

/*
 * How tap and speak reads what the phone heard (docs/design/49b-hands-free-logging.md section 3a): the strict parser
 * (voice/strictParser.ts, the wake word mode's rules without the wake form) over the n-best list, plus what the wake
 * mode would only write after a spoken "sim" (design 51 section 4.3, tier B). Tap and speak has no spoken confirmation,
 * so it refuses those instead: a bottle of 20 ml or less or above 300 ml, a list that names more than one amount, and a
 * command that writes worded as a statement that could be a question (`may_be_question`, section 3c).
 * The runner (`understand`, handsFree/handsFreeRules.ts) and the guided test (voiceLab/labModel.ts) both read it, so
 * the test shows what the real mode would do. Pure, no I/O.
 *
 * Each alternative also gets the rules of tap and speak on top of the strict ones (`tapRefusal`, fix round 1):
 * - `report`: a comment on how much or how well ("fez muito xixi", "she pooped a lot") or about the day ("hoje",
 *   "today") on any command that writes, not only on a sleep;
 * - `cut_short`: the sentence ends on a connector, a preposition or an article ("mamadeira de 120 com", "bottle of 120
 *   of"): the recogniser may have cut it before the word that mattered, a medicine's name among them;
 * - `formula_dose`: a dose verb with "fórmula", no bottle or milk word and an amount of 30 ml or less or none ("dei 30
 *   da fórmula": a compounded medicine is also a "fórmula"); "deu 120 de fórmula" and "mamadeira de 90 de fórmula" write;
 * - `question`: "já" (or "yet"): "ela já acordou" is asked without the question mark, and so is "she woke up right";
 * - `instruction`: an order to someone else to change a diaper ("troca a fralda de cocô", "trocar a fralda",
 *   "change the dirty diaper"); what was done ("troquei a fralda de xixi", "changed a wet diaper", "troca de fralda")
 *   still writes.
 *
 * Over the n-best list it is stricter than the wake mode: an alternative with a word nobody explained agrees only when
 * it holds no command at all, and an alternative without command words is noise only when it holds no number, no dose
 * verb and at most `NOISE_MAX_UNKNOWN` word outside the closed vocabulary ("hmm", "zorvatex"); anything longer ("usei
 * <a name> no nariz", "passei <a name>") is a sentence of its own and refuses the list.
 */

/** The bottle rules of tap and speak: what the wake mode asks about, refused. */
export type TapBottleReason = 'small_bottle' | 'large_bottle' | 'amounts_disagree';

/** The reasons only tap and speak gives (`tapRefusal`). */
export type TapWordReason = 'cut_short' | 'formula_dose' | 'instruction';

/**
 * A command that writes, worded as a statement that could be a question asked by intonation ("ela dormiu", "she woke
 * up"): the wake mode asks for a spoken "sim" first (tier B `may_be_question`), tap and speak refuses (section 3c).
 */
export type TapQuestionReason = 'may_be_question';

/** Every reason tap and speak gives for writing nothing (each has a sentence in `voiceLab.reason.*`). */
export type TapReason =
  NotUnderstoodReason | StrictReason | TapBottleReason | TapWordReason | TapQuestionReason;

export type TapParseResult =
  | Exclude<ParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: TapReason };

export interface TapReading {
  result: TapParseResult;
  /** The alternative the result came from (null: the list was empty). */
  index: number | null;
  /** Every alternative named the same bottle amount, or none (tap reading). */
  amountsAgree: boolean;
  /**
   * Some alternative of the list is worded as a statement that could be a question by intonation
   * (voice/statementShape.ts): a command that writes is then refused (`may_be_question`), and the plan check
   * (handsFree/tapRules.ts `tapGate`) reads it again.
   */
  statement: boolean;
  /**
   * Some alternative was read through a voice phrase that writes and is not trusted yet (design 53 section 2.5): the
   * plan check reads it (tier B `added_phrase`, refused by tap and speak). Present only when true.
   */
  addedPhrase?: true;
}

/** An alternative without command words is noise with at most this many words outside the closed vocabulary. */
export const NOISE_MAX_UNKNOWN = 1;

interface TapWords {
  /** About the day, not a moment: a report ("hoje"). */
  today: ReadonlySet<string>;
  /** A sentence never ends on these: it was cut short. */
  dangling: ReadonlySet<string>;
  /** "Already" asked without a question mark. */
  already: ReadonlySet<string>;
  /** A question tag at the end ("..., right"). */
  tags: ReadonlySet<string>;
  /** Bottle words besides milk ones (a "fórmula" said with a dose verb needs one, or "leite" / "milk"). */
  bottle: ReadonlySet<string>;
  milk: RegExp;
}

const set = (...words: string[]): ReadonlySet<string> => new Set(words);

const TAP_WORDS: Readonly<Record<SpeechLocale, TapWords>> = {
  'pt-BR': {
    today: set('hoje'),
    dangling: set(
      ...['de', 'da', 'do', 'das', 'dos', 'com', 'e', 'o', 'a', 'os', 'as', 'um', 'uma'],
      ...['no', 'na', 'nos', 'nas', 'em', 'num', 'numa', 'pra', 'pro', 'para', 'por', 'pelo'],
      ...['pela', 'que', 'mais', 'daquele', 'daquela'],
    ),
    already: set('ja'),
    tags: set(),
    bottle: set('mamadeira', 'mamadeiras', 'mamadeirinha'),
    milk: /\bleite\b/,
  },
  en: {
    today: set('today', 'tonight'),
    dangling: set(
      ...['of', 'with', 'and', 'the', 'a', 'an', 'to', 'for', 'in', 'on', 'at', 'plus', 'some'],
      ...['from', 'her', 'his', 'my', 'more'],
    ),
    already: set('yet'),
    tags: set('right', 'huh'),
    bottle: set('bottle', 'bottles'),
    milk: /\bmilk\b/,
  },
};

/** The commands that only read: worded as a statement they still answer ("quanto leite ela tomou hoje"). */
const READS_ONLY: ReadonlySet<string> = READ_ONLY_KINDS;

const LOGGING = new Set([
  'bottle',
  'nursing_start',
  'nursing_stop',
  'sleep_start',
  'sleep_end',
  'diaper',
]);

const EN_ORDER_VERBS: ReadonlySet<string> = new Set(['feed', 'nurse', 'breastfeed', 'give']);
const EN_OBJECTS: ReadonlySet<string> = new Set(['her', 'him', 'them', 'baby']);

/** "troca a fralda", "trocar", "change the diaper": an order to someone, not what was done. */
function instruction(words: readonly string[], locale: SpeechLocale): boolean {
  if (locale === 'en') {
    const diaper = LEXICONS.en.diaper;
    // "change the diaper", "feed her on the right": an order to someone (a partner), not what was done.
    return words.some(
      (w, i) =>
        (w === 'change' && !diaper.has(words[i - 1] ?? '')) ||
        (EN_ORDER_VERBS.has(w) && EN_OBJECTS.has(words[i + 1] ?? '')),
    );
  }
  // "troca" is also the noun: "troca de fralda" is what was done.
  return words.some(
    (w, i) =>
      w === 'troque' ||
      w === 'trocar' ||
      w === 'troquem' ||
      (w === 'troca' && words[i + 1] !== 'de'),
  );
}

/** Why tap and speak refuses an alternative the strict parser read as a command (or an amount question), or null. */
export function tapRefusal(
  text: string,
  result: StrictParseResult,
  locale: SpeechLocale,
): TapWordReason | NotUnderstoodReason | null {
  if (result.outcome === 'not_understood') return null;
  const words = tokenized(text, locale).words;
  const tap = TAP_WORDS[locale];
  const last = words[words.length - 1];
  if (last !== undefined && tap.dangling.has(last)) return 'cut_short';
  // "bottle of 1.20": a decimal with two digits or more and no unit is how a recogniser may write "one twenty"; "4.5",
  // "0.25 liters" and "1,000" are not.
  if (locale === 'en' && unitlessDecimal(text)) return 'invalid_number';
  const command = result.outcome === 'command' ? result.command : null;
  if (command !== null && isReadOnlyCommand(command)) return null;
  if (words.some((w) => tap.already.has(w))) return 'question';
  // "she woke up right": a question tag, unless it is the side of a breastfeed.
  if (last !== undefined && tap.tags.has(last) && command?.kind !== 'nursing_start')
    return 'question';
  if (instruction(words, locale)) return 'instruction';
  // "120 ml of formula left" says what remains, not a feed ("left" is in the vocabulary as a side).
  if (locale === 'en' && command?.kind === 'bottle' && words.includes('left')) return 'report';
  const lexicon = LEXICONS[locale];
  const logging = command === null || LOGGING.has(command.kind);
  // "direito" is a side; "bem" right before "molhada" / "suja" says how the diaper is ("fralda bem molhada").
  const intensifies = (i: number) =>
    lexicon.wetWithDiaper.has(words[i + 1] ?? '') ||
    lexicon.dirtyWithDiaper.has(words[i + 1] ?? '');
  const comment = words.some(
    (w, i) => tap.today.has(w) || (lexicon.quality.has(w) && w !== 'direito' && !intensifies(i)),
  );
  if (logging && comment) return 'report';
  const doseVerb = words.some((w) => strictWords(locale).doseVerbs.has(w));
  const bottleWord = words.some((w) => tap.bottle.has(w)) || tap.milk.test(normalized(text));
  // Only a small amount or none: "deu 120 de fórmula" is how people log a formula bottle (orchestrator, fix round 2).
  if (doseVerb && words.includes(FORMULA) && !bottleWord && smallOrNoAmount(result)) {
    return 'formula_dose';
  }
  return null;
}

/** A "fórmula" said with a dose verb is a dose up to this amount (1 fl oz counts as small). */
export const FORMULA_DOSE_UP_TO_ML = 30;

function smallOrNoAmount(result: StrictParseResult): boolean {
  if (result.outcome === 'out_of_range') return result.amountMl <= FORMULA_DOSE_UP_TO_ML;
  if (result.outcome === 'command' && result.command.kind === 'bottle') {
    return result.command.amountMl <= FORMULA_DOSE_UP_TO_ML;
  }
  return true;
}

const normalized = (text: string) => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');

/** The words of `text` outside the closed vocabulary (numbers aside). */
function unknownWords(text: string, locale: SpeechLocale): number {
  const vocabulary = strictWords(locale).vocabulary;
  return tokenized(text, locale).tokens.filter(
    (token) => token.value === undefined && !vocabulary.has(token.text),
  ).length;
}

const refuse = (reason: TapReason): TapParseResult => ({ outcome: 'not_understood', reason });

function unitlessDecimal(text: string): boolean {
  const t = tokenized(text, 'en');
  return t.tokens.some(
    (token, i) =>
      token.value !== undefined &&
      /^\d+[.,]\d{2,}$/.test(token.text) &&
      !/^\d+[.,]\d{3}$/.test(token.text) &&
      !Object.hasOwn(LEXICONS.en.volumeUnits, t.tokens[i + 1]?.text ?? ''),
  );
}

/** A volume in fluid ounces as the screen shows it (one decimal, units/format.ts `formatVolume`). */
const shownOz = (ml: number) => Math.round(mlToFlOz(ml) * 10) / 10;

/**
 * Why a bottle of `amountMl` is not written at once, or null when it may be. In US units the limits are compared as
 * the sentence shows them (0.7 fl oz or less, more than 10.1 fl oz), so what it says is what it does.
 */
export function bottleAmountRefusal(
  amountMl: number,
  units: UnitSystem = 'metric',
): TapBottleReason | null {
  if (amountMl <= BOTTLE_ASK_UP_TO_ML) return 'small_bottle';
  if (amountMl > BOTTLE_ASK_ABOVE_ML) return 'large_bottle';
  if (units === 'us' && shownOz(amountMl) <= shownOz(BOTTLE_ASK_UP_TO_ML)) return 'small_bottle';
  if (units === 'us' && shownOz(amountMl) > shownOz(BOTTLE_ASK_ABOVE_ML)) return 'large_bottle';
  return null;
}

/** English feed verbs that, with a volume unit, say a bottle was drunk ("she had 4 ounces"). */
const EN_FEED_VERBS: ReadonlySet<string> = new Set([
  'drank',
  'drunk',
  'had',
  'took',
  'fed',
  'finished',
]);
const EN_OUNCES: ReadonlySet<string> = new Set(['oz', 'ozs', 'ounce', 'ounces']);
const EN_UNDO_PHRASES: readonly (readonly string[])[] = [
  ['cancel', 'that'],
  ['scratch', 'that'],
];
/** Above a dose: "she took 1 ounce" (30 ml) or "she had 5 ml" never reads as a bottle without the word. */
export const EN_FEED_ABOVE_ML = 30;

/**
 * English tap and speak only (pt-BR and the wake mode keep the strict reading): what the strict parser refuses that is
 * how English speakers log a bottle or an undo.
 * - "cancel that", "scratch that" said alone are "undo" (the same guarded undo);
 * - a bottle said without the word "bottle" or "milk" ("she drank 90 ml", "she had 4 ounces", "fed 100 ml"): a feed
 *   verb (`EN_FEED_VERBS`, "gave" is not one) and exactly one number with a volume unit right after it; or the number
 *   and an ounce unit alone ("four ounce"); every word of the closed vocabulary; above 30 ml and at most 300 ml;
 * - "she finished a 150 ml bottle": "finished" with the word "bottle" and its amount is the bottle, not a stop.
 * A medicine, a dose word, an unknown word, a state or anything the strict parser refuses for another reason stays
 * refused; the rules of `tapRefusal` and the bottle limits apply after this.
 */
export function englishReading(
  text: string,
  strict: StrictParseResult,
  context: ParseContext,
): StrictParseResult {
  if (context.locale !== 'en') return strict;
  const t = tokenized(text, 'en');
  if (
    EN_UNDO_PHRASES.some((p) => p.length === t.words.length && p.every((w, i) => t.words[i] === w))
  ) {
    return { outcome: 'command', command: { kind: 'undo' } };
  }
  if (strict.outcome !== 'not_understood') return strict;
  if (strict.reason !== 'bottle_word' && strict.reason !== 'conflict') return strict;
  const tap = parseCommand(text, context);
  if (tap.outcome !== 'command' || tap.command.kind !== 'bottle') return strict;
  const words = strictWords('en');
  const lexicon = LEXICONS.en;
  const plain = t.tokens.filter((token) => token.value === undefined).map((token) => token.text);
  if (!plain.every((w) => words.vocabulary.has(w) || EN_FEED_VERBS.has(w))) return strict;
  const numbers = t.tokens.flatMap((token, i) => (token.value === undefined ? [] : [i]));
  const unit = numbers.length === 1 ? t.tokens[numbers[0] + 1]?.text : undefined;
  if (unit === undefined || !Object.hasOwn(lexicon.volumeUnits, unit)) return strict;
  const amount = tap.command.amountMl;
  if (amount <= EN_FEED_ABOVE_ML || amount > BOTTLE_ASK_ABOVE_ML) return strict;
  const verb = plain.some((w) => EN_FEED_VERBS.has(w));
  if (strict.reason === 'conflict') {
    const stops = plain.filter((w) => lexicon.stop.has(w) || lexicon.bareStop.has(w));
    const finishedBottle =
      stops.every((w) => w === 'finished') && plain.some((w) => lexicon.bottle.has(w));
    return stops.length > 0 && finishedBottle ? tap : strict;
  }
  const ouncesAlone = plain.length === 1 && EN_OUNCES.has(unit);
  return verb || ouncesAlone ? tap : strict;
}

const noCommandWords = (result: Decidable) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'no_intent' || result.reason === 'empty');

/** An alternative without command words that is still a sentence: a number, a dose verb or unexplained words. */
const notNoise = (text: string, locale: SpeechLocale) =>
  holdsNumberOrDoseVerb(text, locale) || unknownWords(text, locale) > NOISE_MAX_UNKNOWN;

/**
 * One alternative as tap and speak reads it, from its strict reading (`parseCommandStrict`): English's own reading
 * (`englishReading`), then the rules of tap and speak (`tapRefusal`). The English wake word mode reads every
 * alternative through this too (handsFree/wakeParser.ts, design 51 section 16), so both modes refuse the same words.
 */
export function tapReadingOf(
  text: string,
  strict: StrictParseResult,
  context: ParseContext,
  phrases: AppliedPhrases | null = null,
): TapAlternativeResult {
  return tapPhrasedReadingOf(text, strict, context, phrases).result;
}

/** `tapReadingOf` with the phrase that read the words, if any (null without a list: the built-in reading). */
export interface TapPhrasedReading {
  result: TapAlternativeResult;
  phrase: PhraseReading | null;
}

/**
 * `tapReadingOf` with the voice phrases a phone kept (docs/design/53-voice-synonym-catalog.md section 2.5): the
 * built-in reading first; only when it is `not_understood` with a reason the matched entry may teach does the phrase
 * read the words (voice/phrases/phraseReading.ts), and tap and speak's word rules (`tapRefusal`) then read the phrase's
 * result as they read a built-in one. Without a list (the default) this is the built-in reading.
 */
export function tapPhrasedReadingOf(
  text: string,
  strict: StrictParseResult,
  context: ParseContext,
  phrases: AppliedPhrases | null,
): TapPhrasedReading {
  const read = englishReading(text, strict, context);
  const tapReason = tapRefusal(text, read, context.locale);
  const builtIn: TapAlternativeResult = tapReason
    ? { outcome: 'not_understood', reason: tapReason }
    : read;
  const phrase = phraseReading(text, builtIn, phrases, context);
  if (phrase === null) return { result: builtIn, phrase: null };
  const again = tapRefusal(text, phrase.result, context.locale);
  if (again) return { result: { outcome: 'not_understood', reason: again }, phrase: null };
  return { result: phrase.result, phrase };
}

/** One alternative read by `tapReadingOf`: never a bottle limit (those are decided over the whole list). */
export type TapAlternativeResult =
  | Exclude<StrictParseResult, { outcome: 'not_understood' }>
  | {
      outcome: 'not_understood';
      reason: NotUnderstoodReason | StrictReason | TapWordReason;
    };

/** An alternative with the words it was read from (what follows the wake form, in the wake mode). */
export type ReadAlternative<R extends Decidable> = Alternative<R> & { text: string };

/**
 * The n-best rules of tap and speak, before the bottle limits: the strict n-best rule without its leniency for a word
 * nobody explained (`unknownWithSameCommand: false`), then the noise rule: a later alternative without command words
 * that is still a sentence (a number, a dose verb, more than `NOISE_MAX_UNKNOWN` unexplained words) refuses a command.
 * Shared with the English wake word mode, which asks for a spoken "yes" where tap and speak refuses a bottle.
 */
export function decideTapAlternatives<R extends Decidable>(
  read: readonly ReadAlternative<R>[],
  locale: SpeechLocale,
): Decided<R> {
  const decided = decideAlternatives(read, { unknownWithSameCommand: false });
  if (decided.result.outcome !== 'command') return decided;
  const sentence = read.findIndex(
    (alt, i) => i > 0 && noCommandWords(alt.result) && notNoise(alt.text, locale),
  );
  if (sentence > 0) {
    const disagree: StrictParseResult = {
      outcome: 'not_understood',
      reason: 'alternatives_disagree',
    };
    return { ...decided, result: disagree, index: sentence };
  }
  return decided;
}

/** The first word of `text` reads as a number ("120", "cento e vinte", "210ml"). */
const startsWithNumber = (text: string) => tokenized(text, 'pt-BR').tokens[0]?.value !== undefined;

/**
 * An iPhone mishearing of a bottle (pt-BR, docs/design/49b section 3c, owner approved): "madeira de" right before a
 * number is "mamadeira de" ("Madeira de 210", "A madeira de 100 de leite materno"); "madeira" anywhere else stays a word
 * no command has ("cadeira de 120", "comprei madeira de 2 metros", "a madeira de 100 reais" log nothing). Tap and speak
 * only (fix round 1): the wake mode's n-best rule lets an alternative with an unexplained word agree when the parser v0
 * reads the same command in it, so there ["madeira de 120", "comprei madeira de 120"] would write; its Vosk grammar
 * never holds "madeira" anyway. Every rule of tap and speak reads the result.
 */
export function tapHeard(text: string, locale: SpeechLocale): string {
  if (locale !== 'pt-BR') return text;
  return text.replace(
    /(^|[^\p{L}])(madeira)(?=\s+de\s+(\S+))/giu,
    (whole: string, before: string, _word: string, next: string) =>
      startsWithNumber(next) ? `${before}mamadeira` : whole,
  );
}

/**
 * The n-best list, best first, to one result: the strict rules and the rules of tap and speak on every alternative
 * (a medicine, a negation or a disagreeing alternative anywhere refuses, the best alternative is never skipped), the
 * noise rule above, the question rule, then the bottle rules.
 *
 * The question rule (docs/design/49b section 3c): recognisers often write no "?" (an iPhone in pt-BR wrote none for
 * three questions), so a command that writes is refused (`may_be_question`) when any alternative of the list is worded
 * as a statement (voice/statementShape.ts `statementShaped`, the wake mode's rule: a finite past verb, a subject, "já" /
 * "already" / "just"). Tap and speak has no spoken "sim" to ask with, so where the wake mode asks it refuses; noun
 * forms and imperatives ("fralda de xixi", "fim do sono", "stop nursing", "asleep") still write. Only the two
 * questions, which write nothing, answer.
 */
export function parseTapAlternatives(
  heard: readonly string[],
  context: ParseContext,
  phrases: AppliedPhrases | null = null,
): TapReading {
  const alternatives = heard.map((text) => tapHeard(text, context.locale));
  const read = alternatives.map((text) => {
    const phrased = tapPhrasedReadingOf(text, parseCommandStrict(text, context), context, phrases);
    // A phrase's bottle amount counts in the n-best amounts as a built-in one does.
    return {
      text,
      result: phrased.result,
      tap: phrased.phrase?.result ?? parseCommand(text, context),
      phrase: phrased.phrase,
    };
  });
  const decided = decideTapAlternatives(read, context.locale);
  const { index } = decided;
  const result: TapParseResult = decided.result;
  const amountsAgree = decided.amountsMl.length <= 1;
  const statement = alternatives.some((text) => statementShaped(text, context.locale, false));
  const added = read.some((alt) => alt.phrase?.addedPhrase === true);
  const answer = (r: TapParseResult): TapReading => ({
    result: r,
    index,
    amountsAgree,
    statement,
    ...(added ? { addedPhrase: true as const } : {}),
  });
  if (result.outcome !== 'command') return answer(result);
  if (statement && !READS_ONLY.has(result.command.kind)) return answer(refuse('may_be_question'));
  if (result.command.kind !== 'bottle') return answer(result);
  if (!amountsAgree) return answer(refuse('amounts_disagree'));
  // In ounces (said, or a bare number in US units) the limits are compared as the screen says them in fluid ounces.
  const units = LEXICONS[context.locale].volumeUnits;
  const said = tokenized(read[index ?? 0].text, context.locale)
    .words.filter((w) => Object.hasOwn(units, w))
    .map((w) => units[w]);
  const ounces = said.includes('oz') || (said.length === 0 && context.units === 'us');
  const amount = bottleAmountRefusal(result.command.amountMl, ounces ? 'us' : 'metric');
  return answer(amount ? refuse(amount) : result);
}
