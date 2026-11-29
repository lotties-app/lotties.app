import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  commandGrammar,
  commandGrammarPhrases,
  commandGrammarProblems,
  commandGrammarWords,
  spellPtNumber,
  UNK,
} from './commandGrammar';
import { WAKE_CONFIG, wakeGrammarWords } from './wakeConfig';
import { parseWakeCommand } from './wakeParser';

/*
 * The stage 2 command grammar of the Vosk fallback (design 51 sections 2.4 and 5) and its committed copy, which the CI
 * vocabulary check reads. Regenerate the copy after a change with:
 *   WRITE_COMMAND_GRAMMAR=1 npx vitest run src/handsFree/commandGrammar.test.ts
 */

const FILE = path.resolve(__dirname, 'commandGrammar.json');

describe('commandGrammar.json', () => {
  it('is the generator output (the CI vocabulary check reads this file)', () => {
    const generated = `${JSON.stringify(commandGrammar(), null, 2)}\n`;
    if (process.env.WRITE_COMMAND_GRAMMAR === '1') writeFileSync(FILE, generated);
    expect(readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n')).toBe(generated);
  });

  it('meets the native contract', () => {
    expect(commandGrammarProblems(commandGrammar())).toEqual([]);
    const grammar = commandGrammar();
    expect(grammar.language).toBe('pt-BR');
    expect(grammar.phrases.at(-1)).toBe(UNK);
  });

  it('reports what native would refuse', () => {
    const good = commandGrammar();
    expect(commandGrammarProblems({ ...good, phrases: ['fralda'] })).toEqual([
      'phrases must include [unk]',
    ]);
    expect(commandGrammarProblems({ ...good, phrases: ['Fralda', UNK] })).toHaveLength(1);
    expect(commandGrammarProblems({ ...good, phrases: ['fralda 2', UNK] })).toHaveLength(1);
    expect(commandGrammarProblems({ ...good, phrases: ['fralda', 'fralda', UNK] })).toEqual([
      'phrases has a duplicate',
    ]);
    expect(commandGrammarProblems({ ...good, model: 'other' })).toHaveLength(1);
    expect(commandGrammarProblems({ ...good, version: 0 })).toHaveLength(1);
    expect(
      commandGrammarProblems({
        ...good,
        phrases: Array.from({ length: 20_001 }, (_, i) => `p${'a'.repeat(i % 5)}`),
      }),
    ).toContain('phrases must hold 1 to 20000 phrases');
  });
});

describe('every phrase is a command the parser understands (the grammar never drifts from the lexicon)', () => {
  const wakePhrases = new Set(WAKE_CONFIG.wake.phrases);
  const phrases = commandGrammarPhrases().filter((p) => p !== UNK && !wakePhrases.has(p));
  it.each(phrases.map((p) => [p]))('"%s"', (phrase) => {
    const result = parseWakeCommand(phrase, {
      locale: 'pt-BR',
      units: 'metric',
      running: { nursing: true },
    });
    expect(['command', 'session', 'needs_amount'], JSON.stringify(result)).toContain(
      result.outcome,
    );
  });

  it('spells every bottle amount the parser reads back', () => {
    for (let n = 1; n <= 500; n += 1) {
      const result = parseWakeCommand(`mamadeira de ${spellPtNumber(n)} ml`, {
        locale: 'pt-BR',
        units: 'metric',
      });
      expect(result).toEqual({
        outcome: 'command',
        command: { kind: 'bottle', amountMl: n, content: null },
      });
    }
  });

  it('holds the wake phrases (a trace of the wake word) and [unk], never "lótis" (not in the model)', () => {
    const words = commandGrammarWords();
    for (const word of wakeGrammarWords().filter((w) =>
      WAKE_CONFIG.wake.phrases.some((p) => p.split(' ').includes(w)),
    )) {
      expect(words).toContain(word);
    }
    expect(words).toContain(UNK);
    expect(words).not.toContain(WAKE_CONFIG.spokenWakeWord);
  });
});
