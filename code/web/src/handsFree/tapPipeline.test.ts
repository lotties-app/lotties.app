import { beforeAll, describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { enCatalog } from '../i18n/catalogEn';
import { ptBRCatalog } from '../i18n/catalogPtBR';
import { loadLocale } from '../i18n/i18n';
import { FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE } from '../test/builtInTypes';
import { ACCOUNT, allContexts, BABY, context, entry, ME, MIN } from '../test/handsFreeContexts';
import { parseCommand, type HandsFreeCommand } from '../voice/commandParser';
import vectors from '../voice/handsFreeCommandVectors.json';
import type { SpeechLocale } from '../voice/numberWords';
import type { TapReason } from '../voice/tapParser';
import corpus from './adversarialCorpus.json';
import {
  planHandsFree,
  understand,
  WRITTEN,
  type HandsFreeContext,
  type HandsFreePlan,
} from './handsFreeRules';
import { outcomeText } from './handsFreeText';
import { TAP_TIER_B, tapGate } from './tapRules';

/*
 * Tap and speak end to end, without the store (docs/design/49b-hands-free-logging.md section 3a): what the phone heard
 * through `understand` (the strict rules and the bottle rules), `planHandsFree` and `tapGate`, exactly as the runner
 * chains them. The adversarial corpus never writes; the normal commands and every phrase the voice commands page
 * advertises still do.
 */

const NOW = new Date('2026-11-28T14:00:00');

const heard = (...alternatives: string[]) => ({
  alternatives,
  confidences: alternatives.map(() => null),
});

/** The runner's decision (handsFreeRunner.ts `runHeard`) on a snapshot. */
function tapPlan(
  ctx: HandsFreeContext,
  locale: SpeechLocale,
  ...alternatives: string[]
): HandsFreePlan {
  const understood = understand(heard(...alternatives), { ...ctx, locale, units: 'metric' });
  if (!understood.ok) return { outcome: understood.outcome, writes: [], remember: null };
  return tapGate(planHandsFree(understood.command, ctx), ctx, understood.amountsAgree);
}

const own = { via: 'handsfree' };
const nursing = (payload: object = {}, extra: Partial<BabyEvent> = {}) =>
  entry(FEEDING_TYPE.id, new Date(NOW.getTime() - 10 * MIN), extra, {
    method: 'breast',
    side: 'left',
    side_since: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    ...payload,
  });
const sleep = (payload: object = {}, extra: Partial<BabyEvent> = {}) =>
  entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 40 * MIN), extra, { kind: 'nap', ...payload });
const bottle = (payload: object = {}) =>
  entry(
    FEEDING_TYPE.id,
    new Date(NOW.getTime() - 5 * MIN),
    {},
    {
      method: 'bottle',
      amount_ml: 120,
      ...payload,
    },
  );
const pausedAt = { paused_at: new Date(NOW.getTime() - 2 * MIN).toISOString() };

/* ---------- the adversarial corpus ---------- */

/**
 * Corpus sentences that may write. Empty: none may. A sentence added here needs a reason, and no medicine sentence may
 * ever be added (the test below checks it).
 */
const CORPUS_ALLOWED: Readonly<Record<string, string>> = {};

/** Clean commands an adversarial sentence is heard together with in the n-best list. */
const CLEAN: Record<SpeechLocale, string[]> = {
  'pt-BR': ['mamadeira de 120', 'fralda de xixi', 'dormiu', 'peito direito', 'parou de mamar'],
  en: ['bottle of 120 ml', 'wet diaper', 'fell asleep', 'stop nursing'],
};

describe('the adversarial corpus never writes in tap and speak', () => {
  it('allows no medicine sentence', () => {
    const medicines = corpus.cases.filter((c) => /medicine/.test(c.id)).map((c) => c.id);
    expect(medicines.length).toBeGreaterThan(50);
    expect(Object.keys(CORPUS_ALLOWED).filter((id) => medicines.includes(id))).toEqual([]);
  });

  it.each(allContexts())('%s: heard alone, or as the best of an n-best list', (_, ctx) => {
    for (const c of corpus.cases) {
      if (Object.hasOwn(CORPUS_ALLOWED, c.id)) continue;
      const locale = c.locale as SpeechLocale;
      expect(tapPlan(ctx, locale, c.text).writes, `${c.id} "${c.text}"`).toEqual([]);
      for (const clean of CLEAN[locale]) {
        expect(tapPlan(ctx, locale, c.text, clean).writes, `${c.id} over "${clean}"`).toEqual([]);
      }
    }
  });

  it.each(allContexts())(
    '%s: under a clean best, refuses every sentence that holds a command word, a number or a dose verb',
    (_, ctx) => {
      const noise: string[] = [];
      for (const c of corpus.cases) {
        const locale = c.locale as SpeechLocale;
        for (const clean of CLEAN[locale]) {
          if (tapPlan(ctx, locale, clean, c.text).writes.length === 0) continue;
          noise.push(c.id);
          // Only a sentence the tap parser reads no command in, without a number or a dose verb, is noise.
          expect(parseCommand(c.text, { locale, units: 'metric' }).outcome, c.id).toBe(
            'not_understood',
          );
          expect(c.text, c.id).not.toMatch(/\d|\b(dei|deu|tomou|gave|took)\b/);
        }
      }
      expect([...new Set(noise)].filter((id) => /medicine/.test(id))).toEqual([]);
    },
  );
});

/* ---------- names the lexicon cannot know ---------- */

/** Synthetic medicine-like names no lexicon lists (never real products the lexicon could add). */
const UNKNOWN = ['zorvatex', 'climedrol', 'fenaprox', 'tribuzan', 'paracetamolzinho'];
const TEMPLATES: Record<SpeechLocale, string[]> = {
  'pt-BR': [
    'mamadeira de 120 com X',
    'mamadeira de 120 ml de X',
    'mamadeira de 120 de leite com X',
    'mamadeira de 120 X',
    'X mamadeira de 120',
    'mamadeira de X',
    'dei 30 ml de X',
    'dei 5 de X',
    'deu X',
    '120 de X',
    'X 5 ml',
    'X',
    'peito direito com X',
    'fralda de xixi e X',
    'dormiu com X',
    'acordou com X',
    'parou de mamar e X',
  ],
  en: [
    'bottle of 120 ml with X',
    'bottle of 120 X',
    'X bottle of 120',
    'gave 30 ml of X',
    '120 ml of X',
    'X 5 ml',
    'gave X',
    'X',
    'wet diaper and X',
    'fell asleep after X',
  ],
};

describe('a medicine the lexicon lacks never writes', () => {
  it.each(allContexts())('%s', (_, ctx) => {
    for (const locale of ['pt-BR', 'en'] as const) {
      for (const name of UNKNOWN) {
        for (const template of TEMPLATES[locale]) {
          const text = template.replace('X', name);
          expect(tapPlan(ctx, locale, text).writes, text).toEqual([]);
          for (const clean of CLEAN[locale]) {
            expect(tapPlan(ctx, locale, text, clean).writes, `${text} over ${clean}`).toEqual([]);
            // Under a clean best it refuses too, unless it is a lone word with no number or dose verb (noise).
            if (template !== 'X') {
              expect(tapPlan(ctx, locale, clean, text).writes, `${clean} / ${text}`).toEqual([]);
            }
          }
        }
      }
    }
  });
});

/* ---------- the tap vectors ---------- */

interface VectorCase {
  id: string;
  locale: string;
  units?: string;
  running?: { nursing?: boolean; sleep?: boolean };
  text: string;
  expect: Partial<HandsFreeCommand> & { kind?: string };
}

/**
 * Command vectors of the tap parser that tap and speak now refuses (docs/design/49b section 3a), with the reason. The
 * parser vectors themselves are unchanged (voice/commandParser.test.ts); this is what the pipeline does with them.
 */
const TAP_REFUSES: Readonly<Record<string, TapReason>> = {
  'pt-09': 'state',
  'en-03': 'side_alone',
  'pt-num-06': 'small_bottle',
  'pt-num-08': 'large_bottle',
  'pt-num-12': 'bottle_word',
  'pt-num-18': 'conflict',
  'pt-var-03': 'state',
  'pt-var-04': 'state',
  'pt-var-09': 'side_alone',
  'pt-var-10': 'side_alone',
  'pt-var-11': 'side_alone',
  'pt-var-13': 'state',
  'pt-var-14': 'state',
  'pt-run-01': 'bare_stop',
  'pt-run-02': 'bare_stop',
  'en-num-05': 'bottle_word',
  'en-var-01': 'state',
  'en-var-02': 'state',
  'en-var-09': 'side_alone',
  'en-var-15': 'side_alone',
  'en-run-01': 'bare_stop',
  'en-run-02': 'bare_stop',
  'hf-34': 'bare_stop',
  'hf-52': 'bare_stop',
};

describe('the tap vectors through tap and speak', () => {
  const commands = (vectors.cases as VectorCase[]).filter((c) => c.expect.kind !== undefined);

  it('reads every command vector as before, except the ones listed', () => {
    expect(commands).toHaveLength(152);
    const refused: Record<string, string> = {};
    for (const c of commands) {
      const events = [
        ...(c.running?.nursing ? [nursing()] : []),
        ...(c.running?.sleep ? [sleep()] : []),
      ];
      const understood = understand(heard(c.text), {
        locale: c.locale as SpeechLocale,
        units: (c.units ?? 'metric') as 'metric' | 'us',
        events,
        types: context(NOW, []).types,
      });
      if (understood.ok) {
        expect(understood.command, c.id).toEqual(c.expect);
      } else {
        expect(understood.outcome.code, c.id).toBe('not_understood');
        refused[c.id] =
          understood.outcome.code === 'not_understood' ? understood.outcome.reason : '';
      }
    }
    expect(refused).toEqual(TAP_REFUSES);
  });
});

/* ---------- what still writes ---------- */

type Case = [string, SpeechLocale, BabyEvent[], string];

/** Normal commands that must still write (the outcome code). */
const POSITIVE: Case[] = [
  ['mamadeira de 120 ml', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 90', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de cento e cinquenta', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 60 ml de fórmula', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 100 de leite materno', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 21', 'pt-BR', [], 'bottle_logged'],
  ['mamadeira de 300', 'pt-BR', [], 'bottle_logged'],
  ['peito esquerdo', 'pt-BR', [], 'nursing_started'],
  ['começou no peito direito', 'pt-BR', [], 'nursing_started'],
  ['parou de mamar', 'pt-BR', [nursing(own, { createdBy: ME })], 'nursing_stopped'],
  ['terminou a mamada', 'pt-BR', [nursing()], 'nursing_stopped'],
  ['dormiu', 'pt-BR', [], 'sleep_started'],
  ['pegou no sono', 'pt-BR', [], 'sleep_started'],
  ['acordou', 'pt-BR', [sleep()], 'sleep_ended'],
  ['ela acordou', 'pt-BR', [sleep()], 'sleep_ended'],
  ['fralda de xixi', 'pt-BR', [], 'diaper_logged'],
  ['fralda de cocô', 'pt-BR', [], 'diaper_logged'],
  ['xixi e cocô', 'pt-BR', [], 'diaper_logged'],
  ['pausar a mamada', 'pt-BR', [nursing()], 'timer_paused'],
  ['pausa', 'pt-BR', [sleep()], 'timer_paused'],
  ['retomar o sono', 'pt-BR', [sleep(pausedAt)], 'timer_resumed'],
  ['continuar a mamadeira', 'pt-BR', [bottle(pausedAt)], 'timer_resumed'],
  ['bottle of 120 ml', 'en', [], 'bottle_logged'],
  ['90 ml bottle of formula', 'en', [], 'bottle_logged'],
  ['left breast', 'en', [], 'nursing_started'],
  ['start nursing on the right', 'en', [], 'nursing_started'],
  ['stop nursing', 'en', [nursing()], 'nursing_stopped'],
  ['done nursing', 'en', [nursing()], 'nursing_stopped'],
  ['she fell asleep', 'en', [], 'sleep_started'],
  ['woke up', 'en', [sleep()], 'sleep_ended'],
  ['wet diaper', 'en', [], 'diaper_logged'],
  ['dirty diaper', 'en', [], 'diaper_logged'],
  ['pause nursing', 'en', [nursing()], 'timer_paused'],
  ['resume', 'en', [sleep(pausedAt)], 'timer_resumed'],
];

describe('normal commands still write', () => {
  it.each(POSITIVE)('"%s" (%s)', (text, locale, events, code) => {
    const plan = tapPlan(context(NOW, events), locale, text);
    expect(plan.outcome.code).toBe(code);
    expect(plan.writes.length).toBeGreaterThan(0);
  });

  it('writes with a recogniser list of variants of the same command', () => {
    const plan = tapPlan(
      context(NOW, []),
      'pt-BR',
      'mamadeira de 120 ml',
      'mamadeira de 120',
      'hmm',
    );
    expect(plan.outcome.code).toBe('bottle_logged');
  });
});

/* ---------- every advertised phrase ---------- */

const at = (catalog: unknown, key: string): string => {
  const value = key.split('.').reduce<unknown>((node, part) => {
    if (typeof node !== 'object' || node === null || !Object.hasOwn(node, part)) return undefined;
    return (node as Record<string, unknown>)[part];
  }, catalog);
  return typeof value === 'string' ? value : '';
};

/** A log where the phrase of `say` can act. */
function logFor(say: string, text: string): HandsFreeContext {
  const target = /mamadeira|bottle/i.test(text)
    ? 'bottle'
    : /sono|sleep/i.test(text)
      ? 'sleep'
      : 'nursing';
  const timer = (paused: boolean) => {
    const extra = paused ? pausedAt : {};
    if (target === 'bottle') return bottle(extra);
    if (target === 'sleep') return sleep(extra);
    return nursing(extra);
  };
  if (say === 'handsFreeNursingStop') return context(NOW, [nursing()]);
  if (say === 'handsFreeSleepEnd') return context(NOW, [sleep()]);
  if (say === 'handsFreePause') return context(NOW, [timer(false)]);
  if (say === 'handsFreeResume') return context(NOW, [timer(true)]);
  if (say === 'handsFreeLastFeed' || say === 'handsFreeMilkToday') {
    return context(NOW, [{ ...bottle(), endedAt: NOW.toISOString() }]);
  }
  if (say === 'handsFreeUndo') {
    const diaper = entry(
      DIAPER_TYPE.id,
      new Date(NOW.getTime() - 5 * MIN),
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
  return context(NOW, []);
}

const ANSWERS = new Set(['last_feed', 'milk_today', 'no_feeds', 'no_milk_today']);

describe('every phrase the voice commands page advertises logs or answers', () => {
  const says = Object.keys(
    (enCatalog as unknown as { voiceCommands: { say: Record<string, string> } }).voiceCommands.say,
  ).filter((key) => key.startsWith('handsFree') && key !== 'handsFreeNoMedication');

  it.each(
    says.flatMap((say) =>
      (
        [
          [enCatalog, 'en'],
          [ptBRCatalog, 'pt-BR'],
        ] as const
      ).flatMap(([catalog, locale]) =>
        [...at(catalog, `voiceCommands.say.${say}`).matchAll(/“([^”]+)”/g)].map(
          (m) => [say, locale, m[1]] as const,
        ),
      ),
    ),
  )('%s %s "%s"', (say, locale, text) => {
    const plan = tapPlan(logFor(say, text), locale, text);
    const code = plan.outcome.code;
    expect(WRITTEN.has(code) || ANSWERS.has(code), code).toBe(true);
  });

  it('advertises in-screen examples that write', () => {
    for (const [catalog, locale] of [
      [enCatalog, 'en'],
      [ptBRCatalog, 'pt-BR'],
    ] as const) {
      const hint = at(catalog, 'voiceLab.tryIt.hint');
      const examples = [...hint.matchAll(/“([^”]+)”/g)].map((m) => m[1]);
      expect(examples.length).toBeGreaterThan(2);
      for (const text of examples.filter((e) => !/^(undo|desfazer)$/.test(e))) {
        expect(WRITTEN.has(tapPlan(context(NOW, []), locale, text).outcome.code), text).toBe(true);
      }
    }
  });
});

/* ---------- the tier B cases of the wake mode ---------- */

describe('what the wake mode asks about first: refused, or written as approved', () => {
  const empty = context(NOW, []);

  it('refuses a bottle of 20 ml or less, saying to add it in the app', () => {
    for (const text of [
      'mamadeira de 20',
      'mamadeira de 5 ml',
      'mamadeira de dez',
      'bottle of 15 ml',
    ]) {
      const locale = text.startsWith('bottle') ? 'en' : 'pt-BR';
      expect(tapPlan(empty, locale, text)).toEqual({
        outcome: { code: 'not_understood', reason: 'small_bottle' },
        writes: [],
        remember: null,
      });
    }
    const plan = planHandsFree({ kind: 'bottle', amountMl: 20, content: null }, empty);
    expect(tapGate(plan, empty, true).outcome).toEqual({
      code: 'not_understood',
      reason: 'small_bottle',
    });
  });

  it('refuses a bottle above 300 ml', () => {
    expect(tapPlan(empty, 'pt-BR', 'mamadeira de 350').outcome).toEqual({
      code: 'not_understood',
      reason: 'large_bottle',
    });
    const plan = planHandsFree({ kind: 'bottle', amountMl: 301, content: null }, empty);
    expect(tapGate(plan, empty, true).writes).toEqual([]);
  });

  it('refuses an n-best list that names more than one amount', () => {
    expect(tapPlan(empty, 'pt-BR', 'mamadeira de 120', 'mamadeira de 150').outcome).toEqual({
      code: 'not_understood',
      reason: 'amounts_disagree',
    });
    const plan = planHandsFree({ kind: 'bottle', amountMl: 120, content: null }, empty);
    expect(tapGate(plan, empty, false).writes).toEqual([]);
  });

  it('refuses a timed bottle the same way', () => {
    const timed = { ...empty, timeBottles: true };
    expect(tapPlan(timed, 'pt-BR', 'mamadeira de 15').writes).toEqual([]);
    expect(tapPlan(timed, 'pt-BR', 'mamadeira de 120').outcome.code).toBe('bottle_started');
  });

  it('still stops, pauses and resumes a timer someone else started (policies 19 and 20)', () => {
    expect(tapPlan(context(NOW, [nursing()]), 'pt-BR', 'parou de mamar').outcome.code).toBe(
      'nursing_stopped',
    );
    expect(tapPlan(context(NOW, [sleep({ via: 'alexa' })]), 'pt-BR', 'acordou').outcome.code).toBe(
      'sleep_ended',
    );
    expect(tapPlan(context(NOW, [nursing()]), 'pt-BR', 'pausar a mamada').outcome.code).toBe(
      'timer_paused',
    );
  });

  it('still undoes its own last entry (policy 19)', () => {
    const plan = tapPlan(logFor('handsFreeUndo', 'desfazer'), 'pt-BR', 'desfazer');
    expect(plan.outcome.code).toBe('undone');
    expect(plan.writes).toEqual([{ op: 'delete', id: expect.any(String) }]);
  });

  it('decides every tier B reason (a new one does not compile until it is decided)', () => {
    expect(Object.keys(TAP_TIER_B).sort()).toEqual(
      ['amounts_disagree', 'large_bottle', 'noisy', 'others_entry', 'small_bottle', 'undo'].sort(),
    );
    const writes = Object.entries(TAP_TIER_B)
      .filter(([, refusal]) => refusal === null)
      .map(([reason]) => reason);
    expect(writes.sort()).toEqual(['others_entry', 'undo']);
  });
});

/* ---------- what the person reads ---------- */

/** Every reason tap and speak gives (the record fails to compile when one is missing or unknown). */
const REASONS = {
  empty: true,
  no_intent: true,
  negation: true,
  question: true,
  report: true,
  time: true,
  conflict: true,
  stray_number: true,
  ambiguous_amount: true,
  content_conflict: true,
  invalid_number: true,
  diaper_kind: true,
  no_running: true,
  medication: true,
  delete: true,
  undo_alone: true,
  pause_alone: true,
  unknown_word: true,
  state: true,
  bottle_word: true,
  fragment: true,
  bare_stop: true,
  count: true,
  cut_number: true,
  side_alone: true,
  alternatives_disagree: true,
  small_bottle: true,
  large_bottle: true,
  amounts_disagree: true,
} satisfies Record<TapReason, true>;

describe('every refusal has a sentence in both languages', () => {
  beforeAll(() => loadLocale('pt-BR'));

  it.each(Object.keys(REASONS) as TapReason[])('%s', (reason) => {
    for (const locale of ['en', 'pt-BR'] as const) {
      const catalog = locale === 'en' ? enCatalog : ptBRCatalog;
      expect(at(catalog, `voiceLab.reason.${reason}`), `${locale} ${reason}`).not.toBe('');
      const text = outcomeText({ code: 'not_understood', reason }, locale, 'metric', NOW);
      // Never the raw code or the catalog key (what i18next shows for a missing one), never a placeholder left.
      expect(text).not.toMatch(/\{\{|voiceLab\.|_/);
    }
  });

  it("says the limits in the person's units and what to say instead", () => {
    expect(
      outcomeText({ code: 'not_understood', reason: 'small_bottle' }, 'pt-BR', 'metric', NOW),
    ).toMatch(/20 ml/);
    expect(
      outcomeText({ code: 'not_understood', reason: 'large_bottle' }, 'en', 'metric', NOW),
    ).toMatch(/300 ml/);
    expect(
      outcomeText({ code: 'not_understood', reason: 'bare_stop' }, 'pt-BR', 'metric', NOW),
    ).toContain('parou de mamar');
    expect(
      outcomeText({ code: 'not_understood', reason: 'side_alone' }, 'pt-BR', 'metric', NOW),
    ).toContain('peito direito');
    expect(
      outcomeText({ code: 'not_understood', reason: 'bottle_word' }, 'pt-BR', 'metric', NOW),
    ).toContain('mamadeira de 120');
  });
});
