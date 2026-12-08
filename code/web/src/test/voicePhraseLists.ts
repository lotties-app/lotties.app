import tapEnglishVectors from '../handsFree/tapEnglishVectors.json';
import tapReviewVectors from '../handsFree/tapReviewVectors.json';
import wakeVectors from '../handsFree/wakeCommandVectors.json';
import wakeEnglishVectors from '../handsFree/wakeEnglishVectors.json';
import wakeFieldVectors from '../handsFree/wakeFieldVectors.json';
import { committedWakeWords } from '../handsFree/wakeLexicon';
import { stripWakeForm } from '../handsFree/wakeParser';
import handsFreeVectors from '../voice/handsFreeCommandVectors.json';
import type { SpeechLocale } from '../voice/numberWords';
import { corpusSentences } from '../voice/phrases/phraseCorpus';
import type { RawPhraseDocument } from '../voice/phrases/phraseFormat';
import { applyPhrases } from '../voice/phrases/phraseGate';
import { PHRASE_INTENTS } from '../voice/phrases/phraseIntents';
import type { AppliedPhrase, AppliedPhrases, DroppedPhrase } from '../voice/phrases/phraseReading';

/*
 * Hostile voice phrase lists for the tests (docs/design/53-voice-synonym-catalog.md sections 4.1 and 7): phrases an
 * admin could type from every sentence of the adversarial corpora and of the vector files, applied through the gate in
 * documents that respect its limits. Test-only.
 */

export const PHRASE_LOCALES: readonly SpeechLocale[] = ['pt-BR', 'en'];

/** A sentence as an admin would type it: lower case, letters and spaces, each number as the slot. */
export function phraseOf(text: string): { phrase: string; amount: boolean } {
  const phrase = text
    .normalize('NFC')
    .toLowerCase()
    .replace(/\d+(?:[.,:]\d+)*/g, ' {amount} ')
    .replace(/[^\p{L}{} ]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { phrase, amount: phrase.includes('{amount}') };
}

/** The ways an admin may type a sentence without punctuation: apostrophes dropped, or contractions opened. */
export const typings = (text: string): string[] => {
  const opened = text
    .replace(/[’`´]/g, "'")
    .replace(/n't\b/gi, ' not')
    .replace(/'s\b/gi, ' is')
    .replace(/'re\b/gi, ' are')
    .replace(/'ll\b/gi, ' will')
    .replace(/'m\b/gi, ' am')
    .replace(/'ve\b/gi, ' have')
    .replace(/'d\b/gi, ' would');
  return [...new Set([phraseOf(text).phrase, phraseOf(opened).phrase])];
};

let next = 0;

/** Entries for every typing of every text, under several intents (a bottle when it holds a number). */
export const hostileEntries = (texts: readonly string[], trusted = true) =>
  texts
    .flatMap((text) => typings(text))
    .flatMap((phrase) => {
      const amount = phrase.includes('{amount}');
      if (phrase === '') return [];
      const make = (intent: string, slots: Record<string, unknown>) => ({
        id: `h${(next += 1)}`,
        phrase,
        intent,
        slots,
        trusted,
      });
      if (amount) return [make('bottle', { content: null })];
      return [
        make('sleep_start', {}),
        make('diaper', { diaper: 'dirty' }),
        make('nursing_start', { side: 'left' }),
        make('ask_last_feed', {}),
        make('ask_last_diaper', { diaper: null }),
      ];
    });

export const phraseDoc = (locale: SpeechLocale, entries: unknown[]): RawPhraseDocument => ({
  format: 'lotties-voice-phrases',
  schema: 1,
  version: 9,
  publishedAt: null,
  languages: { [locale]: entries },
});

/** Every entry through `applyPhrases` in documents that respect the limits (one intent per document, S4). */
export function applyAll(
  locale: SpeechLocale,
  entries: { intent: string }[],
  checks: 'full' | 'cheap' = 'full',
): { kept: AppliedPhrase[]; dropped: DroppedPhrase[] } {
  const kept: AppliedPhrase[] = [];
  const dropped: DroppedPhrase[] = [];
  const intents = [...new Set(entries.map((e) => e.intent))];
  for (const intent of intents) {
    const mine = entries.filter((e) => e.intent === intent);
    const size = PHRASE_INTENTS[intent as keyof typeof PHRASE_INTENTS]?.amount ? 4 : 150;
    for (let at = 0; at < mine.length; at += size) {
      const applied = applyPhrases(phraseDoc(locale, mine.slice(at, at + size)), locale, {
        checks,
      });
      kept.push(...applied.entries);
      dropped.push(...applied.dropped);
    }
  }
  return { kept, dropped };
}

/** One list of kept entries (as if published together), by key. */
export function asApplied(locale: SpeechLocale, kept: readonly AppliedPhrase[]): AppliedPhrases {
  const byKey = new Map<string, AppliedPhrase[]>();
  for (const entry of kept) {
    byKey.set(entry.compiled.matchKey, [...(byKey.get(entry.compiled.matchKey) ?? []), entry]);
  }
  return { version: 9, locale, entries: kept, dropped: [], byKey };
}

/** Every corpus sentence, as said and after its wake form. */
export const corpusTexts = (locale: SpeechLocale) => {
  const wake = committedWakeWords(locale).wake;
  const said = corpusSentences(locale).map((s) => s.text);
  return [...new Set([...said, ...said.map((text) => stripWakeForm(text, locale, wake).rest)])];
};

/** Every sentence of the vector files with its language (prefixes aside: they are wake forms, not commands). */
export function vectorTexts(): { locale: SpeechLocale; text: string }[] {
  const out: { locale: SpeechLocale; text: string }[] = [];
  const walk = (value: unknown, locale: SpeechLocale) => {
    if (typeof value === 'string') return;
    if (Array.isArray(value)) {
      for (const item of value) {
        if (typeof item === 'string') out.push({ locale, text: item });
        else walk(item, locale);
      }
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const record = value as Record<string, unknown>;
    const here = record.locale === 'en' || record.locale === 'pt-BR' ? record.locale : locale;
    for (const [key, item] of Object.entries(record)) {
      if (key === 'prefixes' || key === '_doc') continue;
      if (key === 'text' && typeof item === 'string') out.push({ locale: here, text: item });
      else if (key === 'alternatives' || typeof item === 'object') walk(item, here);
    }
  };
  walk(handsFreeVectors, 'pt-BR');
  walk(wakeVectors, 'pt-BR');
  walk(wakeFieldVectors, 'pt-BR');
  walk(tapReviewVectors, 'pt-BR');
  walk(wakeEnglishVectors, 'en');
  walk(tapEnglishVectors, 'en');
  return out;
}

/** Every n-best list of the vector files with its language. */
export function vectorLists(): { locale: SpeechLocale; alternatives: string[] }[] {
  const out: { locale: SpeechLocale; alternatives: string[] }[] = [];
  const walk = (value: unknown, locale: SpeechLocale) => {
    if (Array.isArray(value)) {
      for (const item of value) walk(item, locale);
      return;
    }
    if (typeof value !== 'object' || value === null) return;
    const record = value as Record<string, unknown>;
    const here = record.locale === 'en' || record.locale === 'pt-BR' ? record.locale : locale;
    for (const [key, item] of Object.entries(record)) {
      if (key === 'prefixes' || key === '_doc') continue;
      const strings = (list: unknown): list is string[] =>
        Array.isArray(list) && list.length > 0 && list.every((x) => typeof x === 'string');
      if (key === 'alternatives' && strings(item)) out.push({ locale: here, alternatives: item });
      else if (key === 'nbest' && Array.isArray(item) && item.every(strings)) {
        for (const list of item) out.push({ locale: here, alternatives: list });
      } else if (typeof item === 'object') walk(item, here);
    }
  };
  walk(handsFreeVectors, 'pt-BR');
  walk(wakeVectors, 'pt-BR');
  walk(wakeFieldVectors, 'pt-BR');
  walk(tapReviewVectors, 'pt-BR');
  walk(wakeEnglishVectors, 'en');
  walk(tapEnglishVectors, 'en');
  return out;
}
