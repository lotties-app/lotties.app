import {
  COMMAND_GRAMMAR_MAX_PHRASES,
  spokenAmounts,
  UNK,
  type WakeCommandGrammar,
  type WakeCommandGrammarExtra,
} from '../../handsFree/commandGrammar';
import { wakePhrasePattern, type WakeLanguage } from '../../handsFree/wakeConfig';
import { LEXICONS } from '../lexicon';
import type { AppliedPhrase, AppliedPhrases } from './phraseReading';
import { AMOUNT_SLOT } from './phraseWords';

/*
 * The voice phrases in the Vosk grammar (docs/design/53-voice-synonym-catalog.md sections 5.2 and 5.4): the kept
 * entries of the session's list become `WakeCommandGrammar.extra`, next to the committed phrases, which stay as they
 * are (so the CI vocabulary check and native's fail-closed check still read the committed grammar). A phrase goes in
 * as written; an `{amount}` phrase once per spoken amount (handsFree/commandGrammar.ts `spokenAmounts`, the built-in
 * bottle's spellings, about 1,500). A phrase already in the committed grammar, a repeat, one that breaks the grammar's
 * phrase rule, and anything past the 20,000 cap are left out. Pure.
 */

/** The grammar phrases of one kept entry. */
function phrasesOfEntry(entry: AppliedPhrase, language: WakeLanguage): string[] {
  const words = entry.phrase.normalize('NFC').split(' ');
  const at = words.indexOf(AMOUNT_SLOT);
  if (at < 0) return [words.join(' ')];
  const { unit } = entry.compiled;
  const kind = unit === null ? null : LEXICONS[language].volumeUnits[unit];
  const before = words.slice(0, at).join(' ');
  const after = words.slice(at + 1).join(' ');
  return spokenAmounts(language, kind).map((amount) =>
    [before, amount, after].filter((part) => part !== '').join(' '),
  );
}

/** The extra phrases of `applied` for `base` (its language), or null when there are none to add. */
export function phraseGrammarExtra(
  base: WakeCommandGrammar,
  applied: AppliedPhrases | null,
): WakeCommandGrammarExtra | null {
  if (applied === null || applied.entries.length === 0 || applied.locale !== base.language) {
    return null;
  }
  const pattern = wakePhrasePattern(base.language);
  const taken = new Set(base.phrases);
  const room = COMMAND_GRAMMAR_MAX_PHRASES - base.phrases.length;
  const phrases: string[] = [];
  for (const entry of applied.entries) {
    for (const phrase of phrasesOfEntry(entry, base.language)) {
      if (phrases.length >= room) break;
      if (phrase === UNK || taken.has(phrase) || !pattern.test(phrase)) continue;
      taken.add(phrase);
      phrases.push(phrase);
    }
  }
  if (phrases.length === 0 || applied.version <= 0) return null;
  return { phrasesVersion: applied.version, phrases };
}

/** `base` with the session's voice phrases (`extra`), or `base` itself when there are none. */
export function withPhraseGrammar(
  base: WakeCommandGrammar,
  applied: AppliedPhrases | null,
): WakeCommandGrammar {
  const extra = phraseGrammarExtra(base, applied);
  return extra === null ? base : { ...base, extra };
}
