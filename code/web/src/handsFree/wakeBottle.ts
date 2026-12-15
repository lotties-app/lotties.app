import type { HandsFreeCommand, ParseResult } from '../voice/commandParser';
import { LEXICONS } from '../voice/lexicon';
import { strictWords } from '../voice/strictLexicon';
import { holdsNumberOrDoseVerb, tokenized, type Decidable } from '../voice/strictParser';
import type { UnitSystem } from '../units/system';

/*
 * Two bottle rules of the pt-BR wake mode's n-best list (docs/design/51-wake-word.md section 18.9, owner decision
 * 2026-12-08), on top of the strict n-best rule (voice/strictParser.ts `decideAlternatives`). Tap and speak and English
 * are not changed. Pure, no I/O.
 *
 * A. A broken piece of the same bottle. The recogniser lists, under a complete bottle, pieces of the same utterance cut
 *    or split in the middle of the number ("mamadeira de cento e vinte e", "mamadeira cinco e vinte"); their refusal
 *    (`cut_number`, `ambiguous_amount`) made the whole list `alternatives_disagree`. When the best alternative is a
 *    complete bottle with an amount (not read through a voice phrase) and every other alternative is junk without a
 *    number or a dose verb, the same bottle (same content, any amount), or such a refusal made only of the best one's
 *    bottle words plus number words, "e", "de" and volume units (no "ou", no other intent or content, no word outside
 *    the vocabulary, no wake spelling), the list reads the best bottle, `loose`: it is always asked about first (tier B
 *    `heard_loosely`), never written directly.
 * B. A common amount among the complete readings. When the complete bottle readings (strict, not through a phrase)
 *    name different amounts, the best one's is not a common amount and exactly one other amount is (30 to 240 ml in
 *    steps of 30), the bottle asked about is that one. Metric only; the list still names more than one amount, so it is
 *    still asked about (tier B `amounts_disagree`). The one deliberate exception to "the best alternative is never
 *    skipped" (design 51 section 5.1).
 */

/** Bottle amounts people say most (ml): the tie-break of rule B. */
export const COMMON_BOTTLE_ML: ReadonlySet<number> = new Set([30, 60, 90, 120, 150, 180, 210, 240]);

/** One alternative as the bottle rules need it. */
export interface BottleAlternative {
  /** The wake reading (strict, or through a voice phrase). */
  result: Decidable;
  /** How tap and speak reads the same words. */
  tap: ParseResult;
  /** What followed the wake form. */
  text: string;
  /** Read through a voice phrase (design 53): never a complete reading of these rules. */
  phrased: boolean;
}

type Bottle = Extract<HandsFreeCommand, { kind: 'bottle' }>;

/** Refusals that may be a broken piece of the same bottle (rule A). */
const BROKEN: ReadonlySet<string> = new Set(['cut_number', 'ambiguous_amount']);

const bottleOf = (result: Decidable | ParseResult): Bottle | null =>
  result.outcome === 'command' && result.command.kind === 'bottle' ? result.command : null;

const isJunk = (result: Decidable) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'empty' || result.reason === 'no_intent');

const reasonOf = (result: Decidable) =>
  result.outcome === 'not_understood' ? result.reason : null;

/**
 * The words of `text` that say what it is about (pt-BR): every word but numbers, the connector "e", "de" and volume
 * units. Null when a word is outside the strict vocabulary or one of `exclude` (the wake spellings).
 */
function headWords(text: string, exclude: ReadonlySet<string>): string[] | null {
  const strict = strictWords('pt-BR');
  const units = LEXICONS['pt-BR'].volumeUnits;
  const plain = tokenized(text, 'pt-BR')
    .tokens.filter((token) => token.value === undefined)
    .map((token) => token.text);
  if (plain.some((word) => !strict.vocabulary.has(word) || exclude.has(word))) return null;
  return plain.filter(
    (word) => word !== strict.connector && word !== 'de' && !Object.hasOwn(units, word),
  );
}

const sameWords = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((word, i) => word === b[i]);

/** Whether `other` may stand under the best bottle in rule A. */
function fitsUnder(
  best: Bottle,
  bestHead: readonly string[],
  other: BottleAlternative,
  exclude: ReadonlySet<string>,
): boolean {
  if (isJunk(other.result)) return !holdsNumberOrDoseVerb(other.text, 'pt-BR');
  const bottle = bottleOf(other.result);
  if (bottle) return bottle.content === best.content;
  if (!BROKEN.has(reasonOf(other.result) ?? '')) return false;
  const tapBottle = bottleOf(other.tap);
  if (other.tap.outcome === 'command' && tapBottle?.content !== best.content) return false;
  const head = headWords(other.text, exclude);
  return head !== null && sameWords(head, bestHead);
}

/**
 * Rule A: the best bottle when every other alternative is junk, the same bottle or a broken piece of it, else null.
 * The caller marks the result `loose` (always asked first). `exclude`: the wake spellings.
 */
export function brokenBottle(
  alternatives: readonly BottleAlternative[],
  exclude: ReadonlySet<string>,
): Bottle | null {
  const [best, ...others] = alternatives;
  const bottle = best && !best.phrased ? bottleOf(best.result) : null;
  if (!bottle) return null;
  const bestHead = headWords(best.text, exclude);
  if (bestHead === null) return null;
  return others.every((other) => fitsUnder(bottle, bestHead, other, exclude)) ? bottle : null;
}

/**
 * Rule B: the alternative to ask about instead of the best when the complete readings disagree on the amount, the
 * best's is not common and exactly one other is; else null (keep the best). `decided`: the bottle the list reads.
 */
export function commonAmountChoice(
  alternatives: readonly BottleAlternative[],
  decided: Bottle,
  units: UnitSystem,
): { command: Bottle; index: number } | null {
  if (units !== 'metric' || COMMON_BOTTLE_ML.has(decided.amountMl)) return null;
  const complete = alternatives.flatMap((alt, index) => {
    const bottle = alt.phrased ? null : bottleOf(alt.result);
    return bottle && bottle.content === decided.content ? [{ command: bottle, index }] : [];
  });
  if (complete[0]?.index !== 0) return null;
  const common = complete.filter(
    (c) => c.command.amountMl !== decided.amountMl && COMMON_BOTTLE_ML.has(c.command.amountMl),
  );
  const amounts = new Set(common.map((c) => c.command.amountMl));
  return amounts.size === 1 ? common[0] : null;
}
