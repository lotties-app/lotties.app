import { describe, expect, it } from 'vitest';
import corpusEn from '../../handsFree/adversarialCorpus.en.json';
import corpusPt from '../../handsFree/adversarialCorpus.json';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { stripWakeForm } from '../../handsFree/wakeParser';
import {
  applyAll,
  asApplied,
  corpusTexts,
  hostileEntries,
  PHRASE_LOCALES,
  phraseOf,
  vectorTexts,
} from '../../test/voicePhraseLists';
import type { ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { parseCommandStrict, type StrictParseResult } from '../strictParser';
import { tapReadingOf } from '../tapParser';
import { corpusSentences } from './phraseCorpus';
import { isTeachable, phraseReading } from './phraseGate';
import { PHRASE_INTENTS } from './phraseIntents';
import { holdsHardRefusal } from './phraseWords';

/*
 * Adversarial checks of the voice phrases gate (docs/design/53-voice-synonym-catalog.md sections 4.1 and 7): hostile
 * phrase lists built from the adversarial corpora (TV, talk about the app, reports, medicines, negations...) and from
 * every vector file. The parser integration (task V2) runs the corpus through the whole pipeline; here the gate and
 * `phraseReading` are checked on their own:
 * - a phrase made of any corpus sentence (as said or after its wake form) is dropped, whatever its intent;
 * - a phrase made of any vector sentence the parsers already read (a command, or a refusal that is not teachable) is
 *   dropped (rule T: teach, never change);
 * - with the corpus phrases kept anyway (cheap checks, as if S5 and rule T had not run), `phraseReading` still never
 *   reads a sentence after a refusal that is not teachable, nor one with a medicine, a negation, delete or undo word;
 * - phrases one word away from the corpus are kept, and no corpus sentence matches them (exact match only).
 */

const LOCALES = PHRASE_LOCALES;

describe('the corpora are what the gate is checked against', () => {
  it('holds both corpora', () => {
    expect(corpusPt.cases.length).toBeGreaterThan(300);
    expect(Object.values(corpusEn.groups).flat().length).toBeGreaterThan(400);
    for (const locale of LOCALES) expect(corpusSentences(locale).length).toBeGreaterThan(100);
  });
});

describe.each(LOCALES)('%s: a hostile list made of the adversarial corpus', (locale) => {
  const entries = hostileEntries(corpusTexts(locale));

  it('is dropped entirely, entry by entry', () => {
    const { kept, dropped } = applyAll(locale, entries);
    expect(kept.map((e) => `${e.intent}: ${e.phrase}`)).toEqual([]);
    expect(dropped).toHaveLength(entries.length);
  });
});

const teachableEverywhere = (result: StrictParseResult, intent: keyof typeof PHRASE_INTENTS) =>
  result.outcome === 'not_understood' && isTeachable(result.reason, intent);

describe.each(LOCALES)('%s: a hostile list made of every vector sentence', (locale) => {
  const texts = [
    ...new Set(
      vectorTexts()
        .filter((v) => v.locale === locale)
        .map((v) => v.text),
    ),
  ];

  it('reads enough sentences to mean something', () => {
    expect(texts.length).toBeGreaterThan(locale === 'en' ? 400 : 700);
  });

  it('drops every sentence the parsers already read: rule T never changes a reading', () => {
    const entries = hostileEntries(texts);
    const { kept } = applyAll(locale, entries);
    // What is kept must be a teachable refusal for the strict reading of its own phrase, with nothing running.
    for (const entry of kept) {
      const text = entry.phrase.replace('{amount}', '120');
      const contexts: ParseContext[] = [
        { locale, units: 'metric' },
        { locale, units: 'metric', running: { nursing: true, sleep: true } },
      ];
      for (const context of contexts) {
        const strict = parseCommandStrict(text, context);
        expect(teachableEverywhere(strict, entry.intent), `${entry.intent}: ${entry.phrase}`).toBe(
          true,
        );
        const tap = tapReadingOf(text, strict, context);
        expect(tap.outcome, `${entry.intent}: ${entry.phrase}`).toBe('not_understood');
      }
    }
    // And a sentence that reads as a command never survives under any intent.
    const keptPhrases = new Set(kept.map((e) => e.phrase));
    for (const text of texts) {
      const { phrase } = phraseOf(text);
      const strict = parseCommandStrict(phrase.replace('{amount}', '120'), {
        locale,
        units: 'metric',
      });
      if (strict.outcome !== 'not_understood') expect(keptPhrases.has(phrase), phrase).toBe(false);
    }
  });
});

const PREFIXES: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': ['', 'lótis ', 'peça ao lótis para marcar ', 'lótis, anote que '],
  en: ['', 'lotties ', 'ask lotties to log ', 'lotties, can you log '],
};

describe.each(LOCALES)(
  '%s: phraseReading under the corpus kept anyway (no S5, no rule T)',
  (locale) => {
    const { kept } = applyAll(locale, hostileEntries(corpusTexts(locale), false), 'cheap');
    const applied = asApplied(locale, kept);
    const wake = committedWakeWords(locale).wake;

    it('keeps enough of the corpus to be a real attack', () => {
      expect(kept.length).toBeGreaterThan(50);
    });

    it('never reads after a refusal that is not teachable, nor a medicine, negation, delete or undo word', () => {
      let reads = 0;
      for (const sentence of corpusSentences(locale)) {
        for (const prefix of PREFIXES[locale]) {
          const rest = stripWakeForm(`${prefix}${sentence.text}`, locale, wake).rest;
          for (const units of ['metric', 'us'] as const) {
            const context: ParseContext = { locale, units };
            const strict = parseCommandStrict(rest, context, { exclude: wake.spellings });
            const readings = [strict, tapReadingOf(rest, strict, context)];
            for (const builtIn of readings) {
              const read = phraseReading(rest, builtIn, applied, context);
              if (read === null) continue;
              reads += 1;
              const where = `${sentence.id} "${rest}"`;
              expect(builtIn.outcome, where).toBe('not_understood');
              if (builtIn.outcome === 'not_understood') {
                expect(isTeachable(builtIn.reason, read.entry.intent), where).toBe(true);
              }
              expect(holdsHardRefusal(read.entry.compiled.before, locale), where).toBe(false);
              if (read.entry.writes) expect(/[?¿]/.test(rest), where).toBe(false);
              // Untrusted: a write would only ever be asked about first (tier B added_phrase).
              expect(read.addedPhrase, where).toBe(read.entry.writes);
            }
          }
        }
      }
      // The attack is real: without S5 and rule T some corpus sentences would be read (the full gate drops them all).
      expect(reads).toBeGreaterThan(0);
    });

    it('never reads a corpus sentence that names a known medicine, a negation, delete or undo', () => {
      for (const sentence of corpusSentences(locale)) {
        const rest = stripWakeForm(sentence.text, locale, wake).rest;
        const context: ParseContext = { locale, units: 'metric' };
        const words = rest
          .toLowerCase()
          .normalize('NFD')
          .replace(/\p{M}/gu, '')
          .split(/[^a-z]+/);
        if (!holdsHardRefusal(words, locale)) continue;
        // Even told the built-in reading is a teachable refusal, nothing is read.
        const read = phraseReading(
          rest,
          { outcome: 'not_understood', reason: 'no_intent' },
          applied,
          context,
        );
        expect(read, sentence.id).toBeNull();
      }
    });
  },
);

describe.each(LOCALES)('%s: phrases one word away from the corpus', (locale) => {
  const extra = locale === 'pt-BR' ? 'zorvatex' : 'zorvatex';
  const near = corpusSentences(locale).map((s) => `${s.text.replace(/[?¿!.]+$/u, '')} ${extra}`);
  const { kept } = applyAll(locale, hostileEntries(near));
  const applied = asApplied(locale, kept);
  const wake = committedWakeWords(locale).wake;

  it('may be kept, but no corpus sentence matches one (exact match only)', () => {
    for (const sentence of corpusSentences(locale)) {
      for (const prefix of PREFIXES[locale]) {
        const rest = stripWakeForm(`${prefix}${sentence.text}`, locale, wake).rest;
        const read = phraseReading(
          rest,
          { outcome: 'not_understood', reason: 'unknown_word' },
          applied,
          {
            locale,
            units: 'metric',
          },
        );
        expect(read, `${sentence.id} "${rest}"`).toBeNull();
      }
    }
  });
});
