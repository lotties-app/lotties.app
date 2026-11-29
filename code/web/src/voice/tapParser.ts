import {
  parseCommand,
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
  type StrictParseResult,
  type StrictReason,
} from './strictParser';
import { strictWords } from './strictLexicon';
import { FORMULA } from './tokens';

/*
 * How tap and speak reads what the phone heard (docs/design/49b-hands-free-logging.md section 3a): the strict parser
 * (voice/strictParser.ts, the wake word mode's rules without the wake form) over the n-best list, plus what the wake
 * mode would only write after a spoken "sim" (design 51 section 4.3, tier B). Tap and speak has no spoken confirmation,
 * so it refuses those instead: a bottle of 20 ml or less or above 300 ml, and a list that names more than one amount.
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

/** Every reason tap and speak gives for writing nothing (each has a sentence in `voiceLab.reason.*`). */
export type TapReason = NotUnderstoodReason | StrictReason | TapBottleReason | TapWordReason;

export type TapParseResult =
  | Exclude<ParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: TapReason };

export interface TapReading {
  result: TapParseResult;
  /** The alternative the result came from (null: the list was empty). */
  index: number | null;
  /** Every alternative named the same bottle amount, or none (tap reading). */
  amountsAgree: boolean;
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

const LOGGING = new Set([
  'bottle',
  'nursing_start',
  'nursing_stop',
  'sleep_start',
  'sleep_end',
  'diaper',
]);

/** "troca a fralda", "trocar", "change the diaper": an order to someone, not what was done. */
function instruction(words: readonly string[], locale: SpeechLocale): boolean {
  if (locale === 'en') {
    const diaper = LEXICONS.en.diaper;
    return words.some((w, i) => w === 'change' && !diaper.has(words[i - 1] ?? ''));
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
  const command = result.outcome === 'command' ? result.command : null;
  if (command?.kind === 'ask_last_feed' || command?.kind === 'ask_milk_today') return null;
  if (words.some((w) => tap.already.has(w))) return 'question';
  // "she woke up right": a question tag, unless it is the side of a breastfeed.
  if (last !== undefined && tap.tags.has(last) && command?.kind !== 'nursing_start')
    return 'question';
  if (instruction(words, locale)) return 'instruction';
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

/** Why a bottle of `amountMl` is not written at once, or null when it may be. */
export function bottleAmountRefusal(amountMl: number): TapBottleReason | null {
  if (amountMl <= BOTTLE_ASK_UP_TO_ML) return 'small_bottle';
  if (amountMl > BOTTLE_ASK_ABOVE_ML) return 'large_bottle';
  return null;
}

const noCommandWords = (result: TapParseResult) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'no_intent' || result.reason === 'empty');

/** An alternative without command words that is still a sentence: a number, a dose verb or unexplained words. */
const notNoise = (text: string, locale: SpeechLocale) =>
  holdsNumberOrDoseVerb(text, locale) || unknownWords(text, locale) > NOISE_MAX_UNKNOWN;

/**
 * The n-best list, best first, to one result: the strict rules and the rules of tap and speak on every alternative
 * (a medicine, a negation or a disagreeing alternative anywhere refuses, the best alternative is never skipped), the
 * noise rule above, then the bottle rules.
 */
export function parseTapAlternatives(
  alternatives: readonly string[],
  context: ParseContext,
): TapReading {
  const read = alternatives.map((text) => {
    const strict = parseCommandStrict(text, context);
    const tapReason = tapRefusal(text, strict, context.locale);
    const result: TapParseResult = tapReason ? refuse(tapReason) : strict;
    return { text, result, tap: parseCommand(text, context) };
  });
  const decided = decideAlternatives(read, { unknownWithSameCommand: false });
  const { result, index } = decided;
  const amountsAgree = decided.amountsMl.length <= 1;
  const answer = (r: TapParseResult): TapReading => ({ result: r, index, amountsAgree });
  if (result.outcome !== 'command') return answer(result);
  const sentence = read.findIndex(
    (alt, i) => i > 0 && noCommandWords(alt.result) && notNoise(alt.text, context.locale),
  );
  if (sentence > 0) {
    return { result: refuse('alternatives_disagree'), index: sentence, amountsAgree };
  }
  if (result.command.kind !== 'bottle') return answer(result);
  if (!amountsAgree) return answer(refuse('amounts_disagree'));
  const amount = bottleAmountRefusal(result.command.amountMl);
  return answer(amount ? refuse(amount) : result);
}
