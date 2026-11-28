import type { Baby, BabyEvent, EventType, Formula } from '../db/models';
import { isBuiltInBottle } from '../events/bottleSegments';
import { formulaIdOf } from '../formulas/formulaModel';
import { isLimitMinutes } from '../sync/contract';
import { getOwn } from '../util/ownProperty';
import { pausedSince } from './pauseMath';

/*
 * Until when a running bottle may still be used (docs/design/50-bottle-limit.md). Facts only: the
 * time the family's rule gives, never whether the bottle is safe. Pure.
 *
 * - Formula: the feeding's start (`startedAt`, as stored: an adjusted or past start moves it; the
 *   drinking stretches in `segments` count from that same start and never change it) plus the
 *   limit, wall clock (pauses do not extend it). The limit is the label value of the bottle's own
 *   formula (`formula_id`, never another formula), else the family's setting, else 60 min (CDC).
 * - Breast milk: the end of the feeding plus the limit (family setting, else 120 min, CDC). While
 *   it runs there is no end yet; while paused the end is the start of the current pause.
 * - Content unset or unknown: the formula rule without a label (the shorter default).
 */

export const DEFAULT_FORMULA_LIMIT_MINUTES = 60;
export const DEFAULT_BREAST_MILK_LIMIT_MINUTES = 120;
/** The editors' stepper moves in quarter hours; any whole minute in bounds can still be typed. */
export const LIMIT_STEP_MINUTES = 15;

const MINUTE_MS = 60_000;

export type BottleContent = 'formula' | 'breast_milk' | 'unknown';

/** Where the minutes come from: the formula's label, the family's setting, or the CDC default. */
export type BottleLimitSource = 'label' | 'family' | 'default';

interface LimitBase {
  content: BottleContent;
  source: BottleLimitSource;
  minutes: number;
  /** The formula whose label gave the minutes (`source: 'label'` only). */
  formulaName?: string;
}

/** A clock time: `minutes` after the start (formula, unknown) or after the pause began (breast milk). */
export interface ClockLimit extends LimitBase {
  kind: 'clock';
  /** UTC ISO instant of the limit. */
  at: string;
}

/** A running breast milk bottle: `minutes` after the baby finishes, no clock time yet. */
export interface AfterFinishLimit extends LimitBase {
  kind: 'afterFinish';
  content: 'breast_milk';
}

export type BottleLimit = ClockLimit | AfterFinishLimit;

export type BottleLimitSettings = Pick<Baby, 'formulaLimitMinutes' | 'breastMilkLimitMinutes'>;

/** What the bottle holds: `bottle_feeding_type`, or formula when it names a formula. */
export function bottleContentOf(event: Pick<BabyEvent, 'payload'>): BottleContent {
  const content = getOwn(event.payload, 'bottle_feeding_type');
  if (content === 'breast_milk') return 'breast_milk';
  if (content === 'formula' || formulaIdOf(event.payload) !== null) return 'formula';
  return 'unknown';
}

const own = (value: number | null | undefined): number | null =>
  isLimitMinutes(value) ? value : null;

function formulaMinutes(
  event: Pick<BabyEvent, 'payload'>,
  content: BottleContent,
  settings: BottleLimitSettings | undefined,
  formulas: readonly Formula[],
): Pick<LimitBase, 'source' | 'minutes' | 'formulaName'> {
  if (content === 'formula') {
    const id = formulaIdOf(event.payload);
    const formula = id ? formulas.find((f) => f.id === id) : undefined;
    const label = own(formula?.labelLimitMinutes);
    if (formula && label !== null)
      return { source: 'label', minutes: label, formulaName: formula.name };
  }
  const family = own(settings?.formulaLimitMinutes);
  return family !== null
    ? { source: 'family', minutes: family }
    : { source: 'default', minutes: DEFAULT_FORMULA_LIMIT_MINUTES };
}

/**
 * The limit of a running (or paused) bottle of the built-in feeding type; `null` for anything
 * else (a stopped bottle, nursing, a custom type, an unreadable start).
 */
export function bottleLimit(
  event: Pick<BabyEvent, 'payload' | 'startedAt' | 'endedAt'>,
  type: Pick<EventType, 'key' | 'babyId'> | undefined,
  settings: BottleLimitSettings | undefined,
  formulas: readonly Formula[] = [],
): BottleLimit | null {
  if (event.endedAt !== null || !isBuiltInBottle(type, event.payload)) return null;
  const content = bottleContentOf(event);
  if (content === 'breast_milk') {
    const family = own(settings?.breastMilkLimitMinutes);
    const base = {
      content,
      source: family !== null ? ('family' as const) : ('default' as const),
      minutes: family ?? DEFAULT_BREAST_MILK_LIMIT_MINUTES,
    };
    const finished = pausedSince(event);
    const finishedMs = finished === null ? Number.NaN : Date.parse(finished);
    if (Number.isNaN(finishedMs)) return { ...base, kind: 'afterFinish' };
    return {
      ...base,
      kind: 'clock',
      at: new Date(finishedMs + base.minutes * MINUTE_MS).toISOString(),
    };
  }
  const startMs = Date.parse(event.startedAt);
  if (Number.isNaN(startMs)) return null;
  const chosen = formulaMinutes(event, content, settings, formulas);
  return {
    content,
    ...chosen,
    kind: 'clock',
    at: new Date(startMs + chosen.minutes * MINUTE_MS).toISOString(),
  };
}

export interface LimitStatus {
  passed: boolean;
  /** Whole minutes left, rounded up (never 0 before the limit); 0 once passed. */
  minutesLeft: number;
}

/** Where `now` stands against a clock limit: passed at or after the instant. */
export function limitStatus(limit: Pick<ClockLimit, 'at'>, nowMs: number): LimitStatus {
  const leftMs = Date.parse(limit.at) - nowMs;
  if (leftMs <= 0) return { passed: true, minutesLeft: 0 };
  return { passed: false, minutesLeft: Math.ceil(leftMs / MINUTE_MS) };
}
