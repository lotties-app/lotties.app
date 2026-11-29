import { LEXICONS } from '../voice/lexicon';
import type { SpeechLocale } from '../voice/numberWords';
import { tokenize } from '../voice/tokens';

/*
 * Whether a wake command is worded as a statement that could equally be a question (docs/design/51-wake-word.md
 * section 4.3, fix round 1 of T4). Speech recognisers return no punctuation (Vosk never writes "?", and the phones'
 * on-device recognisers often do not), so a question asked by intonation, "ela dormiu?", "fez cocô?", "she woke up?",
 * reaches the parser exactly as the statement "ela dormiu". The wake mode therefore never writes such a sentence at
 * once: it asks for a spoken "sim" / "yes" first (tier B, `may_be_question`).
 *
 * The rule is built from the words' form, not from a list of commands, so it holds for every command and both
 * languages: a sentence is statement-shaped when, after the wake form, it holds a finite past verb (pt-BR preterite
 * forms in -ou, -eu, -iu and the irregular ones; English -ed forms and the irregular past and auxiliaries), a subject
 * ("ela", "ele", "she", "he", "baby"...) or "já" / "already" / "just". A noun form ("mamadeira de 120", "fralda de xixi",
 * "peito esquerdo", "wet diaper", "bottle of 120 ml") or an imperative or infinitive ("pausa a mamada", "desfazer",
 * "stop nursing", "pause sleep", "undo") is a clear command. A request verb before it ("marque que ela dormiu", "log a
 * wet diaper", "registre ...") makes any sentence a clear command: the person asked for a write. Numbers are never read
 * as words ("one hundred" ends in -ed). Pure, no I/O.
 */

/** pt-BR finite forms the -ou/-eu/-iu rule does not catch (first person, irregular), without accents. */
const PT_FINITE = new Set([
  'fez',
  'fiz',
  'deu',
  'dei',
  'foi',
  'fui',
  'teve',
  'tive',
  'mamei',
  'troquei',
  'amamentei',
  'botei',
  'coloquei',
  'tomei',
  'acabei',
  'terminei',
  'comecei',
  'parei',
  'esta',
  'estava',
  'tava',
  'ta',
  'ficou',
  'tem',
  'vai',
]);

/** English irregular past forms and auxiliaries a statement or a question without its mark holds. */
const EN_FINITE = new Set([
  'woke',
  'woken',
  'fell',
  'drank',
  'drunk',
  'had',
  'has',
  'have',
  'took',
  'taken',
  'gave',
  'given',
  'fed',
  'slept',
  'ate',
  'went',
  'got',
  'was',
  'were',
  'is',
  'are',
  'did',
  'does',
  'done',
  'made',
  'began',
  'begun',
  // A stop said without its verb ("sleep over", "nap over", "nursing over"): the copula left out, still a statement.
  'over',
]);

const SUBJECTS: Readonly<Record<SpeechLocale, ReadonlySet<string>>> = {
  'pt-BR': new Set(['ela', 'ele', 'bebe', 'nenem', 'nene', 'eu', 'nos', 'voce', 'gente']),
  en: new Set(['she', 'he', 'baby', 'it', 'they', 'i', 'we', 'you']),
};

const ALREADY: Readonly<Record<SpeechLocale, ReadonlySet<string>>> = {
  'pt-BR': new Set(['ja']),
  en: new Set(['already', 'just']),
};

function finite(word: string, locale: SpeechLocale): boolean {
  if (locale === 'pt-BR')
    return (word.length > 3 && /(ou|eu|iu)$/.test(word)) || PT_FINITE.has(word);
  return /^[a-z]{2,}ed$/.test(word) || EN_FINITE.has(word);
}

/** The words of `text` the rule reads (normalized, numbers left out). */
function wordsOf(text: string, locale: SpeechLocale): string[] {
  const lexicon = LEXICONS[locale];
  const isUnit = (word: string | undefined) =>
    word !== undefined && (Object.hasOwn(lexicon.volumeUnits, word) || lexicon.timeUnits.has(word));
  return tokenize(text, locale, isUnit)
    .tokens.filter((token) => token.value === undefined)
    .map((token) => token.text);
}

/**
 * Whether what follows the wake form is worded as a statement that could be a question by intonation. `requested`: a
 * request verb was stripped before it ("marque", "log"): then never.
 */
export function statementShaped(rest: string, locale: SpeechLocale, requested: boolean): boolean {
  if (requested) return false;
  const words = wordsOf(rest, locale);
  return words.some(
    (word) => finite(word, locale) || SUBJECTS[locale].has(word) || ALREADY[locale].has(word),
  );
}
