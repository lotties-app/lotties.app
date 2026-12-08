import { ApiError } from '../api/ApiError';
import { describeApiError } from '../api/errorMessages';
import { catalogTextIn } from '../i18n/catalog';
import { t } from '../i18n/i18n';
import type { Locale } from '../i18n/config';
import { formatVolume } from '../units/format';
import { commandText } from '../voiceLab/commandText';
import { PHRASE_INTENTS, phraseIntentOf } from '../voice/phrases/phraseIntents';
import type { TryResult } from './tryPhrase';
import type { Slots } from './voicePhrasesApi';

/*
 * The admin screen's words for intents, slots, problem codes, API errors and try results (catalog
 * `voicePhrasesAdmin.*`). Codes come from the server or the checks: looked up as own catalog keys, never inherited.
 * Every function takes the screen's language (screenLanguage.tsx), which may differ from the app's.
 */

/** The command an intent key names, or the key itself for one this build does not know. */
export function intentText(intent: string, locale: Locale): string {
  return catalogTextIn(locale, 'voicePhrasesAdmin', 'intents', intent) ?? intent;
}

/** One slot value in words ("Dirty", "Not said"). */
export function slotValueText(slot: string, value: string | null, locale: Locale): string {
  return (
    catalogTextIn(locale, 'voicePhrasesAdmin', 'slots', slot, value ?? 'none') ?? String(value)
  );
}

export function slotLabel(slot: string, locale: Locale): string {
  return catalogTextIn(locale, 'voicePhrasesAdmin', 'slots', slot, 'label') ?? slot;
}

/** "Diaper · Dirty": the intent and its fixed values. */
export function commandSummary(intent: string, slots: Slots, locale: Locale): string {
  const known = phraseIntentOf(intent);
  const names = known ? Object.keys(PHRASE_INTENTS[known].slots) : Object.keys(slots);
  return [
    intentText(intent, locale),
    ...names.map((name) => slotValueText(name, slots[name] ?? null, locale)),
  ].join(' · ');
}

/** A check's problem code in words. */
export function problemText(code: string, locale: Locale): string {
  return (
    catalogTextIn(locale, 'voicePhrasesAdmin', 'problems', code) ??
    t('voicePhrasesAdmin.problems.unknown', { code, lng: locale })
  );
}

const ERROR_CODES = [
  'voice_phrase_entry_version_mismatch',
  'voice_phrase_draft_changed',
  'voice_phrase_check_failed',
  'voice_phrase_entry_not_found',
  'voice_phrase_version_not_found',
  'concurrent_modification',
  'validation_failed',
  'rate_limited',
] as const;

/**
 * A failed admin request in words: a refused entry names its problem; 409 and 422 say what to do next; 429 (with or
 * without the `rate_limited` code) says to wait.
 */
export function adminErrorText(error: unknown, locale: Locale): string {
  if (error instanceof ApiError && error.code === 'voice_phrase_invalid') {
    const problem = error.problem as { problem?: unknown } | null;
    const code = typeof problem?.problem === 'string' ? problem.problem : 'unknown';
    return t('voicePhrasesAdmin.errors.voice_phrase_invalid', {
      problem: problemText(code, locale),
      lng: locale,
    });
  }
  if (error instanceof ApiError && error.status === 429) {
    return t('voicePhrasesAdmin.errors.rate_limited', { lng: locale });
  }
  const overrides = Object.fromEntries(
    ERROR_CODES.map((code) => [code, () => t(`voicePhrasesAdmin.errors.${code}`, { lng: locale })]),
  );
  return describeApiError(error, overrides, locale);
}

/** The codes of a refused publish (`voice_phrase_check_failed`), or an empty list. */
export function checkFailedProblems(
  error: unknown,
): { entryId: string | null; problem: string; conflictsWith: string | null }[] {
  if (!(error instanceof ApiError) || error.code !== 'voice_phrase_check_failed') return [];
  const problems = (error.problem as { problems?: unknown } | null)?.problems;
  return Array.isArray(problems) ? problems : [];
}

/** A refusal's reason in words: the voice lab's words for parser reasons, this screen's for the rest. */
function reasonText(reason: string, amountMl: number | undefined, locale: Locale): string {
  const outcome = catalogTextIn(locale, 'voicePhrasesAdmin', 'try', 'outcomes', reason);
  if (outcome !== undefined) {
    return t(`voicePhrasesAdmin.try.outcomes.${reason as 'out_of_range'}`, {
      amount: amountMl === undefined ? '' : formatVolume(amountMl, 'metric', locale),
      lng: locale,
    });
  }
  return catalogTextIn(locale, 'voiceLab', 'reason', reason) ?? reason;
}

/** The try result's main sentence. */
export function tryOutcomeText(result: TryResult, mode: 'wake' | 'tap', locale: Locale): string {
  const { outcome } = result;
  switch (outcome.kind) {
    case 'answers':
      return t('voicePhrasesAdmin.try.answers', {
        command: commandText(outcome.command, locale),
        lng: locale,
      });
    case 'writes':
      return t(
        mode === 'wake' ? 'voicePhrasesAdmin.try.writesWake' : 'voicePhrasesAdmin.try.writes',
        { command: commandText(outcome.command, locale), lng: locale },
      );
    case 'asks':
      return t('voicePhrasesAdmin.try.asks', {
        command: commandText(outcome.command, locale),
        lng: locale,
      });
    case 'session':
      return t('voicePhrasesAdmin.try.session', {
        control:
          catalogTextIn(locale, 'voicePhrasesAdmin', 'try', 'controls', outcome.control) ??
          outcome.control,
        lng: locale,
      });
    case 'refuses':
      return t('voicePhrasesAdmin.try.refuses', {
        reason: reasonText(outcome.reason, outcome.amountMl, locale),
        lng: locale,
      });
  }
}

export function tierReasonText(reason: string, locale: Locale): string {
  return catalogTextIn(locale, 'voicePhrasesAdmin', 'try', 'tierReasons', reason) ?? reason;
}
