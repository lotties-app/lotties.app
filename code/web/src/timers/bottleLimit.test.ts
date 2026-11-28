import { describe, expect, it } from 'vitest';
import type { Formula } from '../db/models';
import { event, eventType, FEEDING_T } from '../presets/presetFixtures';
import { bottleContentOf, bottleLimit, limitStatus } from './bottleLimit';
import { withPause, withResume } from './pauseMath';

const START = '2026-10-21T13:00:00.000Z';
const at = (minutes: number) => new Date(Date.parse(START) + minutes * 60_000).toISOString();
const atMs = (minutes: number) => Date.parse(at(minutes));

const FEEDING = eventType({ id: FEEDING_T, key: 'feeding', hasDuration: true });
const CUSTOM = eventType({ id: 'custom', key: 'feeding', babyId: 'b' });

const bottle = (
  payload: Record<string, unknown>,
  overrides: { endedAt?: string | null; startedAt?: string } = {},
) =>
  event({
    id: 'bottle',
    typeId: FEEDING_T,
    startedAt: overrides.startedAt ?? START,
    endedAt: overrides.endedAt ?? null,
    payload: { method: 'bottle', ...payload },
  });

const formula = (overrides: Partial<Formula> = {}): Formula => ({
  id: 'f1',
  babyId: 'b',
  name: 'Aptamil 2',
  brand: null,
  stage: null,
  notes: null,
  startedOn: null,
  isCurrent: true,
  archived: false,
  labelLimitMinutes: null,
  createdBy: null,
  createdAt: START,
  updatedAt: START,
  ...overrides,
});

describe('bottleLimit: formula', () => {
  it('is the start plus 60 min by default, from CDC', () => {
    const limit = bottleLimit(bottle({ bottle_feeding_type: 'formula' }), FEEDING, undefined);
    expect(limit).toEqual({
      kind: 'clock',
      content: 'formula',
      source: 'default',
      minutes: 60,
      at: at(60),
    });
  });

  it('uses the family setting, and pauses never extend it', () => {
    const paused = bottle({ bottle_feeding_type: 'formula', ...withPause({}, atMs(10)) });
    const resumed = bottle({
      bottle_feeding_type: 'formula',
      ...withResume(withPause({}, atMs(10)), atMs(40)),
    });
    for (const e of [paused, resumed]) {
      expect(bottleLimit(e, FEEDING, { formulaLimitMinutes: 45 })).toMatchObject({
        source: 'family',
        minutes: 45,
        at: at(45),
      });
    }
  });

  it("prefers the label value of the bottle's own formula", () => {
    const formulas = [
      formula({ labelLimitMinutes: 90 }),
      formula({ id: 'f2', labelLimitMinutes: 30 }),
    ];
    const limit = bottleLimit(
      bottle({ bottle_feeding_type: 'formula', formula_id: 'f1' }),
      FEEDING,
      { formulaLimitMinutes: 45 },
      formulas,
    );
    expect(limit).toMatchObject({
      source: 'label',
      minutes: 90,
      formulaName: 'Aptamil 2',
      at: at(90),
    });
  });

  it('never falls back to another formula: no label on its own one means the family setting', () => {
    const formulas = [
      formula({ labelLimitMinutes: null }),
      formula({ id: 'f2', labelLimitMinutes: 30 }),
    ];
    expect(
      bottleLimit(
        bottle({ bottle_feeding_type: 'formula', formula_id: 'f1' }),
        FEEDING,
        { formulaLimitMinutes: 45 },
        formulas,
      ),
    ).toMatchObject({ source: 'family', minutes: 45 });
    expect(
      bottleLimit(
        bottle({ bottle_feeding_type: 'formula', formula_id: 'gone' }),
        FEEDING,
        undefined,
        formulas,
      ),
    ).toMatchObject({ source: 'default', minutes: 60 });
  });

  it('counts from the stored start: an adjusted earlier start moves it, segments do not', () => {
    const earlier = bottle(
      { bottle_feeding_type: 'formula', segments: '120>80@300+0;80>40@300+600' },
      { startedAt: at(-30) },
    );
    expect(bottleLimit(earlier, FEEDING, undefined)).toMatchObject({ at: at(30) });
  });

  it('ignores an out-of-bounds stored value', () => {
    expect(
      bottleLimit(bottle({ bottle_feeding_type: 'formula' }), FEEDING, {
        formulaLimitMinutes: 999,
      }),
    ).toMatchObject({ source: 'default', minutes: 60 });
  });
});

describe('bottleLimit: unknown content', () => {
  it('uses the formula rule without a label', () => {
    const limit = bottleLimit(
      bottle({}),
      FEEDING,
      { formulaLimitMinutes: 50, breastMilkLimitMinutes: 200 },
      [formula({ labelLimitMinutes: 90 })],
    );
    expect(limit).toMatchObject({
      kind: 'clock',
      content: 'unknown',
      source: 'family',
      minutes: 50,
      at: at(50),
    });
  });

  it('a bottle that names a formula is formula', () => {
    expect(bottleContentOf(bottle({ formula_id: 'f1' }))).toBe('formula');
    expect(bottleContentOf(bottle({ bottle_feeding_type: 'other' }))).toBe('unknown');
  });
});

describe('bottleLimit: breast milk', () => {
  it('while running: 2 h after the baby finishes, no clock time', () => {
    expect(bottleLimit(bottle({ bottle_feeding_type: 'breast_milk' }), FEEDING, undefined)).toEqual(
      {
        kind: 'afterFinish',
        content: 'breast_milk',
        source: 'default',
        minutes: 120,
      },
    );
  });

  it('while paused: the pause start plus the limit; after a resume, back to no clock time', () => {
    const paused = withPause({ bottle_feeding_type: 'breast_milk' }, atMs(20));
    expect(bottleLimit(bottle(paused), FEEDING, { breastMilkLimitMinutes: 90 })).toMatchObject({
      kind: 'clock',
      source: 'family',
      minutes: 90,
      at: at(110),
    });
    const resumed = withResume(paused, atMs(25));
    expect(bottleLimit(bottle(resumed), FEEDING, undefined)).toMatchObject({ kind: 'afterFinish' });
  });

  it('ignores the formula setting and labels', () => {
    expect(
      bottleLimit(
        bottle({ bottle_feeding_type: 'breast_milk', formula_id: 'f1' }),
        FEEDING,
        { formulaLimitMinutes: 30 },
        [formula({ labelLimitMinutes: 30 })],
      ),
    ).toMatchObject({ minutes: 120, source: 'default' });
  });
});

describe('bottleLimit: not shown', () => {
  it('for a stopped bottle, nursing, a custom type or no type', () => {
    expect(bottleLimit(bottle({}, { endedAt: at(20) }), FEEDING, undefined)).toBeNull();
    expect(bottleLimit(bottle({ method: 'breast' }), FEEDING, undefined)).toBeNull();
    expect(bottleLimit(bottle({}), CUSTOM, undefined)).toBeNull();
    expect(bottleLimit(bottle({}), undefined, undefined)).toBeNull();
  });
});

describe('limitStatus', () => {
  const limit = { at: at(60) };
  it('rounds the minutes left up and passes at the instant', () => {
    expect(limitStatus(limit, atMs(35))).toEqual({ passed: false, minutesLeft: 25 });
    expect(limitStatus(limit, atMs(59) + 30_000)).toEqual({ passed: false, minutesLeft: 1 });
    expect(limitStatus(limit, atMs(60))).toEqual({ passed: true, minutesLeft: 0 });
    expect(limitStatus(limit, atMs(90))).toEqual({ passed: true, minutesLeft: 0 });
  });
});
