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
import { isReadOnlyCommand } from '../voice/commandParser';
import { allContexts } from '../test/handsFreeContexts';
import { WAKE_CONFIG, WAKE_CONFIGS, wakeGrammarWords } from './wakeConfig';
import { WAKE_MEDICATION_GRAMMAR } from './wakeMedication';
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
  // The medicine sentences are read by the n-best reading only (design 51 section 18.7): checked below.
  const medicine = new Set(WAKE_MEDICATION_GRAMMAR['pt-BR']);
  const phrases = commandGrammarPhrases().filter(
    (p) => p !== UNK && !wakePhrases.has(p) && !medicine.has(p),
  );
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

describe('design 51 section 18: the question phrases add no word to either grammar', () => {
  const BEFORE = { 'pt-BR': 3, en: 2 } as const;
  it.each(Object.keys(BEFORE) as (keyof typeof BEFORE)[])(
    '%s: every word was in the previous version, and every new phrase is a question that only reads',
    (language) => {
      const grammar = commandGrammar(language);
      expect(grammar.version).toBeGreaterThan(BEFORE[language]);
      const questions =
        language === 'pt-BR'
          ? [
              'quando foi a última fralda',
              'quando foi a última fralda de xixi',
              'quando foi a última fralda de cocô',
              'quando ela dormiu',
              'quando ela acordou',
            ]
          : [
              'when was the last diaper',
              'when was the last wet diaper',
              'when was the last dirty diaper',
              'when was the last nap',
              'when was the last sleep',
            ];
      const later: readonly string[] = WAKE_MEDICATION_GRAMMAR[language];
      const others = grammar.phrases.filter(
        (phrase) => !questions.includes(phrase) && !later.includes(phrase),
      );
      const known = new Set(others.flatMap((phrase) => phrase.split(' ')));
      for (const phrase of questions) {
        expect(grammar.phrases).toContain(phrase);
        for (const word of phrase.split(' '))
          expect(known.has(word), `${phrase}: ${word}`).toBe(true);
        const result = parseWakeAlternatives([phrase], {
          locale: language,
          units: 'metric',
        }).result;
        expect(result.outcome === 'command' && isReadOnlyCommand(result.command), phrase).toBe(
          true,
        );
      }
    },
  );
});

describe('design 51 section 18.7: the medicine sentences', () => {
  const VERSIONS = { 'pt-BR': 5, en: 4 } as const;
  /** The words the medicine sentences add: the CI vocabulary check is their only proof (no model here). */
  const NEW_WORDS = {
    'pt-BR': ['algum', 'dar', 'dei', 'remédio', 'tem'],
    en: ['any', 'due', 'gave', 'is', 'medicine'],
  } as const;
  const FILES = { 'pt-BR': 'commandGrammar.json', en: 'commandGrammar.en.json' } as const;

  it.each(Object.keys(VERSIONS) as (keyof typeof VERSIONS)[])(
    '%s: in the committed file, with only the listed new words, each read as its medicine command',
    (language) => {
      const grammar = commandGrammar(language);
      expect(grammar.version).toBe(VERSIONS[language]);
      const committed = JSON.parse(
        readFileSync(path.resolve(__dirname, FILES[language]), 'utf8'),
      ) as { version: number; phrases: string[] };
      expect(committed.version).toBe(VERSIONS[language]);
      const medicine: readonly string[] = WAKE_MEDICATION_GRAMMAR[language];
      const before = new Set(
        grammar.phrases.filter((p) => !medicine.includes(p)).flatMap((p) => p.split(' ')),
      );
      const added = [...new Set(medicine.flatMap((p) => p.split(' ')))]
        .filter((word) => !before.has(word))
        .sort();
      expect(added).toEqual([...NEW_WORDS[language]].sort());
      for (const phrase of medicine) {
        expect(committed.phrases).toContain(phrase);
        const result = parseWakeAlternatives([phrase], { locale: language, units: 'metric' });
        expect(result.result, phrase).toEqual({
          outcome: 'command',
          command: {
            kind:
              phrase.startsWith('dei') || phrase.startsWith('gave')
                ? 'log_medication'
                : 'ask_medication_reminder',
          },
        });
        expect(result.loose).toBe(false);
      }
    },
  );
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
      expect(committed.version).toBeGreaterThanOrEqual(language === 'pt-BR' ? 3 : 2);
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
