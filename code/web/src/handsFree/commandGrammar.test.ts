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
import { allContexts } from '../test/handsFreeContexts';
import { WAKE_CONFIG, WAKE_CONFIGS, wakeGrammarWords } from './wakeConfig';
import { parseWakeAlternatives, parseWakeCommand } from './wakeParser';
import { planWake, understandWake, wakeTier } from './wakeRules';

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

describe('T10 D2: nothing in either grammar writes at once when it reads as a statement (policy off)', () => {
  const D2 = {
    'pt-BR': ['acaba de dormir', 'ela acaba de dormir', 'acaba de acordar', 'acaba de mamar'],
    en: ['just fell asleep', 'she just fell asleep', 'just woke up', 'she just woke up'],
  } as const;
  const FILES = { 'pt-BR': 'commandGrammar.json', en: 'commandGrammar.en.json' } as const;

  it.each(Object.keys(D2) as (keyof typeof D2)[])(
    '%s: the new phrases are in the committed file the CI vocabulary check reads, and parse as statements',
    (language) => {
      const committed = JSON.parse(
        readFileSync(path.resolve(__dirname, FILES[language]), 'utf8'),
      ) as {
        version: number;
        phrases: string[];
      };
      expect(committed.version).toBe(language === 'pt-BR' ? 3 : 2);
      const words = commandGrammarWords(commandGrammar(language));
      expect(words).toContain(language === 'pt-BR' ? 'acaba' : 'just');
      for (const phrase of D2[language]) {
        expect(committed.phrases).toContain(phrase);
        const result = parseWakeAlternatives([phrase], { locale: language, units: 'metric' });
        expect(result.result.outcome, phrase).toBe('command');
        expect(result.statement, phrase).toBe(true);
      }
    },
  );

  it.each(Object.keys(D2) as (keyof typeof D2)[])(
    '%s: every phrase that parses to a write worded as a statement plans tier B on every fixture log',
    (language) => {
      const config = WAKE_CONFIGS[language];
      const phrases = commandGrammarPhrases(config).filter(
        (p) => p !== UNK && !config.wake.phrases.includes(p),
      );
      let statements = 0;
      for (const phrase of phrases) {
        for (const [name, context] of allContexts()) {
          const understood = understandWake(
            { alternatives: [phrase], confidences: [null] },
            { ...context, locale: language, units: 'metric' },
          );
          if (!understood.ok || !('command' in understood) || !understood.statement) continue;
          statements += 1;
          const plan = planWake(understood.command, context);
          if (plan.writes.length === 0) continue;
          const tier = wakeTier(plan, context, {
            noisy: false,
            amountsAgree: understood.amountsAgree,
            statement: understood.statement,
            checkTwins: true,
            confirmEveryWrite: false,
          });
          expect(tier.tier === 'B' && tier.reasons, `${name}: ${phrase}`).toContain(
            'may_be_question',
          );
        }
      }
      expect(statements).toBeGreaterThan(D2[language].length);
    },
  );
});
