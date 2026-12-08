import { commandGrammarPhrases, COMMAND_GRAMMAR_MAX_PHRASES } from '../../handsFree/commandGrammar';
import { WAKE_CONFIGS } from '../../handsFree/wakeConfig';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { parseWakeCommand, stripWakeForm } from '../../handsFree/wakeParser';
import type { UnitSystem } from '../../units/system';
import { parseCommand, sameCommand, type ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { strictWords } from '../strictLexicon';
import { parseCommandStrict } from '../strictParser';
import { tapHeard, tapReadingOf, tapRefusal } from '../tapParser';
import { corpusUnderKey } from './phraseCorpus';
import { entriesOf, PHRASE_LIMITS, readPhraseEntry, type RawPhraseDocument } from './phraseFormat';
import {
  PHRASE_INTENTS,
  phraseIntentOf,
  slotsValid,
  type IntentSpec,
  type PhraseIntent,
  type PhraseSlots,
} from './phraseIntents';
import {
  compilePhrase,
  matchTokens,
  phraseResult,
  tokenizedForMatch,
  type CompiledPhrase,
} from './phraseMatch';
import {
  isTeachable,
  refusalOf,
  type AppliedPhrase,
  type AppliedPhrases,
  type DroppedPhrase,
  type PhraseDropCode,
} from './phraseReading';
import { AMOUNT_SLOT, lockedClassOf, phraseFormProblem, phraseKey } from './phraseWords';

export {
  isTeachable,
  phraseReading,
  TEACHABLE_READ_REASONS,
  TEACHABLE_WRITE_REASONS,
  type AppliedPhrase,
  type AppliedPhrases,
  type DroppedPhrase,
  type PhraseDropCode,
  type PhraseReading,
} from './phraseReading';

/*
 * Which voice phrases a phone may use (docs/design/53-voice-synonym-catalog.md sections 2.5, 4.1 and 4.2). Pure, no
 * I/O.
 *
 * `applyPhrases(document, locale)` runs every check per entry with this build's parser, and drops only the entry that
 * fails (with a code):
 * - S1: the intent is a key of the registry (phraseIntents.ts), the slots are exactly its own;
 * - S2: the phrase rule and the `{amount}` rules (phraseWords.ts `phraseFormProblem`);
 * - S3: no locked word (phraseWords.ts `lockedClassOf`, code `locked_<class>`);
 * - S4: no second entry with the same key, or that matches the same words (two `{amount}` phrases included);
 * - S5: no sentence of the adversarial corpora (as said or after its wake form) matches the phrase (phraseCorpus.ts);
 * - S6: at most 200 entries and 4 `{amount}` phrases per language, and the grammar stays under its cap;
 * - P1, rule T (teach, never change): the phrase's own reading without the list, strict, tap and speak, and after every
 *   wake form, for every running timer and (with a slot) both unit systems, is a refusal with a teachable reason; when
 *   the parser v0 (voice/commandParser.ts `parseCommand`) reads a command in it, the entry gives that same command; tap
 *   and speak's word rules (voice/tapParser.ts `tapRefusal`: an order to someone else, a comment on how much or on the
 *   day, a sentence cut short, a question tag...) find nothing to refuse in the phrase with the entry's own command;
 *   and a `diaper_kind` refusal is taught only by a phrase with a word outside the closed vocabulary ("fralda de caca"),
 *   never by known words alone ("fralda": the parser asks which kind on purpose).
 *
 * The parsers read a sentence with the kept entries through phraseReading.ts `phraseReading` (re-exported here).
 */

export interface ApplyOptions {
  /**
   * `full` (default): every check. `cheap`: S1-S4 and S6 only, for a list a page of the same build already checked in
   * full (the locked iPhone's core, design 53 section 5.3).
   */
  checks?: 'full' | 'cheap';
}

/** An `{amount}` phrase adds about this many grammar phrases (handsFree/commandGrammar.ts `bottlePhrases`). */
export const AMOUNT_GRAMMAR_PHRASES = 1550;

const RUNNING: readonly ParseContext['running'][] = [
  {},
  { nursing: true },
  { sleep: true },
  { nursing: true, sleep: true },
];

/** What rule T says an `{amount}` phrase with each spoken amount (a unit fixed by the phrase: numbers only). */
const SAMPLES: Readonly<
  Record<SpeechLocale, { free: readonly string[]; fixed: readonly string[] }>
> = {
  'pt-BR': {
    free: ['120', 'cento e vinte', '5', '90 ml', 'quatro onças'],
    fixed: ['120', 'cento e vinte', '5'],
  },
  en: {
    free: ['120', 'one hundred twenty', '5', '90 ml', 'four ounces'],
    fixed: ['120', 'one hundred twenty', '5'],
  },
};

const WAKE_FORMS = new Map<SpeechLocale, readonly string[]>();

/**
 * The wake forms rule T says a phrase after: every spelling, wake phrase, opener, ask form and request verb of the
 * committed wake data, alone and combined as the parser strips them (handsFree/wakeParser.ts `stripWakeForm`).
 */
export function wakeForms(locale: SpeechLocale): readonly string[] {
  const cached = WAKE_FORMS.get(locale);
  if (cached) return cached;
  const wake = committedWakeWords(locale).wake;
  const [spelling] = [...wake.spellings];
  const join = (...parts: (string | readonly string[])[]) =>
    parts.map((part) => (typeof part === 'string' ? part : part.join(' '))).join(' ');
  const links = ['', ...wake.verbLinks];
  const forms = new Set<string>(['']);
  for (const s of wake.spellings) forms.add(join(s));
  for (const seq of wake.sequences) forms.add(join(seq));
  for (const opener of wake.openers) forms.add(join(opener, spelling));
  for (const ask of wake.askForms) {
    forms.add(join(ask, spelling));
    for (const linker of wake.linkers) {
      for (const verb of wake.infinitives) forms.add(join(ask, spelling, linker, verb));
    }
  }
  for (const verb of wake.verbs) {
    for (const link of links) {
      forms.add(join(verb, link).trim());
      forms.add(join(spelling, verb, link).trim());
      for (const polite of wake.politeAsks) forms.add(join(spelling, polite, verb, link).trim());
      for (const polite of wake.politeWords) forms.add(join(polite, verb, link).trim());
    }
  }
  const list = [...forms].map((form) => (form === '' ? '' : `${form} `));
  WAKE_FORMS.set(locale, list);
  return list;
}

/** One reading as a short text for the admin screen and the tests. */
function describe(
  mode: string,
  result: { outcome: string; reason?: string; command?: { kind: string }; control?: string },
) {
  const what = result.reason ?? result.command?.kind ?? result.control ?? '';
  return `${mode}: ${result.outcome}${what ? ` ${what}` : ''}`;
}

interface Problem {
  code: PhraseDropCode;
  detail?: string;
}

/** The texts rule T reads for a phrase: itself, or (with a slot) one per sample amount. */
function instancesOf(phrase: string, compiled: CompiledPhrase, locale: SpeechLocale): string[] {
  if (!compiled.amount) return [phrase];
  const samples = compiled.unit === null ? SAMPLES[locale].free : SAMPLES[locale].fixed;
  return samples.map((sample) => phrase.replace(AMOUNT_SLOT, sample));
}

/** P1, rule T: null when the phrase only teaches, else why not. */
export function ruleTProblem(
  phrase: string,
  intent: PhraseIntent,
  slots: PhraseSlots,
  locale: SpeechLocale,
  compiled: CompiledPhrase = compilePhrase(phrase, locale),
): Problem | null {
  const unitSystems: readonly UnitSystem[] = compiled.amount ? ['metric', 'us'] : ['metric'];
  const forms = wakeForms(locale);
  const wake = committedWakeWords(locale).wake;
  for (const text of instancesOf(phrase, compiled, locale)) {
    const slot = matchTokens(compiled, tokenizedForMatch(text, locale));
    if (slot === null) return { code: 'never_matches', detail: text };
    // Each distinct rest after a wake form, read once from one full sentence that gives it.
    const byRest = new Map<string, string>();
    for (const form of forms) {
      const said = `${form}${text}`;
      const rest = stripWakeForm(said, locale, wake).rest;
      if (!byRest.has(rest)) byRest.set(rest, said);
    }
    const heard = tapHeard(text, locale);
    for (const units of unitSystems) {
      for (const running of RUNNING) {
        const context: ParseContext = { locale, units, running };
        const strict = parseCommandStrict(text, context);
        const readings = [
          ['strict', strict] as const,
          ['tap', tapReadingOf(heard, parseCommandStrict(heard, context), context)] as const,
          ...[...byRest.values()].map((said) => ['wake', parseWakeCommand(said, context)] as const),
        ];
        for (const [mode, result] of readings) {
          const reason = refusalOf(result);
          if (reason === null || !isTeachable(reason, intent)) {
            return { code: 'not_teachable', detail: `${describe(mode, result)} (${text})` };
          }
          // "fralda" alone: the parser asks which kind on purpose; only a word it lacks may be taught.
          if (reason === 'diaper_kind' && knownWordsOnly(text, locale)) {
            return { code: 'not_teachable', detail: `${describe(mode, result)} (${text})` };
          }
        }
        const v0 = parseCommand(text, context);
        if (v0.outcome !== 'command') continue;
        const own = phraseResult(intent, slots, slot, compiled, context);
        if (own.outcome !== 'command' || !sameCommand(own.command, v0.command)) {
          return { code: 'changes_command', detail: `${describe('v0', v0)} (${text})` };
        }
      }
      // Tap and speak's word rules with the entry's own result: what they refuse on purpose stays refused.
      const own = phraseResult(intent, slots, slot, compiled, { units });
      for (const said of new Set([text, heard])) {
        const refusal = tapRefusal(said, own, locale);
        if (refusal !== null) {
          return { code: 'not_teachable', detail: `tap rules: ${refusal} (${said})` };
        }
      }
    }
  }
  return null;
}

/** Every word of `text` (numbers aside) is in the strict parser's closed vocabulary. */
function knownWordsOnly(text: string, locale: SpeechLocale): boolean {
  const vocabulary = strictWords(locale).vocabulary;
  return tokenizedForMatch(text, locale).tokens.every(
    (token) => token.value !== undefined || vocabulary.has(token.text),
  );
}

/** S5: a corpus sentence the compiled phrase matches, or null. */
function corpusHit(compiled: CompiledPhrase, locale: SpeechLocale): string | null {
  const hit = corpusUnderKey(locale, compiled.matchKey).find(
    (sentence) => matchTokens(compiled, sentence.tokens) !== null,
  );
  return hit ? hit.id : null;
}

/** S4: two compiled phrases that can match the same words. */
function overlaps(a: CompiledPhrase, b: CompiledPhrase): boolean {
  if (a.matchKey !== b.matchKey || a.amount !== b.amount) return false;
  return !a.amount || a.unit === null || b.unit === null || a.unit === b.unit;
}

const BASE_GRAMMAR = new Map<SpeechLocale, number>();

function baseGrammarPhrases(locale: SpeechLocale): number {
  let count = BASE_GRAMMAR.get(locale);
  if (count === undefined) {
    count = commandGrammarPhrases(WAKE_CONFIGS[locale]).length;
    BASE_GRAMMAR.set(locale, count);
  }
  return count;
}

interface Candidate {
  entry: AppliedPhrase;
  index: number;
}

/**
 * The entries of `doc` in `locale` this build may use, and the dropped ones with their codes. (`doc`, never `document`:
 * the iPhone core's bundle is scanned for DOM globals by name.)
 */
export function applyPhrases(
  doc: RawPhraseDocument,
  locale: SpeechLocale,
  options: ApplyOptions = {},
): AppliedPhrases {
  const full = (options.checks ?? 'full') === 'full';
  const raw = entriesOf(doc, locale);
  const kept: Candidate[] = [];
  const dropped: DroppedPhrase[] = [];
  const ids = new Set<string>();
  const keys = new Set<string>();
  const drop = (index: number, id: string | null, problem: Problem) =>
    dropped.push({ id, index, ...problem });
  raw.forEach((value, index) => {
    const entry = readPhraseEntry(value);
    if (entry === null) return drop(index, null, { code: 'entry_shape' });
    const { id } = entry;
    if (index >= PHRASE_LIMITS.entriesPerLanguage)
      return drop(index, id, { code: 'limit_entries' });
    if (ids.has(id)) return drop(index, id, { code: 'duplicate_id' });
    ids.add(id);
    const intent = phraseIntentOf(entry.intent);
    if (intent === null) return drop(index, id, { code: 'intent' });
    const spec: IntentSpec = PHRASE_INTENTS[intent];
    if (!slotsValid(intent, entry.slots)) return drop(index, id, { code: 'slots' });
    const slots = entry.slots as PhraseSlots;
    const form = phraseFormProblem(entry.phrase, locale, spec);
    if (form !== null) return drop(index, id, { code: form });
    const locked = lockedClassOf(entry.phrase, locale, spec.writes);
    if (locked !== null) return drop(index, id, { code: `locked_${locked}` });
    const key = phraseKey(entry.phrase);
    const compiled = compilePhrase(entry.phrase, locale);
    if (keys.has(key) || kept.some((c) => overlaps(c.entry.compiled, compiled))) {
      return drop(index, id, { code: 'duplicate' });
    }
    if (full) {
      const hit = corpusHit(compiled, locale);
      if (hit !== null) return drop(index, id, { code: 'corpus', detail: hit });
      const problem = ruleTProblem(entry.phrase, intent, slots, locale, compiled);
      if (problem !== null) return drop(index, id, problem);
    }
    const amounts = kept.filter((c) => c.entry.compiled.amount).length;
    if (compiled.amount && amounts >= PHRASE_LIMITS.amountPerLanguage) {
      return drop(index, id, { code: 'limit_amount' });
    }
    const grammar =
      baseGrammarPhrases(locale) +
      kept.reduce((sum, c) => sum + (c.entry.compiled.amount ? AMOUNT_GRAMMAR_PHRASES : 1), 0) +
      (compiled.amount ? AMOUNT_GRAMMAR_PHRASES : 1);
    if (grammar > COMMAND_GRAMMAR_MAX_PHRASES) return drop(index, id, { code: 'limit_grammar' });
    keys.add(key);
    const applied: AppliedPhrase = {
      id,
      phrase: entry.phrase,
      intent,
      slots,
      trusted: entry.trusted,
      writes: spec.writes,
      compiled,
    };
    kept.push({ entry: applied, index });
  });
  const entries = kept.map((c) => c.entry);
  const byKey = new Map<string, AppliedPhrase[]>();
  for (const entry of entries) {
    byKey.set(entry.compiled.matchKey, [...(byKey.get(entry.compiled.matchKey) ?? []), entry]);
  }
  return { version: doc.version, locale, entries, dropped, byKey };
}
