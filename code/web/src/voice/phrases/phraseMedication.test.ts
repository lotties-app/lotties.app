import { describe, expect, it } from 'vitest';
import { committedWakeWords } from '../../handsFree/wakeLexicon';
import { WAKE_MEDICATION_GRAMMAR } from '../../handsFree/wakeMedication';
import { parseWakeAlternatives } from '../../handsFree/wakeParser';
import {
  applyAll,
  asApplied,
  corpusTexts,
  hostileEntries,
  PHRASE_LOCALES,
} from '../../test/voicePhraseLists';
import type { ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import { parseTapAlternatives } from '../tapParser';
import { PHRASE_INTENTS, phraseCommand, phraseIntentOf } from './phraseIntents';
import { phrasesForTap } from './phraseReading';

/*
 * A voice phrase can never produce or change a medicine command (docs/design/53-voice-synonym-catalog.md sections 2.3
 * and 2.5; design 51 section 18.7): no phrase intent is a medicine intent, every phrase typed from a medicine sentence
 * or a near miss is dropped, and under a hostile list built from the corpora, the medicine sentences and their near
 * misses, every medicine sentence and every n-best list mixing one with anything reads exactly as without the list.
 */

const MEDICINE_KINDS = new Set(['log_medication', 'ask_medication_reminder']);

/** Sentences close to the medicine commands (wakeMedication.test.ts has the full list; a sample of each kind). */
const NEAR: Record<SpeechLocale, string[]> = {
  'pt-BR': [
    'dei o remédio de 5 ml',
    'dei o remédio agora',
    'dei o remedinho',
    'dei a dipirona',
    'dei o xarope',
    'dei o',
    'o remédio',
    'tem algum remédio',
    'tem algum remédio para dar amanhã',
    'já dei o remédio',
    'dei o remédio e a mamadeira',
  ],
  en: [
    'gave the medicine 5 ml',
    'gave her the medicine',
    'gave the medicines',
    'gave the',
    'the medicine',
    'is any medicine',
    'is any medicine due tomorrow',
    'i gave the medicine',
  ],
};

/** Phrases the gate keeps (the parsers' own examples, phrasePipeline.test.ts), trusted so that they write. */
const TEACHING: Record<
  SpeechLocale,
  { id: string; phrase: string; intent: string; slots: object; trusted: boolean }[]
> = {
  'pt-BR': [
    {
      id: 'm1',
      phrase: 'fralda de caca',
      intent: 'diaper',
      slots: { diaper: 'dirty' },
      trusted: true,
    },
    { id: 'm2', phrase: 'nanou', intent: 'sleep_start', slots: {}, trusted: true },
    {
      id: 'm3',
      phrase: 'mamá de {amount}',
      intent: 'bottle',
      slots: { content: null },
      trusted: true,
    },
    { id: 'm4', phrase: 'cadê a mamá', intent: 'ask_last_feed', slots: {}, trusted: true },
  ],
  en: [
    {
      id: 'm5',
      phrase: 'stinky diaper',
      intent: 'diaper',
      slots: { diaper: 'dirty' },
      trusted: true,
    },
    { id: 'm6', phrase: 'conked out', intent: 'sleep_start', slots: {}, trusted: true },
    {
      id: 'm7',
      phrase: 'baba of {amount}',
      intent: 'bottle',
      slots: { content: null },
      trusted: true,
    },
  ],
};

const context = (locale: SpeechLocale): ParseContext => ({ locale, units: 'metric', running: {} });

describe('voice phrases and medicines', () => {
  it('has no medicine intent: an entry naming one is unknown, and no phrase command is a medicine', () => {
    expect(phraseIntentOf('log_medication')).toBeNull();
    expect(phraseIntentOf('ask_medication_reminder')).toBeNull();
    for (const intent of Object.keys(PHRASE_INTENTS) as (keyof typeof PHRASE_INTENTS)[]) {
      const spec = PHRASE_INTENTS[intent];
      const command = spec.amount ? phraseCommand(intent, {}, 120) : phraseCommand(intent, {});
      expect(MEDICINE_KINDS.has(command.kind)).toBe(false);
    }
  });

  it.each(PHRASE_LOCALES)('drops every phrase typed from a medicine sentence (%s)', (locale) => {
    const { kept } = applyAll(locale, hostileEntries([...WAKE_MEDICATION_GRAMMAR[locale]]));
    expect(kept).toEqual([]);
  });

  it.each(PHRASE_LOCALES)(
    'reads every medicine sentence and n-best mix exactly as without a hostile list (%s)',
    (locale) => {
      const wake = committedWakeWords(locale);
      const sentences = [...WAKE_MEDICATION_GRAMMAR[locale]];
      const near = NEAR[locale];
      const { kept: hostile } = applyAll(
        locale,
        hostileEntries([...sentences, ...near, ...corpusTexts(locale).slice(0, 400)]),
      );
      const { kept: good } = applyAll(locale, TEACHING[locale]);
      const kept = [...hostile, ...good];
      // Phrases the gate keeps take part in every mix below.
      expect(good).toHaveLength(TEACHING[locale].length);
      const phrases = asApplied(locale, kept);
      const others = [
        ...near,
        ...kept.slice(0, 20).map((e) => e.phrase.replace('{amount}', '120')),
      ];
      const lists = [
        ...sentences.map((s) => [s]),
        ...sentences.map((s) => [s, s]),
        ...sentences.flatMap((s) => others.map((o) => [s, o])),
        ...sentences.flatMap((s) => others.map((o) => [o, s])),
      ];
      for (const list of lists) {
        const said = list.map((text) => `${locale === 'en' ? 'lottie' : 'lótis'}, ${text}`);
        const without = parseWakeAlternatives(said, context(locale), wake);
        const withList = parseWakeAlternatives(said, context(locale), wake, phrases);
        expect(withList.result, said.join(' | ')).toEqual(without.result);
        expect(withList.addedPhrase).toBeUndefined();
        const tapWithout = parseTapAlternatives(list, context(locale));
        const tapWith = parseTapAlternatives(list, context(locale), phrasesForTap(phrases));
        expect(tapWith.result, list.join(' | ')).toEqual(tapWithout.result);
        if (tapWith.result.outcome === 'command') {
          expect(MEDICINE_KINDS.has(tapWith.result.command.kind)).toBe(false);
        }
      }
    },
  );
});
