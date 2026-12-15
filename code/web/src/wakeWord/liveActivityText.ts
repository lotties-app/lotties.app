import { mlToFlOz } from '../units/convert';
import type { PlannedOutcome, SpeechContext, SpeechWords } from './wakeSpeech';

/*
 * The texts of the iPhone's Live Activity in the wake word mode (docs/design/51-wake-word.md T11, section 18.10; catalog
 * wakeCore.activity.*): a bold state line and one detail line on the lock screen and in the Dynamic Island, in the
 * session's language, shown and never spoken. The same limits as the night notification (section 18.4) and the
 * medicine rules (18.7): the core's own words only, never a baby's, formula's or person's name, free text or what was
 * heard, never a medicine's name, amount, unit or interval. Used by the iOS core (no Intl: the injected text backend).
 */

/** The fixed texts native reads from `wakeData.activity` (LottiesWakeCore `ActivityTexts.keys`, the same order). */
export const ACTIVITY_TEXTS = [
  'listening',
  'sayWake',
  'goAhead',
  'sayCommand',
  'answerYesNo',
  'askFallback',
  'queued',
  'logged',
  'removed',
  'check',
  'notLogged',
  'notConfirmed',
  'questionCut',
  'noVoice',
  'paused',
  'pausedUser',
  'pausedInterrupted',
  'stopped',
  'stoppedDetail',
  'staleTitle',
  'staleDetail',
] as const;

export type ActivityText = (typeof ACTIVITY_TEXTS)[number];

export function activityTexts(words: SpeechWords): Record<ActivityText, string> {
  const texts = {} as Record<ActivityText, string>;
  for (const key of ACTIVITY_TEXTS) {
    texts[key] = words.text.t(`wakeCore.activity.${key}`, { lng: words.language });
  }
  return texts;
}

/** "120 ml", "4 oz", "4,5 oz": the amount in the person's system, short (storage stays metric). */
function shortVolume(ml: number, context: SpeechContext): string {
  const lng = context.language;
  const { t, number } = context.text;
  if (context.units === 'us') {
    const ounces = Math.round(mlToFlOz(ml) * 10) / 10;
    return t('wakeCore.activity.amountOz', { value: number(ounces, lng, 1), lng });
  }
  return t('wakeCore.activity.amountMl', { value: number(Math.round(ml), lng, 0), lng });
}

function bottleLabel(
  key: 'bottle' | 'bottleStarted',
  outcome: { amountMl: number; content?: string | null },
  context: SpeechContext,
): string {
  const amount = shortVolume(outcome.amountMl, context);
  const variant =
    outcome.content === 'formula'
      ? 'Formula'
      : outcome.content === 'breast_milk'
        ? 'BreastMilk'
        : '';
  return context.text.t(`wakeCore.activity.label.${key}${variant}`, {
    amount,
    lng: context.language,
  });
}

/**
 * The command in a few words ("Mamadeira 120 ml", "Fralda de xixi", "Dose de remédio dada"), for the state the Live
 * Activity shows while asking ("Mamadeira 120 ml?") and after ("Na fila", "Anotado"). Null for an outcome that writes
 * nothing (the activity then says only "Anotar?" / the state). A medicine dose says only that a dose was given.
 */
export function activityLabel(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const { t } = context.text;
  switch (outcome.code) {
    case 'bottle_logged':
      return bottleLabel('bottle', outcome, context);
    case 'bottle_started':
      return bottleLabel('bottleStarted', outcome, context);
    case 'nursing_started':
      return t(`wakeCore.activity.label.nursingStarted.${outcome.side}`, { lng });
    case 'nursing_stopped':
      return t('wakeCore.activity.label.nursingStopped', { lng });
    case 'sleep_started':
      return t(`wakeCore.activity.label.sleepStarted.${outcome.sleepKind}`, { lng });
    case 'sleep_ended':
      return t('wakeCore.activity.label.sleepEnded', { lng });
    case 'diaper_logged':
      return t(`wakeCore.activity.label.diaper.${outcome.diaper}`, { lng });
    case 'undone':
      return t(`wakeCore.activity.label.undone.${outcome.entry}`, { lng });
    case 'timer_paused':
      return t(`wakeCore.activity.label.paused.${outcome.timer}`, { lng });
    case 'timer_resumed':
      return t(`wakeCore.activity.label.resumed.${outcome.timer}`, { lng });
    // No name, amount, unit or interval (design 51 section 18.7): only that a dose was given.
    case 'medication_logged':
      return t('wakeCore.activity.label.medication', { lng });
    default:
      return null;
  }
}
