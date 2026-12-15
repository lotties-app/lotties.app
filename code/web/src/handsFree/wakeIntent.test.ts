import { describe, expect, it } from 'vitest';
import { allContexts } from '../test/handsFreeContexts';
import { isLoggingCommand, type HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import vectors from './wakeFieldVectors.json';
import { nearWord, withinOneEdit } from './wakeIntent';
import { parseWakeAlternatives } from './wakeParser';
import { planWake, understandWake, wakeTier } from './wakeRules';

/*
 * The pooled reading of the n-best list (docs/design/51-wake-word.md section 18, wakeIntent.ts): the owner's field
 * lists, lists it reads, and adversarial lists that must never become a write. A write read loosely always asks for a
 * spoken "sim" (tier B `heard_loosely`), whatever the policy; a question read loosely is answered.
 */

interface Vector {
  id: string;
  locale: string;
  alternatives: string[];
  expect: { command?: HandsFreeCommand; reason?: string; outcome?: string; not?: string };
  loose: boolean;
  /** `broken_bottle`: read by the pt-BR bottle rule A (wakeBottle.ts), not by the pooled reading. */
  rule?: 'broken_bottle';
}

const ALL = [...vectors.field, ...vectors.pooled, ...vectors.adversarial] as Vector[];
const WAKE: Readonly<Record<SpeechLocale, string>> = { 'pt-BR': 'lótis, ', en: 'Lotties, ' };

const parse = (v: Vector, wake = false) => {
  const locale = v.locale as SpeechLocale;
  const list = wake ? v.alternatives.map((text) => WAKE[locale] + text) : v.alternatives;
  return parseWakeAlternatives(list, { locale, units: 'metric' });
};

describe('wakeFieldVectors.json', () => {
  it('has unique ids', () => {
    expect(new Set(ALL.map((v) => v.id)).size).toBe(ALL.length);
  });

  describe.each([false, true])('after a wake form: %s', (wake) => {
    it.each(ALL.map((v) => [v.id, v] as const))('%s', (_, v) => {
      const read = parse(v, wake);
      const { result } = read;
      if (v.expect.command)
        expect(result).toEqual({ outcome: 'command', command: v.expect.command });
      if (v.expect.reason)
        expect(result).toEqual({ outcome: 'not_understood', reason: v.expect.reason });
      if (v.expect.outcome) expect(result.outcome).toBe(v.expect.outcome);
      if (v.expect.not) expect(result.outcome).not.toBe(v.expect.not);
      expect(read.loose, v.id).toBe(v.loose);
    });
  });
});

describe('what a loose reading may do', () => {
  const policyOff = (v: Vector) =>
    allContexts().map(([name, context]) => {
      const understood = understandWake(
        { alternatives: v.alternatives, confidences: v.alternatives.map(() => null) },
        { ...context, locale: v.locale as SpeechLocale, units: 'metric' },
      );
      if (!understood.ok || !('command' in understood))
        return { name, writes: false, tier: 'none' };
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

  it.each(ALL.filter((v) => v.loose).map((v) => [v.id, v] as const))(
    '%s: a write read loosely asks first on every fixture log, policy off',
    (_, v) => {
      for (const planned of policyOff(v)) {
        if (!planned.writes) continue;
        expect(planned.tier, `${v.id} ${planned.name}`).toBe('B');
        expect(planned.reasons, `${v.id} ${planned.name}`).toContain('heard_loosely');
      }
    },
  );

  it.each(vectors.adversarial.map((v) => [v.id, v as Vector] as const))(
    '%s: never plans a write on any fixture log',
    (_, v) => {
      for (const planned of policyOff(v))
        expect(planned.writes, `${v.id} ${planned.name}`).toBe(false);
    },
  );

  it('never gives a bottle, a breastfeed, a pause, a resume, an undo or a session control', () => {
    // A loose bottle comes only from the broken-bottle rule (wakeBottle.ts), never from the pooled reading.
    for (const v of ALL.filter((x) => x.loose && x.rule === undefined)) {
      const { result } = parse(v);
      if (result.outcome !== 'command' || !isLoggingCommand(result.command)) continue;
      expect(['diaper', 'sleep_start', 'sleep_end']).toContain(result.command.kind);
    }
  });

  it('a loose bottle only by the broken-bottle rule, never after the pooled reading', () => {
    for (const v of ALL.filter((x) => x.rule === 'broken_bottle')) {
      const { result, loose } = parse(v);
      expect(loose, v.id).toBe(true);
      expect(result.outcome === 'command' && result.command.kind, v.id).toBe('bottle');
    }
  });
});

describe('near words', () => {
  it('one edit: a letter added, dropped, changed, or two neighbours swapped', () => {
    expect(withinOneEdit('frauda', 'fralda')).toBe(true);
    expect(withinOneEdit('daiper', 'diaper')).toBe(true);
    expect(withinOneEdit('fraldaa', 'fralda')).toBe(true);
    expect(withinOneEdit('frald', 'fralda')).toBe(true);
    expect(withinOneEdit('fauda', 'fralda')).toBe(false);
    expect(withinOneEdit('madeira', 'mamadeira')).toBe(false);
  });

  it('only a word outside the vocabulary of five letters or more, never a sleep verb or a bottle word', () => {
    expect(nearWord('frauda', 'pt-BR')).toBe('fralda');
    expect(nearWord('dormir', 'pt-BR')).toBe('dormir');
    expect(nearWord('acordo', 'pt-BR')).toBe('acordo');
    expect(nearWord('madeira', 'pt-BR')).toBe('madeira');
    expect(nearWord('mamadera', 'pt-BR')).toBe('mamadera');
    expect(nearWord('coco', 'pt-BR')).toBe('coco');
  });
});
