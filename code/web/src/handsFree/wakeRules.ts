import { isOwnEvent } from '../baby/permissions';
import type { BabyEvent } from '../db/models';
import { ASSISTANT_KEYS, HANDS_FREE_VIA, VIA_KEY } from '../events/assistantOrigin';
import { getOwn } from '../util/ownProperty';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { EntryKind } from './handsFreeRules';
import { BOTTLE_ASK_ABOVE_ML, BOTTLE_ASK_UP_TO_ML } from '../voice/strictParser';
import {
  LOW_CONFIDENCE,
  planHandsFree,
  runningTimersOf,
  sameJson,
  type HandsFreeContext,
  type HandsFreeOutcome,
  type HandsFreePlan,
  type Heard,
  type UnderstandContext,
} from './handsFreeRules';
import { contextFromSlice, type PlanningSlice } from './planningSlice';
import { WAKE_CONFIG, type WakeConfig } from './wakeConfig';
import { parseWakeAlternatives, type SessionControl, type WakeReason } from './wakeParser';

/*
 * The command layer of the wake word mode (docs/design/51-wake-word.md sections 3.5, 4.1 and 4.3), on top of the
 * hands-free rules (handsFreeRules.ts): what the phone heard after "lótis" to one command or session control; the plan
 * at the spoken moment (`planWake`: planHandsFree plus the guards of the spoken moment; `planOnSlice` also the
 * consent); which commands need a spoken "sim" (tier B) before anything is written; the yes/no answer; the clock.
 * Pure: no I/O, no clock of its own, nothing stored; the only writer stays handsFreeRunner.ts.
 */

/** A bottle above this needs a spoken "sim" (design 51 section 4.3); tap and speak refuses it (voice/tapParser.ts). */
export const CONFIRM_BOTTLE_ABOVE_ML = BOTTLE_ASK_ABOVE_ML;

/** A bottle of this or less needs a spoken "sim" too: a count or a dose heard as millilitres (fix round 1). */
export const CONFIRM_BOTTLE_UP_TO_ML = BOTTLE_ASK_UP_TO_ML;

/** No wake command was spoken before this (epoch ms): an earlier time is a broken clock or a broken file. */
export const EARLIEST_SPOKEN_AT = Date.UTC(2020, 0, 1);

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
      /** Worded as a statement that could be a question by intonation (voice/statementShape.ts): tier B. */
      statement: boolean;
      /**
       * Read by pooling the whole n-best list (wakeIntent.ts) or as a bottle over broken pieces of itself (wakeBottle.ts),
       * not by the strict rule: a write is tier B.
       */
      loose: boolean;
      /** Read through a voice phrase that writes and is not trusted yet (design 53): a write is tier B. */
      addedPhrase?: true;
    }
  | { ok: true; session: SessionControl; index: number | null }
  | { ok: false; outcome: WakeRefusal; index: number | null };

/**
 * The wake parser over the n-best list, with the running timers (a bare "parou" stops the one that runs) and the
 * recogniser's confidence, as `understand` does for tap and speak.
 */
export function understandWake(heard: Heard, context: UnderstandContext): WakeUnderstood {
  const timers = runningTimersOf(context.events, context.types);
  const { result, index, amountsMl, statement, loose, addedPhrase } = parseWakeAlternatives(
    heard.alternatives,
    {
      locale: context.locale,
      units: context.units,
      running: { nursing: timers.nursing.length > 0, sleep: timers.sleep.length > 0 },
    },
    undefined,
    context.phrases ?? null,
  );
  switch (result.outcome) {
    case 'session':
      return { ok: true, session: result.control, index };
    case 'command': {
      const confidence = index === null ? null : (heard.confidences[index] ?? null);
      if (confidence !== null && confidence > 0 && confidence < LOW_CONFIDENCE) {
        return { ok: false, outcome: { code: 'low_confidence' }, index };
      }
      return {
        ok: true,
        command: result.command,
        index,
        amountsAgree: amountsMl.length <= 1,
        statement,
        loose,
        ...(addedPhrase ? { addedPhrase } : {}),
      };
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
  /** A bottle of `CONFIRM_BOTTLE_UP_TO_ML` or less. */
  | 'small_bottle'
  /** The n-best list names more than one amount. */
  | 'amounts_disagree'
  /** Heard while the wake threshold was raised (TV, crying: design 51 section 4.1). */
  | 'noisy'
  /** Worded as a statement that could be a question asked by intonation (no "?" from the recogniser). */
  | 'may_be_question'
  /** The same entry (no conflicting value) was created for this baby a moment ago, by anyone (a repeat). */
  | 'duplicate'
  /**
   * The person's policy "ask before every write" (design 51 section 17, D6; `WakeSettings.confirmEveryWrite`, default
   * on): every plan that writes asks. Only at speak time: the iOS queue's drain never adds it (wakeQueue.ts).
   */
  | 'always_ask'
  /**
   * Read by pooling the evidence of the whole n-best list (wakeIntent.ts, design 51 section 18), not by the strict
   * rule: every write it reads asks, whatever the policy.
   */
  | 'heard_loosely'
  /**
   * A medicine dose (design 51 section 18.7): always asked, even on an exact match and whatever the policy says, so a
   * dose is never written without a spoken "sim"; at night (no question can be asked) it is never written.
   */
  | 'medication'
  /**
   * Read through a voice phrase an admin added that writes and is not trusted yet (docs/design/53-voice-synonym-catalog.md
   * section 2.5): asked whatever the policy; tap and speak refuses it (tapRules.ts).
   */
  | 'added_phrase';

/** Every tier reason, in the order `wakeTier` lists them (readers of stored reasons check against it). */
export const TIER_REASONS: readonly TierReason[] = [
  'undo',
  'others_entry',
  'large_bottle',
  'small_bottle',
  'amounts_disagree',
  'noisy',
  'may_be_question',
  'duplicate',
  'always_ask',
  'heard_loosely',
  'medication',
  'added_phrase',
];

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
  /** From `understandWake`: worded as a statement that could be a question (the wake mode only; tap leaves it out). */
  statement?: boolean;
  /** Ask when anyone created a like entry a moment ago (`recentTwin`; the wake mode only). */
  checkTwins?: boolean;
  /** The policy "ask before every write" (D6): true makes every write tier B (`always_ask`). */
  confirmEveryWrite?: boolean;
  /** From `understandWake`: read by pooling the n-best list (the wake mode only): every write is tier B. */
  loose?: boolean;
  /** From `understandWake` / `understand`: read through an untrusted voice phrase that writes: tier B. */
  addedPhrase?: boolean;
}

const isOthers = (context: Pick<HandsFreeContext, 'baby'>, stored: BabyEvent | undefined) =>
  !stored ||
  getOwn(stored.payload, VIA_KEY) !== HANDS_FREE_VIA ||
  !isOwnEvent(context.baby, stored);

/**
 * The tier of a plan (design 51 section 4.3, owner answer Q3), from the plan and the entries it touches: tier B for the
 * undo, any stop, pause or resume of an entry another origin or person made, a bottle above 300 ml, of 20 ml or less,
 * or one whose n-best list disagrees on the amount, and anything that writes after a wake in the noisy state; every other write is tier A.
 * With the policy "ask before every write" (`confirmEveryWrite`, design 51 D6) every write is tier B (`always_ask`).
 * Session controls are not plans: they are said and done at once.
 */
export function wakeTier(
  plan: WakePlan,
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
      if (typeof amount === 'number' && amount <= CONFIRM_BOTTLE_UP_TO_ML) {
        reasons.add('small_bottle');
      }
      if (!signals.amountsAgree) reasons.add('amounts_disagree');
    }
    if (write.op === 'create' && isMedicationDose(write)) reasons.add('medication');
  }
  if (signals.noisy) reasons.add('noisy');
  if (signals.statement) reasons.add('may_be_question');
  if (signals.checkTwins && recentTwin(plan, context)) reasons.add('duplicate');
  if (signals.confirmEveryWrite) reasons.add('always_ask');
  if (signals.loose) reasons.add('heard_loosely');
  if (signals.addedPhrase) reasons.add('added_phrase');
  return reasons.size === 0 ? { tier: 'A' } : { tier: 'B', reasons: [...reasons] };
}

/** How long after an entry was created a like entry counts as a repeat, per kind (default 2 min). */
export const TWIN_WINDOW_MS: Readonly<Record<EntryKind | 'other', number>> = {
  bottle: 2 * 60_000,
  diaper: 2 * 60_000,
  nursing: 2 * 60_000,
  sleep: 2 * 60_000,
  medication: 2 * 60_000,
  other: 2 * 60_000,
};

/** The medicines a dose entry names (`medications[].medicationId`), else an empty list. */
export function dosedMedicines(payload: BabyEvent['payload']): string[] {
  const list = getOwn(payload, 'medications');
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    if (typeof item !== 'object' || item === null) return [];
    const id = getOwn(item as Record<string, unknown>, 'medicationId');
    return typeof id === 'string' ? [id] : [];
  });
}

/** A create that logs a medicine dose (the wake mode's `log_medication`, planned by handsFreeRules.ts). */
export const isMedicationDose = (write: Extract<WakePlan['writes'][number], { op: 'create' }>) =>
  write.undoable === 'medication' || dosedMedicines(write.payload).length > 0;

/** The values of a payload that describe the entry (the origin marks of assistants and hands-free left out). */
function entryValues(payload: BabyEvent['payload']): Record<string, unknown> {
  return Object.fromEntries(
    Object.keys(payload)
      .filter((key) => !ASSISTANT_KEYS.includes(key))
      .map((key) => [key, getOwn(payload, key)]),
  );
}

/** Every value of `small` is the same in `large` (a bottle of 120 ml in a bottle of 120 ml of formula). */
const containedIn = (small: Record<string, unknown>, large: Record<string, unknown>) =>
  Object.keys(small).every((key) => Object.hasOwn(large, key) && sameJson(small[key], large[key]));

/**
 * The entry a plan would create again (fix rounds 1 and 2 of T4): a live entry of the same type for the same baby (the
 * context's events are that baby's), of **any origin** (a tap in the app, Alexa, Siri, hands-free), whose values do not
 * conflict with the new one's (one side's values are all in the other's: "mamadeira de 120" and "mamadeira de 120 de
 * fórmula" either way; different amounts or diaper contents are separate entries), started **and created** within the
 * kind's window of the new one (creation recency: editing or backfilling an old entry never counts). A person who missed
 * the answer and says it again, or says what someone just tapped, gets a question ("Já existe um registro de agora há
 * pouco: ... Diga sim para anotar de novo."), never a silent drop and never a second entry without a yes. Null when the
 * plan creates nothing or nothing matches.
 */
export function recentTwin(
  plan: Pick<WakePlan, 'writes'>,
  context: Pick<HandsFreeContext, 'events'>,
): BabyEvent | null {
  for (const write of plan.writes) {
    if (write.op !== 'create') continue;
    const windowMs = TWIN_WINDOW_MS[write.undoable ?? 'other'];
    const at = Date.parse(write.startedAt);
    const near = (iso: string) => Math.abs(Date.parse(iso) - at) <= windowMs;
    const values = entryValues(write.payload);
    const medicines = dosedMedicines(write.payload);
    const twin = context.events.find((event) => {
      if (event.deletedAt !== null || event.typeId !== write.typeId) return false;
      if (!near(event.startedAt) || !near(event.createdAt)) return false;
      // A dose: any dose of the same medicine is a repeat, whatever else it holds (the snapshot keeps only the ids).
      if (medicines.length > 0) {
        return dosedMedicines(event.payload).some((id) => medicines.includes(id));
      }
      const stored = entryValues(event.payload);
      return containedIn(values, stored) || containedIn(stored, values);
    });
    if (twin) return twin;
  }
  return null;
}

/**
 * Whether a plan made again after a "sim" is the plan the person confirmed (same outcome, same writes): only then is it
 * written (design 51 section 3.4 step 5). Another phone may have stopped that sleep meanwhile.
 */
export function samePlan(confirmed: WakePlan, again: WakePlan): boolean {
  return (
    sameJson(confirmed.outcome, again.outcome) &&
    sameJson(confirmed.writes, again.writes) &&
    confirmed.remember === again.remember
  );
}

export type Confirmation = 'yes' | 'no' | 'none';

/** Words of an answer, lower case, NFC; punctuation around a word dropped, a question mark kept as its own token. */
const answerWords = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFC')
    .replace(/([?¿])/g, ' $1 ')
    .split(/\s+/)
    .map((word) => word.replace(/^[.,!;:"'()]+|[.,!;:"'()]+$/g, ''))
    .filter(Boolean);

const withoutAccents = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '');

/**
 * The answer to a tier B question (design 51 sections 4.3 and 3.6): `yes` only when every alternative holds only the
 * configured yes words exactly ("sim", "pode", "confirmo": no question mark, no digit, no other word; "sím" or "pôde"
 * are not them) and the best one's confidence is reported and at least `CONFIRM_MIN_CONFIDENCE`; `no` when any
 * alternative holds a no word ("não", with or without its accent); anything else, silence included, is `none`, which
 * writes nothing, as `no` does.
 */
export function parseConfirmation(
  heard: Heard,
  config: Pick<WakeConfig, 'confirm'> = WAKE_CONFIG,
): Confirmation {
  const yes = new Set(config.confirm.yes.flatMap(answerWords));
  const no = new Set(config.confirm.no.flatMap(answerWords).map(withoutAccents));
  const alternatives = heard.alternatives.map(answerWords);
  if (alternatives.some((words) => words.some((word) => no.has(withoutAccents(word))))) return 'no';
  const best = alternatives[0] ?? [];
  if (best.length === 0) return 'none';
  if (!alternatives.every((words) => words.every((word) => yes.has(word)))) return 'none';
  const confidence = heard.confidences[0];
  if (typeof confidence !== 'number' || !Number.isFinite(confidence)) return 'none';
  return confidence >= CONFIRM_MIN_CONFIDENCE && confidence <= 1 ? 'yes' : 'none';
}

/**
 * The clock of a wake command (design 51 section 3.5): the spoken moment (epoch ms, the end of the wake word as native
 * reports it), not the moment the page plans it, so a command answered or drained later starts and ends when the
 * person spoke. Null when it is not a time, lies before 2020 (a broken clock) or after `plannedAt` by more than the
 * clock skew: nothing is planned.
 */
export function spokenMoment(spokenAt: number, plannedAt: number): Date | null {
  if (!Number.isFinite(spokenAt) || !Number.isFinite(plannedAt)) return null;
  if (spokenAt < EARLIEST_SPOKEN_AT) return null;
  if (spokenAt > plannedAt + SPOKEN_SKEW_MS) return null;
  return new Date(spokenAt);
}

/**
 * The oldest a live utterance (Android, the page answers while native waits) may be when it is planned or confirmed:
 * native's own deadlines end well within it (the command, a question, 4 s for "sim", 3 s for the page). Older means a
 * broken clock or a message that should not be there: nothing is written (fix round 1 of T4). The iOS queue keeps
 * `spokenMoment` alone (it drains hours later by design).
 */
export const LIVE_SPOKEN_MAX_AGE_MS = 2 * 60_000;

/** `spokenMoment` for the live path: also null when the spoken moment is more than `LIVE_SPOKEN_MAX_AGE_MS` old. */
export function liveSpokenMoment(spokenAt: number, plannedAt: number): Date | null {
  const moment = spokenMoment(spokenAt, plannedAt);
  return moment && plannedAt - moment.getTime() <= LIVE_SPOKEN_MAX_AGE_MS ? moment : null;
}

/** `context` planned at the spoken moment (every rule's "now": the end at most 5 minutes ahead, undo's 60 minutes). */
export function atSpokenMoment<T extends Pick<HandsFreeContext, 'now'>>(
  context: T,
  moment: Date,
): T {
  return { ...context, now: moment };
}

const nothingPlanned = (outcome: HandsFreeOutcome): HandsFreePlan => ({
  outcome,
  writes: [],
  remember: null,
});

/** A wake plan: a hands-free plan, or nothing at all because the core consent is not current (design 38). */
export type WakePlan =
  HandsFreePlan | { outcome: { code: 'consent_required' }; writes: []; remember: null };

/**
 * The plan of a wake command at the spoken moment `context.now` (design 51 section 3.5): planHandsFree, then the guards
 * a command said before it is planned needs. Nothing is written when a stop, pause or resume would reach an entry that
 * started after the person spoke (it was not running then: never a zero-length stop), nor by an undo of something
 * hands-free wrote after that moment, nor (fix round 1 of T4) when the entry a stop, pause, resume or undo reaches was
 * edited after the spoken moment (its `clientUpdatedAt`, the client clock of the last edit): its update would carry the spoken
 * moment as its edit time, older than the stored version, and the server's last-write-wins would drop it although the
 * person heard it was done. Then nothing is written and the answer says to do it in the app. Tap and speak plans at
 * the tap itself; it can adopt the same guards with this.
 */
export function planWake(command: HandsFreeCommand, context: HandsFreeContext): HandsFreePlan {
  const plan = planHandsFree(command, context);
  const now = context.now.getTime();
  const editedAfter = (id: string) => {
    const stored = context.events.find((event) => event.id === id);
    // The client clock of the last edit only: never the server's `updatedAt` (the sync contract).
    const edited = stored?.clientUpdatedAt;
    return edited !== undefined && Date.parse(edited) > now;
  };
  const startedAfter = (id: string) => {
    const stored = context.events.find((event) => event.id === id);
    return !stored || Date.parse(stored.startedAt) > now;
  };
  for (const write of plan.writes) {
    if (write.op === 'stop' && (startedAfter(write.id) || editedAfter(write.id))) {
      return nothingPlanned({ code: 'stop_changes_entry' });
    }
    if (
      (write.op === 'pause' || write.op === 'resume') &&
      (startedAfter(write.id) || editedAfter(write.id))
    ) {
      return nothingPlanned({ code: 'pause_changes_entry' });
    }
    if (write.op === 'delete' && (!context.last || Date.parse(context.last.at) > now)) {
      return nothingPlanned({ code: 'nothing_to_undo' });
    }
    if (write.op === 'delete' && editedAfter(write.id)) {
      return nothingPlanned({ code: 'undo_edited' });
    }
  }
  return plan;
}

/** `planWake` on the locked-phone snapshot at `moment`: nothing at all without a current core consent (design 38). */
export function planOnSlice(
  command: HandsFreeCommand,
  slice: PlanningSlice,
  moment: Date,
): WakePlan {
  if (!slice.consentOk)
    return { outcome: { code: 'consent_required' }, writes: [], remember: null };
  return planWake(command, contextFromSlice(slice, moment));
}
