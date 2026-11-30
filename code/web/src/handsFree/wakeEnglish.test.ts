import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { allContexts, context, entry, ME, MIN } from '../test/handsFreeContexts';
import type { UnitSystem } from '../units/system';
import { isLoggingCommand, type ParseContext } from '../voice/commandParser';
import { parseTapAlternatives } from '../voice/tapParser';
import corpusFile from './adversarialCorpus.en.json';
import { planHandsFree, type HandsFreeContext } from './handsFreeRules';
import { WAKE_CONFIGS } from './wakeConfig';
import vectors from './wakeEnglishVectors.json';
import { committedWakeWords, wakeKey } from './wakeLexicon';
import {
  parseWakeAlternatives,
  parseWakeCommand,
  stripWakeForm,
  type WakeParseResult,
} from './wakeParser';
import { parseConfirmation, planWake, understandWake, wakeTier } from './wakeRules';

/*
 * The English wake word mode (docs/design/51-wake-word.md section 16): the person says "Lotties"; the parser strips
 * the English wake forms, reads every alternative as English tap and speak does (voice/tapParser.ts) and the wake tiers
 * apply on top (a spoken "yes" for tier B). Vectors in wakeEnglishVectors.json, the corpus in adversarialCorpus.en.json.
 */

interface Expectation {
  kind?: string;
  session?: string;
  outcome?: string;
  reason?: string;
  [slot: string]: unknown;
}

interface Case {
  id: string;
  units?: string;
  running?: { nursing?: boolean; sleep?: boolean };
  text: string;
  expect: Expectation;
}

const EN = WAKE_CONFIGS.en;
const ctxOf = (c: Pick<Case, 'units' | 'running'> = {}): ParseContext => ({
  locale: 'en',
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

const writes = (result: WakeParseResult) =>
  (result.outcome === 'command' && isLoggingCommand(result.command)) ||
  result.outcome === 'session';

const prefixes = vectors.prefixes;
const commands = vectors.commands as Case[];
const cases = vectors.cases as Case[];
const corpus = Object.entries(corpusFile.groups).flatMap(([group, texts]) =>
  texts.map((text, i) => ({ id: `${group}-${String(i + 1).padStart(2, '0')}`, text })),
);
const RUNNING: ParseContext['running'][] = [
  {},
  { nursing: true },
  { sleep: true },
  { nursing: true, sleep: true },
];

describe('wakeEnglishVectors.json', () => {
  it('has unique ids and every recognised spelling and wake phrase as a prefix', () => {
    const ids = [...commands, ...cases, ...vectors.nBest].map((c) => c.id);
    expect(new Set(ids).size).toBe(ids.length);
    const said = new Set(prefixes.map((p) => wakeKey(p.split(/[ ,]/)[0], 'en')));
    for (const spelling of EN.recognized.spellings) {
      expect(said, spelling).toContain(wakeKey(spelling, 'en'));
    }
    for (const phrase of EN.wake.phrases) {
      expect(
        prefixes.some((p) => p.toLowerCase().replace(/,/g, '').startsWith(phrase)),
        phrase,
      ).toBe(true);
    }
  });

  const crossed = commands.flatMap((c) =>
    prefixes.map((prefix) => [`${c.id} "${prefix}"`, prefix, c] as const),
  );
  it.each(crossed)('%s', (_, prefix, c) => {
    check(parseWakeCommand(`${prefix}${c.text}`, ctxOf(c)), c.expect);
  });

  it.each(cases.map((c) => [c.id, c] as const))('%s', (_, c) => {
    check(parseWakeCommand(c.text, ctxOf(c)), c.expect);
  });

  it.each(vectors.nBest.map((c) => [c.id, c] as const))('n-best %s', (_, c) => {
    const { result, index, amountsMl } = parseWakeAlternatives(c.alternatives, ctxOf());
    check(result, c.expect as Expectation);
    expect(index).toBe(c.index);
    expect(amountsMl).toEqual(c.amountsMl);
  });
});

describe('the English wake form', () => {
  const en = committedWakeWords('en').wake;

  it('strips "lot ease", the engine phrase of two words, and never a word of the pt-BR data', () => {
    expect(en.sequences).toEqual([['lot', 'ease']]);
    expect(stripWakeForm('lot ease, she woke up', 'en', en)).toEqual({
      rest: 'she woke up',
      wake: true,
      verb: false,
    });
    for (const pt of ['lótis', 'lotes', 'lote', 'loti']) {
      expect(en.spellings.has(wakeKey(pt, 'en')), pt).toBe(false);
    }
  });

  it('skips "can you" and "please" only right before a request verb', () => {
    expect(stripWakeForm('lotties, can you please log a wet diaper', 'en', en)).toEqual({
      rest: 'a wet diaper',
      wake: true,
      verb: true,
    });
    expect(stripWakeForm('lotties, can you believe it', 'en', en).rest).toBe('can you believe it');
    expect(stripWakeForm('please, she pooped', 'en', en).rest).toBe('please, she pooped');
  });

  it('keeps the pt-BR wake form as it was: no polite form, no phrase of several words', () => {
    const pt = committedWakeWords('pt-BR').wake;
    expect(pt.sequences).toEqual([]);
    expect(pt.politeAsks).toEqual([]);
    expect([...pt.politeWords]).toEqual([]);
    // Unchanged edge: a repeated ask form after the spelling stays in the rest.
    expect(stripWakeForm('peça ao lotes peça ao lotes, dormiu', 'pt-BR', pt).rest).toBe(
      'peça ao lotes, dormiu',
    );
  });

  it('never lists a command word as a spelling', () => {
    const { wake, vocabulary } = committedWakeWords('en');
    for (const spelling of wake.spellings) expect(vocabulary.has(spelling), spelling).toBe(false);
  });
});

/**
 * The wake reading of `text` says what tap and speak says of the words after the wake form, but where tap and speak
 * refuses a bottle limit or a write that could be a question (tier B here).
 */
function sameAsTap(text: string, ctx: ParseContext) {
  const rest = stripWakeForm(text, 'en', committedWakeWords('en').wake).rest;
  const tap = parseTapAlternatives([rest], ctx).result;
  const read = parseWakeAlternatives([text], ctx);
  const wake = read.result;
  // A write that could be a question: tap and speak refuses it, the wake mode asks first (tier B, design 49b 3c).
  if (tap.outcome === 'not_understood' && tap.reason === 'may_be_question') {
    expect(wake.outcome, text).toBe('command');
    expect(read.statement, text).toBe(true);
    return;
  }
  const limit =
    tap.outcome === 'not_understood' &&
    (tap.reason === 'small_bottle' ||
      tap.reason === 'large_bottle' ||
      tap.reason === 'amounts_disagree');
  if (limit) expect(wake).toMatchObject({ outcome: 'command', command: { kind: 'bottle' } });
  else expect(wake, text).toEqual(tap);
}

describe('English wake commands read exactly as English tap and speak (reused, not forked)', () => {
  it.each(commands.filter((c) => !c.expect.session).map((c) => [c.id, c] as const))('%s', (_, c) =>
    sameAsTap(c.text, ctxOf(c)),
  );

  it.each(corpus.map((c) => [c.id, c.text] as const))('corpus %s', (_, text) => {
    for (const running of RUNNING) sameAsTap(text, { ...ctxOf(), running });
  });
});

describe('the English adversarial corpus never becomes a write', () => {
  it('holds at least 300 sentences, each once', () => {
    expect(corpus.length).toBeGreaterThanOrEqual(300);
    expect(new Set(corpus.map((c) => c.text)).size).toBe(corpus.length);
  });

  const items = corpus.flatMap((c) =>
    prefixes.map((prefix) => [`${c.id} "${prefix}"`, `${prefix}${c.text}`] as const),
  );
  it.each(items)('%s', (_, text) => {
    for (const units of ['metric', 'us'] as const) {
      for (const running of RUNNING) {
        const result = parseWakeCommand(text, { locale: 'en', units, running });
        expect(writes(result), JSON.stringify(result)).toBe(false);
      }
    }
  });

  it.each(allContexts())('plans no write on %s', (_, ctx) => {
    for (const c of corpus) {
      for (const prefix of prefixes) {
        const understood = understandWake(
          { alternatives: [`${prefix}${c.text}`], confidences: [null] },
          { ...ctx, locale: 'en', units: 'metric' },
        );
        if (understood.ok && 'session' in understood) throw new Error(`${c.id}: a session control`);
        if (understood.ok) {
          expect(planHandsFree(understood.command, ctx).writes, `${c.id} "${prefix}"`).toEqual([]);
        }
      }
    }
  });

  it('is not written by English tap and speak either', () => {
    const written = corpus.filter((c) =>
      RUNNING.some((running) => {
        const r = parseTapAlternatives([c.text], { ...ctxOf(), running }).result;
        return r.outcome === 'command' && isLoggingCommand(r.command);
      }),
    );
    expect(written.map((c) => c.id)).toEqual([]);
  });
});

describe('every English logging vector, negated, moved in time, asked or reported, writes nothing', () => {
  const logging = commands.filter((c) => c.expect.kind && !c.expect.kind.startsWith('ask_'));
  const twists: ((text: string) => string)[] = [
    (t) => `not ${t}`,
    (t) => `don't ${t}`,
    (t) => `${t} yesterday`,
    (t) => `${t} last night`,
    (t) => `she will ${t}`,
    (t) => `she's going to ${t}`,
    (t) => `${t}?`,
    (t) => `${t}, didn't she`,
    (t) => `i think ${t}`,
    (t) => `maybe ${t}`,
    (t) => `lotties logged ${t}`,
    (t) => `lotties didn't log ${t}`,
    (t) => `${t} at 3 pm`,
    (t) => `${t} 10 minutes ago`,
    (t) => `${t} this morning`,
    (t) => `my husband ${t}`,
    (t) => `the dog ${t}`,
    (t) => `${t} and a bottle of 90`,
    (t) => `${t} with tylenol`,
    (t) => `${t} lotties`,
  ];
  const items = logging.flatMap((c) =>
    twists.flatMap((twist, n) =>
      prefixes.map(
        (prefix) => [`${c.id} #${n} "${prefix}"`, `${prefix}${twist(c.text)}`, c] as const,
      ),
    ),
  );
  it.each(items)('%s', (_, text, c) => {
    const result = parseWakeCommand(text, ctxOf(c));
    expect(writes(result), JSON.stringify(result)).toBe(false);
  });
});

describe('no medicine is ever logged in English', () => {
  const doses = corpusFile.groups.medicine;
  it.each(doses.flatMap((text) => prefixes.map((p) => [`"${p}${text}"`, `${p}${text}`] as const)))(
    '%s',
    (_, text) => {
      const result = parseWakeAlternatives([text, 'bottle of 120 ml'], ctxOf()).result;
      expect(writes(result), JSON.stringify(result)).toBe(false);
    },
  );
});

const NOW = new Date('2026-11-28T14:00:00');

/** understandWake, then planWake and its tier, as the host would run an English utterance. */
function tierOfSaid(said: string[], events: BabyEvent[] = [], noisy = false) {
  const ctx: HandsFreeContext = context(NOW, events);
  const understood = understandWake(
    { alternatives: said, confidences: said.map(() => null) },
    { ...ctx, locale: 'en', units: 'metric' },
  );
  if (!understood.ok || !('command' in understood)) throw new Error(JSON.stringify(understood));
  const plan = planWake(understood.command, ctx);
  return wakeTier(plan, ctx, { noisy, amountsAgree: understood.amountsAgree });
}

describe('English tiers: tier B asks for a spoken "yes"', () => {
  const nursing = (payload: object, extra: Partial<BabyEvent> = {}) =>
    entry(FEEDING_TYPE.id, new Date(NOW.getTime() - 10 * MIN), extra, {
      method: 'breast',
      side: 'left',
      side_since: new Date(NOW.getTime() - 10 * MIN).toISOString(),
      ...payload,
    });
  const sleep = (payload: object, extra: Partial<BabyEvent> = {}) =>
    entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 40 * MIN), extra, { kind: 'nap', ...payload });

  it.each([
    ['lotties, bottle of 120 ml'],
    ['lotties, she drank 90 ml'],
    ['lotties, wet diaper'],
    ['lotties, she fell asleep'],
    ['lotties, left breast'],
  ])('"%s" is tier A', (said) => {
    expect(tierOfSaid([said])).toEqual({ tier: 'A' });
  });

  it('asks for a large, a small and a disputed bottle, which tap and speak refuses', () => {
    expect(tierOfSaid(['lotties, bottle of 350 ml'])).toEqual({
      tier: 'B',
      reasons: ['large_bottle'],
    });
    expect(tierOfSaid(['lotties, bottle of 15 ml'])).toEqual({
      tier: 'B',
      reasons: ['small_bottle'],
    });
    expect(tierOfSaid(['bottle of 120 ml', 'bottle of 220 ml'])).toEqual({
      tier: 'B',
      reasons: ['amounts_disagree'],
    });
    for (const said of ['bottle of 350 ml', 'bottle of 15 ml']) {
      expect(parseTapAlternatives([said], ctxOf()).result.outcome).toBe('not_understood');
    }
  });

  it("asks before stopping someone else's entry, and after a noisy wake", () => {
    expect(tierOfSaid(['lotties, she woke up'], [sleep({})])).toEqual({
      tier: 'B',
      reasons: ['others_entry'],
    });
    expect(
      tierOfSaid(['lotties, stop nursing'], [nursing({ via: 'handsfree' }, { createdBy: ME })]),
    ).toEqual({ tier: 'A' });
    expect(tierOfSaid(['lotties, wet diaper'], [], true)).toEqual({
      tier: 'B',
      reasons: ['noisy'],
    });
  });
});

describe('the English "yes"', () => {
  const said = (text: string, confidence: number | null = 0.9) =>
    parseConfirmation({ alternatives: [text], confidences: [confidence] }, EN);

  it.each([['yes'], ['Yes.'], ['yeah'], ['confirm']])('"%s" confirms', (text) => {
    expect(said(text)).toBe('yes');
  });

  it.each([['no'], ['nope'], ['yes no'], ['No, thanks']])('"%s" refuses', (text) => {
    expect(said(text)).toBe('no');
  });

  it.each([['yes please'], ['yes?'], ['yes 2'], ['sim'], ['okay'], ['sure'], ['yep'], ['']])(
    '"%s" is not a yes',
    (text) => {
      expect(said(text)).toBe('none');
    },
  );

  it('needs a reported confidence of at least 0.6', () => {
    expect(said('yes', 0.59)).toBe('none');
    expect(said('yes', null)).toBe('none');
    expect(said('yes', 0.6)).toBe('yes');
  });
});
