import {
  parseCommand,
  sameCommand,
  type HandsFreeCommand,
  type NotUnderstoodReason,
  type ParseContext,
  type ParseResult,
} from './commandParser';
import { LEXICONS } from './lexicon';
import type { SpeechLocale } from './numberWords';
import { strictWords, type StrictWords } from './strictLexicon';
import { tokenize, type Tokenized } from './tokens';

/*
 * The strict parser (docs/design/51-wake-word.md section 5.1): the hands-free parser (commandParser.ts, unchanged) plus
 * the refusals a command said without a tap needs, because a false write is worse than a miss. The wake word mode
 * always uses it (handsFree/wakeParser.ts adds the wake form and session controls on top), and so does tap and speak
 * (voice/tapParser.ts, read by `understand` in handsFree/handsFreeRules.ts and by the guided test). Pure, no I/O.
 *
 * Every refusal of the tap parser stays and wins. Added:
 * - `medication`: the longer medicine and dose list of strictLexicon.ts, or a dose verb with a temperature;
 * - `fragment`: a command never starts with "de", "da", "com"... (the rest of "lotes de fralda" on TV);
 * - `report`: another form of a request verb ("marcou"), a past feed verb outside a bottle ("acordou e mamou"), or
 *   "acabar" / "terminar" + "de" + a verb that no "just did" phrase reads ("termina de dormir", tokens.ts);
 * - `state`: a copula or a gerund ("ela está dormindo"), except in the two questions (they only read);
 * - `unknown_word`: a word no command has (the closed vocabulary), or a sequence word outside its sequence;
 * - `cut_number`: a number cut after its connector ("mamadeira de cento e");
 * - `undo_alone`: "desfazer" with a subject;
 * - `conflict`: a stop word with another command, two diapers, "troquei" without a diaper;
 * - `bare_stop`: a stop that does not name what stops ("acabou", "parou", "pronto");
 * - `count`: a number of bottles ("duas mamadeiras", "3 mamadeira");
 * - `bottle_word`: an amount without "mamadeira" or a milk word (a dose in ml is never a bottle);
 * - `side_alone`: a side without a breast or feed word ("à direita").
 * Over the n-best list (`decideAlternatives`): the best alternative decides, never a later one; a medicine or a
 * negation in any alternative refuses, and so does any alternative that is a different command or another reason.
 */

/** A bottle above this is never written at once: the wake mode asks for a "sim", tap and speak refuses (design 51 4.3). */
export const BOTTLE_ASK_ABOVE_ML = 300;

/** A bottle of this or less is never written at once either: a count or a dose heard as millilitres (fix round 1). */
export const BOTTLE_ASK_UP_TO_ML = 20;

export type StrictReason =
  | 'unknown_word'
  | 'state'
  | 'bottle_word'
  | 'fragment'
  | 'bare_stop'
  | 'count'
  | 'cut_number'
  | 'side_alone'
  | 'alternatives_disagree';

export type StrictParseResult =
  | Exclude<ParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: NotUnderstoodReason | StrictReason };

export interface StrictOptions {
  /** Words that are never command words (the wake spellings: "lotes" after the start is TV talk). */
  exclude?: ReadonlySet<string>;
}

const refuse = (reason: NotUnderstoodReason | StrictReason): StrictParseResult => ({
  outcome: 'not_understood',
  reason,
});

/** "é" with its accent (the recogniser writes it; normalized it would be "e", "and"). */
const COPULA_E = /(^|[^\p{L}])é($|[^\p{L}])/u;

const isFinalRefusal = (result: ParseResult) =>
  result.outcome === 'not_understood' && result.reason !== 'no_intent' && result.reason !== 'empty';

const isStop = (result: ParseResult) =>
  result.outcome === 'ambiguous' ||
  (result.outcome === 'command' &&
    (result.command.kind === 'nursing_stop' || result.command.kind === 'sleep_end'));

const isBottle = (result: ParseResult) =>
  (result.outcome === 'command' && result.command.kind === 'bottle') ||
  result.outcome === 'out_of_range' ||
  result.outcome === 'needs_amount';

/** `text` as the parsers tokenize it (normalized words, numbers read). */
export function tokenized(text: string, locale: SpeechLocale): Tokenized {
  const lexicon = LEXICONS[locale];
  const isUnit = (word: string | undefined) =>
    word !== undefined && (Object.hasOwn(lexicon.volumeUnits, word) || lexicon.timeUnits.has(word));
  return tokenize(text, locale, isUnit);
}

function medicineSaid(
  words: readonly string[],
  locale: SpeechLocale,
  strict: StrictWords,
): boolean {
  const lexicon = LEXICONS[locale];
  if (words.some((word) => lexicon.medication.has(word) || strict.medicine.has(word))) return true;
  return (
    words.some((word) => strict.doseVerbs.has(word)) &&
    words.some((word) => strict.doseContext.has(word))
  );
}

/** Whether every sequence-only word stands inside one of its sequences ("pegou" only in "pegou no sono"). */
function sequencesWhole(words: readonly string[], strict: StrictWords): boolean {
  const covered = new Set<number>();
  for (const seq of strict.sequences) {
    for (let i = 0; i + seq.length <= words.length; i += 1) {
      if (seq.every((word, k) => words[i + k] === word)) seq.forEach((_, k) => covered.add(i + k));
    }
  }
  return words.every((word, i) => !strict.seqOnly.has(word) || covered.has(i));
}

/** A number cut short after its connector: "cento e", "duzentos e" (the recogniser stopped mid-number). */
function cutNumber(t: Tokenized, strict: StrictWords): boolean {
  return t.tokens.some((token, i) => {
    if (token.value === undefined || t.tokens[i + 1]?.text !== strict.connector) return false;
    const after = t.tokens[i + 2];
    return after === undefined || after.value === undefined;
  });
}

function described(text: string, words: readonly string[], strict: StrictWords): boolean {
  return (
    COPULA_E.test(text.toLowerCase().normalize('NFC')) || words.some((w) => strict.states.has(w))
  );
}

/** "parar" and its forms: "parar de mamar" / "parou de dormir" stop what the verb says (the one stop with a verb). */
const PT_PARAR: ReadonlySet<string> = new Set(['parou', 'para', 'pare', 'parar']);
const PT_PARAR_VERBS: ReadonlySet<string> = new Set(['mamar', 'dormir']);

/** A pt-BR verb in the infinitive ("dormir", "mamar", "colocar", "pôr"). */
const isPtInfinitive = (word: string) => /^[a-z]{2,}(ar|er|ir)$/.test(word) || word === 'por';

/**
 * pt-BR, a stop with a verb in it (docs/design/49b section 3c, fix round 2): a stop word stops the activity it names
 * ("fim do sono", "terminou a mamada", "o sono acabou"); with a verb it says something else: "acaba de pôr pra dormir"
 * and "acaba dormir" (she has just been put to sleep, the recogniser dropping "de") once ended the running sleep, "acaba
 * de pôr no peito" stopped the breastfeed it had just begun. So any infinitive in a stop sentence that is not a stop word
 * itself ("terminar a mamada", "encerrar o sono") refuses it, except "parar" / "parou" + "de" + "mamar" / "dormir",
 * which stop what they say. The "just did" phrases are read before this (voice/tokens.ts `JUST_DID`: "acaba de dormir"
 * is "dormiu"), and English needs no such rule: a verb after its stop words is outside the closed vocabulary.
 */
function stopsAVerb(words: readonly string[], locale: SpeechLocale): boolean {
  if (locale !== 'pt-BR') return false;
  const lexicon = LEXICONS[locale];
  const stopWord = (w: string) =>
    lexicon.stop.has(w) || lexicon.weakStop.has(w) || lexicon.bareStop.has(w);
  return words.some(
    (word, i) =>
      isPtInfinitive(word) &&
      !stopWord(word) &&
      !(PT_PARAR_VERBS.has(word) && words[i - 1] === 'de' && PT_PARAR.has(words[i - 2] ?? '')),
  );
}

/** The checks of a command (or an amount question) once the tap parser found one. */
function commandChecks(
  parsed: Exclude<ParseResult, { outcome: 'not_understood' }>,
  t: Tokenized,
  locale: SpeechLocale,
  strict: StrictWords,
  options: StrictOptions,
): StrictParseResult {
  const lexicon = LEXICONS[locale];
  const plain = t.tokens.filter((token) => token.value === undefined).map((token) => token.text);
  const numbers = t.tokens.length - plain.length;
  const has = (set: ReadonlySet<string>) => plain.some((word) => set.has(word));
  const known = (word: string) => strict.vocabulary.has(word) && !options.exclude?.has(word);
  if (!plain.every(known) || !sequencesWhole(plain, strict)) return refuse('unknown_word');
  if (cutNumber(t, strict)) return refuse('cut_number');
  const command = parsed.outcome === 'command' ? parsed.command : null;
  if (command?.kind === 'undo') {
    return plain.every((w) => lexicon.undo.has(w) || strict.undoWords.has(w))
      ? parsed
      : refuse('undo_alone');
  }
  const asks = command?.kind === 'ask_last_feed' || command?.kind === 'ask_milk_today';
  if (asks) return parsed;
  const stopWords = has(lexicon.stop) || has(lexicon.bareStop) || has(lexicon.weakStop);
  const nursingStop = command?.kind === 'nursing_stop';
  if (parsed.outcome !== 'needs_amount' && stopWords && !isStop(parsed)) return refuse('conflict');
  if (has(lexicon.weakStop) && !nursingStop) return refuse('conflict');
  if (plain.filter((word) => lexicon.diaper.has(word)).length > 1) return refuse('conflict');
  if (has(strict.changeVerbs) && command?.kind !== 'diaper') return refuse('conflict');
  const bare = plain.every((word) => lexicon.fillers.has(word) || lexicon.bareStop.has(word));
  if (isStop(parsed) && bare) return refuse('bare_stop');
  if (isStop(parsed) && stopsAVerb(plain, locale)) return refuse('bare_stop');
  if (isBottle(parsed)) {
    const countsBottles = t.tokens.some(
      (token, i) =>
        token.value !== undefined && strict.bottleWords.has(t.tokens[i + 1]?.text ?? ''),
    );
    if (has(strict.bottlePlurals) || countsBottles) return refuse('count');
    if (parsed.outcome !== 'needs_amount' && numbers > 0 && !has(strict.bottleWords)) {
      return refuse('bottle_word');
    }
  }
  if (command?.kind === 'nursing_start' && !has(strict.nursingWords)) return refuse('side_alone');
  return parsed;
}

/** One recognised sentence to a command, or the reason nothing may be done, with the strict refusals. */
export function parseCommandStrict(
  text: string,
  context: ParseContext,
  options: StrictOptions = {},
): StrictParseResult {
  const strict = strictWords(context.locale);
  const t = tokenized(text, context.locale);
  if (t.words.length === 0) return refuse('empty');
  if (medicineSaid(t.words, context.locale, strict)) return refuse('medication');
  if (strict.fragmentStarts.has(t.words[0])) return refuse('fragment');
  const parsed = parseCommand(text, context);
  if (isFinalRefusal(parsed)) return parsed;
  const asks =
    parsed.outcome === 'command' &&
    (parsed.command.kind === 'ask_last_feed' || parsed.command.kind === 'ask_milk_today');
  if (!asks) {
    if (t.words.some((word) => strict.requestReports.has(word))) return refuse('report');
    // "termina de dormir", "acabei de mamar": a "just did" no phrase reads (voice/tokens.ts `JUST_DID`).
    if (t.unreadJustDid) return refuse('report');
    const pastFeed =
      parsed.outcome === 'command' &&
      parsed.command.kind !== 'bottle' &&
      t.words.some((word) => LEXICONS[context.locale].pastFeed.has(word));
    if (pastFeed) return refuse('report');
    if (described(text, t.words, strict)) return refuse('state');
  }
  if (parsed.outcome === 'not_understood') return parsed;
  return commandChecks(parsed, t, context.locale, strict, options);
}

/** Whether `text` holds a number or a dose verb ("dei", "tomou", "gave"): what a dose said in other words would hold. */
export function holdsNumberOrDoseVerb(text: string, locale: SpeechLocale): boolean {
  const strict = strictWords(locale);
  const t = tokenized(text, locale);
  return (
    t.tokens.some((token) => token.value !== undefined) ||
    t.words.some((word) => strict.doseVerbs.has(word))
  );
}

/** The bottle amount the tap parser reads (a bottle or an amount out of range), else null. */
export function tapAmountOf(result: ParseResult): number | null {
  if (result.outcome === 'out_of_range') return result.amountMl;
  if (result.outcome === 'command' && result.command.kind === 'bottle')
    return result.command.amountMl;
  return null;
}

/** A result the n-best rule can compare: a strict result or (wake mode) a session control. */
export type Decidable =
  | Exclude<ParseResult, { outcome: 'not_understood' }>
  | { outcome: 'not_understood'; reason: string }
  | { outcome: 'session'; control: string };

export interface Alternative<R extends Decidable> {
  /** The strict (or wake) reading of the alternative. */
  result: R;
  /** How tap and speak reads the same words (the amount, and whether a refused alternative is junk). */
  tap: ParseResult;
}

export interface Decided<R extends Decidable> {
  result: R | StrictParseResult;
  /** The alternative that gave the result (null: the list was empty). */
  index: number | null;
  /** Every bottle amount the alternatives name, as tap reads them: more than one is tier B. */
  amountsMl: number[];
}

/** Same command, the bottle amount aside (a different amount is tier B, not a refusal). */
function sameApartFromAmount(a: HandsFreeCommand, b: HandsFreeCommand): boolean {
  if (a.kind === 'bottle' && b.kind === 'bottle') return a.content === b.content;
  return sameCommand(a, b);
}

export interface DecideOptions {
  /**
   * Whether an alternative with a word the vocabulary lacks agrees when tap reads the same command in it ("mamadeira de
   * 120 com <a word>" under "mamadeira de 120"). The wake mode allows it (default true); tap and speak does not: the
   * word nobody explained may be a medicine the lexicon does not list, so only an alternative with no command words at
   * all may hold one.
   */
  unknownWithSameCommand?: boolean;
}

function agrees<R extends Decidable>(
  best: R,
  other: Alternative<R>,
  options: DecideOptions,
): boolean {
  const { result, tap } = other;
  const junk = (r: Decidable | ParseResult) =>
    r.outcome === 'not_understood' && (r.reason === 'empty' || r.reason === 'no_intent');
  if (junk(result)) return true;
  if (best.outcome === 'session') return sameSession(best, result);
  if (best.outcome !== 'command') return false;
  if (result.outcome === 'command') return sameApartFromAmount(best.command, result.command);
  // A word the vocabulary lacks: harmless only when tap reads nothing else in it either.
  if (result.outcome !== 'not_understood' || result.reason !== 'unknown_word') return false;
  if (junk(tap)) return true;
  if (options.unknownWithSameCommand === false) return false;
  return tap.outcome === 'command' && sameApartFromAmount(best.command, tap.command);
}

const sameSession = (a: Decidable, b: Decidable) =>
  a.outcome === 'session' && b.outcome === 'session' && a.control === b.control;

const reasonOf = (result: Decidable) =>
  result.outcome === 'not_understood' ? result.reason : null;

/**
 * The n-best list, best first, to one result (design 51 section 5.1): a medicine or a negation in any alternative
 * refuses; otherwise the best alternative decides (it is never skipped for a later one), and any other alternative
 * that is a different command, or a reason to do nothing, refuses (`alternatives_disagree`). Only alternatives with no
 * command words at all, and the bottle amount (tier B), may differ.
 */
export function decideAlternatives<R extends Decidable>(
  alternatives: readonly Alternative<R>[],
  options: DecideOptions = {},
): Decided<R> {
  const amountsMl = [
    ...new Set(alternatives.map((a) => tapAmountOf(a.tap)).filter((n): n is number => n !== null)),
  ];
  if (alternatives.length === 0) return { result: refuse('empty'), index: null, amountsMl };
  for (const veto of ['medication', 'negation'] as const) {
    const index = alternatives.findIndex((a) => reasonOf(a.result) === veto);
    if (index >= 0) return { result: alternatives[index].result, index, amountsMl };
  }
  const [best, ...others] = alternatives;
  if (best.result.outcome !== 'command' && best.result.outcome !== 'session') {
    return { result: best.result, index: 0, amountsMl };
  }
  const disagreeing = others.findIndex((other) => !agrees(best.result, other, options));
  if (disagreeing >= 0) {
    return { result: refuse('alternatives_disagree'), index: disagreeing + 1, amountsMl };
  }
  return { result: best.result, index: 0, amountsMl };
}

/** The n-best list read strictly (no wake form); tap and speak adds its own rules on top (voice/tapParser.ts). */
export function parseAlternativesStrict(
  alternatives: readonly string[],
  context: ParseContext,
  options: StrictOptions & DecideOptions = {},
): Decided<StrictParseResult> {
  return decideAlternatives(
    alternatives.map((text) => ({
      result: parseCommandStrict(text, context, options),
      tap: parseCommand(text, context),
    })),
    options,
  );
}
