import { isOwnEvent } from '../baby/permissions';
import type { BabyEvent } from '../db/models';
import { HANDS_FREE_VIA, VIA_KEY } from '../events/assistantOrigin';
import { getOwn } from '../util/ownProperty';
import type { HandsFreeCommand } from '../voice/commandParser';
import {
  LOW_CONFIDENCE,
  runningTimersOf,
  sameJson,
  type HandsFreeContext,
  type HandsFreeOutcome,
  type HandsFreePlan,
  type Heard,
  type UnderstandContext,
} from './handsFreeRules';
import { WAKE_CONFIG, type WakeConfig } from './wakeConfig';
import { parseWakeAlternatives, type SessionControl, type WakeReason } from './wakeParser';

/*
 * The command layer of the wake word mode (docs/design/51-wake-word.md sections 3.5, 4.1 and 4.3), on top of the
 * hands-free rules (handsFreeRules.ts, unchanged): what the phone heard after "lótis" to one command or session
 * control; which commands need a spoken "sim" (tier B) before anything is written; the yes/no answer; the clock (the
 * spoken moment). Pure: no I/O, no clock of its own, nothing stored; the plan itself is planHandsFree's and the only
 * writer stays handsFreeRunner.ts.
 */

/** A bottle above this needs a spoken "sim" (design 51 section 4.3). */
export const CONFIRM_BOTTLE_ABOVE_ML = 300;

/** A "yes" the recogniser reports below this confidence is not a yes (the Android service's threshold, design 51 3.6). */
export const CONFIRM_MIN_CONFIDENCE = 0.6;

/** How far after the moment the page plans it a spoken moment may lie (clock skew between native and the page). */
export const SPOKEN_SKEW_MS = 5 * 60_000;

export type WakeRefusal = HandsFreeOutcome | { code: 'not_understood'; reason: WakeReason };

export type WakeUnderstood =
  | {
      ok: true;
      command: HandsFreeCommand;
      index: number | null;
      /** Every alternative of the n-best list named the same bottle amount (or none). */
      amountsAgree: boolean;
    }
  | { ok: true; session: SessionControl; index: number | null }
  | { ok: false; outcome: WakeRefusal; index: number | null };

/**
 * The wake parser over the n-best list, with the running timers (a bare "parou" stops the one that runs) and the
 * recogniser's confidence, as `understand` does for tap and speak.
 */
export function understandWake(heard: Heard, context: UnderstandContext): WakeUnderstood {
  const timers = runningTimersOf(context.events, context.types);
  const { result, index, amountsMl } = parseWakeAlternatives(heard.alternatives, {
    locale: context.locale,
    units: context.units,
    running: { nursing: timers.nursing.length > 0, sleep: timers.sleep.length > 0 },
  });
  switch (result.outcome) {
    case 'session':
      return { ok: true, session: result.control, index };
    case 'command': {
      const confidence = index === null ? null : (heard.confidences[index] ?? null);
      if (confidence !== null && confidence > 0 && confidence < LOW_CONFIDENCE) {
        return { ok: false, outcome: { code: 'low_confidence' }, index };
      }
      return { ok: true, command: result.command, index, amountsAgree: amountsMl.length <= 1 };
    }
    case 'needs_amount':
      return { ok: false, outcome: { code: 'needs_amount' }, index };
    case 'out_of_range':
      return { ok: false, outcome: { code: 'out_of_range', amountMl: result.amountMl }, index };
    case 'ambiguous':
      return { ok: false, outcome: { code: 'ambiguous' }, index };
    case 'not_understood':
      return { ok: false, outcome: { code: 'not_understood', reason: result.reason }, index };
  }
}

/** Why a plan needs a spoken "sim" before it is written. */
export type TierReason =
  /** The guarded undo (it deletes). */
  | 'undo'
  /** A stop, pause or resume of an entry hands-free did not create, or that another person created. */
  | 'others_entry'
  /** A bottle above `CONFIRM_BOTTLE_ABOVE_ML`. */
  | 'large_bottle'
  /** The n-best list names more than one amount. */
  | 'amounts_disagree'
  /** Heard while the wake threshold was raised (TV, crying: design 51 section 4.1). */
  | 'noisy';

/**
 * `none`: the plan writes nothing (a question, a refusal): the answer is said at once. `A`: written at once, then said,
 * with Undo. `B`: "... Confirma? Diga sim." first; written only after a yes, on a new plan equal to this one.
 */
export type WakeTier = { tier: 'none' } | { tier: 'A' } | { tier: 'B'; reasons: TierReason[] };

export interface TierSignals {
  /** The utterance was heard in the noisy (adaptive) state. */
  noisy: boolean;
  /** From `understandWake`: every alternative named the same amount. */
  amountsAgree: boolean;
}

const isOthers = (context: Pick<HandsFreeContext, 'baby'>, stored: BabyEvent | undefined) =>
  !stored ||
  getOwn(stored.payload, VIA_KEY) !== HANDS_FREE_VIA ||
  !isOwnEvent(context.baby, stored);

/**
 * The tier of a plan (design 51 section 4.3, owner answer Q3), from the plan and the entries it touches: tier B for the
 * undo, any stop, pause or resume of an entry another origin or person made, a bottle above 300 ml or one whose n-best
 * list disagrees on the amount, and anything that writes after a wake in the noisy state; every other write is tier A.
 * Session controls are not plans: they are said and done at once.
 */
export function wakeTier(
  plan: HandsFreePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events'>,
  signals: TierSignals,
): WakeTier {
  if (plan.writes.length === 0) return { tier: 'none' };
  const reasons = new Set<TierReason>();
  for (const write of plan.writes) {
    if (write.op === 'delete') reasons.add('undo');
    if (write.op === 'stop' || write.op === 'pause' || write.op === 'resume') {
      const stored = context.events.find((event) => event.id === write.id);
      if (isOthers(context, stored)) reasons.add('others_entry');
    }
    if (write.op === 'create' && write.undoable === 'bottle') {
      const amount = getOwn(write.payload, 'amount_ml');
      if (typeof amount === 'number' && amount > CONFIRM_BOTTLE_ABOVE_ML) {
        reasons.add('large_bottle');
      }
      if (!signals.amountsAgree) reasons.add('amounts_disagree');
    }
  }
  if (signals.noisy) reasons.add('noisy');
  return reasons.size === 0 ? { tier: 'A' } : { tier: 'B', reasons: [...reasons] };
}

/**
 * Whether a plan made again after a "sim" is the plan the person confirmed (same outcome, same writes): only then is it
 * written (design 51 section 3.4 step 5). Another phone may have stopped that sleep meanwhile.
 */
export function samePlan(confirmed: HandsFreePlan, again: HandsFreePlan): boolean {
  return (
    sameJson(confirmed.outcome, again.outcome) &&
    sameJson(confirmed.writes, again.writes) &&
    confirmed.remember === again.remember
  );
}

export type Confirmation = 'yes' | 'no' | 'none';

const confirmKey = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .match(/[a-z]+|\[unk\]/g) ?? [];

/**
 * The answer to a tier B question (design 51 sections 4.3 and 3.6): `yes` only when the best alternative holds only
 * the configured yes words ("sim", "pode", "confirmo") and its confidence, when reported, is at least
 * `CONFIRM_MIN_CONFIDENCE`; `no` when any alternative holds a no word; anything else, or silence, is `none`, and
 * `none` writes nothing, as `no` does.
 */
export function parseConfirmation(
  heard: Heard,
  config: Pick<WakeConfig, 'confirm'> = WAKE_CONFIG,
): Confirmation {
  const yes = new Set(config.confirm.yes.flatMap(confirmKey));
  const no = new Set(config.confirm.no.flatMap(confirmKey));
  const alternatives = heard.alternatives.map(confirmKey);
  if (alternatives.some((words) => words.some((word) => no.has(word)))) return 'no';
  const best = alternatives[0] ?? [];
  if (best.length === 0 || !best.every((word) => yes.has(word))) return 'none';
  const confidence = heard.confidences[0] ?? null;
  if (confidence !== null && confidence < CONFIRM_MIN_CONFIDENCE) return 'none';
  return 'yes';
}

/**
 * The clock of a wake command (design 51 section 3.5): the spoken moment (epoch ms, the end of the wake word as native
 * reports it), not the moment the page plans it, so a command answered or drained later starts and ends when the
 * person spoke. Null when it is not a time, or lies after `plannedAt` by more than the clock skew: nothing is planned.
 */
export function spokenMoment(spokenAt: number, plannedAt: number): Date | null {
  if (!Number.isFinite(spokenAt) || !Number.isFinite(plannedAt)) return null;
  if (spokenAt > plannedAt + SPOKEN_SKEW_MS) return null;
  return new Date(spokenAt);
}

/** `context` planned at the spoken moment (every rule's "now": the end at most 5 minutes ahead, undo's 60 minutes). */
export function atSpokenMoment<T extends Pick<HandsFreeContext, 'now'>>(
  context: T,
  moment: Date,
): T {
  return { ...context, now: moment };
}
