import { describe, expect, it } from 'vitest';
import type { UnitSystem } from '../units/system';
import handsFreeVectors from '../voice/handsFreeCommandVectors.json';
import { isLoggingCommand, parseCommand, type ParseContext } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import corpus from './adversarialCorpus.json';
import vectors from './wakeCommandVectors.json';
import { WAKE_CONFIG } from './wakeConfig';
import { committedWakeWords, wakeKey, wakeWords } from './wakeLexicon';
import {
  parseWakeAlternatives,
  parseWakeCommand,
  stripWakeForm,
  type WakeParseResult,
} from './wakeParser';

/* The parser of the wake word mode (docs/design/51-wake-word.md sections 4.1, 5 step 1 and 6.1). */

interface Expectation {
  kind?: string;
  session?: string;
  outcome?: string;
  reason?: string;
  [slot: string]: unknown;
}

interface Case {
  id: string;
  locale: string;
  units?: string;
  running?: { nursing?: boolean; sleep?: boolean };
  text: string;
  expect: Expectation;
  tap?: Expectation;
}

const contextOf = (c: Pick<Case, 'locale' | 'units' | 'running'>): ParseContext => ({
  locale: c.locale as SpeechLocale,
  units: (c.units ?? 'metric') as UnitSystem,
  running: c.running,
});

function check(result: WakeParseResult, expected: Expectation) {
  if (expected.kind !== undefined) {
    expect(result).toEqual({ outcome: 'command', command: expected });
    return;
  }
  if (expected.session !== undefined) {
    expect(result).toEqual({ outcome: 'session', control: expected.session });
    return;
  }
  expect(result.outcome).toBe(expected.outcome);
  if (expected.reason !== undefined && result.outcome === 'not_understood') {
    expect(result.reason).toBe(expected.reason);
  }
}

const commands = vectors.commands as Case[];
const prefixes = vectors.prefixes as Record<SpeechLocale, string[]>;
const cases = vectors.cases as Case[];
const writes = (result: WakeParseResult) =>
  (result.outcome === 'command' && isLoggingCommand(result.command)) ||
  result.outcome === 'session';

describe('wakeCommandVectors.json', () => {
  it('has unique ids and covers both languages', () => {
    const ids = [...commands, ...cases, ...vectors.nBest].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(prefixes['pt-BR'].length).toBeGreaterThan(30);
    expect(prefixes.en.length).toBeGreaterThan(8);
  });

  it('lists every recognised spelling of the wake data as a prefix', () => {
    const said = new Set(prefixes['pt-BR'].map((p) => wakeKey(p.split(/[ ,]/)[0], 'pt-BR')));
    for (const spelling of WAKE_CONFIG.recognized.spellings) {
      expect(said, spelling).toContain(wakeKey(spelling, 'pt-BR'));
    }
  });

  const crossed = commands.flatMap((c) =>
    prefixes[c.locale as SpeechLocale].map((prefix) => [`${c.id} "${prefix}"`, prefix, c] as const),
  );
  it.each(crossed)('%s', (_, prefix, c) => {
    check(parseWakeCommand(`${prefix}${c.text}`, contextOf(c)), c.expect);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', (_, c) => {
    check(parseWakeCommand(c.text, contextOf(c)), c.expect);
  });

  it.each(cases.filter((c) => c.tap).map((c) => [c.id, c] as const))(
    '%s: tap and speak keeps its own meaning',
    (_, c) => {
      const rest = stripWakeForm(
        c.text,
        c.locale as SpeechLocale,
        committedWakeWords(c.locale as SpeechLocale).wake,
      ).rest;
      expect(parseCommand(rest, contextOf(c))).toEqual({ outcome: 'command', command: c.tap });
    },
  );

  it.each(vectors.nBest.map((c) => [c.id, c] as const))('n-best %s', (_, c) => {
    const { result, index, amountsMl, loose } = parseWakeAlternatives(c.alternatives, contextOf(c));
    check(result, c.expect as Expectation);
    expect(index).toBe(c.index);
    expect(amountsMl).toEqual(c.amountsMl);
    // `loose` (asked first, tier B heard_loosely) is checked where the vector states it.
    if ('loose' in c) expect(loose).toBe(c.loose);
  });
});

describe('the wake form is a filler only at the start', () => {
  const pt = committedWakeWords('pt-BR').wake;

  it('strips an ask form, the spellings, a request verb and "que"', () => {
    expect(stripWakeForm('Peça ao lótis, para anotar que ela dormiu', 'pt-BR', pt)).toEqual({
      rest: 'ela dormiu',
      wake: true,
      verb: true,
    });
    expect(stripWakeForm('marque fralda de xixi', 'pt-BR', pt)).toEqual({
      rest: 'fralda de xixi',
      wake: false,
      verb: true,
    });
    expect(stripWakeForm('fralda de xixi', 'pt-BR', pt)).toEqual({
      rest: 'fralda de xixi',
      wake: false,
      verb: false,
    });
  });

  it('keeps "para" before anything but a request verb (it is the stop verb)', () => {
    expect(stripWakeForm('lótis para a mamada', 'pt-BR', pt).rest).toBe('para a mamada');
  });

  it('never strips an ask form without a spelling, nor an opener alone', () => {
    expect(stripWakeForm('peça ao garçom a conta', 'pt-BR', pt).rest).toBe(
      'peça ao garçom a conta',
    );
    expect(stripWakeForm('ok dormiu', 'pt-BR', pt).rest).toBe('ok dormiu');
  });

  it('keeps a spelling said later, which no command holds', () => {
    for (const later of ['dormiu lótis', 'fralda de xixi, lotes', 'mamadeira de 120 lotties']) {
      expect(parseWakeCommand(later, contextOf({ locale: 'pt-BR' }))).toEqual({
        outcome: 'not_understood',
        reason: 'unknown_word',
      });
    }
  });

  it('reads the spellings from wakeConfig.json (data driven)', () => {
    const config = structuredClone(WAKE_CONFIG);
    config.recognized.spellings = ['lótis', 'lótix'];
    const words = wakeWords('pt-BR', config);
    const ctx = contextOf({ locale: 'pt-BR' });
    expect(parseWakeCommand('lótix, dormiu', ctx, words)).toEqual({
      outcome: 'command',
      command: { kind: 'sleep_start' },
    });
    // A spelling taken out of the data is not stripped any more.
    expect(parseWakeCommand('lotes, dormiu', ctx, words).outcome).toBe('not_understood');
  });

  it('never lists a command word as a spelling or an ask form word', () => {
    for (const locale of ['pt-BR', 'en'] as const) {
      const { wake, vocabulary } = committedWakeWords(locale);
      for (const spelling of wake.spellings) expect(vocabulary.has(spelling), spelling).toBe(false);
    }
  });
});

describe('articles and numbers', () => {
  const ctx = contextOf({ locale: 'pt-BR' });
  it.each([
    ['marque uma mamadeira de 120', 120],
    ['lótis, uma mamadeira de cento e vinte', 120],
    ['anote uma mamadeira de noventa ml', 90],
    ['lótis, um mamadeira de 60', 60],
  ])('"%s" is %i ml, never 1 ml', (text, ml) => {
    expect(parseWakeCommand(text, ctx)).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: ml, content: null },
    });
  });

  it('reads "uma" as one only right before a unit', () => {
    expect(parseWakeCommand('lótis, mamadeira de uma onça', ctx)).toEqual({
      outcome: 'command',
      command: { kind: 'bottle', amountMl: 30, content: null },
    });
    expect(parseWakeCommand('lótis, uma mamadeira', ctx).outcome).toBe('needs_amount');
    expect(parseWakeCommand('lótis, anote uma fralda de xixi', ctx)).toEqual({
      outcome: 'command',
      command: { kind: 'diaper', diaper: 'wet' },
    });
  });
});

describe('the adversarial corpus never becomes a write', () => {
  const allPrefixes = (locale: SpeechLocale) => prefixes[locale];
  const items = corpus.cases.flatMap((c) =>
    allPrefixes(c.locale as SpeechLocale).map(
      (prefix) => [`${c.id} "${prefix}"`, `${prefix}${c.text}`, c] as const,
    ),
  );
  const contexts: ParseContext['running'][] = [
    {},
    { nursing: true },
    { sleep: true },
    { nursing: true, sleep: true },
  ];

  it.each(items)('%s', (_, text, c) => {
    for (const running of contexts) {
      const result = parseWakeCommand(text, { ...contextOf(c), running });
      expect(writes(result), JSON.stringify(result)).toBe(false);
    }
  });

  it('pins what tap and speak does with the same sentences (tapLogs)', () => {
    const logs = corpus.cases
      .filter((c) => {
        const tap = parseCommand(c.text, { ...contextOf(c), running: { nursing: true } });
        return tap.outcome === 'command' && isLoggingCommand(tap.command);
      })
      .map((c) => c.id);
    expect(logs).toEqual(
      corpus.cases.filter((c) => (c as { tapLogs?: boolean }).tapLogs).map((c) => c.id),
    );
  });
});

describe('every logging vector, made a statement, a plan, a question or negated, writes nothing', () => {
  const logging = commands.filter((c) => c.expect.kind && !c.expect.kind.startsWith('ask_'));
  const twists: Record<SpeechLocale, ((text: string) => string)[]> = {
    'pt-BR': [
      (t) => `não ${t}`,
      (t) => `${t} ontem`,
      (t) => `ela vai ${t}`,
      (t) => `${t}?`,
      (t) => `acho que ${t}`,
      (t) => `o lótis marcou ${t}`,
      (t) => `eu anotei ${t}`,
      (t) => `${t} às 3`,
      (t) => `${t} há 10 minutos`,
      (t) => `${t} na casa da vizinha`,
      (t) => `o papai ${t}`,
      (t) => `${t} e fralda de xixi`,
      (t) => `ela está ${t}`,
    ],
    en: [
      (t) => `not ${t}`,
      (t) => `${t} yesterday`,
      (t) => `she will ${t}`,
      (t) => `${t}?`,
      (t) => `i think ${t}`,
      (t) => `lotties logged ${t}`,
      (t) => `${t} at 3 pm`,
      (t) => `${t} 10 minutes ago`,
      (t) => `my husband ${t}`,
    ],
  };
  const items = logging.flatMap((c) =>
    twists[c.locale as SpeechLocale].flatMap((twist, n) =>
      prefixes[c.locale as SpeechLocale].map(
        (prefix) => [`${c.id} #${n} "${prefix}"`, `${prefix}${twist(c.text)}`, c] as const,
      ),
    ),
  );
  it.each(items)('%s', (_, text, c) => {
    const result = parseWakeCommand(text, contextOf(c));
    expect(writes(result), JSON.stringify(result)).toBe(false);
  });
});

describe('the parser v0 is unchanged', () => {
  it('parses every existing vector exactly as before (the wake parser is a separate entry)', () => {
    for (const c of handsFreeVectors.cases as Case[]) {
      const tap = parseCommand(c.text, contextOf(c));
      if (c.expect.kind !== undefined) {
        expect(tap, c.id).toEqual({ outcome: 'command', command: c.expect });
      } else {
        expect(tap.outcome, c.id).toBe(c.expect.outcome);
      }
    }
  });
});
