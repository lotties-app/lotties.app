import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import {
  ACCOUNT,
  allContexts,
  BABY,
  context,
  entry,
  ME,
  MIN,
  OTHER,
} from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import corpus from './adversarialCorpus.json';
import { planHandsFree, type HandsFreeContext, type HandsFreePlan } from './handsFreeRules';
import { WAKE_CONFIG } from './wakeConfig';
import vectors from './wakeCommandVectors.json';
import {
  atSpokenMoment,
  CONFIRM_BOTTLE_ABOVE_ML,
  parseConfirmation,
  samePlan,
  spokenMoment,
  understandWake,
  wakeTier,
  type TierSignals,
} from './wakeRules';

/* The command layer of the wake word mode: tiers (design 51 section 4.3), yes/no, the spoken moment, the corpus. */

const NOW = new Date('2026-11-28T14:00:00');
const CALM: TierSignals = { noisy: false, amountsAgree: true };
const heard = (...alternatives: string[]) => ({
  alternatives,
  confidences: alternatives.map(() => null),
});
const understandIn = (ctx: HandsFreeContext, ...alternatives: string[]) =>
  understandWake(heard(...alternatives), { ...ctx, locale: 'pt-BR', units: 'metric' });

const sleep = (payload: object, extra: Partial<BabyEvent> = {}) =>
  entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 40 * MIN), extra, { kind: 'nap', ...payload });
const nursing = (payload: object, extra: Partial<BabyEvent> = {}) =>
  entry(FEEDING_TYPE.id, new Date(NOW.getTime() - 10 * MIN), extra, {
    method: 'breast',
    side: 'left',
    side_since: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    ...payload,
  });

function tierOf(
  command: HandsFreeCommand,
  events: BabyEvent[] = [],
  signals: TierSignals = CALM,
  extra: Partial<HandsFreeContext> = {},
) {
  const ctx = context(NOW, events, extra);
  const plan = planHandsFree(command, ctx);
  expect(plan.writes.length, plan.outcome.code).toBeGreaterThan(0);
  return wakeTier(plan, ctx, signals);
}

describe('tier A: written at once, then said', () => {
  const own = { via: 'handsfree' };
  it.each<[string, HandsFreeCommand, BabyEvent[]]>([
    ['a bottle with one clear amount', { kind: 'bottle', amountMl: 120, content: null }, []],
    ['a bottle of exactly 300 ml', { kind: 'bottle', amountMl: 300, content: null }, []],
    ['a diaper', { kind: 'diaper', diaper: 'both' }, []],
    ['a sleep start', { kind: 'sleep_start' }, []],
    ['a wake-up of its own sleep', { kind: 'sleep_end' }, [sleep(own, { createdBy: null })]],
    [
      'a wake-up of its own sleep, made by me',
      { kind: 'sleep_end' },
      [sleep(own, { createdBy: ME })],
    ],
    ['a nursing start', { kind: 'nursing_start', side: null }, []],
    ['a stop of its own nursing', { kind: 'nursing_stop' }, [nursing(own, { createdBy: null })]],
    [
      'a pause of its own nursing',
      { kind: 'pause', target: 'nursing' },
      [nursing(own, { createdBy: ME })],
    ],
    [
      'a resume of its own sleep',
      { kind: 'resume', target: null },
      [
        sleep(
          { ...own, paused_at: new Date(NOW.getTime() - 5 * MIN).toISOString() },
          { createdBy: ME },
        ),
      ],
    ],
  ])('%s', (_, command, events) => {
    expect(tierOf(command, events)).toEqual({ tier: 'A' });
  });
});

describe('tier B: "... Confirma? Diga sim." first', () => {
  it('the undo', () => {
    const diaper = entry(
      DIAPER_TYPE.id,
      new Date(NOW.getTime() - 5 * MIN),
      { createdBy: null, endedAt: NOW.toISOString() },
      { content: 'WET', via: 'handsfree' },
    );
    const last = {
      kind: 'created' as const,
      account: ACCOUNT,
      babyId: BABY,
      eventId: diaper.id,
      entry: 'diaper' as const,
      at: diaper.startedAt,
      stamp: diaper.updatedAt,
    };
    expect(tierOf({ kind: 'undo' }, [diaper], CALM, { last, lastStored: diaper })).toEqual({
      tier: 'B',
      reasons: ['undo'],
    });
  });

  it.each<[string, HandsFreeCommand, BabyEvent[]]>([
    ['a wake-up of a sleep made in the app', { kind: 'sleep_end' }, [sleep({})]],
    ['a wake-up of a sleep Alexa made', { kind: 'sleep_end' }, [sleep({ via: 'alexa' })]],
    [
      'a wake-up of a hands-free sleep another person made',
      { kind: 'sleep_end' },
      [sleep({ via: 'handsfree' }, { createdBy: OTHER })],
    ],
    [
      'a wake-up of its own sleep that also stops a night waking someone else started',
      { kind: 'sleep_end' },
      [
        sleep({ kind: 'night', via: 'handsfree' }, { createdBy: null }),
        entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 3 * MIN), {}, { kind: 'night_waking' }),
      ],
    ],
    ['a stop of a nursing made in the app', { kind: 'nursing_stop' }, [nursing({})]],
    ['a pause of a nursing made in the app', { kind: 'pause', target: 'nursing' }, [nursing({})]],
    [
      'a resume of a sleep made in the app',
      { kind: 'resume', target: 'sleep' },
      [sleep({ paused_at: new Date(NOW.getTime() - 5 * MIN).toISOString() })],
    ],
  ])('%s', (_, command, events) => {
    expect(tierOf(command, events)).toEqual({ tier: 'B', reasons: ['others_entry'] });
  });

  it(`a bottle above ${CONFIRM_BOTTLE_ABOVE_ML} ml`, () => {
    expect(tierOf({ kind: 'bottle', amountMl: 301, content: null })).toEqual({
      tier: 'B',
      reasons: ['large_bottle'],
    });
  });

  it('a bottle whose n-best list disagrees on the amount', () => {
    const understood = understandIn(context(NOW, []), 'mamadeira de 120', 'mamadeira de 20');
    expect(understood).toMatchObject({
      ok: true,
      amountsAgree: false,
      command: { kind: 'bottle', amountMl: 120 },
    });
    expect(
      tierOf({ kind: 'bottle', amountMl: 120, content: null }, [], {
        noisy: false,
        amountsAgree: false,
      }),
    ).toEqual({ tier: 'B', reasons: ['amounts_disagree'] });
  });

  it('anything that writes after a wake in the noisy state', () => {
    expect(
      tierOf({ kind: 'diaper', diaper: 'wet' }, [], { noisy: true, amountsAgree: true }),
    ).toEqual({ tier: 'B', reasons: ['noisy'] });
    expect(
      tierOf({ kind: 'nursing_stop' }, [nursing({})], { noisy: true, amountsAgree: true }),
    ).toEqual({ tier: 'B', reasons: ['others_entry', 'noisy'] });
  });

  it('every reason at once', () => {
    expect(
      tierOf({ kind: 'bottle', amountMl: 400, content: null }, [], {
        noisy: true,
        amountsAgree: false,
      }),
    ).toEqual({ tier: 'B', reasons: ['large_bottle', 'amounts_disagree', 'noisy'] });
  });
});

describe('tier none: nothing written, the answer is said at once', () => {
  it.each(allContexts())('%s: questions and refusals', (_, ctx) => {
    for (const command of [
      { kind: 'ask_last_feed' },
      { kind: 'ask_milk_today' },
    ] as HandsFreeCommand[]) {
      expect(
        wakeTier(planHandsFree(command, ctx), ctx, { noisy: true, amountsAgree: false }),
      ).toEqual({ tier: 'none' });
    }
  });
});

describe('understandWake', () => {
  it('reads the running timers for a bare stop', () => {
    expect(understandIn(context(NOW, [nursing({})]), 'lótis, parou')).toMatchObject({
      ok: true,
      command: { kind: 'nursing_stop' },
    });
    expect(understandIn(context(NOW, []), 'lótis, parou')).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'no_running' },
    });
  });

  it('refuses an alternative the engine was not sure of, as tap and speak does', () => {
    const result = understandWake(
      { alternatives: ['fralda de xixi'], confidences: [0.3] },
      { ...context(NOW, []), locale: 'pt-BR', units: 'metric' },
    );
    expect(result).toEqual({ ok: false, outcome: { code: 'low_confidence' }, index: 0 });
  });

  it('returns a session control without planning anything', () => {
    expect(understandIn(context(NOW, []), 'lótis, pare de ouvir')).toEqual({
      ok: true,
      session: 'stop',
      index: 0,
    });
    expect(understandIn(context(NOW, []), 'pausa a escuta')).toEqual({
      ok: true,
      session: 'pause',
      index: 0,
    });
  });

  it('gives the wake reasons', () => {
    expect(understandIn(context(NOW, []), 'lótis, ela está dormindo')).toEqual({
      ok: false,
      outcome: { code: 'not_understood', reason: 'state' },
      index: 0,
    });
  });
});

describe('the adversarial corpus never plans a write', () => {
  const prefixes = vectors.prefixes as Record<SpeechLocale, string[]>;
  it.each(allContexts())('%s', (_, ctx) => {
    for (const c of corpus.cases) {
      const locale = c.locale as SpeechLocale;
      for (const prefix of prefixes[locale]) {
        const understood = understandWake(heard(`${prefix}${c.text}`), {
          ...ctx,
          locale,
          units: 'metric',
        });
        if (understood.ok && 'session' in understood) throw new Error(`${c.id}: a session control`);
        if (understood.ok) {
          const plan = planHandsFree(understood.command, ctx);
          expect(plan.writes, `${c.id} "${prefix}"`).toEqual([]);
        }
      }
    }
  });
});

describe('samePlan: a "sim" writes only the plan that was asked', () => {
  it('is the same plan made again on the same data at the same moment', () => {
    const ctx = context(NOW, [sleep({})]);
    expect(
      samePlan(
        planHandsFree({ kind: 'sleep_end' }, ctx),
        planHandsFree({ kind: 'sleep_end' }, ctx),
      ),
    ).toBe(true);
  });

  it('is not the same once another phone stopped that sleep or the moment moved', () => {
    const running = sleep({});
    const ctx = context(NOW, [running]);
    const asked = planHandsFree({ kind: 'sleep_end' }, ctx);
    const stopped = context(NOW, [{ ...running, endedAt: NOW.toISOString() }]);
    expect(samePlan(asked, planHandsFree({ kind: 'sleep_end' }, stopped))).toBe(false);
    const later = { ...ctx, now: new Date(NOW.getTime() + MIN) };
    expect(samePlan(asked, planHandsFree({ kind: 'sleep_end' }, later))).toBe(false);
    const nothing: HandsFreePlan = { outcome: asked.outcome, writes: [], remember: asked.remember };
    expect(samePlan(asked, nothing)).toBe(false);
  });
});

describe('parseConfirmation: only the configured yes words confirm', () => {
  const answer = (
    alternatives: string[],
    confidences: (number | null)[] = alternatives.map(() => null),
  ) => parseConfirmation({ alternatives, confidences });

  it.each([['sim'], ['Sim.'], ['SIM!'], ['pode'], ['confirmo'], ['sim sim'], ['sim, pode']])(
    '"%s" is yes',
    (text) => {
      expect(answer([text])).toBe('yes');
    },
  );

  it.each([['não'], ['nao'], ['Não.'], ['sim não'], ['não pode']])('"%s" is no', (text) => {
    expect(answer([text])).toBe('no');
  });

  it.each([
    [''],
    ['talvez'],
    ['sim, anota'],
    ['pode ser'],
    ['[unk]'],
    ['sim [unk]'],
    ['simples'],
    ['podemos'],
    ['claro'],
    ['ok'],
    ['isso'],
    ['yes'],
  ])('"%s" is not a yes', (text) => {
    expect(answer([text])).toBe('none');
  });

  it('is none for silence and no when any alternative says no', () => {
    expect(answer([])).toBe('none');
    expect(answer(['sim', 'não'])).toBe('no');
  });

  it('is none for a yes heard below the confidence threshold', () => {
    expect(answer(['sim'], [0.5])).toBe('none');
    expect(answer(['sim'], [0.6])).toBe('yes');
  });

  it('reads the yes and no words from the wake data', () => {
    expect(WAKE_CONFIG.confirm.yes).toEqual(['sim', 'pode', 'confirmo']);
    const config = { confirm: { yes: ['bora'], no: ['nunca'], listenMs: 4000 } };
    expect(parseConfirmation(heard('bora'), config)).toBe('yes');
    expect(parseConfirmation(heard('sim'), config)).toBe('none');
    expect(parseConfirmation(heard('nunca'), config)).toBe('no');
  });
});

describe('the clock is the spoken moment', () => {
  const spoken = NOW.getTime() - 3 * 60 * MIN;

  it('keeps the spoken moment, and refuses what is not a time or lies in the future', () => {
    expect(spokenMoment(spoken, NOW.getTime())).toEqual(new Date(spoken));
    expect(spokenMoment(NOW.getTime() + 4 * MIN, NOW.getTime())).toEqual(
      new Date(NOW.getTime() + 4 * MIN),
    );
    expect(spokenMoment(NOW.getTime() + 6 * MIN, NOW.getTime())).toBeNull();
    expect(spokenMoment(Number.NaN, NOW.getTime())).toBeNull();
  });

  it('starts and ends an entry when the person spoke, not when the page planned it', () => {
    const ctx = atSpokenMoment(context(NOW, []), new Date(spoken));
    const plan = planHandsFree({ kind: 'diaper', diaper: 'wet' }, ctx);
    expect(plan.writes[0]).toMatchObject({
      op: 'create',
      startedAt: new Date(spoken).toISOString(),
      endedAt: new Date(spoken).toISOString(),
    });
  });

  it("measures undo's 60 minutes from the spoken moment", () => {
    const at = new Date(NOW.getTime() - 90 * MIN);
    const diaper = entry(
      DIAPER_TYPE.id,
      at,
      { createdBy: null, endedAt: at.toISOString() },
      { content: 'WET', via: 'handsfree' },
    );
    const last = {
      kind: 'created' as const,
      account: ACCOUNT,
      babyId: BABY,
      eventId: diaper.id,
      entry: 'diaper' as const,
      at: diaper.startedAt,
      stamp: diaper.updatedAt,
    };
    const ctx = context(NOW, [diaper], { last, lastStored: diaper });
    expect(planHandsFree({ kind: 'undo' }, ctx).outcome.code).toBe('undo_expired');
    const saidInTime = atSpokenMoment(ctx, new Date(at.getTime() + 50 * MIN));
    expect(planHandsFree({ kind: 'undo' }, saidInTime).outcome.code).toBe('undone');
  });
});
