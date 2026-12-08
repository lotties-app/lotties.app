import type { ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { PHRASE_INTENTS, type PhraseIntent, type PhraseSlots } from './phraseIntents';
import {
  heardKey,
  matchTokens,
  phraseResult,
  tokenizedForMatch,
  type CompiledPhrase,
  type PhraseResult,
} from './phraseMatch';
import { holdsHardRefusal, type LockedClass, type PhraseFormCode } from './phraseWords';

/*
 * How the parsers read a sentence with the voice phrases a phone kept (docs/design/53-voice-synonym-catalog.md section
 * 2.5): `phraseReading` is what voice/tapParser.ts `tapPhrasedReadingOf` and handsFree/wakeParser.ts call, only after
 * their own reading, and only when it is `not_understood` with a teachable reason; never after a medicine, a negation,
 * delete or undo word (refused before any phrase is tried), and never for a write said with a question mark.
 * Which entries are kept is phraseGate.ts `applyPhrases` (it imports the parsers, so this module must not import it:
 * the parsers import this one). Pure, no I/O; it also runs in the iPhone's JavaScriptCore core.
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

export interface PhraseReading {
  result: PhraseResult;
  entry: AppliedPhrase;
  /** A phrase that writes and is not trusted yet: tier B `added_phrase` (refused by tap and speak). */
  addedPhrase: boolean;
}

export const refusalOf = (result: { outcome: string; reason?: string }) =>
  result.outcome === 'not_understood' ? (result.reason ?? null) : null;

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

const FOR_TAP = new WeakMap<AppliedPhrases, AppliedPhrases>();

/**
 * The entries tap and speak reads (design 53 section 9 Q2): questions and trusted phrases. Tap and speak has no spoken
 * "sim", so an untrusted phrase that writes is not read there at all: the person gets the built-in refusal.
 */
export function phrasesForTap(applied: AppliedPhrases | null): AppliedPhrases | null {
  if (applied === null) return null;
  let tap = FOR_TAP.get(applied);
  if (!tap) {
    const entries = applied.entries.filter((entry) => entry.trusted || !entry.writes);
    const byKey = new Map<string, AppliedPhrase[]>();
    for (const entry of entries) {
      byKey.set(entry.compiled.matchKey, [...(byKey.get(entry.compiled.matchKey) ?? []), entry]);
    }
    tap = { ...applied, entries, byKey };
    FOR_TAP.set(applied, tap);
  }
  return tap;
}
