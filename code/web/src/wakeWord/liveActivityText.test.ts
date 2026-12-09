import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import enCore from '../i18n/locales/en/wakeCore.json';
import ptCore from '../i18n/locales/pt-BR/wakeCore.json';
import { WAKE_LANGUAGES, type WakeLanguage } from '../handsFree/wakeConfig';
import type { UnitSystem } from '../units/system';
import { coreSpeechText } from './core/coreSpeechText';
import { wakeData } from './core/wakeCore';
import { ACTIVITY_TEXTS, activityLabel, activityTexts } from './liveActivityText';
import type { PlannedOutcome, SpeechContext } from './wakeSpeech';

/*
 * The Live Activity's texts (docs/design/51-wake-word.md T11): every fixed text and label exists in both languages,
 * native reads the same keys in the same order, and a label never carries a medicine's name, amount, unit or interval.
 */

const AT = '2026-12-09T03:00:00Z';

const context = (language: WakeLanguage, units: UnitSystem = 'metric'): SpeechContext => ({
  language,
  units,
  text: coreSpeechText,
  now: new Date(AT),
});

const OUTCOMES: PlannedOutcome[] = [
  { code: 'bottle_logged', at: AT, amountMl: 120, content: null },
  { code: 'bottle_logged', at: AT, amountMl: 90, content: 'formula' },
  { code: 'bottle_logged', at: AT, amountMl: 60, content: 'breast_milk' },
  { code: 'bottle_started', at: AT, amountMl: 150, content: null },
  { code: 'bottle_started', at: AT, amountMl: 150, content: 'formula' },
  { code: 'bottle_started', at: AT, amountMl: 150, content: 'breast_milk' },
  { code: 'nursing_started', at: AT, side: 'left' },
  { code: 'nursing_started', at: AT, side: 'right' },
  { code: 'nursing_stopped', at: AT, leftSeconds: 300, rightSeconds: 0 },
  { code: 'sleep_started', at: AT, sleepKind: 'nap' },
  { code: 'sleep_started', at: AT, sleepKind: 'night' },
  { code: 'sleep_ended', at: AT, minutes: 40 },
  { code: 'diaper_logged', at: AT, diaper: 'wet' },
  { code: 'diaper_logged', at: AT, diaper: 'dirty' },
  { code: 'diaper_logged', at: AT, diaper: 'both' },
  ...(['bottle', 'nursing', 'sleep', 'diaper', 'medication'] as const).map(
    (entry): PlannedOutcome => ({ code: 'undone', entry, at: AT }),
  ),
  ...(['nursing', 'bottle', 'sleep', 'waking'] as const).flatMap((timer): PlannedOutcome[] => [
    { code: 'timer_paused', at: AT, timer },
    { code: 'timer_resumed', at: AT, timer },
  ]),
  { code: 'medication_logged', at: AT },
];

describe('the Live Activity texts', () => {
  it('are in both languages, short, and never a key', () => {
    for (const language of WAKE_LANGUAGES) {
      const texts = activityTexts(context(language));
      expect(Object.keys(texts)).toEqual([...ACTIVITY_TEXTS]);
      for (const [key, text] of Object.entries(texts)) {
        expect(text, `${language} ${key}`).not.toContain('wakeCore.');
        expect(text.length, `${language} ${key}`).toBeGreaterThan(0);
        expect(text.length, `${language} ${key}`).toBeLessThanOrEqual(240);
      }
    }
    expect(activityTexts(context('pt-BR'))).toMatchObject({
      listening: 'Ouvindo',
      sayWake: 'Diga “Lótis”',
      goAhead: 'Pode falar',
      answerYesNo: 'Responda sim ou não',
      queued: 'Na fila',
      logged: 'Anotado',
      notLogged: 'Não anotei',
    });
    expect(activityTexts(context('en'))).toMatchObject({
      listening: 'Listening',
      sayWake: 'Say “Lotties”',
      goAhead: 'Go ahead',
    });
  });

  it('are what the core gives native in wakeData', () => {
    for (const language of WAKE_LANGUAGES) {
      expect(wakeData(language).activity).toEqual(activityTexts(context(language)));
    }
  });

  it('are the keys native reads, in its order (LottiesWakeCore ActivityTexts.keys)', () => {
    const swift = readFileSync(
      path.resolve(
        __dirname,
        '../../../mobile/ios/Wake/LottiesWakeCore/Sources/LottiesWakeCore/WakeActivity.swift',
      ),
      'utf8',
    );
    const list = /static let keys = \[([^\]]+)\]/.exec(swift)?.[1] ?? '';
    const keys = [...list.matchAll(/"([A-Za-z]+)"/g)].map((match) => match[1]);
    expect(keys).toEqual([...ACTIVITY_TEXTS]);
  });

  it('have the same keys in both catalogs', () => {
    const flat = (value: unknown, prefix = ''): string[] =>
      typeof value === 'object' && value !== null
        ? Object.entries(value).flatMap(([key, inner]) => flat(inner, `${prefix}${key}.`))
        : [prefix];
    expect(flat(ptCore.wakeCore.activity).sort()).toEqual(flat(enCore.wakeCore.activity).sort());
  });
});

describe('activityLabel', () => {
  it('names every command that writes in a few words, in both languages', () => {
    for (const language of WAKE_LANGUAGES) {
      for (const outcome of OUTCOMES) {
        const label = activityLabel(outcome, context(language));
        const what = `${language} ${JSON.stringify(outcome)}`;
        expect(label, what).not.toBeNull();
        expect(label, what).not.toContain('wakeCore.');
        expect(label, what).not.toContain('{{');
        expect(label!.length, what).toBeLessThanOrEqual(80);
        expect(label, what).not.toMatch(/\n/);
      }
    }
  });

  it('says the amount in the person system', () => {
    const bottle: PlannedOutcome = { code: 'bottle_logged', at: AT, amountMl: 120, content: null };
    expect(activityLabel(bottle, context('pt-BR'))).toBe('Mamadeira 120 ml');
    expect(activityLabel(bottle, context('en'))).toBe('Bottle 120 ml');
    expect(activityLabel(bottle, context('en', 'us'))).toBe('Bottle 4.1 oz');
    expect(activityLabel(bottle, context('pt-BR', 'us'))).toBe('Mamadeira 4,1 oz');
    expect(activityLabel({ ...bottle, content: 'formula' }, context('pt-BR'))).toContain('120 ml');
  });

  it('says only that a medicine dose was given: no name, amount, unit or interval (design 51 18.7)', () => {
    for (const language of WAKE_LANGUAGES) {
      const label = activityLabel({ code: 'medication_logged', at: AT }, context(language)) ?? '';
      expect(label).not.toMatch(/\d/);
      expect(label).not.toMatch(/\b(ml|mg|oz|gotas?|drops?|hora|hour)/i);
    }
    expect(activityLabel({ code: 'medication_logged', at: AT }, context('pt-BR'))).toBe(
      'Dose de remédio dada',
    );
  });

  it('is null for what writes nothing', () => {
    const read: PlannedOutcome = { code: 'consent_required' };
    expect(activityLabel(read, context('pt-BR'))).toBeNull();
  });
});
