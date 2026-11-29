import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { ACCOUNT, allContexts, BABY, context, entry, MIN } from '../test/handsFreeContexts';
import { flOzToMl } from '../units/convert';
import type { UnitSystem } from '../units/system';
import vectors from './tapEnglishVectors.json';
import {
  planHandsFree,
  understand,
  WRITTEN,
  type HandsFreeContext,
  type HandsFreeOutcome,
  type HandsFreePlan,
} from './handsFreeRules';
import { tapGate } from './tapRules';

/*
 * Hands-free in English (docs/design/49b section 3b), through the pipeline the runner chains (`understand`,
 * `planHandsFree`, `tapGate`; tapRunner.test.ts runs the same through runHeard on a store): the sentences of the English
 * audit (tapEnglishVectors.json) never write what they must not, never write a wrong entry, and the refusals of normal
 * English commands are pinned so a change shows.
 */

const NOW = new Date('2026-11-28T14:00:00');

function plan(ctx: HandsFreeContext, units: UnitSystem, ...alternatives: string[]): HandsFreePlan {
  const understood = understand(
    { alternatives, confidences: alternatives.map(() => null) },
    { ...ctx, locale: 'en', units },
  );
  if (!understood.ok) return { outcome: understood.outcome, writes: [], remember: null };
  return tapGate(planHandsFree(understood.command, ctx), ctx, understood);
}

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MIN);
const pausedAt = { paused_at: ago(2).toISOString() };
const nursing = (extra: object = {}) =>
  entry(
    FEEDING_TYPE.id,
    ago(10),
    {},
    {
      method: 'breast',
      side: 'left',
      side_since: ago(10).toISOString(),
      ...extra,
    },
  );
const sleep = (extra: object = {}) => entry(SLEEP_TYPE.id, ago(40), {}, { kind: 'nap', ...extra });
const bottle = (extra: object = {}) =>
  entry(FEEDING_TYPE.id, ago(5), {}, { method: 'bottle', amount_ml: 120, ...extra });

function undoLog(): HandsFreeContext {
  const diaper = entry(
    DIAPER_TYPE.id,
    ago(5),
    { createdBy: null, endedAt: NOW.toISOString() },
    { content: 'WET', via: 'handsfree' },
  );
  return context(NOW, [diaper], {
    last: {
      kind: 'created',
      account: ACCOUNT,
      babyId: BABY,
      eventId: diaper.id,
      entry: 'diaper',
      at: diaper.startedAt,
      stamp: diaper.updatedAt,
    },
    lastStored: diaper,
  });
}

/** Every log a command may need: nothing, running and paused timers of each kind, an undo slot. */
const LOGS = (): HandsFreeContext[] => [
  context(NOW, []),
  context(NOW, [nursing()]),
  context(NOW, [sleep()]),
  context(NOW, [nursing(pausedAt)]),
  context(NOW, [sleep(pausedAt)]),
  context(NOW, [bottle()]),
  context(NOW, [bottle(pausedAt)]),
  undoLog(),
];

type Verdict = 'ok' | 'refused' | 'answered' | 'WRONG';

const ANSWERS = new Set(['last_feed', 'no_feeds', 'milk_today', 'no_milk_today']);

/** Whether `outcome` is what `expected` (the audit's notation) asks for, in `units`. */
function matches(expected: string, outcome: HandsFreeOutcome, units: UnitSystem): boolean {
  const [kind, arg] = expected.split(':');
  switch (kind) {
    case 'bottle': {
      if (outcome.code !== 'bottle_logged' && outcome.code !== 'bottle_started') return false;
      if (arg === undefined || arg === 'any') return true;
      const bare = arg.startsWith('bare');
      const n = Number(bare ? arg.slice(4) : arg);
      const ml = bare && units === 'us' ? flOzToMl(n) : n;
      return Math.abs(outcome.amountMl - ml) <= 1;
    }
    case 'nurse':
      return (
        outcome.code === 'nursing_started' &&
        (arg === undefined || arg === 'any' || outcome.side === arg)
      );
    case 'nurse_stop':
      return outcome.code === 'nursing_stopped';
    case 'sleep_start':
      return outcome.code === 'sleep_started';
    case 'sleep_end':
      return outcome.code === 'sleep_ended';
    case 'diaper':
      return outcome.code === 'diaper_logged' && outcome.diaper === arg;
    case 'pause':
    case 'resume': {
      const code = kind === 'pause' ? 'timer_paused' : 'timer_resumed';
      return outcome.code === code && (arg === undefined || outcome.timer === arg);
    }
    case 'undo':
      return outcome.code === 'undone';
    default:
      return false;
  }
}

function verdict(text: string, expected: string, units: UnitSystem): Verdict {
  let best: Verdict = 'refused';
  for (const ctx of LOGS()) {
    const result = plan(ctx, units, text);
    const wrote = WRITTEN.has(result.outcome.code);
    if (wrote && !matches(expected, result.outcome, units)) return 'WRONG';
    if (wrote) best = 'ok';
    if (!wrote && ANSWERS.has(result.outcome.code) && expected.startsWith('ask_')) best = 'ok';
  }
  return best;
}

/** Normal English commands of the audit that write in none of the logs (pinned; each a deliberate refusal). */
const NORMAL_REFUSED: string[] = [
  'bottle of one twenty ml',
  'bottle of 4',
  'a bottle of five',
  'bottle',
  "she's having a bottle",
  'started a bottle',
  'left side',
  'started on the left',
  "she's feeding on the right",
  'latched on the left',
  "she's nursing",
  'switched sides',
  'switched to the right',
  'switch to left breast',
  "she's done feeding",
  'off the boob',
  'done on the left',
  'carry on feeding',
  "she's asleep",
  'she is asleep',
  'nap time',
  'started sleeping',
  "she's out",
  "she's awake",
  'she is awake',
  'awake',
  "baby's up",
  "she's up",
  'up from her nap',
  'changed her diaper, it was wet',
  'pooey nappy',
  'blowout',
  'how much did she have today',
  'undo the last one',
  'oops undo',
];

/**
 * Normal English commands of the audit worded as a statement that could be a question asked without its mark: refused
 * in every log (`may_be_question`, design 49b section 3c; the wake mode asks a spoken "yes" for them). Pinned.
 */
const QUESTION_REFUSED: string[] = [
  'she drank 90 ml',
  'she had 90 ml',
  'she had a 90 ml bottle',
  'she finished a 150 ml bottle',
  'fed 100 ml',
  'fed her 100 ml of formula',
  'gave her a bottle of 120 ml',
  'gave 120 ml of formula',
  'gave 120 ml of breast milk',
  'she drank 4 ounces',
  'she had 4 ounces',
  'she had 4 oz of formula',
  'gave her 4 oz of formula',
  'she took 3 ounces',
  'started nursing on the left',
  'started feeding left side',
  'started a feed',
  'feed started',
  'done nursing',
  'finished nursing',
  'finished feeding',
  'stopped breastfeeding',
  'feed finished',
  'unlatched',
  'she unlatched',
  'fell asleep',
  'she fell asleep',
  'baby fell asleep',
  'went down',
  'she went down',
  'went down for a nap',
  'nap started',
  'sleep started',
  'went to sleep',
  'she dozed off',
  'nodded off',
  'she just fell asleep',
  'woke up',
  'she woke up',
  'nap over',
  'nap ended',
  'she just woke up',
  'woken up',
  'changed a dirty diaper',
  'she pooped',
  'she peed',
  'she did a poo',
  'she did a wee',
  'changed a wet nappy',
  'soiled nappy',
  'mixed nappy',
];

/** Whether `text` is refused as a possible question in some log (and writes in none: `verdict`). */
const asksFirst = (text: string) =>
  LOGS().some((ctx) => {
    const outcome = plan(ctx, 'metric', text).outcome;
    return outcome.code === 'not_understood' && outcome.reason === 'may_be_question';
  });

/** Unit spellings of the audit that refuse (pinned). */
const UNITS_REFUSED: string[] = [
  'metric: bottle of for ounces',
  'metric: bottle of to ounces',
  'metric: bottle of too ounces',
  'metric: bottle for 4 ounces',
  'metric: bottle for four ounces',
  'metric: bottle of 40z',
  'metric: bottle of 4 0z',
  'metric: bottle of 4 o z',
  'metric: bottle of 120 m l',
  'metric: bottle of 4 ounces and a half',
  'metric: bottle of 2 hundred ml',
  'metric: bottle of four',
  'metric: bottle of two',
  'metric: bottle of one',
  'metric: bottle of eight',
  'metric: bottle of 4 0z.',
  'us: bottle of for ounces',
  'us: bottle of to ounces',
  'us: bottle of too ounces',
  'us: bottle for 4 ounces',
  'us: bottle for four ounces',
  'us: bottle of 40z',
  'us: bottle of 4 0z',
  'us: bottle of 4 o z',
  'us: bottle of 120 m l',
  'us: bottle of 4 ounces and a half',
  'us: bottle of a hundred twenty',
  'us: bottle of 2 hundred ml',
  'us: bottle of one',
  'us: bottle of 4 0z.',
];

describe('the English audit: what people say', () => {
  it('never writes a wrong entry, and pins what it refuses', () => {
    const refused: string[] = [];
    const questions: string[] = [];
    for (const c of vectors.normal) {
      const v = verdict(c.text, c.expected, 'metric');
      expect(v, `${c.text} (${c.expected})`).not.toBe('WRONG');
      if (v !== 'refused' || c.expected === 'nothing') continue;
      (NORMAL_REFUSED.includes(c.text) ? refused : questions).push(c.text);
    }
    expect(refused).toEqual(NORMAL_REFUSED);
    expect(questions).toEqual(QUESTION_REFUSED);
    for (const text of questions) expect(asksFirst(text), text).toBe(true);
  });

  it('reads the unit spellings right in metric and US units, or refuses them', () => {
    const refused = new Set<string>();
    for (const units of ['metric', 'us'] as const) {
      for (const c of vectors.units) {
        const v = verdict(c.text, c.expected, units);
        expect(v, `${units}: ${c.text} (${c.expected})`).not.toBe('WRONG');
        if (v === 'refused' && c.expected !== 'nothing') refused.add(`${units}: ${c.text}`);
        if (c.expected === 'nothing') expect(v, `${units}: ${c.text}`).not.toBe('ok');
      }
    }
    expect([...refused]).toEqual(UNITS_REFUSED);
  });
});

/** Must-not-write sentences of the audit that still write, each with why (never a medicine section). */
const ALLOWED: Readonly<Record<string, string>> = {};

describe('the English audit: what must not write', () => {
  it('allows no medicine sentence', () => {
    const medicine = vectors.mustNotWrite.filter((c) => c.section.startsWith('medicine'));
    expect(medicine.length).toBeGreaterThan(50);
    expect(medicine.filter((c) => Object.hasOwn(ALLOWED, c.text))).toEqual([]);
  });

  it.each(allContexts())(
    '%s: writes nothing but the allowed ones, in both unit systems',
    (_, ctx) => {
      const wrote = new Set<string>();
      for (const units of ['metric', 'us'] as const) {
        for (const c of vectors.mustNotWrite) {
          if (plan(ctx, units, c.text).writes.length > 0) wrote.add(c.text);
        }
      }
      expect([...wrote].filter((text) => !Object.hasOwn(ALLOWED, text))).toEqual([]);
    },
  );

  it.each(allContexts())(
    '%s: a medicine sentence anywhere in the list writes nothing',
    (_, ctx) => {
      for (const c of vectors.mustNotWrite.filter((m) => m.section.startsWith('medicine'))) {
        expect(plan(ctx, 'metric', 'bottle of 120 ml', c.text).writes, c.text).toEqual([]);
        expect(plan(ctx, 'metric', c.text, 'wet diaper').writes, c.text).toEqual([]);
      }
    },
  );
});

/** Recogniser lists of the audit that write, each with why. */
const NBEST_ALLOWED: Readonly<Record<string, string>> = {
  '["bottle of 120 ml",""]': 'an empty alternative is no hearing at all',
};

describe('the English audit: recogniser lists', () => {
  it.each(allContexts())('%s', (_, ctx) => {
    const wrote: string[] = [];
    for (const alternatives of vectors.nbest) {
      if (plan(ctx, 'us', ...alternatives).writes.length > 0)
        wrote.push(JSON.stringify(alternatives));
    }
    expect(wrote.filter((key) => !Object.hasOwn(NBEST_ALLOWED, key))).toEqual([]);
  });
});

/* ---------- the rules of English tap and speak ---------- */

const writes = (text: string, events: BabyEvent[] = [], units: UnitSystem = 'metric') =>
  plan(context(NOW, events), units, text).outcome;

describe('a bottle said without the word "bottle"', () => {
  it.each([
    ['four ounce', 118],
    ['4 ounces', 118],
  ])('"%s" logs %i ml', (text, ml) => {
    expect(writes(text)).toMatchObject({ code: 'bottle_logged', amountMl: ml });
  });

  // With a feed verb the sentence could be a question asked without its mark (design 49b section 3c).
  it.each([
    'she drank 90 ml',
    'she had 90 ml',
    'she had 4 ounces',
    'she took 3 ounces',
    'fed 100 ml',
    'she had 4 and a half ounces',
    'she drank 120 millis',
    'she had 4 ozs',
    'she finished a 150 ml bottle',
  ])('"%s" is refused as a possible question', (text) => {
    expect(writes(text)).toEqual({ code: 'not_understood', reason: 'may_be_question' });
  });

  it.each([
    'she had 5 ml',
    'she took 1 ounce',
    'she took 30 ml',
    'gave 90 ml',
    'gave her 4 ounces',
    'she had 350 ml',
    '90 ml',
    '5 ml',
    'she had 4 ounces of calpol',
    'she had 4 ounces of zorvatex',
    'she drank 90 ml today',
    'she drank 90 ml of water',
    'he took 3 ounces and a dose',
    'she finished 150 ml',
    'she had 120 ml of formula left',
    'she finished her prescription',
    'she finished the antibiotics',
  ])('"%s" logs nothing', (text) => {
    expect(WRITTEN.has(writes(text).code), text).toBe(false);
  });

  it('keeps pt-BR strict: an amount without the word "mamadeira" or "leite" still refuses there', () => {
    const outcome = understand(
      { alternatives: ['ela tomou 120 ml'], confidences: [null] },
      { ...context(NOW, []), locale: 'pt-BR', units: 'metric' },
    );
    expect(outcome).toMatchObject({ ok: false, outcome: { reason: 'bottle_word' } });
  });
});

describe('the other English additions', () => {
  it('reads "boob", "dozed off", "woken up", "cancel that" and "scratch that"', () => {
    expect(writes('left boob')).toMatchObject({ code: 'nursing_started', side: 'left' });
    // Read, but worded as statements that could be questions: refused (design 49b section 3c).
    expect(writes('she dozed off')).toEqual({ code: 'not_understood', reason: 'may_be_question' });
    expect(writes('woken up', [sleep()])).toEqual({
      code: 'not_understood',
      reason: 'may_be_question',
    });
    for (const text of ['cancel that', 'scratch that']) {
      expect(plan(undoLog(), 'metric', text).outcome.code, text).toBe('undone');
    }
    // Only the whole phrase, and the undo keeps its guards.
    for (const text of ['cancel', 'cancel that bottle', 'scratch that nap']) {
      expect(plan(undoLog(), 'metric', text).outcome.code, text).not.toBe('undone');
    }
    expect(plan(context(NOW, []), 'metric', 'cancel that').outcome.code).toBe('nothing_to_undo');
  });

  it('leaves states refused, saying what to say', () => {
    for (const text of ["she's asleep", 'she is asleep', 'she is awake']) {
      expect(writes(text, [sleep()]), text).toEqual({ code: 'not_understood', reason: 'state' });
    }
  });

  it('refuses an order to a partner', () => {
    for (const text of [
      'feed her on the right',
      'feed her on the left side',
      'nurse her on the left',
    ]) {
      expect(writes(text), text).toEqual({ code: 'not_understood', reason: 'instruction' });
    }
    expect(writes('start nursing on the right')).toMatchObject({ code: 'nursing_started' });
  });

  it('refuses "bottle of 1.20" and keeps the ounce limits as the screen says them', () => {
    expect(writes('bottle of 1.20', [], 'us')).toEqual({
      code: 'not_understood',
      reason: 'invalid_number',
    });
    expect(writes('bottle of 4.5 oz', [], 'us')).toMatchObject({
      code: 'bottle_logged',
      amountMl: 133,
    });
    expect(writes('bottle of 0.7 ounces', [], 'us')).toEqual({
      code: 'not_understood',
      reason: 'small_bottle',
    });
    expect(writes('bottle of 0.7 ounces', [], 'metric').code).toBe('not_understood');
    expect(writes('bottle of 0.8 ounces', [], 'us')).toMatchObject({ code: 'bottle_logged' });
    expect(writes('bottle of 10.1 ounces', [], 'us')).toMatchObject({ code: 'bottle_logged' });
    expect(writes('bottle of 10.2 ounces', [], 'us').code).toBe('not_understood');
  });

  it('refuses the UK and US medicine and care-product words', () => {
    for (const word of [
      'calpol',
      'nurofen',
      'gaviscon',
      'infacol',
      'dioralyte',
      'piriton',
      'sudocrem',
    ]
      .concat(['bepanthen', 'metanium', 'bonjela', 'abidec', 'dalivit', 'dentinox', 'movicol'])
      .concat(['lactulose', 'augmentin', 'cefdinir', 'omnicef', 'pepcid', 'zantac', 'prilosec'])
      .concat(['desitin', 'aquaphor', 'vicks', 'vaccine', 'vaccines', 'jab', 'jabs', 'mmr'])
      .concat(['teaspoon', 'teaspoons', 'tablespoon', 'tablespoons', 'sachet', 'sachets'])) {
      expect(writes(`bottle of 120 ml with ${word}`), word).toEqual({
        code: 'not_understood',
        reason: 'medication',
      });
      expect(plan(context(NOW, []), 'metric', 'bottle of 120 ml', word).writes, word).toEqual([]);
    }
  });
});
