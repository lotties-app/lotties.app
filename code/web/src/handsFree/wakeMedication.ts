import type { HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import { tokenized } from '../voice/strictParser';

/*
 * The two medicine commands of the wake word mode (docs/design/51-wake-word.md section 18.7, owner decision 2026-12-07:
 * medication with Alexa's limits, design 32 section 5.4). Version 1 matches whole sentences only, never a name: names
 * are the family's own words and not in the bundled speech models (native fails closed on a missing word). After the
 * wake form, the words must be exactly one of these, nothing before, between or after:
 * - a dose given: "dei o remédio" / "gave the medicine" (no question mark: "dei o remédio?" asks something);
 * - the reminders: "tem algum remédio para dar", "tem remédio para dar" / "is any medicine due".
 * Every alternative of the n-best list must read the same one (handsFree/wakeParser.ts); a negation, a number, a dose
 * amount, a name, another word or a question shape for the dose is no match, so the strict parser's `medication`
 * refusal stands. Which medicine, and whether one may be logged at all, is decided on the log (handsFreeRules.ts:
 * exactly one active prescription, not per kg) and the dose is always asked about first (wakeRules.ts, reason
 * `medication`). Tap and speak never reads these (its parser refuses every medicine word). Pure.
 */

type Phrases = Readonly<Record<'log' | 'ask', readonly (readonly string[])[]>>;

/** The sentences, as the tokenizer writes them (lower case, accents removed). */
export const WAKE_MEDICATION_PHRASES: Readonly<Record<SpeechLocale, Phrases>> = {
  'pt-BR': {
    log: [['dei', 'o', 'remedio']],
    ask: [
      ['tem', 'algum', 'remedio', 'para', 'dar'],
      ['tem', 'remedio', 'para', 'dar'],
    ],
  },
  en: {
    log: [['gave', 'the', 'medicine']],
    ask: [['is', 'any', 'medicine', 'due']],
  },
};

/** The same sentences as the speech models write them (the command grammar's phrases). */
export const WAKE_MEDICATION_GRAMMAR: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': ['dei o remédio', 'tem algum remédio para dar', 'tem remédio para dar'],
  en: ['gave the medicine', 'is any medicine due'],
};

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((word, i) => word === b[i]);

/** The medicine command one sentence (what follows the wake form) says exactly, else null. */
export function medicationCommandIn(text: string, locale: SpeechLocale): HandsFreeCommand | null {
  const read = tokenized(text, locale);
  if (read.invalidNumber || read.tokens.some((token) => token.value !== undefined)) return null;
  const phrases = WAKE_MEDICATION_PHRASES[locale];
  if (phrases.ask.some((phrase) => same(read.words, phrase))) {
    return { kind: 'ask_medication_reminder' };
  }
  if (read.questionMark) return null;
  if (phrases.log.some((phrase) => same(read.words, phrase))) return { kind: 'log_medication' };
  return null;
}

/**
 * The medicine command of an n-best list (each alternative after its wake form): only when every alternative says the
 * same one exactly; null otherwise (one alternative with anything else, an empty list).
 */
export function medicationCommandOf(
  rests: readonly string[],
  locale: SpeechLocale,
): HandsFreeCommand | null {
  if (rests.length === 0) return null;
  const read = rests.map((rest) => medicationCommandIn(rest, locale));
  const [first] = read;
  if (first === null) return null;
  return read.every((command) => command !== null && command.kind === first.kind) ? first : null;
}
