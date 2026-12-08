import { commandGrammarPhrases, COMMAND_GRAMMAR_MAX_PHRASES } from '../../handsFree/commandGrammar';
import { WAKE_CONFIGS } from '../../handsFree/wakeConfig';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { parseWakeCommand, stripWakeForm } from '../../handsFree/wakeParser';
import type { UnitSystem } from '../../units/system';
import { parseCommand, sameCommand, type ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { parseCommandStrict } from '../strictParser';
import { tapHeard, tapReadingOf } from '../tapParser';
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
  heardKey,
  matchTokens,
  phraseResult,
  tokenizedForMatch,
  type CompiledPhrase,
  type PhraseResult,
} from './phraseMatch';
import {
  AMOUNT_SLOT,
  holdsHardRefusal,
  lockedClassOf,
  phraseFormProblem,
  phraseKey,
  type LockedClass,
  type PhraseFormCode,
} from './phraseWords';

/*
 * Which voice phrases a phone may use, and when it reads one (docs/design/53-voice-synonym-catalog.md sections 2.5,
 * 4.1 and 4.2). Pure, no I/O.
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
 *   wake form, for every running timer and (with a slot) both unit systems, is a refusal with a teachable reason; and
 *   when the parser v0 (voice/commandParser.ts `parseCommand`) reads a command in it, the entry gives that same command.
 *
 * `phraseReading(text, builtIn, applied, context)` is what the parsers call (task V2): only when their own reading is
 * `not_understood` with a teachable reason, never after a medicine, a negation, delete or undo (refused before any phrase
 * is tried), and never for a write said with a question mark.
 */

/** Built-in refusals a phrase that writes may teach (pinned by phraseGate.test.ts over real phrases). */
export const TEACHABLE_WRITE_REASONS: ReadonlySet<string> = new Set([
  'no_intent',
  'unknown_word',
  'diaper_kind',
  'stray_number',
]);

/** Built-in refusals a question phrase may teach: the write ones and `question`. */
export const TEACHABLE_READ_REASONS: ReadonlySet<string> = new Set([
  ...TEACHABLE_WRITE_REASONS,
  'question',
]);

/** Whether a built-in refusal `reason` may be taught by a phrase of `intent`. */
export function isTeachable(reason: string, intent: PhraseIntent): boolean {
  const reasons = PHRASE_INTENTS[intent].writes ? TEACHABLE_WRITE_REASONS : TEACHABLE_READ_REASONS;
  return reasons.has(reason);
}

export type PhraseDropCode =
  | 'entry_shape'
  | 'intent'
  | 'slots'
  | PhraseFormCode
  | `locked_${LockedClass}`
  | 'duplicate_id'
  | 'duplicate'
  | 'corpus'
  | 'never_matches'
  | 'not_teachable'
  | 'changes_command'
  | 'limit_entries'
  | 'limit_amount'
  | 'limit_grammar';

export interface AppliedPhrase {
  id: string;
  phrase: string;
  intent: PhraseIntent;
  slots: PhraseSlots;
  trusted: boolean;
  /** The intent writes (a matched untrusted entry is then tier B `added_phrase`). */
  writes: boolean;
  compiled: CompiledPhrase;
}

export interface DroppedPhrase {
  /** The entry's id when it had one. */
  id: string | null;
  /** Its position in the language's list. */
  index: number;
  code: PhraseDropCode;
  /** For rule T: which reading said what ("wake: not_understood bare_stop", "v0: command diaper"). */
  detail?: string;
}

export interface AppliedPhrases {
  version: number;
  locale: SpeechLocale;
  entries: readonly AppliedPhrase[];
  dropped: readonly DroppedPhrase[];
  /** The kept entries by `CompiledPhrase.matchKey` (at most one matches a sentence, S4). */
  byKey: ReadonlyMap<string, readonly AppliedPhrase[]>;
}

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

const refusalOf = (result: { outcome: string; reason?: string }) =>
  result.outcome === 'not_understood' ? (result.reason ?? null) : null;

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
        }
        const v0 = parseCommand(text, context);
        if (v0.outcome !== 'command') continue;
        const own = phraseResult(intent, slots, slot, compiled, context);
        if (own.outcome !== 'command' || !sameCommand(own.command, v0.command)) {
          return { code: 'changes_command', detail: `${describe('v0', v0)} (${text})` };
        }
      }
    }
  }
  return null;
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

/** The entries of `document` in `locale` this build may use, and the dropped ones with their codes. */
export function applyPhrases(
  document: RawPhraseDocument,
  locale: SpeechLocale,
  options: ApplyOptions = {},
): AppliedPhrases {
  const full = (options.checks ?? 'full') === 'full';
  const raw = entriesOf(document, locale);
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
  return { version: document.version, locale, entries, dropped, byKey };
}

export interface PhraseReading {
  result: PhraseResult;
  entry: AppliedPhrase;
  /** A phrase that writes and is not trusted yet: tier B `added_phrase` (refused by tap and speak). */
  addedPhrase: boolean;
}

/**
 * The phrase reading of one sentence (what follows the wake form), given the built-in reading of the same words, or
 * null: only a `not_understood` with a reason the matched entry may teach; never when the words hold a medicine, a
 * dose, a negation, delete or undo; never a write said with a question mark.
 */
export function phraseReading(
  text: string,
  builtIn: { outcome: string; reason?: string },
  applied: AppliedPhrases | null,
  context: Pick<ParseContext, 'locale' | 'units'>,
): PhraseReading | null {
  if (applied === null || applied.locale !== context.locale || applied.entries.length === 0)
    return null;
  const reason = refusalOf(builtIn);
  if (reason === null) return null;
  const t = tokenizedForMatch(text, context.locale);
  if (holdsHardRefusal(t.words, context.locale)) return null;
  for (const entry of applied.byKey.get(heardKey(t, context.locale)) ?? []) {
    const slot = matchTokens(entry.compiled, t);
    if (slot === null) continue;
    if (!isTeachable(reason, entry.intent)) return null;
    if (entry.writes && t.questionMark) return null;
    const result = phraseResult(entry.intent, entry.slots, slot, entry.compiled, context);
    return { result, entry, addedPhrase: entry.writes && !entry.trusted };
  }
  return null;
}
