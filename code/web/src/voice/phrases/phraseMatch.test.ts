import { describe, expect, it } from 'vitest';
import { parseCommand, type ParseContext } from '../commandParser';
import type { SpeechLocale } from '../numberWords';
import type { UnitSystem } from '../../units/system';
import {
  amountMlOf,
  compilePhrase,
  heardKey,
  matchTokens,
  phraseResult,
  tokenizedForMatch,
} from './phraseMatch';

/* Exact matching and the {amount} slot (docs/design/53-voice-synonym-catalog.md sections 2.4 and 2.5 point 2). */

const match = (phrase: string, heard: string, locale: SpeechLocale = 'pt-BR') =>
  matchTokens(compilePhrase(phrase, locale), tokenizedForMatch(heard, locale));

const context = (locale: SpeechLocale, units: UnitSystem = 'metric'): ParseContext => ({
  locale,
  units,
});

describe('compilePhrase', () => {
  it.each([
    ['fralda de caca', 'pt-BR', 'fralda de caca'],
    ['mamá de {amount}', 'pt-BR', 'mama de #'],
    ['mamá de {amount} ml', 'pt-BR', 'mama de #'],
    ['mamá de {amount} onças fluidas', 'pt-BR', 'mama de #'],
    ['mamá de {amount} de leite materno', 'pt-BR', 'mama de # de §breastmilk'],
    ['baba of {amount} of formula', 'en', 'baba of # of §formula'],
  ] as const)('%s -> %s', (phrase, locale, key) => {
    expect(compilePhrase(phrase, locale).matchKey).toBe(key);
  });

  it('keeps a unit the phrase fixes right after the slot', () => {
    expect(compilePhrase('mamá de {amount} ml', 'pt-BR').unit).toBe('ml');
    expect(compilePhrase('mamá de {amount} onças fluidas', 'pt-BR').unit).toBe('oz');
    expect(compilePhrase('mamá de {amount}', 'pt-BR').unit).toBeNull();
  });
});

describe('matchTokens: fixed phrases', () => {
  it.each([
    ['fralda de caca', 'fralda de caca', true],
    ['fralda de caca', 'Fralda de caca.', true],
    ['fralda de caca', 'fralda de cacá', true],
    ['fralda de caca', 'fralda de caca?', true],
    ['fralda de caca', 'a fralda de caca', false],
    ['fralda de caca', 'fralda de caca agora', false],
    ['fralda de caca', 'fralda caca', false],
    ['fralda de caca', 'fralda de caca de novo', false],
    ['fralda de caca', 'fralda de 2 caca', false],
    ['fralda de caca', '', false],
    // The tokenizer joins names the same way on both sides.
    ['mamá de leite materno', 'mamá de leite materno', true],
    ['mamá de leite materno', 'mamá de leite do peito', true],
  ] as const)('"%s" vs "%s" -> %s', (phrase, heard, matched) => {
    expect(match(phrase, heard) !== null).toBe(matched);
  });

  it('matches English as English tokenizes it', () => {
    expect(match('stinky diaper', 'Stinky diaper!', 'en')).not.toBeNull();
    expect(match('stinky diaper', 'a stinky diaper', 'en')).toBeNull();
  });
});

describe('matchTokens: the {amount} slot', () => {
  it.each([
    ['mamá de {amount}', 'mamá de 120', 120, null],
    ['mamá de {amount}', 'mamá de cento e vinte', 120, null],
    ['mamá de {amount}', 'mamá de 120 ml', 120, 'ml'],
    ['mamá de {amount}', 'mamá de 120 mililitros', 120, 'ml'],
    ['mamá de {amount}', 'mamá de quatro onças', 4, 'oz'],
    ['mamá de {amount}', 'mamá de uma onça', 1, 'oz'],
    ['mamá de {amount}', 'mamá de 4 onças fluidas', 4, 'oz'],
    ['mamá de {amount}', 'mamá de 0,2 litros', 0.2, 'l'],
    ['mamá de {amount} de fórmula', 'mamá de 90 de fórmula', 90, null],
    ['mamá de {amount} de fórmula', 'mamá de 90 ml de fórmula', 90, 'ml'],
    ['mamá de {amount} ml', 'mamá de 90 ml', 90, 'ml'],
  ] as const)('"%s" vs "%s" -> %s %s', (phrase, heard, value, unit) => {
    expect(match(phrase, heard)).toEqual({ value, unit });
  });

  it.each([
    ['mamá de {amount}', 'mamá de'],
    ['mamá de {amount}', 'mamá de cento e'],
    ['mamá de {amount}', 'mamá de 120 120'],
    ['mamá de {amount}', 'mamá de 1.2.3'],
    ['mamá de {amount}', 'mamá de 120 de fórmula'],
    ['mamá de {amount}', 'mamá 120'],
    ['mamá de {amount}', 'uma mamá de 120'],
    ['mamá de {amount}', 'mamá de 120 ml ml'],
    ['mamá de {amount}', 'mamá de 2 horas'],
    ['mamá de {amount}', 'mamá de uns 120'],
    ['mamá de {amount} ml', 'mamá de 90'],
    ['mamá de {amount} ml', 'mamá de 3 onças'],
    ['mamá de {amount} de fórmula', 'mamá de 90'],
  ] as const)('"%s" never matches "%s"', (phrase, heard) => {
    expect(match(phrase, heard)).toBeNull();
  });

  it('reads English numbers and units', () => {
    expect(match('baba of {amount}', 'baba of one hundred twenty', 'en')).toEqual({
      value: 120,
      unit: null,
    });
    expect(match('baba of {amount}', 'baba of 4 ounces', 'en')).toEqual({ value: 4, unit: 'oz' });
    expect(match('baba of {amount}', 'baba of four and a half ounces', 'en')).toEqual({
      value: 4.5,
      unit: 'oz',
    });
    expect(match('baba of {amount}', 'baba of 4 fl oz', 'en')).toEqual({ value: 4, unit: 'oz' });
    expect(match('baba of {amount}', 'baba of 2 hours', 'en')).toBeNull();
  });
});

describe('amounts follow the built-in bottle', () => {
  const bottle = (phrase: string, heard: string, ctx: ParseContext) => {
    const compiled = compilePhrase(phrase, ctx.locale);
    const slot = matchTokens(compiled, tokenizedForMatch(heard, ctx.locale));
    return slot === null ? null : phraseResult('bottle', { content: null }, slot, compiled, ctx);
  };

  it.each([
    [
      '120',
      'metric',
      { outcome: 'command', command: { kind: 'bottle', amountMl: 120, content: null } },
    ],
    ['4', 'us', { outcome: 'command', command: { kind: 'bottle', amountMl: 118, content: null } }],
    [
      '120 ml',
      'us',
      { outcome: 'command', command: { kind: 'bottle', amountMl: 120, content: null } },
    ],
    [
      '4 onças',
      'metric',
      { outcome: 'command', command: { kind: 'bottle', amountMl: 118, content: null } },
    ],
    [
      '0,2 litros',
      'metric',
      { outcome: 'command', command: { kind: 'bottle', amountMl: 200, content: null } },
    ],
    ['600', 'metric', { outcome: 'out_of_range', amountMl: 600 }],
    ['0', 'metric', { outcome: 'out_of_range', amountMl: 0 }],
    ['20 onças', 'metric', { outcome: 'out_of_range', amountMl: 591 }],
  ] as const)('"mamá de %s" (%s)', (amount, units, expected) => {
    expect(bottle('mamá de {amount}', `mamá de ${amount}`, context('pt-BR', units))).toEqual(
      expected,
    );
  });

  it('gives the amount parseCommand gives for the same number and unit', () => {
    const amounts = [
      '5',
      '20',
      '21',
      '120',
      '300',
      '301',
      '500',
      '4,5',
      'cento e vinte',
      'duzentos e cinquenta',
    ];
    const units = ['', ' ml', ' mililitros', ' onças', ' litros'];
    for (const system of ['metric', 'us'] as const) {
      for (const amount of amounts) {
        for (const unit of units) {
          const ctx = context('pt-BR', system);
          const builtIn = parseCommand(`mamadeira de ${amount}${unit}`, ctx);
          const ours = bottle('mamá de {amount}', `mamá de ${amount}${unit}`, ctx);
          expect(ours, `${amount}${unit} ${system}`).toEqual(builtIn);
        }
      }
    }
  });

  it('uses the units of the context only for a bare number', () => {
    expect(amountMlOf({ value: 4, unit: null }, { units: 'us' })).toBe(118);
    expect(amountMlOf({ value: 4, unit: null }, { units: 'metric' })).toBe(4);
    expect(amountMlOf({ value: 4, unit: 'oz' }, { units: 'metric' })).toBe(118);
  });
});

describe('heardKey', () => {
  it.each([
    ['mamá de 120', 'mama de #'],
    ['mamá de 120 ml', 'mama de #'],
    ['mamá de cento e vinte mililitros de fórmula', 'mama de # de §formula'],
    ['ml de mamá', 'ml de mama'],
  ])('%s -> %s', (heard, key) => {
    expect(heardKey(tokenizedForMatch(heard, 'pt-BR'), 'pt-BR')).toBe(key);
  });
});
