import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  commandGrammar,
  commandGrammarPhrases,
  commandGrammarProblems,
  commandGrammarWords,
  spellEnNumber,
  UNK,
} from './commandGrammar';
import { WAKE_CONFIGS, WAKE_MODELS, wakeGrammarWords } from './wakeConfig';
import { WAKE_MEDICATION_GRAMMAR } from './wakeMedication';
import { parseWakeCommand } from './wakeParser';

/*
 * The English stage 2 command grammar of the Vosk fallback (design 51 sections 2.4, 5 and 16) and its committed copy,
 * which the CI vocabulary check reads. Regenerate the copy after a change with:
 *   WRITE_COMMAND_GRAMMAR=1 npx vitest run src/handsFree/commandGrammar.en.test.ts
 */

const FILE = path.resolve(__dirname, 'commandGrammar.en.json');
const EN = WAKE_CONFIGS.en;

describe('commandGrammar.en.json', () => {
  it('is the generator output (the CI vocabulary check reads this file)', () => {
    const generated = `${JSON.stringify(commandGrammar('en'), null, 2)}\n`;
    if (process.env.WRITE_COMMAND_GRAMMAR === '1') writeFileSync(FILE, generated);
    expect(readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(generated);
  });

  it('meets the native contract, with the English pin and language', () => {
    const grammar = commandGrammar('en');
    expect(commandGrammarProblems(grammar)).toEqual([]);
    expect(grammar.language).toBe('en');
    expect(grammar.model).toBe(WAKE_MODELS.en.name);
    expect(grammar.phrases.at(-1)).toBe(UNK);
    expect(grammar.phrases.length).toBeLessThan(20_000);
  });

  it('is refused under the Portuguese pin or a language that is not one', () => {
    const grammar = commandGrammar('en');
    expect(commandGrammarProblems({ ...grammar, model: WAKE_MODELS['pt-BR'].name })).toHaveLength(
      1,
    );
    expect(commandGrammarProblems({ ...grammar, language: 'es' as 'en' }).join('\n')).toContain(
      'language must be one of pt-BR, en',
    );
    expect(commandGrammarProblems({ ...grammar, phrases: ["it''s", UNK] })).toHaveLength(1);
    expect(commandGrammarProblems({ ...grammar, phrases: ['bottle', UNK] })).toEqual([]);
  });

  it('leaves the Portuguese grammar as it was', () => {
    expect(commandGrammar()).toEqual(commandGrammar('pt-BR'));
    expect(commandGrammar().language).toBe('pt-BR');
  });
});

describe('every English phrase is a command the parser understands (the grammar never drifts from the lexicon)', () => {
  const wakePhrases = new Set(EN.wake.phrases);
  // The medicine sentences are read by the n-best reading only (design 51 section 18.7, commandGrammar.test.ts).
  const medicine = new Set(WAKE_MEDICATION_GRAMMAR.en);
  const phrases = commandGrammarPhrases(EN).filter(
    (p) => p !== UNK && !wakePhrases.has(p) && !medicine.has(p),
  );
  it.each(phrases.map((p) => [p]))('"%s"', (phrase) => {
    const result = parseWakeCommand(phrase, {
      locale: 'en',
      units: 'metric',
      running: { nursing: true },
    });
    expect(['command', 'session', 'needs_amount'], JSON.stringify(result)).toContain(
      result.outcome,
    );
  });

  it('spells every bottle amount the parser reads back', () => {
    for (let n = 1; n <= 500; n += 1) {
      const result = parseWakeCommand(`bottle of ${spellEnNumber(n)} milliliters`, {
        locale: 'en',
        units: 'metric',
      });
      expect(result, spellEnNumber(n)).toEqual({
        outcome: 'command',
        command: { kind: 'bottle', amountMl: n, content: null },
      });
    }
  });

  it('holds the wake phrases (a trace of the wake word) and [unk], never the spoken "lotties"', () => {
    const words = commandGrammarWords(commandGrammar('en'));
    for (const word of wakeGrammarWords(EN).filter((w) =>
      EN.wake.phrases.some((p) => p.split(' ').includes(w)),
    )) {
      expect(words).toContain(word);
    }
    expect(words).toContain(UNK);
    expect(words).not.toContain(EN.spokenWakeWord);
  });
});
