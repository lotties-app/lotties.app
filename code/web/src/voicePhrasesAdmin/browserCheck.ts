import { readBuildInfo } from '../config/buildInfo';
import type { SpeechLocale } from '../voice/numberWords';
import {
  PHRASE_FORMAT,
  PHRASE_SCHEMA,
  type RawPhraseDocument,
} from '../voice/phrases/phraseFormat';
import { applyPhrases, type AppliedPhrases, type DroppedPhrase } from '../voice/phrases/phraseGate';
import { AMOUNT_SLOT } from '../voice/phrases/phraseWords';
import {
  PHRASE_LANGUAGES,
  type BrowserCheckReport,
  type DraftEntry,
  type PhraseLanguage,
} from './voicePhrasesApi';

/*
 * The admin browser's check of the draft (docs/design/53-voice-synonym-catalog.md section 4.2): the draft as a
 * document, then `applyPhrases` with every check (S1-S6 and P1, rule T) per language, the same code each phone runs;
 * and W, the words the pinned speech model lacks (a warning, never a block). Pure; nothing here leaves the browser
 * except the report the publish request carries.
 */

/** The model's word list per language: a set, `missing` when the site hosts none (a 404), `failed` when unreadable. */
export type ModelWords = ReadonlySet<string> | 'missing' | 'failed' | 'loading';

export interface DroppedEntry extends DroppedPhrase {
  language: PhraseLanguage;
}

export interface UnknownWords {
  entryId: string;
  language: PhraseLanguage;
  words: string[];
}

export interface BrowserCheck {
  /** The draft hash the check ran on (publish sends it back). */
  draftSha256: string;
  /** The kept entries per language: what a phone of this build would use (the try box reads them). */
  applied: Readonly<Record<PhraseLanguage, AppliedPhrases>>;
  dropped: DroppedEntry[];
  /** Per entry, the words the model lacks (only where the language's list was read). */
  unknown: UnknownWords[];
  /** Languages whose word list could not be read: their vocabulary is not checked. */
  vocabularyUnchecked: PhraseLanguage[];
  ok: boolean;
}

/** The draft of one language as the document a phone would read. */
export function draftDocument(entries: readonly DraftEntry[]): RawPhraseDocument {
  const languages: Record<string, unknown[]> = {};
  for (const language of PHRASE_LANGUAGES) {
    languages[language] = entries
      .filter((entry) => entry.language === language)
      .map(({ id, phrase, intent, slots, trusted }) => ({ id, phrase, intent, slots, trusted }));
  }
  return { format: PHRASE_FORMAT, schema: PHRASE_SCHEMA, version: 0, publishedAt: null, languages };
}

/** The words of a phrase as the grammar spells them (NFC, lower case), the slot left out. */
export function phraseWords(phrase: string): string[] {
  return phrase
    .normalize('NFC')
    .toLowerCase()
    .split(' ')
    .filter((word) => word !== '' && word !== AMOUNT_SLOT);
}

/** The words of `phrase` the model's list lacks. */
export function unknownWordsOf(phrase: string, words: ReadonlySet<string>): string[] {
  return [...new Set(phraseWords(phrase).filter((word) => !words.has(word)))];
}

/** Every check of the draft. */
export function checkDraftInBrowser(
  draftSha256: string,
  entries: readonly DraftEntry[],
  modelWords: Readonly<Record<PhraseLanguage, ModelWords>>,
): BrowserCheck {
  const document = draftDocument(entries);
  const applied = {} as Record<PhraseLanguage, AppliedPhrases>;
  const dropped: DroppedEntry[] = [];
  const unknown: UnknownWords[] = [];
  const vocabularyUnchecked: PhraseLanguage[] = [];
  for (const language of PHRASE_LANGUAGES) {
    applied[language] = applyPhrases(document, language as SpeechLocale, { checks: 'full' });
    dropped.push(...applied[language].dropped.map((drop) => ({ ...drop, language })));
    const words = modelWords[language];
    if (typeof words === 'string') {
      if (entries.some((entry) => entry.language === language)) vocabularyUnchecked.push(language);
      continue;
    }
    for (const entry of entries.filter((e) => e.language === language)) {
      const lacking = unknownWordsOf(entry.phrase, words);
      if (lacking.length > 0) unknown.push({ entryId: entry.id, language, words: lacking });
    }
  }
  return { draftSha256, applied, dropped, unknown, vocabularyUnchecked, ok: dropped.length === 0 };
}

/** This bundle, as the report names it. */
export function bundleId(): string {
  const build = readBuildInfo();
  return `web-${build.version}${build.commit ? `+${build.commit}` : ''}`.slice(0, 128);
}

const MAX_WARNINGS = 200;
const MAX_WARNING_CHARS = 500;

/** The report publish carries: machine words only (codes, ids, the model's missing words), never what was tried. */
export function browserReport(check: BrowserCheck): BrowserCheckReport {
  const warnings = [
    ...check.dropped.map((d) => `drop ${d.language} ${d.id ?? `#${d.index}`} ${d.code}`),
    ...check.unknown.map((u) => `vocabulary ${u.language} ${u.entryId} ${u.words.join(' ')}`),
    ...check.vocabularyUnchecked.map((language) => `vocabulary ${language} not checked`),
  ];
  return {
    bundle: bundleId(),
    ok: check.ok,
    warnings: warnings.slice(0, MAX_WARNINGS).map((w) => w.slice(0, MAX_WARNING_CHARS)),
  };
}
