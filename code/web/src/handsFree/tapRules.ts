import type { HandsFreeContext, HandsFreeOutcome, HandsFreePlan } from './handsFreeRules';
import { wakeTier, type TierReason } from './wakeRules';

/*
 * The last check of tap and speak before the runner writes (docs/design/49b-hands-free-logging.md section 3a): tap and
 * speak has no spoken "sim", so a plan the wake mode would only write after one (tier B, design 51 section 4.3,
 * `wakeTier`) is refused here, except for the two kinds tap and speak was approved to write at the tap itself. The
 * parser (voice/tapParser.ts) already refuses every bottle the wake mode asks about and every write worded as a
 * statement that could be a question (section 3c); this check reads the plan, so a
 * tier B reason the wake mode adds later is refused here too until someone decides otherwise (the record below does not
 * compile without it). Pure.
 */

/**
 * What tap and speak does with each tier B reason: null writes at the tap (with why), anything else is the answer and
 * nothing is written.
 */
export const TAP_TIER_B: Readonly<Record<TierReason, HandsFreeOutcome | null>> = {
  // The guarded undo of policy 19 (design 49b rule 3): one level, its own entry, 60 minutes, unedited; also a button.
  undo: null,
  // Stopping, pausing or resuming a running timer someone else started (policies 19 and 20, design 49b rule 2 and 4a),
  // under the app's locks and `stopsOnly` / `pausesOnly`.
  others_entry: null,
  large_bottle: { code: 'not_understood', reason: 'large_bottle' },
  small_bottle: { code: 'not_understood', reason: 'small_bottle' },
  amounts_disagree: { code: 'not_understood', reason: 'amounts_disagree' },
  // Never reached: tap and speak has no wake threshold. Refused as an unsure hearing if it ever is.
  noisy: { code: 'low_confidence' },
  // A write worded as a statement that could be a question asked by intonation (design 49b section 3c): tap and speak
  // has no spoken "sim" to ask with, so it refuses. The parser (voice/tapParser.ts) already refuses these; this is the
  // second check on the plan.
  may_be_question: { code: 'not_understood', reason: 'may_be_question' },
  // Never reached: `tapGate` does not ask for the repeat check (design 51 section 3.8; the owner decides). Refused if
  // ever reached.
  duplicate: { code: 'low_confidence' },
  // Never reached: the wake mode's "ask before every write" policy (design 51 section 17, D6) is not a tap and speak
  // setting and `tapGate` does not pass it. Refused if ever reached.
  always_ask: { code: 'low_confidence' },
  // Never reached: tap and speak reads the list strictly, never by pooling it (wakeIntent.ts is the wake mode's only).
  heard_loosely: { code: 'low_confidence' },
  // Never reached: tap and speak refuses every medicine word in its parser (voice/commandParser.ts `medication`); the
  // wake mode's dose command is not one it can give. Refused as a medicine if it ever is (design 51 section 18.7).
  medication: { code: 'not_understood', reason: 'medication' },
  // Never reached: `understand` reads only trusted phrases and questions (handsFreeRules.ts `tapPhrases`), so an
  // untrusted phrase that writes gives tap and speak's built-in refusal (design 53 section 2.5). Refused as an unsure
  // hearing if it ever is.
  added_phrase: { code: 'low_confidence' },
};

/** What `understand` read in the n-best list that the tier check needs. */
export interface TapSignals {
  /** Every alternative named the same bottle amount, or none. */
  amountsAgree: boolean;
  /** Some alternative is worded as a statement that could be a question (voice/statementShape.ts). */
  statement: boolean;
  /** Some alternative was read through an untrusted voice phrase that writes (design 53 section 2.5). */
  addedPhrase?: boolean;
}

/** `plan`, or nothing with the answer when the wake mode would ask before writing it and tap and speak may not. */
export function tapGate(
  plan: HandsFreePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events'>,
  signals: TapSignals,
): HandsFreePlan {
  const tier = wakeTier(plan, context, {
    noisy: false,
    amountsAgree: signals.amountsAgree,
    statement: signals.statement,
    addedPhrase: signals.addedPhrase === true,
  });
  if (tier.tier !== 'B') return plan;
  const refusal = tier.reasons.map((reason) => TAP_TIER_B[reason]).find((r) => r !== null);
  return refusal ? { outcome: refusal, writes: [], remember: null } : plan;
}
