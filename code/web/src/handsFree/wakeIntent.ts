import { isReadOnlyCommand, questionIn, type HandsFreeCommand } from '../voice/commandParser';
import { LEXICONS } from '../voice/lexicon';
import type { SpeechLocale } from '../voice/numberWords';
import { strictWords } from '../voice/strictLexicon';
import { tokenized } from '../voice/strictParser';

/*
 * The pooled reading of the wake mode's n-best list (docs/design/51-wake-word.md section 18): when the strict n-best
 * rule refuses only because the recogniser's alternatives are fragments, near words, or say one thing in pieces
 * ("fralda de cocô" | "de cocô" | "a fralda de cocô"; "quanto leite hoje" | "quanto" | "quanto dois"; "frauda de cocô"),
 * the whole list is read again for one intent. Deterministic, on the device, no model. Pure.
 *
 * Near words: a word outside the strict vocabulary (never a wake spelling) is read as a listed word of five letters or
 * more at one edit (a letter added, dropped or changed, or two swapped): "frauda" is "fralda", "daiper" is "diaper";
 * "fauda" (two edits) is not, "madeira" is never "mamadeira", and the sleep verbs are not listed (their neighbours
 * "acordo", "dormir" are real words). Each alternative with a near word is read again by the wake reading itself.
 *
 * What it may give:
 * - a question (it only reads): when the alternatives that read a question all read the same one (a diaper kind said
 *   in one and unsaid in another is the same question; the best-ranked reading is answered), and every other
 *   alternative is a fragment, no command, a question it cannot answer or a cut sentence. Answered at once.
 * - a write: only when the best alternative itself reads it (after its near words), every other alternative reads the
 *   same command or holds only words of the best one (a fragment of it: "de cocô" under "fralda de cocô"), every word
 *   of the list is in the vocabulary, and no alternative holds a number, a dose verb or a question. The caller marks it
 *   `loose`: the wake rules then always ask for a spoken "sim" first (tier B `heard_loosely`), whatever the policy;
 *   at night, with nothing heard, nothing is logged.
 * A single alternative without a near word is never read again (the strict reading is the reading).
 *
 * Refused (the strict result stands) when any alternative says why nothing may be done (a medicine, a negation, a
 * delete, a report, another time, a state, an order: anything but the soft reasons below), holds a wake spelling after
 * the start ("lotes de fralda" on TV), or when two intents or two diaper kinds are heard.
 */

/** Reasons an alternative may give and still let the list be read again: they say nothing against an intent. */
const SOFT_REASONS: ReadonlySet<string> = new Set([
  'empty',
  'no_intent',
  'unknown_word',
  'fragment',
  'cut_short',
  'question',
  'diaper_kind',
]);

/** Listed words a near word may be read as (five letters or more; never a sleep verb, never a bottle word). */
const NEAR: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': [
    'fralda',
    'fraldas',
    'fraldinha',
    'molhada',
    'molhado',
    'cocozinho',
    'mamada',
    'ultima',
    'ultimo',
    'soneca',
    'cochilo',
  ],
  en: ['diaper', 'diapers', 'nappies', 'poopy', 'feeding'],
};

/** The wake reading of one sentence (wakeParser.ts, after the wake form). */
export type Reading =
  | { outcome: 'command'; command: HandsFreeCommand }
  | { outcome: 'not_understood'; reason: string }
  | { outcome: 'session' | 'needs_amount' | 'out_of_range' | 'ambiguous' };

/** One alternative as the pooled reading needs it. */
export interface PoolAlternative {
  /** The wake reading of the alternative. */
  result: Reading;
  /** What followed the wake form. */
  text: string;
}

export interface PooledIntent {
  command: HandsFreeCommand;
  /** The first alternative that reads it. */
  index: number;
}

/** Whether `a` and `b` are at most one edit apart (optimal string alignment: a swap of two neighbours is one). */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  if (a.length === b.length) {
    const diff: number[] = [];
    for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) diff.push(i);
    if (diff.length === 1) return true;
    return (
      diff.length === 2 &&
      diff[1] === diff[0] + 1 &&
      a[diff[0]] === b[diff[1]] &&
      a[diff[1]] === b[diff[0]]
    );
  }
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  let i = 0;
  while (i < short.length && short[i] === long[i]) i += 1;
  return short.slice(i) === long.slice(i + 1);
}

/** `word` itself, or the one listed word it is a near form of (only for a word outside the vocabulary). */
export function nearWord(word: string, locale: SpeechLocale): string {
  if (word.length < 5 || strictWords(locale).vocabulary.has(word)) return word;
  const near = NEAR[locale].filter((target) => withinOneEdit(word, target));
  return near.length === 1 ? near[0] : word;
}

/** Same question, or the same diaper question with the kind said in one and not in the other. */
function sameQuestion(a: HandsFreeCommand, b: HandsFreeCommand): boolean {
  if (a.kind === 'ask_last_diaper' && b.kind === 'ask_last_diaper') {
    return a.diaper === null || b.diaper === null || a.diaper === b.diaper;
  }
  return a.kind === b.kind;
}

/** Same command, every slot equal. */
const sameWrite = (a: HandsFreeCommand, b: HandsFreeCommand) =>
  JSON.stringify(a) === JSON.stringify(b);

interface Read {
  index: number;
  result: Reading;
  words: string[];
  numbers: boolean;
}

interface Intent {
  index: number;
  command: HandsFreeCommand;
}

/** The alternative's words, near words read, and its reading (again when a near word changed). Null: stop here. */
function readAgain(
  alternative: PoolAlternative,
  index: number,
  locale: SpeechLocale,
  exclude: ReadonlySet<string>,
  reread: (text: string) => Reading,
): (Read & { corrected: boolean }) | null {
  const strict = strictWords(locale);
  const lexicon = LEXICONS[locale];
  const t = tokenized(alternative.text, locale);
  // A wake spelling after the start is TV talk ("lotes de fralda"): never read again.
  if (t.words.some((word) => exclude.has(word))) return null;
  const numbers = t.tokens.some((token) => token.value !== undefined);
  const words = t.words.map((word) => nearWord(word, locale));
  const corrected = words.some((word, i) => word !== t.words[i]);
  // A medicine or a negation anywhere, also as a near word: nothing.
  if (words.some((w) => lexicon.medication.has(w) || strict.medicine.has(w))) return null;
  if (words.some((w) => lexicon.negation.has(w) || lexicon.delete.has(w))) return null;
  const result = corrected && !numbers ? reread(words.join(' ')) : alternative.result;
  if (result.outcome === 'not_understood' && !SOFT_REASONS.has(result.reason)) return null;
  if (result.outcome !== 'command' && result.outcome !== 'not_understood') return null;
  return { index, result, words, numbers, corrected };
}

/**
 * The one intent the n-best list says when read again as a whole, or null (the strict result then stands).
 * `exclude`: words that are never command words (the wake spellings). `reread`: the wake reading of a sentence.
 */
export function pooledIntent(
  alternatives: readonly PoolAlternative[],
  locale: SpeechLocale,
  exclude: ReadonlySet<string>,
  reread: (text: string) => Reading,
): PooledIntent | null {
  const read: Read[] = [];
  let corrected = false;
  for (const [index, alternative] of alternatives.entries()) {
    const again = readAgain(alternative, index, locale, exclude, reread);
    if (!again) return null;
    corrected ||= again.corrected;
    read.push(again);
  }
  if (read.length === 0 || (read.length < 2 && !corrected)) return null;
  const intents: Intent[] = read.flatMap((r): Intent[] => {
    if (r.result.outcome === 'command') return [{ index: r.index, command: r.result.command }];
    const ask = questionIn(r.words, locale);
    return ask ? [{ index: r.index, command: ask }] : [];
  });
  if (intents.length === 0) return null;
  const [first] = intents;
  if (isReadOnlyCommand(first.command)) return pooledQuestion(intents);
  const strict = strictWords(locale);
  // Words a fragment may add to the best one's: a preposition it starts with, an article or a subject.
  const linking = new Set([...strict.fragmentStarts, ...LEXICONS[locale].fillers]);
  return pooledWrite(read, intents, strict.vocabulary, strict.doseVerbs, linking);
}

/** A question read again: every reading is the same question; the best-ranked reading is the one answered. */
function pooledQuestion(intents: readonly Intent[]): PooledIntent | null {
  const [first] = intents;
  const same = intents.every(
    (i) => isReadOnlyCommand(i.command) && sameQuestion(first.command, i.command),
  );
  // The first reading is the question (a diaper kind said only in a later one is not added: the answer names the kind).
  return same ? first : null;
}

/** A write read again: the best alternative reads it, the others agree or are fragments of the best (see above). */
function pooledWrite(
  read: readonly Read[],
  intents: readonly Intent[],
  vocabulary: ReadonlySet<string>,
  doseVerbs: ReadonlySet<string>,
  linking: ReadonlySet<string>,
): PooledIntent | null {
  const best = intents.find((i) => i.index === 0);
  if (!best) return null;
  if (!intents.every((i) => sameWrite(i.command, best.command))) return null;
  const bestWords = new Set(read[0].words);
  for (const r of read) {
    if (r.numbers) return null;
    if (r.words.some((w) => !vocabulary.has(w) || doseVerbs.has(w))) return null;
    if (r.result.outcome === 'not_understood' && r.result.reason === 'question') return null;
    if (r.result.outcome === 'command') continue;
    // No command of its own: only words the best alternative holds, and linking words (nothing new is heard in it).
    if (!r.words.every((w) => bestWords.has(w) || linking.has(w))) return null;
  }
  return { command: best.command, index: 0 };
}
