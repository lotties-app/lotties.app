import { describe, expect, it } from 'vitest';
import type { UnitSystem } from '../units/system';
import { parseCommand, type ParseContext } from './commandParser';
import vectors from './handsFreeCommandVectors.json';
import type { SpeechLocale } from './numberWords';
import { parseAlternativesStrict, parseCommandStrict } from './strictParser';

/*
 * The strict parser (design 51 section 5.1): the wake word mode's rules without the wake form, which tap and speak reads
 * through voice/tapParser.ts (its whole pipeline: handsFree/tapPipeline.test.ts). The parser v0 itself is unchanged
 * (commandParser.test.ts keeps every vector).
 */

const pt: ParseContext = { locale: 'pt-BR', units: 'metric' };
const running: ParseContext = { ...pt, running: { nursing: true, sleep: true } };
const reason = (text: string, context: ParseContext = pt) => {
  const result = parseCommandStrict(text, context);
  return result.outcome === 'not_understood' ? result.reason : result.outcome;
};

describe('the refusals of fix round 1', () => {
  it.each([
    ['acabou', 'bare_stop'],
    ['já acabou', 'bare_stop'],
    ['terminou', 'bare_stop'],
    ['parou', 'bare_stop'],
    ['pronto', 'bare_stop'],
    ['ela parou', 'bare_stop'],
    ['duas mamadeiras', 'count'],
    ['três mamadeiras', 'count'],
    ['2 mamadeiras de 120', 'ambiguous_amount'],
    ['3 mamadeira', 'count'],
    ['120 mamadeira', 'count'],
    ['mamadeira de cento e', 'cut_number'],
    ['mamadeira de duzentos e', 'cut_number'],
    ['mamadeira de 120 e', 'cut_number'],
    ['à direita', 'side_alone'],
    ['esquerdo', 'side_alone'],
    ['lado direito', 'side_alone'],
    ['pare de cocô', 'conflict'],
    ['pare de cem de leite materno', 'conflict'],
    ['troquei a mamadeira de duzentos de fórmula', 'conflict'],
    ['pegou no peito', 'unknown_word'],
    ['caiu no peito direito', 'unknown_word'],
    ['com duas mamadeiras', 'fragment'],
    ['mamadeira de 120 com remédio', 'medication'],
    ['novalgina cinco', 'medication'],
    ['dei duas gotas', 'medication'],
    ['um comprimido', 'medication'],
    ['dois puffs da bombinha', 'medication'],
    ['xarope de 5 ml', 'medication'],
    ['soro no nariz', 'medication'],
    ['vitamina d', 'medication'],
    ['deu antitérmico com 38 graus', 'medication'],
    ['dei 5 ml com 38 graus', 'medication'],
    ['dei 3 ml de alivium', 'medication'],
  ])('"%s" is %s', (text, expected) => {
    expect(reason(text, running)).toBe(expected);
  });

  it('keeps the commands that name what they do', () => {
    expect(parseCommandStrict('parou de mamar', running)).toEqual({
      outcome: 'command',
      command: { kind: 'nursing_stop' },
    });
    expect(parseCommandStrict('o sono acabou', running)).toEqual({
      outcome: 'command',
      command: { kind: 'sleep_end' },
    });
    expect(parseCommandStrict('peito direito', pt)).toEqual({
      outcome: 'command',
      command: { kind: 'nursing_start', side: 'right' },
    });
    expect(parseCommandStrict('mamadeira de cento e vinte', pt)).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 120, content: null },
    });
    expect(parseCommandStrict('fralda de xixi e cocô', pt)).toEqual({
      outcome: 'command',
      command: { kind: 'diaper', diaper: 'both' },
    });
  });
});

describe('the n-best rule', () => {
  it('lets the best alternative decide and any disagreeing one refuse', () => {
    expect(parseAlternativesStrict(['peixe esquerdo', 'peito esquerdo'], pt).result).toEqual({
      outcome: 'not_understood',
      reason: 'no_intent',
    });
    expect(parseAlternativesStrict(['dormiu', 'não dormiu'], pt).result).toEqual({
      outcome: 'not_understood',
      reason: 'negation',
    });
    expect(parseAlternativesStrict(['dormiu', 'hmm'], pt).result).toEqual({
      outcome: 'command',
      command: { kind: 'sleep_start' },
    });
  });
});

interface VectorCase {
  id: string;
  locale: string;
  units?: string;
  running?: { nursing?: boolean; sleep?: boolean };
  text: string;
  expect: { kind?: string };
}

describe('existing tap vectors under the strict rules (what the switch would change)', () => {
  it('changes only the vectors listed here, each to a refusal', () => {
    const changed = (vectors.cases as VectorCase[])
      .filter((c) => c.expect.kind !== undefined)
      .filter((c) => {
        const context: ParseContext = {
          locale: c.locale as SpeechLocale,
          units: (c.units ?? 'metric') as UnitSystem,
          running: c.running,
        };
        const strict = parseCommandStrict(c.text, context);
        expect(strict.outcome === 'command' ? strict : parseCommand(c.text, context)).toEqual(
          parseCommand(c.text, context),
        );
        return strict.outcome !== 'command';
      })
      .map((c) => c.id);
    expect(changed).toEqual(STRICT_CHANGES);
  });
});

/** Legitimate tap vectors the strict rules refuse (states, a bare stop, a side alone, an amount without a bottle). */
const STRICT_CHANGES: string[] = [
  'pt-09',
  'en-03',
  'pt-num-12',
  'pt-num-18',
  'pt-var-03',
  'pt-var-04',
  'pt-var-09',
  'pt-var-10',
  'pt-var-11',
  'pt-var-13',
  'pt-var-14',
  'pt-run-01',
  'pt-run-02',
  'en-num-05',
  'en-var-01',
  'en-var-02',
  'en-var-09',
  'en-var-15',
  'en-run-01',
  'en-run-02',
  'hf-34',
  'hf-52',
  // "A madeira de 100 de leite materno": "madeira" is read only by tap and speak (tapParser.ts `tapHeard`).
  'hf-81',
];
