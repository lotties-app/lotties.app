import type { HandsFreeContext, HandsFreeOutcome, HandsFreePlan } from './handsFreeRules';
import { wakeTier, type TierReason } from './wakeRules';

/*
 * The last check of tap and speak before the runner writes (docs/design/49b-hands-free-logging.md section 3a): tap and
 * speak has no spoken "sim", so a plan the wake mode would only write after one (tier B, design 51 section 4.3,
 * `wakeTier`) is refused here, except for the two kinds tap and speak was approved to write at the tap itself. The
 * parser (voice/tapParser.ts) already refuses every bottle the wake mode asks about; this check reads the plan, so a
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
  // Never reached: `tapGate` passes neither signal, so tap and speak behaves as before (design 51 section 3.8, fix
  // round 1: the intonation question and the repeat exist at the tap too; the owner decides). Refused if ever reached.
  may_be_question: { code: 'not_understood', reason: 'question' },
  duplicate: { code: 'low_confidence' },
};

/** `plan`, or nothing with the answer when the wake mode would ask before writing it and tap and speak may not. */
export function tapGate(
  plan: HandsFreePlan,
  context: Pick<HandsFreeContext, 'baby' | 'events'>,
  amountsAgree: boolean,
): HandsFreePlan {
  const tier = wakeTier(plan, context, { noisy: false, amountsAgree });
  if (tier.tier !== 'B') return plan;
  const refusal = tier.reasons.map((reason) => TAP_TIER_B[reason]).find((r) => r !== null);
  return refusal ? { outcome: refusal, writes: [], remember: null } : plan;
}
