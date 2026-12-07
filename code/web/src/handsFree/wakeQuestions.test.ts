import { describe, expect, it } from 'vitest';
import { context, entry, MIN } from '../test/handsFreeContexts';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { coreSpeechText } from '../wakeWord/core/coreSpeechText';
import { infoSpeech, refusedSpeech } from '../wakeWord/wakeSpeech';
import { isReadOnlyCommand, parseCommand, type HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import { planHandsFree } from './handsFreeRules';
import { contextFromSlice, planningSlice } from './planningSlice';
import { parseWakeAlternatives } from './wakeParser';

/*
 * The last-diaper and last-sleep questions (docs/design/51-wake-word.md section 18): what reads as one, what they
 * answer, that they never write, and that a question the app cannot answer says so and names what it can.
 */

const NOW = new Date('2026-12-06T15:00:00');
const at = (minutes: number) => new Date(NOW.getTime() - minutes * MIN);

const ask = (text: string, locale: SpeechLocale) =>
  parseWakeAlternatives([text], { locale, units: 'metric' }).result;

describe('which sentences are the new questions', () => {
  const cases: [SpeechLocale, string, HandsFreeCommand][] = [
    ['pt-BR', 'quando foi a última fralda', { kind: 'ask_last_diaper', diaper: null }],
    ['pt-BR', 'quando foi a última troca de fralda', { kind: 'ask_last_diaper', diaper: null }],
    ['pt-BR', 'quando foi a última fralda de cocô', { kind: 'ask_last_diaper', diaper: 'dirty' }],
    ['pt-BR', 'última fralda de xixi', { kind: 'ask_last_diaper', diaper: 'wet' }],
    ['pt-BR', 'quando ela fez cocô', { kind: 'ask_last_diaper', diaper: 'dirty' }],
    ['pt-BR', 'quando ela dormiu', { kind: 'ask_last_sleep' }],
    ['pt-BR', 'quando ela acordou', { kind: 'ask_last_sleep' }],
    ['pt-BR', 'há quanto tempo ela está dormindo', { kind: 'ask_last_sleep' }],
    ['pt-BR', 'quando foi o último sono', { kind: 'ask_last_sleep' }],
    ['en', 'when was the last diaper', { kind: 'ask_last_diaper', diaper: null }],
    ['en', 'when was the last dirty diaper', { kind: 'ask_last_diaper', diaper: 'dirty' }],
    ['en', 'when did she last poop', { kind: 'ask_last_diaper', diaper: 'dirty' }],
    ['en', 'when did she fall asleep', { kind: 'ask_last_sleep' }],
    ['en', 'when did she wake up', { kind: 'ask_last_sleep' }],
    ['en', 'how long has she been sleeping', { kind: 'ask_last_sleep' }],
    ['en', 'is she asleep', { kind: 'ask_last_sleep' }],
    ['en', 'when was the last nap', { kind: 'ask_last_sleep' }],
  ];
  it.each(cases)('%s "%s"', (locale, text, command) => {
    expect(ask(text, locale)).toEqual({ outcome: 'command', command });
    expect(isReadOnlyCommand(command)).toBe(true);
  });

  const notThese: [SpeechLocale, string][] = [
    // What comes next is never answered with the last one.
    ['pt-BR', 'quando é a próxima mamada'],
    ['pt-BR', 'quando é a próxima soneca'],
    ['en', 'when is the next feed'],
    ['en', 'when is the next nap'],
    // A total of today is not the last sleep.
    ['pt-BR', 'quanto tempo ela dormiu hoje'],
    ['en', 'how long did she sleep today'],
    // Two topics, or no topic: nothing is guessed.
    ['pt-BR', 'quando foi a última mamada e a fralda'],
    ['pt-BR', 'quando foi a última'],
    ['en', 'when was the last'],
    // Statements stay what they were: never a question, never a write without the strict rules.
    ['pt-BR', 'ela está dormindo'],
    ['en', 'she is sleeping'],
  ];
  it.each(notThese)('%s "%s" is none of them', (locale, text) => {
    const result = ask(text, locale);
    if (result.outcome === 'command') {
      expect(['ask_last_diaper', 'ask_last_sleep', 'ask_last_feed']).not.toContain(
        result.command.kind,
      );
    }
    expect(result.outcome === 'command' && !isReadOnlyCommand(result.command)).toBe(false);
  });

  it('the parser v0 reads them too (tap and speak answers them)', () => {
    expect(
      parseCommand('quando foi a última fralda', { locale: 'pt-BR', units: 'metric' }),
    ).toEqual({
      outcome: 'command',
      command: { kind: 'ask_last_diaper', diaper: null },
    });
  });
});

describe('what they answer', () => {
  const events = [
    entry(DIAPER_TYPE.id, at(300), {}, { content: 'DIRTY' }),
    entry(DIAPER_TYPE.id, at(120), {}, { content: 'MIXED' }),
    entry(DIAPER_TYPE.id, at(30), {}, { content: 'WET' }),
    entry(DIAPER_TYPE.id, at(10), { deletedAt: at(5).toISOString() }, { content: 'DIRTY' }),
    entry(SLEEP_TYPE.id, at(400), { endedAt: at(330).toISOString() }, { kind: 'nap' }),
    entry(SLEEP_TYPE.id, at(200), { endedAt: at(110).toISOString() }, { kind: 'nap' }),
    entry(SLEEP_TYPE.id, at(60), {}, { kind: 'bed_time' }),
    entry(
      FEEDING_TYPE.id,
      at(20),
      { endedAt: at(10).toISOString() },
      { method: 'bottle', amount_ml: 90 },
    ),
  ];
  const full = context(NOW, events);
  const plan = (command: HandsFreeCommand) => planHandsFree(command, full);

  it('the newest live diaper; a mixed one answers wet and dirty; never a write', () => {
    expect(plan({ kind: 'ask_last_diaper', diaper: null }).outcome).toEqual({
      code: 'last_diaper',
      at: at(30).toISOString(),
      diaper: 'wet',
      asked: null,
    });
    expect(plan({ kind: 'ask_last_diaper', diaper: 'dirty' }).outcome).toMatchObject({
      at: at(120).toISOString(),
      diaper: 'both',
    });
    expect(plan({ kind: 'ask_last_diaper', diaper: 'both' }).outcome).toMatchObject({
      at: at(120).toISOString(),
    });
    for (const diaper of [null, 'wet', 'dirty', 'both'] as const) {
      expect(plan({ kind: 'ask_last_diaper', diaper }).writes).toEqual([]);
    }
  });

  it('the newest nap or night sleep (never a bed-time marker); running or finished', () => {
    expect(plan({ kind: 'ask_last_sleep' }).outcome).toEqual({
      code: 'last_sleep',
      at: at(200).toISOString(),
      endedAt: at(110).toISOString(),
      sleepKind: 'nap',
    });
    const running = context(NOW, [entry(SLEEP_TYPE.id, at(45), {}, { kind: 'night' })]);
    expect(planHandsFree({ kind: 'ask_last_sleep' }, running).outcome).toEqual({
      code: 'last_sleep',
      at: at(45).toISOString(),
      endedAt: null,
      sleepKind: 'night',
    });
  });

  it('nothing logged: says so', () => {
    const empty = context(NOW, []);
    expect(planHandsFree({ kind: 'ask_last_sleep' }, empty).outcome).toEqual({ code: 'no_sleeps' });
    expect(planHandsFree({ kind: 'ask_last_diaper', diaper: 'wet' }, empty).outcome).toEqual({
      code: 'no_diapers',
      asked: 'wet',
    });
  });

  it('the locked phone answers the same from its snapshot', () => {
    const slice = contextFromSlice(planningSlice(full, { units: 'metric', consentOk: true }), NOW);
    for (const command of [
      { kind: 'ask_last_sleep' },
      { kind: 'ask_last_diaper', diaper: null },
      { kind: 'ask_last_diaper', diaper: 'wet' },
      { kind: 'ask_last_diaper', diaper: 'dirty' },
      { kind: 'ask_last_diaper', diaper: 'both' },
    ] as HandsFreeCommand[]) {
      expect(planHandsFree(command, slice).outcome).toEqual(plan(command).outcome);
    }
  });

  it('speaks facts in both languages', () => {
    const speech = (language: 'pt-BR' | 'en') => ({
      language,
      text: coreSpeechText,
      units: 'metric' as const,
      now: NOW,
    });
    const dirty = plan({ kind: 'ask_last_diaper', diaper: 'dirty' }).outcome;
    expect(infoSpeech(dirty, speech('pt-BR'))).toMatch(
      /^A última fralda de cocô foi às \d\d:\d\d, .+\. Era de xixi e cocô\.$/,
    );
    expect(infoSpeech(dirty, speech('en'))).toMatch(
      /^The last dirty diaper was at \d\d:\d\d, .+\. It was wet and dirty\.$/,
    );
    const sleep = plan({ kind: 'ask_last_sleep' }).outcome;
    expect(infoSpeech(sleep, speech('pt-BR'))).toMatch(
      /^A última soneca foi das \d\d:\d\d às \d\d:\d\d, terminou .+\.$/,
    );
    expect(infoSpeech(sleep, speech('en'))).toMatch(
      /^The last nap was from \d\d:\d\d to \d\d:\d\d, it ended .+\.$/,
    );
  });
});

describe('a question the app cannot answer says so (design 51 section 18)', () => {
  it.each([
    [
      'pt-BR',
      'quando foi a última',
      /^Ainda não sei responder isso\. Posso dizer a última mamada, o leite de hoje, a última fralda e o último sono\.$/,
    ],
    [
      'en',
      'when is the next feed',
      /^I can't answer that yet\. I can tell you the last feed, the milk today, the last diaper and the last sleep\.$/,
    ],
  ] as const)('%s "%s"', (language, text, sentence) => {
    const result = ask(text, language);
    expect(result).toEqual({ outcome: 'not_understood', reason: 'question' });
    const said = refusedSpeech(
      { code: 'not_understood', reason: 'question' },
      { language, text: coreSpeechText, units: 'metric', now: NOW },
    );
    expect(said).toMatch(sentence);
  });
});
