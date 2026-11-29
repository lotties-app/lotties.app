import {
  parseCommand,
  type NotUnderstoodReason,
  type ParseContext,
  type ParseResult,
} from './commandParser';
import {
  BOTTLE_ASK_ABOVE_ML,
  BOTTLE_ASK_UP_TO_ML,
  decideAlternatives,
  holdsNumberOrDoseVerb,
  parseCommandStrict,
  type StrictParseResult,
  type StrictReason,
} from './strictParser';

/*
 * How tap and speak reads what the phone heard (docs/design/49b-hands-free-logging.md section 3a): the strict parser
 * (voice/strictParser.ts, the wake word mode's rules without the wake form) over the n-best list, plus what the wake
 * mode would only write after a spoken "sim" (design 51 section 4.3, tier B). Tap and speak has no spoken confirmation,
 * so it refuses those instead: a bottle of 20 ml or less or above 300 ml, and a list that names more than one amount.
 * The runner (`understand`, handsFree/handsFreeRules.ts) and the guided test (voiceLab/labModel.ts) both read it, so
 * the test shows what the real mode would do. Pure, no I/O.
 *
 * Over the n-best list it is stricter than the wake mode: an alternative with a word nobody explained agrees only when
 * it holds no command at all, and an alternative without command words still refuses when it holds a number or a dose
 * verb ("dei 5 de <a name the lexicon lacks>" under "mamadeira de 120"): a medicine the lexicon does not list is never
 * an unexplained word next to a command, or an amount nobody explained.
 */

/** The bottle rules of tap and speak: what the wake mode asks about, refused. */
export type TapBottleReason = 'small_bottle' | 'large_bottle' | 'amounts_disagree';

/** Every reason tap and speak gives for writing nothing (each has a sentence in `voiceLab.reason.*`). */
export type TapReason = NotUnderstoodReason | StrictReason | TapBottleReason;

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

const refuse = (reason: TapReason): TapParseResult => ({ outcome: 'not_understood', reason });

/** Why a bottle of `amountMl` is not written at once, or null when it may be. */
export function bottleAmountRefusal(amountMl: number): TapBottleReason | null {
  if (amountMl <= BOTTLE_ASK_UP_TO_ML) return 'small_bottle';
  if (amountMl > BOTTLE_ASK_ABOVE_ML) return 'large_bottle';
  return null;
}

const noCommandWords = (result: StrictParseResult) =>
  result.outcome === 'not_understood' &&
  (result.reason === 'no_intent' || result.reason === 'empty');

/**
 * The n-best list, best first, to one result: the strict rules (a medicine, a negation or a disagreeing alternative
 * anywhere refuses, the best alternative is never skipped), the stricter noise rule above, then the bottle rules.
 */
export function parseTapAlternatives(
  alternatives: readonly string[],
  context: ParseContext,
): TapReading {
  const read = alternatives.map((text) => ({
    text,
    result: parseCommandStrict(text, context),
    tap: parseCommand(text, context),
  }));
  const decided = decideAlternatives(read, { unknownWithSameCommand: false });
  const { result, index } = decided;
  const amountsAgree = decided.amountsMl.length <= 1;
  const answer = (r: TapParseResult): TapReading => ({ result: r, index, amountsAgree });
  if (result.outcome !== 'command') return answer(result);
  const amountInNoise = read.findIndex(
    (alt, i) =>
      i > 0 && noCommandWords(alt.result) && holdsNumberOrDoseVerb(alt.text, context.locale),
  );
  if (amountInNoise > 0) {
    return { result: refuse('alternatives_disagree'), index: amountInNoise, amountsAgree };
  }
  if (result.command.kind !== 'bottle') return answer(result);
  if (!amountsAgree) return answer(refuse('amounts_disagree'));
  const amount = bottleAmountRefusal(result.command.amountMl);
  return answer(amount ? refuse(amount) : result);
}
