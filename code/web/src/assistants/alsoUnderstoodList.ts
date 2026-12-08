import type { SpeechLocale } from '../voice/numberWords';
import type { AppliedPhrase } from '../voice/phrases/phraseReading';

/** The speech language of the UI language: the phrase list has one list per language. */
export const phraseLocaleOf = (language: string): SpeechLocale =>
  language.toLowerCase().startsWith('pt') ? 'pt-BR' : 'en';

/**
 * The phrases of the list `mode` reads, as this build kept them (docs/design/53-voice-synonym-catalog.md section 6):
 * the wake mode reads every kept entry, tap and speak only questions and trusted phrases (as `phrasesForTap`).
 */
export function shownPhrases(
  entries: readonly AppliedPhrase[] | null,
  mode: 'wake' | 'handsfree',
): readonly AppliedPhrase[] {
  if (!entries || entries.length === 0) return [];
  if (mode === 'wake') return entries;
  return entries.filter((entry) => entry.trusted || !entry.writes);
}

/** A phrase as the page shows it: the `{amount}` slot replaced by `amountText`. */
export const phraseShown = (phrase: string, amountText: string): string =>
  phrase.replace('{amount}', amountText);
