import { describe, expect, it } from 'vitest';
import { commandGrammarPhrases, UNK } from '../handsFree/commandGrammar';
import { WAKE_CONFIGS } from '../handsFree/wakeConfig';
import { PHRASE_INTENTS } from '../voice/phrases/phraseIntents';
import { AMOUNT_SLOT } from '../voice/phrases/phraseWords';
import {
  builtInPhrases,
  builtInReading,
  groupKey,
  intentOfCommand,
  matchesSearch,
  withAmountSlot,
} from './builtInPhrases';
import { PHRASE_LANGUAGES, type PhraseLanguage } from './voicePhrasesApi';

/*
 * The built-in phrases the admin screen lists (docs/design/53-voice-synonym-catalog.md section 6): every phrase shown
 * is read by the real parser as the command it is listed under, and every grammar phrase the parser reads as an
 * admin-mappable command is shown (as itself or as its `{amount}` form).
 */

/** Amounts an `{amount}` form is read with: in range in ml, and (the small ones) in ounces. */
const AMOUNTS: Readonly<Record<PhraseLanguage, readonly string[]>> = {
  'pt-BR': ['quatro', 'dez', 'noventa', 'cento e vinte'],
  en: ['four', 'ten', 'ninety', 'one hundred twenty'],
};
const OUNCE_AMOUNTS: Readonly<Record<PhraseLanguage, readonly string[]>> = {
  'pt-BR': ['quatro', 'dez'],
  en: ['four', 'ten'],
};

const saysOunces = (form: string) => /\b(onças?|ounces?)\b/.test(form);

describe.each(PHRASE_LANGUAGES)('the built-in phrases of %s', (language) => {
  const groups = builtInPhrases(language);

  it('reads every shown phrase as the command and values it is listed under', () => {
    for (const group of groups) {
      for (const form of group.phrases) {
        const samples = form.includes(AMOUNT_SLOT)
          ? (saysOunces(form) ? OUNCE_AMOUNTS : AMOUNTS)[language].map((n) =>
              form.replace(AMOUNT_SLOT, n),
            )
          : [form];
        for (const sample of samples) {
          const command = builtInReading(sample, language);
          const mapped = command && intentOfCommand(command);
          expect(mapped && groupKey(mapped.intent, mapped.slots), sample).toBe(group.key);
        }
      }
    }
  });

  it('shows every grammar phrase read as a mappable command, under that command', () => {
    const shown = new Map(
      groups.flatMap((group) => group.phrases.map((form) => [form, group.key] as const)),
    );
    for (const phrase of commandGrammarPhrases(WAKE_CONFIGS[language])) {
      if (phrase === UNK) continue;
      const command = builtInReading(phrase, language);
      const mapped = command && intentOfCommand(command);
      if (!mapped) continue;
      const key = groupKey(mapped.intent, mapped.slots);
      const form = command.kind === 'bottle' ? withAmountSlot(phrase, language) : phrase;
      expect(shown.get(form), phrase).toBe(key);
    }
  });

  it('lists only commands a phrase can be added for, each group once, no phrase twice', () => {
    const intents = new Set(Object.keys(PHRASE_INTENTS));
    expect(groups.every((group) => intents.has(group.intent))).toBe(true);
    expect(new Set(groups.map((g) => g.key)).size).toBe(groups.length);
    const all = groups.flatMap((g) => g.phrases);
    expect(new Set(all).size).toBe(all.length);
    // Every command of the registry has built-in phrases in both languages.
    expect(new Set(groups.map((g) => g.intent))).toEqual(intents);
  });

  it('keeps the list compact: bottle amounts are one {amount} form, not one phrase per number', () => {
    const total = groups.reduce((sum, g) => sum + g.phrases.length, 0);
    expect(total).toBeLessThan(150);
    const bottles = groups.filter((g) => g.intent === 'bottle').flatMap((g) => g.phrases);
    expect(bottles.every((form) => form.includes(AMOUNT_SLOT))).toBe(true);
  });
});

describe('withAmountSlot', () => {
  it.each([
    ['mamadeira de cento e vinte e cinco ml', 'pt-BR', 'mamadeira de {amount} ml'],
    ['uma mamadeira de dez de fórmula', 'pt-BR', 'uma mamadeira de {amount} de fórmula'],
    ['mamadeira de três', 'pt-BR', 'mamadeira de {amount}'],
    ['bottle of one hundred and twenty', 'en', 'bottle of {amount}'],
    ['bottle of two and a half ounces', 'en', 'bottle of {amount} and a half ounces'],
    ['fralda de xixi', 'pt-BR', 'fralda de xixi'],
  ] as const)('%s -> %s', (phrase, language, form) => {
    expect(withAmountSlot(phrase, language)).toBe(form);
  });
});

describe('matchesSearch', () => {
  it('ignores accents, case and extra spaces', () => {
    expect(matchesSearch('fralda de cocô', 'COCO')).toBe(true);
    expect(matchesSearch('fralda de coco', 'cocô')).toBe(true);
    expect(matchesSearch('quando foi a última  mamada', 'ultima mamada')).toBe(true);
    expect(matchesSearch('fralda de xixi', 'cocô')).toBe(false);
    expect(matchesSearch('anything', '  ')).toBe(true);
  });
});
