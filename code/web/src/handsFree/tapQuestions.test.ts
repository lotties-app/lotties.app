import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE } from '../test/builtInTypes';
import { ACCOUNT, allContexts, BABY, context, entry, MIN } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { LEXICONS } from '../voice/lexicon';
import type { SpeechLocale } from '../voice/numberWords';
import { statementShaped } from '../voice/statementShape';
import { parseTapAlternatives } from '../voice/tapParser';
import {
  planHandsFree,
  understand,
  WRITTEN,
  type HandsFreeContext,
  type HandsFreePlan,
} from './handsFreeRules';
import { tapGate } from './tapRules';
import { parseWakeAlternatives } from './wakeParser';
import { planWake, understandWake, wakeTier } from './wakeRules';

/*
 * The question rule of tap and speak (docs/design/49b-hands-free-logging.md section 3c): an iPhone in pt-BR wrote no "?"
 * for three questions, so a command that writes and is worded as a statement that could be a question asked by
 * intonation ("ela dormiu", "she woke up", "fez xixi") never writes at once. Tap and speak has no spoken "sim" to ask
 * with, so it refuses (`may_be_question`); noun forms and imperatives still write; the two questions still answer. And
 * the three iPhone mishearings of the same report, each accepted in its one position only.
 */

const NOW = new Date('2026-11-28T14:00:00');

function tapPlan(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  ...alternatives: string[]
): HandsFreePlan {
  const understood = understand(
    { alternatives, confidences: alternatives.map(() => null) },
    { ...ctx, locale, units: 'metric' },
  );
  if (!understood.ok) return { outcome: understood.outcome, writes: [], remember: null };
  return tapGate(planHandsFree(understood.command, ctx), ctx, understood);
}

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MIN);
const nursing = (extra: object = {}) =>
  entry(
    FEEDING_TYPE.id,
    ago(10),
    {},
    { method: 'breast', side: 'left', side_since: ago(10).toISOString(), ...extra },
  );
const sleep = (extra: object = {}) => entry(SLEEP_TYPE.id, ago(40), {}, { kind: 'nap', ...extra });
const paused = { paused_at: ago(2).toISOString() };

/** An undo slot: the last thing hands-free did was logging this diaper. */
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

/** Every log a command may act on, with and without running timers. */
const LOGS = (): HandsFreeContext[] => [
  ...allContexts().map(([, ctx]) => ctx),
  context(NOW, []),
  context(NOW, [nursing()]),
  context(NOW, [sleep()]),
  context(NOW, [nursing(paused)]),
  context(NOW, [sleep(paused)]),
  context(NOW, [nursing(), sleep()]),
  undoLog(),
];

/**
 * Each command worded as a statement that could be a question, with the clear form of the same command and the log
 * where the clear form writes. Without the rule each statement wrote at once on that log; now it is refused.
 */
type Pair = readonly [question: string, clear: string, events: () => BabyEvent[], code: string];

const PAIRS: Readonly<Record<SpeechLocale, readonly Pair[]>> = {
  'pt-BR': [
    ['ela dormiu', 'início do sono', () => [], 'sleep_started'],
    ['dormiu', 'início do sono', () => [], 'sleep_started'],
    ['ele dormiu', 'começa a soneca', () => [], 'sleep_started'],
    ['o bebê dormiu', 'início do sono', () => [], 'sleep_started'],
    ['a nenê dormiu', 'início do sono', () => [], 'sleep_started'],
    ['adormeceu', 'início do sono', () => [], 'sleep_started'],
    ['pegou no sono', 'início do sono', () => [], 'sleep_started'],
    ['o bebê pegou um sono', 'início do sono', () => [], 'sleep_started'],
    ['caiu no sono', 'início do sono', () => [], 'sleep_started'],
    ['ela acordou', 'fim do sono', () => [sleep()], 'sleep_ended'],
    ['acordou', 'fim do sono', () => [sleep()], 'sleep_ended'],
    ['ele acordou agora', 'fim do sono', () => [sleep()], 'sleep_ended'],
    ['o sono acabou', 'fim do sono', () => [sleep()], 'sleep_ended'],
    ['fez xixi', 'fralda de xixi', () => [], 'diaper_logged'],
    ['fez cocô', 'fralda de cocô', () => [], 'diaper_logged'],
    ['ela fez xixi', 'fralda de xixi', () => [], 'diaper_logged'],
    ['ele fez cocô', 'fralda de cocô', () => [], 'diaper_logged'],
    ['fez xixi e cocô', 'xixi e cocô', () => [], 'diaper_logged'],
    ['troquei a fralda de xixi', 'fralda de xixi', () => [], 'diaper_logged'],
    ['parou de mamar', 'fim da mamada', () => [nursing()], 'nursing_stopped'],
    ['ela parou de mamar', 'fim da mamada', () => [nursing()], 'nursing_stopped'],
    ['terminou a mamada', 'terminar a mamada', () => [nursing()], 'nursing_stopped'],
    ['soltou o peito', 'fim da mamada', () => [nursing()], 'nursing_stopped'],
    ['começou no peito direito', 'começa no peito direito', () => [], 'nursing_started'],
    ['começou a mamar', 'iniciar a mamada', () => [], 'nursing_started'],
    ['tomou mamadeira de 120', 'mamadeira de 120', () => [], 'bottle_logged'],
    ['ela tomou 120 de leite', 'mamadeira de 120', () => [], 'bottle_logged'],
    ['deu 120 de fórmula', 'mamadeira de 120 de fórmula', () => [], 'bottle_logged'],
  ],
  en: [
    ['she fell asleep', 'asleep', () => [], 'sleep_started'],
    ['fell asleep', 'asleep', () => [], 'sleep_started'],
    ['he fell asleep', 'start nap', () => [], 'sleep_started'],
    ['baby fell asleep', 'asleep', () => [], 'sleep_started'],
    ['she dozed off', 'asleep', () => [], 'sleep_started'],
    ['went to sleep', 'start sleep', () => [], 'sleep_started'],
    ['woke up', 'end of sleep', () => [sleep()], 'sleep_ended'],
    ['she woke up', 'end of sleep', () => [sleep()], 'sleep_ended'],
    ['he woke up', 'end nap', () => [sleep()], 'sleep_ended'],
    ['nap over', 'end nap', () => [sleep()], 'sleep_ended'],
    ['she pooped', 'dirty diaper', () => [], 'diaper_logged'],
    ['she peed', 'wet diaper', () => [], 'diaper_logged'],
    ['he pooped', 'poop', () => [], 'diaper_logged'],
    ['changed a wet diaper', 'wet diaper', () => [], 'diaper_logged'],
    ['done nursing', 'stop nursing', () => [nursing()], 'nursing_stopped'],
    ['finished nursing', 'end nursing', () => [nursing()], 'nursing_stopped'],
    ['started nursing on the left', 'start nursing on the left', () => [], 'nursing_started'],
    ['she drank 90 ml', 'bottle of 90 ml', () => [], 'bottle_logged'],
    ['she had 4 ounces', 'four ounce', () => [], 'bottle_logged'],
    ['had a bottle of 120 ml', 'bottle of 120 ml', () => [], 'bottle_logged'],
  ],
};

/** The same statements with a subject or "já" / "already" / "just" added: still never written. */
const VARIANTS: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': [
    'ela já dormiu',
    'já dormiu',
    'já acordou',
    'ela já acordou',
    'ela já fez xixi',
    'já fez cocô',
    'já tomou mamadeira de 120',
    'eu troquei a fralda de xixi',
    'a gente trocou a fralda de cocô',
    'o neném acordou',
    'ela pegou no sono',
  ],
  en: [
    'she already fell asleep',
    'she just fell asleep',
    'she already woke up',
    'she just woke up',
    'baby woke up',
    'she just pooped',
    'he already peed',
    'i changed a wet diaper',
    'we changed a dirty diaper',
    'she just finished nursing',
    'sleep over',
    'nursing over',
  ],
};

const writesSomewhere = (locale: SpeechLocale, ...alternatives: string[]) =>
  LOGS().filter((ctx) => tapPlan(ctx, locale, ...alternatives).writes.length > 0).length;

describe.each(['pt-BR', 'en'] as const)('a command that could be a question, in %s', (locale) => {
  it.each(PAIRS[locale].map((p) => [p[0], p] as const))(
    '"%s" never writes, in any log; its clear form writes at once',
    (_, [question, clear, events, code]) => {
      expect(statementShaped(question, locale, false), question).toBe(true);
      expect(statementShaped(clear, locale, false), clear).toBe(false);
      const ctx = context(NOW, events());
      expect(tapPlan(ctx, locale, question)).toEqual({
        outcome: { code: 'not_understood', reason: 'may_be_question' },
        writes: [],
        remember: null,
      });
      expect(writesSomewhere(locale, question), question).toBe(0);
      const written = tapPlan(ctx, locale, clear);
      expect(written.outcome.code, clear).toBe(code);
      expect(written.writes.length).toBeGreaterThan(0);
    },
  );

  it.each(VARIANTS[locale])('"%s" never writes, in any log', (text) => {
    expect(statementShaped(text, locale, false), text).toBe(true);
    expect(writesSomewhere(locale, text), text).toBe(0);
  });

  it('refuses a statement anywhere in the n-best list, used or agreeing (never weakened by a clean one)', () => {
    for (const [question, clear, events] of PAIRS[locale]) {
      const ctx = context(NOW, events());
      expect(tapPlan(ctx, locale, question, clear).writes, `${question} / ${clear}`).toEqual([]);
      expect(tapPlan(ctx, locale, clear, question).writes, `${clear} / ${question}`).toEqual([]);
      expect(tapPlan(ctx, locale, clear, clear, question).writes, `third: ${question}`).toEqual([]);
    }
  });

  it('reads the same in the guided test (it shares the parser)', () => {
    for (const [question] of PAIRS[locale]) {
      expect(
        parseTapAlternatives([question], { locale, units: 'metric' }).result,
        question,
      ).toEqual({
        outcome: 'not_understood',
        reason: 'may_be_question',
      });
    }
  });
});

describe('what the question rule leaves as it was', () => {
  it('a "?" still refuses, as before', () => {
    expect(tapPlan(context(NOW, []), 'pt-BR', 'dormiu?').outcome).toEqual({
      code: 'not_understood',
      reason: 'question',
    });
    expect(tapPlan(context(NOW, [sleep()]), 'en', 'woke up?').writes).toEqual([]);
  });

  it('the two questions still answer, worded as statements or not, with or without a "?"', () => {
    const ctx = context(NOW, [
      {
        ...entry(FEEDING_TYPE.id, ago(30), {}, { method: 'bottle', amount_ml: 120 }),
        endedAt: ago(20).toISOString(),
      },
    ]);
    for (const [text, locale] of [
      ['quanto leite ela tomou hoje', 'pt-BR'],
      ['quanto leite hoje', 'pt-BR'],
      ['quando foi a última mamada', 'pt-BR'],
      ['when was the last feed', 'en'],
      ['how much milk today', 'en'],
    ] as const) {
      const code = tapPlan(ctx, locale, text).outcome.code;
      expect(['last_feed', 'milk_today'], text).toContain(code);
    }
  });

  it('noun forms, imperatives and pause or resume write at once', () => {
    for (const [text, locale, events, code] of [
      ['fralda de xixi', 'pt-BR', [], 'diaper_logged'],
      ['xixi', 'pt-BR', [], 'diaper_logged'],
      ['peito esquerdo', 'pt-BR', [], 'nursing_started'],
      ['mamadeira de 120', 'pt-BR', [], 'bottle_logged'],
      ['fim do sono', 'pt-BR', [sleep()], 'sleep_ended'],
      ['fim da mamada', 'pt-BR', [nursing()], 'nursing_stopped'],
      ['pausar a mamada', 'pt-BR', [nursing()], 'timer_paused'],
      ['retomar o sono', 'pt-BR', [sleep(paused)], 'timer_resumed'],
      ['parar de mamar', 'pt-BR', [nursing()], 'nursing_stopped'],
      ['asleep', 'en', [], 'sleep_started'],
      ['poop', 'en', [], 'diaper_logged'],
      ['wet diaper', 'en', [], 'diaper_logged'],
      ['stop nursing', 'en', [nursing()], 'nursing_stopped'],
      ['end of sleep', 'en', [sleep()], 'sleep_ended'],
      ['pause the feed', 'en', [nursing()], 'timer_paused'],
      ['resume the feed', 'en', [nursing(paused)], 'timer_resumed'],
      ['breastfeed', 'en', [], 'nursing_started'],
      ['bottle of 120 ml', 'en', [], 'bottle_logged'],
    ] as const) {
      const plan = tapPlan(context(NOW, [...events]), locale, text);
      expect(plan.outcome.code, text).toBe(code);
      expect(WRITTEN.has(plan.outcome.code)).toBe(true);
    }
  });

  it('undo: the spoken undo words are imperatives and still undo; a statement-shaped delete plan is refused', () => {
    for (const [text, locale] of [
      ['desfazer', 'pt-BR'],
      ['desfaz isso', 'pt-BR'],
      ['undo', 'en'],
      ['cancel that', 'en'],
      ['scratch that', 'en'],
    ] as const) {
      expect(tapPlan(undoLog(), locale, text).outcome.code, text).toBe('undone');
    }
    // The plan check refuses every write a statement would make, the undo's delete included.
    const ctx = undoLog();
    const undo = planHandsFree({ kind: 'undo' }, ctx);
    expect(undo.writes).toEqual([{ op: 'delete', id: expect.any(String) }]);
    expect(tapGate(undo, ctx, { amountsAgree: true, statement: true })).toEqual({
      outcome: { code: 'not_understood', reason: 'may_be_question' },
      writes: [],
      remember: null,
    });
  });
});

describe('the plan check (tapRules.ts `tapGate`) refuses every kind of write a statement would make', () => {
  const commands: [HandsFreeCommand, BabyEvent[]][] = [
    [{ kind: 'bottle', amountMl: 120, content: null }, []],
    [{ kind: 'diaper', diaper: 'wet' }, []],
    [{ kind: 'nursing_start', side: 'left' }, []],
    [{ kind: 'nursing_stop' }, [nursing()]],
    [{ kind: 'sleep_start' }, []],
    [{ kind: 'sleep_end' }, [sleep()]],
    [{ kind: 'pause', target: 'nursing' }, [nursing()]],
    [{ kind: 'resume', target: 'sleep' }, [sleep(paused)]],
  ];

  it.each(commands.map(([c, e]) => [c.kind, c, e] as const))('%s', (_, command, events) => {
    const ctx = context(NOW, events);
    const plan = planHandsFree(command, ctx);
    expect(plan.writes.length, command.kind).toBeGreaterThan(0);
    expect(tapGate(plan, ctx, { amountsAgree: true, statement: false })).toEqual(plan);
    expect(tapGate(plan, ctx, { amountsAgree: true, statement: true })).toEqual({
      outcome: { code: 'not_understood', reason: 'may_be_question' },
      writes: [],
      remember: null,
    });
  });
});

/* ---------- the three iPhone mishearings (owner approved) ---------- */

const pt = (text: string) =>
  parseTapAlternatives([text], { locale: 'pt-BR', units: 'metric' }).result;
const bottle = (amountMl: number, content: 'formula' | 'breast_milk' | null = null) => ({
  outcome: 'command',
  command: { kind: 'bottle', amountMl, content },
});

describe('"madeira de" right before a number is "mamadeira de"', () => {
  it.each([
    ['Madeira de 210', bottle(210)],
    ['madeira de 120 ml', bottle(120)],
    ['madeira de cento e vinte', bottle(120)],
    ['A madeira de 100 de leite materno', bottle(100, 'breast_milk')],
    ['madeira de 60 ml de fórmula', bottle(60, 'formula')],
  ])('"%s" is a bottle', (text, expected) => {
    expect(pt(text)).toEqual(expected);
    expect(tapPlan(context(NOW, []), 'pt-BR', text).outcome.code).toBe('bottle_logged');
  });

  it.each([
    'madeira',
    'a madeira',
    'madeira de',
    'madeira de leite',
    'madeira 120',
    'madeira 120 ml',
    'madeira para 120',
    'de madeira de 120',
    'cadeira de 120',
    'a cadeira de 120',
    'comprei madeira de 2 metros',
    'madeira de 2 metros',
    'a madeira de 100 reais',
    'madeira de 120 reais',
    'uma tábua de madeira de 120',
    'madeira de 120 de madeira',
    'a porta de madeira',
    'madeira de lei',
  ])('"%s" writes nothing, in any log', (text) => {
    expect(writesSomewhere('pt-BR', text), text).toBe(0);
  });

  it('keeps every strict check: negation, medicine, limits, another time, count, questions, ambiguity', () => {
    for (const [text, reason] of [
      ['não madeira de 120', 'negation'],
      ['madeira de 120 com novalgina', 'medication'],
      ['madeira de 5', 'small_bottle'],
      ['madeira de 400', 'large_bottle'],
      ['madeira de 120 amanhã', 'report'],
      ['madeira de 120 hoje', 'report'],
      ['madeira de 120?', 'question'],
      ['ela tomou madeira de 120', 'may_be_question'],
      ['já madeira de 120', 'question'],
    ] as const) {
      expect(pt(text), text).toEqual({ outcome: 'not_understood', reason });
      expect(writesSomewhere('pt-BR', text), text).toBe(0);
    }
    expect(writesSomewhere('pt-BR', 'duas madeira de 120')).toBe(0);
    // Two amounts in the list, or another command next to it, still refuse; a lower "madeira" never rescues a refusal.
    expect(writesSomewhere('pt-BR', 'madeira de 120', 'mamadeira de 150')).toBe(0);
    expect(writesSomewhere('pt-BR', 'madeira de 120', 'fralda de xixi')).toBe(0);
    expect(writesSomewhere('pt-BR', 'cadeira de 120', 'madeira de 120')).toBe(0);
    expect(writesSomewhere('pt-BR', 'leite manteiga', 'madeira de 120')).toBe(0);
  });

  it('is pt-BR only', () => {
    expect(writesSomewhere('en', 'madeira de 120')).toBe(0);
  });
});

describe('"pegou um sono" is "pegou no sono"', () => {
  it('reads the exact verb sequence as the sleep start, which could be a question like "pegou no sono"', () => {
    for (const text of ['o bebê pegou um sono', 'pegou um sono']) {
      expect(pt(text), text).toEqual({ outcome: 'not_understood', reason: 'may_be_question' });
      expect(pt(text.replace('um sono', 'no sono')), text).toEqual(pt(text));
    }
  });

  it.each([
    'um sono',
    'pegou um',
    'pegou um soninho',
    'pegou uma soneca',
    'pegou um sono bom',
    'pegou um sono de 2 horas',
    'pegou um susto',
    'pegou um sonho',
    'tem um sono',
    'deu um sono',
    'um sono pegou',
  ])('"%s" writes nothing, in any log', (text) => {
    expect(writesSomewhere('pt-BR', text), text).toBe(0);
  });
});

describe('"de forma" at the end of a bottle phrase is "de fórmula"', () => {
  it.each([
    ['mamadeira de 60 ml de forma', bottle(60, 'formula')],
    ['mamadeira de 60 de forma', bottle(60, 'formula')],
    ['mamadeira de 90 ml de forma', bottle(90, 'formula')],
    ['mamadeira de cento e vinte ml de forma', bottle(120, 'formula')],
    ['madeira de 60 ml de forma', bottle(60, 'formula')],
  ])('"%s" is a formula bottle', (text, expected) => {
    expect(pt(text)).toEqual(expected);
    expect(tapPlan(context(NOW, []), 'pt-BR', text).outcome).toMatchObject({
      code: 'bottle_logged',
      content: 'formula',
    });
  });

  it.each([
    'de forma',
    'forma',
    'de forma nenhuma',
    'de forma errada',
    'mamadeira de forma',
    'mamadeira de 60 de forma nenhuma',
    'mamadeira de 60 ml de forma errada',
    'mamadeira de 60 de forma alguma',
    'mamadeira de 60 forma',
    'mamadeira de 60 ml de forma de',
    'mamadeira de 60 ml da forma',
    'mamadeira de 60 ml na forma',
    'mamadeira de 60 ml de forma de bolo',
    'dei 60 ml de forma',
    '60 ml de forma',
    'deu 60 de forma',
    'fralda de xixi de forma',
    'mamadeira de 60 minutos de forma',
    'mamadeira de forma de 60',
    'em forma',
  ])('"%s" writes nothing, in any log', (text) => {
    expect(writesSomewhere('pt-BR', text), text).toBe(0);
  });

  it('keeps the bottle limits, the question rule and the n-best rules', () => {
    expect(pt('mamadeira de 10 ml de forma')).toEqual({
      outcome: 'not_understood',
      reason: 'small_bottle',
    });
    expect(pt('mamadeira de 400 ml de forma')).toEqual({
      outcome: 'not_understood',
      reason: 'large_bottle',
    });
    expect(pt('ela tomou mamadeira de 60 ml de forma')).toEqual({
      outcome: 'not_understood',
      reason: 'may_be_question',
    });
    expect(
      writesSomewhere('pt-BR', 'mamadeira de 60 ml de forma', 'mamadeira de 90 ml de forma'),
    ).toBe(0);
    expect(
      writesSomewhere(
        'pt-BR',
        'mamadeira de 60 ml de forma nenhuma',
        'mamadeira de 60 ml de forma',
      ),
    ).toBe(0);
  });
});

describe('what the report heard and must still refuse', () => {
  it.each([
    'leite manteiga',
    'mamadeira de 120 de leite manteiga',
    'terminou a chamada',
    'terminou a aula',
    'fim da chamada',
    'fim da aula',
  ])('"%s" writes nothing, in any log', (text) => {
    expect(writesSomewhere('pt-BR', text), text).toBe(0);
  });
});

/* ---------- fix round 1 (an independent tester's findings) ---------- */

const WAKE: Readonly<Record<SpeechLocale, string>> = { 'pt-BR': 'lótis, ', en: 'Lotties, ' };

/** What the wake mode does with `text` in every log: the command it reads and the tier of each plan that writes. */
function wakeIn(locale: SpeechLocale, ...alternatives: string[]) {
  return LOGS().map((ctx) => {
    const understood = understandWake(
      {
        alternatives: alternatives.map((a) => WAKE[locale] + a),
        confidences: alternatives.map(() => null),
      },
      { locale, units: 'metric', events: ctx.events, types: ctx.types },
    );
    if (!understood.ok || 'session' in understood)
      return { command: null, writes: [], tier: 'none' };
    const plan = planWake(understood.command, ctx);
    const tier = wakeTier(plan, ctx, {
      noisy: false,
      amountsAgree: understood.amountsAgree,
      statement: understood.statement,
    }).tier;
    return { command: understood.command, writes: plan.writes, tier };
  });
}

/** What each "just did" verb means: the command it may become (after a spoken "sim" in the wake mode). */
const JUST_DID_VERBS: readonly (readonly [string, HandsFreeCommand['kind']])[] = [
  ['dormir', 'sleep_start'],
  ['dormir agora', 'sleep_start'],
  ['adormecer', 'sleep_start'],
  ['pegar no sono', 'sleep_start'],
  ['acordar', 'sleep_end'],
  ['mamar', 'nursing_stop'],
  ['fazer xixi', 'diaper'],
  ['fazer cocô', 'diaper'],
  ['tomar mamadeira de 120', 'bottle'],
  ['tomar a mamadeira', 'bottle'],
];
const JUST_DID_FORMS = ['acaba', 'acabou', 'acabei', 'acabamos', 'terminou', 'termina', 'terminei'];
const JUST_DID: readonly (readonly [string, HandsFreeCommand['kind']])[] = [
  ...JUST_DID_FORMS.flatMap((form) =>
    JUST_DID_VERBS.map(([verb, kind]) => [`${form} de ${verb}`, kind] as const),
  ),
  ['bebezinha acaba de dormir', 'sleep_start'],
  ['ela acaba de dormir', 'sleep_start'],
  ['o bebê acaba de mamar', 'nursing_stop'],
];

describe('fix round 1: "acaba de" / "termina de" + a verb (pt-BR)', () => {
  it.each(JUST_DID.map(([text, kind]) => [text, kind] as const))(
    '"%s" never writes at once in tap and speak',
    (text) => {
      expect(writesSomewhere('pt-BR', text), text).toBe(0);
      for (const clean of ['fim do sono', 'início do sono', 'fralda de xixi', 'fim da mamada']) {
        expect(writesSomewhere('pt-BR', clean, text), `${clean} / ${text}`).toBe(0);
      }
    },
  );

  it.each(JUST_DID.map(([text, kind]) => [text, kind] as const))(
    '"%s" in the wake mode: asked first or refused, never the opposite action',
    (text, kind) => {
      for (const reading of wakeIn('pt-BR', text)) {
        if (reading.command === null) continue;
        // Never written at once, and what a "sim" would write is what the words mean.
        if (reading.writes.length > 0) expect(reading.tier, text).toBe('B');
        expect(reading.command.kind, text).toBe(kind);
        // Falling asleep never stops a sleep; a stop never starts one.
        const ops = reading.writes.map((w) => w.op);
        if (kind === 'sleep_start') expect(ops, text).not.toContain('stop');
        // A stop never starts anything (the wake-up marker it logs is an instant, never a running timer).
        const startsTimer = reading.writes.some((w) => w.op === 'create' && w.endedAt === null);
        if (kind === 'sleep_end' || kind === 'nursing_stop') expect(startsTimer, text).toBe(false);
      }
    },
  );

  it('"acaba de dormir" no longer ends the running sleep (it once did, in both modes)', () => {
    const ctx = context(NOW, [sleep()]);
    expect(tapPlan(ctx, 'pt-BR', 'acaba de dormir').writes).toEqual([]);
    expect(
      parseTapAlternatives(['acaba de dormir'], { locale: 'pt-BR', units: 'metric' }).result,
    ).toEqual({ outcome: 'not_understood', reason: 'may_be_question' });
    const wake = parseWakeAlternatives([`${WAKE['pt-BR']}acaba de dormir`], {
      locale: 'pt-BR',
      units: 'metric',
      running: { sleep: true },
    });
    expect(wake.result).toEqual({ outcome: 'command', command: { kind: 'sleep_start' } });
    expect(wake.statement).toBe(true);
    // A "just did" no phrase reads (its meaning cannot be told apart) is refused in both modes.
    for (const text of [
      'termina de dormir',
      'terminou de acordar',
      'acabei de mamar',
      'acabamos de dormir',
    ]) {
      expect(
        parseTapAlternatives([text], { locale: 'pt-BR', units: 'metric' }).result,
        text,
      ).toEqual({ outcome: 'not_understood', reason: 'report' });
      expect(
        wakeIn('pt-BR', text).every((r) => r.command === null),
        text,
      ).toBe(true);
    }
  });

  it('keeps the imperatives and the noun forms writing at once', () => {
    for (const [text, events, code] of [
      ['termina a mamada', [nursing()], 'nursing_stopped'],
      ['terminar a mamada', [nursing()], 'nursing_stopped'],
      ['encerra o sono', [sleep()], 'sleep_ended'],
      ['fim do sono', [sleep()], 'sleep_ended'],
      ['fim da mamada', [nursing()], 'nursing_stopped'],
    ] as const) {
      expect(tapPlan(context(NOW, [...events]), 'pt-BR', text).outcome.code, text).toBe(code);
      expect(
        wakeIn('pt-BR', text).some((r) => r.writes.length > 0 && r.tier === 'A'),
        text,
      ).toBe(true);
    }
  });
});

describe('fix round 1: the baby words of the fillers are subjects (pt-BR)', () => {
  it.each([
    'bebezinha dormiu',
    'bebezinho acordou',
    'neneca dormiu',
    'a bebezinha fez xixi',
    'neneca acordou',
    // No past verb: only the subject makes these statements ("a bebezinha, fralda de xixi?").
    'bebezinha fralda de xixi',
    'neneca peito esquerdo',
    'bebezinho mamadeira de 120',
  ])('"%s" never writes at once', (text) => {
    expect(statementShaped(text, 'pt-BR', false), text).toBe(true);
    expect(writesSomewhere('pt-BR', text), text).toBe(0);
    expect(
      wakeIn('pt-BR', text).every((r) => r.writes.length === 0 || r.tier === 'B'),
      text,
    ).toBe(true);
  });
});

describe('fix round 1: copula-less and -s forms (English) are statements', () => {
  it.each([
    'diaper wet',
    'her diaper wet',
    'diaper dirty',
    'the diaper poopy',
    'nappy wet',
    'diaper soiled',
    'gone to sleep',
    'down for a nap',
    'starts nursing',
    'nursing starts',
    'nap starts',
    'stops nursing',
    'nursing stops',
  ])('"%s" never writes at once', (text) => {
    expect(statementShaped(text, 'en', false), text).toBe(true);
    expect(writesSomewhere('en', text), text).toBe(0);
    expect(
      wakeIn('en', text).every((r) => r.writes.length === 0 || r.tier === 'B'),
      text,
    ).toBe(true);
  });

  it.each([
    ['wet diaper', 'en'],
    ['dirty diaper', 'en'],
    ['wet and dirty diaper', 'en'],
    ['soiled diaper', 'en'],
    ['soiled nappy', 'en'],
    ['soaked diaper', 'en'],
    ['mixed diaper', 'en'],
    ['mixed nappy', 'en'],
    ['fralda molhada', 'pt-BR'],
    ['fralda suja', 'pt-BR'],
  ] as const)('"%s" (%s) is a noun form and writes at once', (text, locale) => {
    expect(statementShaped(text, locale, false), text).toBe(false);
    expect(tapPlan(context(NOW, []), locale, text).outcome.code, text).toBe('diaper_logged');
  });
});

describe('fix round 1: "madeira de" + a number is read by tap and speak only', () => {
  const wakeReads = (...alternatives: string[]) =>
    parseWakeAlternatives(
      alternatives.map((a) => WAKE['pt-BR'] + a),
      { locale: 'pt-BR', units: 'metric' },
    ).result;

  it('the wake mode writes nothing for a list with "madeira" (its lenient n-best rule could let one through)', () => {
    for (const alternatives of [
      ['madeira de 120', 'comprei madeira de 120'],
      ['madeira de 120', 'madeira de 120 metros'],
      ['madeira de 120', 'a madeira de 120 reais'],
      ['madeira de 120'],
      ['Madeira de 210'],
    ]) {
      expect(wakeReads(...alternatives).outcome, alternatives.join(' / ')).not.toBe('command');
      expect(wakeIn('pt-BR', ...alternatives).every((r) => r.writes.length === 0)).toBe(true);
    }
  });

  it('tap and speak keeps the approved readings and refuses the same lists', () => {
    expect(tapPlan(context(NOW, []), 'pt-BR', 'Madeira de 210').outcome.code).toBe('bottle_logged');
    expect(
      tapPlan(context(NOW, []), 'pt-BR', 'A madeira de 100 de leite materno').outcome,
    ).toMatchObject({ code: 'bottle_logged', content: 'breast_milk' });
    for (const second of [
      'comprei madeira de 120',
      'madeira de 120 metros',
      'a madeira de 120 reais',
    ]) {
      expect(writesSomewhere('pt-BR', 'madeira de 120', second), second).toBe(0);
    }
  });
});

/* ---------- fix round 2: a stop word with a verb never does the opposite ---------- */

const PT = LEXICONS['pt-BR'];
/** Every stop word the pt-BR parser knows. */
const STOP_WORDS = [...new Set([...PT.stop, ...PT.weakStop, ...PT.bareStop])];
const LINKS = ['de ', 'pra ', 'a ', 'e ', ''];
/** What the sentence is about, and the commands it may mean (after a wake "sim" too). */
const OBJECTS: readonly (readonly [string, readonly HandsFreeCommand['kind'][]])[] = [
  ['dormir', ['sleep_start']],
  ['mamar', ['nursing_stop']],
  ['pôr pra dormir', []],
  ['pôr no peito', []],
  ['colocar pra dormir', []],
];
const PARAR = new Set(['parou', 'para', 'pare', 'parar']);

describe('fix round 2: a stop word with a verb (pt-BR)', () => {
  const cases = STOP_WORDS.flatMap((stop) =>
    LINKS.flatMap((link) =>
      OBJECTS.map(([object, meanings]) => {
        // "parar de mamar" / "parou de dormir" stop what they say: the one stop with a verb.
        const parar = PARAR.has(stop) && link === 'de ';
        const allowed: readonly HandsFreeCommand['kind'][] = parar
          ? object === 'mamar'
            ? ['nursing_stop']
            : object === 'dormir'
              ? ['sleep_end']
              : []
          : meanings;
        return [`${stop} ${link}${object}`, allowed, parar && object === 'mamar'] as const;
      }),
    ),
  );

  it('enumerates every stop word', () => {
    expect(STOP_WORDS.length).toBeGreaterThan(15);
    expect(cases.length).toBe(STOP_WORDS.length * LINKS.length * OBJECTS.length);
  });

  it.each(cases.map(([text, allowed, writes]) => [text, allowed, writes] as const))(
    '"%s": never the opposite action, never at once unless it is "parar de mamar"',
    (text, allowed, writesAtOnce) => {
      for (const ctx of LOGS()) {
        const plan = tapPlan(ctx, 'pt-BR', text);
        if (plan.writes.length > 0) {
          expect(writesAtOnce, `tap ${text}`).toBe(true);
          expect(plan.outcome.code, `tap ${text}`).toBe('nursing_stopped');
        }
      }
      for (const reading of wakeIn('pt-BR', text)) {
        if (reading.command === null) continue;
        expect(allowed, `wake ${text}`).toContain(reading.command.kind);
        if (reading.writes.length > 0 && reading.tier === 'A')
          expect(writesAtOnce, `wake ${text}`).toBe(true);
      }
    },
  );

  it('the readings that were reported', () => {
    for (const text of [
      'acaba de pôr pra dormir',
      'termina de pôr pra dormir',
      'acaba de pôr pra mamar',
      'acaba de por no peito',
      'acaba dormir',
      'termina dormir',
      'acaba pra dormir',
      'acaba a dormir',
      'acaba e dormir',
      'acabou dormir',
      'acabou agora de dormir',
      'fim de mamar',
      'encerra mamar',
    ]) {
      const ctx = context(NOW, [nursing(), sleep()]);
      expect(tapPlan(ctx, 'pt-BR', text).writes, text).toEqual([]);
      expect(writesSomewhere('pt-BR', text), text).toBe(0);
      expect(
        wakeIn('pt-BR', text).every((r) => r.command === null),
        text,
      ).toBe(true);
    }
  });

  it('"parou de dormir" is the wake-up it says (asked first); the stops of an activity noun still write', () => {
    expect(
      wakeIn('pt-BR', 'parou de dormir').every(
        (r) =>
          r.command === null ||
          (r.command.kind === 'sleep_end' && (r.writes.length === 0 || r.tier === 'B')),
      ),
    ).toBe(true);
    expect(writesSomewhere('pt-BR', 'parou de dormir')).toBe(0);
    for (const [text, events, code] of [
      ['fim do sono', [sleep()], 'sleep_ended'],
      ['encerra o sono', [sleep()], 'sleep_ended'],
      ['encerrar o sono', [sleep()], 'sleep_ended'],
      ['termina a mamada', [nursing()], 'nursing_stopped'],
      ['terminar a mamada', [nursing()], 'nursing_stopped'],
      ['fim da mamada', [nursing()], 'nursing_stopped'],
      ['parar de mamar', [nursing()], 'nursing_stopped'],
      ['para de mamar', [nursing()], 'nursing_stopped'],
    ] as const) {
      expect(tapPlan(context(NOW, [...events]), 'pt-BR', text).outcome.code, text).toBe(code);
    }
    // Refused since fix round 1 and left refused: "terminar de" / "acabar de" + a verb is read by nobody.
    for (const text of ['terminar de mamar', 'acabar de mamar']) {
      expect(writesSomewhere('pt-BR', text), text).toBe(0);
    }
  });
});

describe('fix round 2: what a diaper holds, said after the noun (English)', () => {
  it.each([
    'diaper pee',
    'diaper poop',
    'diaper wee',
    'diaper urine',
    'diaper both',
    'nappy poo',
    'diaper and wet',
  ])('"%s" never writes at once', (text) => {
    expect(statementShaped(text, 'en', false), text).toBe(true);
    expect(writesSomewhere('en', text), text).toBe(0);
    expect(
      wakeIn('en', text).every((r) => r.writes.length === 0 || r.tier === 'B'),
      text,
    ).toBe(true);
  });

  it('keeps the noun compound "diaper change" (approved in PR #135) and the noun forms', () => {
    for (const text of [
      'diaper change wet',
      'diaper change poop',
      'wet diaper',
      'wet and dirty diaper',
    ]) {
      expect(statementShaped(text, 'en', false), text).toBe(false);
      expect(tapPlan(context(NOW, []), 'en', text).outcome.code, text).toBe('diaper_logged');
    }
  });
});

describe('fix round 2: a lower wake alternative with a number is no noise (pt-BR)', () => {
  it('["mamadeira de 120", "madeira de 2 metros"] writes nothing; a lone noise word still does not refuse', () => {
    expect(
      wakeIn('pt-BR', 'mamadeira de 120', 'madeira de 2 metros').every(
        (r) => r.writes.length === 0,
      ),
    ).toBe(true);
    expect(
      wakeIn('pt-BR', 'mamadeira de 120', 'cadeira 120').every((r) => r.writes.length === 0),
    ).toBe(true);
    expect(wakeIn('pt-BR', 'fralda de xixi', 'hmm').some((r) => r.tier === 'A')).toBe(true);
  });
});
