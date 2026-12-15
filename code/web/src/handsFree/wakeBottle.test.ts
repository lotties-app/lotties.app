import { describe, expect, it } from 'vitest';
import { allContexts } from '../test/handsFreeContexts';
import { phraseDoc } from '../test/voicePhraseLists';
import type { ParseContext } from '../voice/commandParser';
import { applyPhrases } from '../voice/phrases/phraseGate';
import { parseTapAlternatives } from '../voice/tapParser';
import { COMMON_BOTTLE_ML } from './wakeBottle';
import { parseWakeAlternatives } from './wakeParser';
import { planWake, understandWake, wakeTier } from './wakeRules';

/*
 * The pt-BR bottle rules of the wake mode's n-best list (wakeBottle.ts, docs/design/51-wake-word.md section 18.9): rule A
 * (a complete bottle over broken pieces of itself is read loosely, always asked first) and rule B (the one common
 * amount among complete readings is the one asked about). Vectors: wakeCommandVectors.json wn-33 to wn-48,
 * wakeFieldVectors.json field-11 to field-13 and adv-25 to adv-40.
 */

const PT: ParseContext = { locale: 'pt-BR', units: 'metric' };

/** The owner's iPhone lists of 2026-12-08, best first. */
const FIELD: readonly string[][] = [
  ['mamadeira de cento e vinte', 'mamadeira de cento e vinte ml', 'mamadeira de cento e vinte e'],
  ['mamadeira cento e vinte', 'mamadeira cento e vinte e', 'mamadeira cinco e vinte'],
  [
    'mamadeira cento e vinte mililitros',
    'mamadeira cinco e vinte mililitros',
    'mamadeira cento e vinte e mililitros',
  ],
];

/** What the wake mode plans on every fixture log with "ask before every write" off. */
const plansOf = (alternatives: readonly string[]) =>
  allContexts().map(([name, context]) => {
    const understood = understandWake(
      { alternatives, confidences: alternatives.map(() => null) },
      { ...context, locale: 'pt-BR', units: 'metric' },
    );
    if (!understood.ok || !('command' in understood)) return { name, writes: false, tier: 'none' };
    const plan = planWake(understood.command, context);
    const tier = wakeTier(plan, context, {
      noisy: false,
      amountsAgree: understood.amountsAgree,
      statement: understood.statement,
      checkTwins: true,
      confirmEveryWrite: false,
      loose: understood.loose,
    });
    return {
      name,
      writes: plan.writes.length > 0,
      tier: tier.tier,
      reasons: tier.tier === 'B' ? tier.reasons : [],
    };
  });

describe('rule A: a complete bottle over broken pieces of itself', () => {
  it.each(FIELD.map((list, i) => [i + 1, list] as const))(
    'field list %i reads the bottle loosely and always asks first',
    (_, list) => {
      const read = parseWakeAlternatives(list, PT);
      expect(read.result).toEqual({
        outcome: 'command',
        command: { kind: 'bottle', amountMl: 120, content: null },
      });
      expect(read.loose).toBe(true);
      expect(read.index).toBe(0);
      for (const planned of plansOf(list)) {
        if (!planned.writes) continue;
        expect(planned.tier, planned.name).toBe('B');
        expect(planned.reasons, planned.name).toContain('heard_loosely');
      }
    },
  );

  it('tap and speak keeps refusing the field lists', () => {
    for (const list of FIELD) {
      expect(parseTapAlternatives(list, PT).result.outcome).toBe('not_understood');
    }
  });

  it('never reads a bottle the best alternative reads only through a voice phrase', () => {
    const phrases = applyPhrases(
      phraseDoc('pt-BR', [
        {
          id: 'b1',
          phrase: 'mamá de {amount}',
          intent: 'bottle',
          slots: { content: null },
          trusted: true,
        },
      ]),
      'pt-BR',
    );
    const read = parseWakeAlternatives(
      ['mamá de 120', 'mamadeira de cento e vinte e'],
      PT,
      undefined,
      phrases,
    );
    expect(read.result).toEqual({ outcome: 'not_understood', reason: 'alternatives_disagree' });
    expect(read.loose).toBe(false);
  });
});

describe('rule B: the one common amount among complete readings', () => {
  it('lists the common amounts in ml', () => {
    expect([...COMMON_BOTTLE_ML]).toEqual([30, 60, 90, 120, 150, 180, 210, 240]);
  });

  it('asks about the common amount: tier B amounts_disagree on every fixture log, policy off', () => {
    const list = ['mamadeira de 125', 'mamadeira de 120'];
    const read = parseWakeAlternatives(list, PT);
    expect(read.result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 120, content: null },
    });
    expect(read.amountsMl).toEqual([125, 120]);
    for (const planned of plansOf(list)) {
      if (!planned.writes) continue;
      expect(planned.tier, planned.name).toBe('B');
      expect(planned.reasons, planned.name).toContain('amounts_disagree');
    }
  });

  it('keeps a best alternative read through a voice phrase', () => {
    const phrases = applyPhrases(
      phraseDoc('pt-BR', [
        {
          id: 'b1',
          phrase: 'mamá de {amount}',
          intent: 'bottle',
          slots: { content: null },
          trusted: true,
        },
      ]),
      'pt-BR',
    );
    const read = parseWakeAlternatives(['mamá de 125', 'mamadeira de 120'], PT, undefined, phrases);
    expect(read.result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 125, content: null },
    });
    expect(read.index).toBe(0);
  });

  it('changes nothing in English', () => {
    const read = parseWakeAlternatives(['bottle of 125 ml', 'bottle of 120 ml'], {
      locale: 'en',
      units: 'metric',
    });
    expect(read.result).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 125, content: null },
    });
    expect(read.index).toBe(0);
  });
});
