import { describe, expect, it } from 'vitest';
import {
  commandGrammar,
  commandGrammarProblems,
  COMMAND_GRAMMAR_MAX_PHRASES,
  spokenAmounts,
} from '../../handsFree/commandGrammar';
import { phraseDoc } from '../../test/voicePhraseLists';
import { applyPhrases } from './phraseGate';
import { AMOUNT_GRAMMAR_PHRASES } from './phraseGate';
import { phraseGrammarExtra, withPhraseGrammar } from './phraseGrammar';

/*
 * The voice phrases in the Vosk grammar (docs/design/53-voice-synonym-catalog.md sections 5.2 and 5.4): the committed
 * phrases stay as they are, the kept entries go to `extra` (an `{amount}` phrase once per spoken amount), and the result
 * passes the grammar's own checks (the ones native makes).
 */

let ids = 0;
const entry = (phrase: string, intent: string, slots: Record<string, unknown> = {}) => ({
  id: `g${(ids += 1)}`,
  phrase,
  intent,
  slots,
  trusted: false,
});

const PT = commandGrammar('pt-BR');
const EN = commandGrammar('en');

describe('spokenAmounts', () => {
  it('spells every amount as the built-in bottle does, within the gate estimate', () => {
    const free = spokenAmounts('pt-BR', null);
    expect(free).toContain('cento e vinte');
    expect(free).toContain('cento e vinte ml');
    expect(free).toContain('noventa mililitros');
    expect(free).toContain('quatro onças');
    expect(free).toContain('uma onça');
    expect(free.length).toBeLessThanOrEqual(AMOUNT_GRAMMAR_PHRASES);
    expect(spokenAmounts('en', null)).toContain('one hundred twenty milliliters');
    expect(spokenAmounts('en', null).length).toBeLessThanOrEqual(AMOUNT_GRAMMAR_PHRASES);
    expect(spokenAmounts('pt-BR', 'ml')).toHaveLength(500);
    expect(spokenAmounts('pt-BR', 'oz').slice(0, 3)).toEqual(['uma', 'duas', 'três']);
    expect(spokenAmounts('en', 'oz')).toHaveLength(16);
    expect(spokenAmounts('en', 'l')).toEqual([]);
  });
});

describe('phraseGrammarExtra', () => {
  it('adds nothing without a list, with an empty list, or with another language', () => {
    expect(phraseGrammarExtra(PT, null)).toBeNull();
    expect(withPhraseGrammar(PT, null)).toBe(PT);
    const empty = applyPhrases(phraseDoc('pt-BR', []), 'pt-BR');
    expect(withPhraseGrammar(PT, empty)).toBe(PT);
    const applied = applyPhrases(
      phraseDoc('pt-BR', [entry('fralda de caca', 'diaper', { diaper: 'dirty' })]),
      'pt-BR',
    );
    expect(phraseGrammarExtra(EN, applied)).toBeNull();
  });

  it('puts each kept phrase in extra, leaves the committed phrases as they are, and passes the checks', () => {
    const applied = applyPhrases(
      phraseDoc('pt-BR', [
        entry('fralda de caca', 'diaper', { diaper: 'dirty' }),
        entry('mamá de {amount}', 'bottle', { content: null }),
      ]),
      'pt-BR',
    );
    expect(applied.entries).toHaveLength(2);
    const grammar = withPhraseGrammar(PT, applied);
    expect(grammar.phrases).toBe(PT.phrases);
    expect(grammar.version).toBe(PT.version);
    expect(grammar.extra?.phrasesVersion).toBe(9);
    const extra = grammar.extra!.phrases;
    expect(extra[0]).toBe('fralda de caca');
    expect(extra).toContain('mamá de cento e vinte');
    expect(extra).toContain('mamá de cento e vinte ml');
    expect(extra).toContain('mamá de quatro onças');
    expect(extra).not.toContain('mamá de {amount}');
    expect(extra.length).toBe(1 + spokenAmounts('pt-BR', null).length);
    expect(commandGrammarProblems(grammar)).toEqual([]);
  });

  it('expands a phrase that fixes its unit with the bare amounts only', () => {
    const ml = applyPhrases(
      phraseDoc('pt-BR', [entry('mamá de {amount} ml', 'bottle', { content: null })]),
      'pt-BR',
    );
    expect(ml.dropped).toEqual([]);
    const extraMl = phraseGrammarExtra(PT, ml)!.phrases;
    expect(extraMl).toContain('mamá de cento e vinte ml');
    expect(extraMl).toHaveLength(500);
    const oz = applyPhrases(
      phraseDoc('pt-BR', [entry('mamá de {amount} onças', 'bottle', { content: null })]),
      'pt-BR',
    );
    expect(oz.dropped).toEqual([]);
    const extraOz = phraseGrammarExtra(PT, oz)!.phrases;
    expect(extraOz).toContain('mamá de quatro onças');
    expect(extraOz).toHaveLength(16);
  });

  it('never repeats a committed phrase, never adds [unk], and stays under the cap', () => {
    const applied = applyPhrases(
      phraseDoc('pt-BR', [entry('fralda de caca', 'diaper', { diaper: 'dirty' })]),
      'pt-BR',
    );
    const crowded = { ...PT, phrases: [...PT.phrases, 'fralda de caca'] };
    expect(phraseGrammarExtra(crowded, applied)).toBeNull();
    const full = {
      ...PT,
      phrases: Array.from({ length: COMMAND_GRAMMAR_MAX_PHRASES }, (_, i) => `p${i}`),
    };
    expect(phraseGrammarExtra(full, applied)).toBeNull();
  });
});

describe('commandGrammarProblems with extra', () => {
  it('finds a bad extra list', () => {
    const bad = {
      ...PT,
      extra: {
        phrasesVersion: 0,
        phrases: ['fralda de caca', 'fralda de caca', '[unk]', PT.phrases[0]],
      },
    };
    const problems = commandGrammarProblems(bad);
    expect(problems).toContain('extra.phrasesVersion must be a positive integer');
    expect(problems).toContain('extra.phrases has a duplicate');
    expect(problems.some((p) => p.includes('"[unk]"'))).toBe(true);
    expect(problems.some((p) => p.includes('is already in phrases'))).toBe(true);
    expect(commandGrammarProblems({ ...PT, extra: { phrasesVersion: 3, phrases: [] } })).toEqual([
      'extra.phrases is empty',
    ]);
  });
});
