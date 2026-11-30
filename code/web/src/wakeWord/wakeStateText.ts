import { t } from '../i18n/i18n';
import type { Locale } from '../i18n/config';
import { formatTime } from '../i18n/format';
import type { WakeLastStopReason, WakeStatus } from '../platform/wakeWordTypes';
import { wakePhrases } from './wakePhrases';

/*
 * The state line of the wake word mode (docs/design/51-wake-word.md section 9, catalog wakeWord.state.*), in the app's
 * language, quoting the session language's words: every phase and reason the Android contract reports.
 */

export function phaseText(status: WakeStatus, locale: Locale): string {
  const phrases = wakePhrases(status.language ?? (locale === 'pt-BR' ? 'pt-BR' : 'en'));
  const values = { word: phrases.word, yes: phrases.yes, lng: locale };
  switch (status.phase) {
    case 'off':
      return t('wakeWord.state.off', values);
    case 'listening':
      return status.listenOnly
        ? t('wakeWord.state.listenOnly', values)
        : t('wakeWord.state.listening', values);
    case 'paused': {
      const reason =
        status.reason === 'call' || status.reason === 'mic_taken' ? status.reason : 'user';
      return t(`wakeWord.state.paused.${reason}`, {
        ...values,
        time: status.pausedUntil === null ? '' : formatTime(status.pausedUntil, locale),
      });
    }
    case 'stopped':
      return t('wakeWord.state.stopped', {
        ...values,
        reason: stopReasonText((status.reason ?? 'error') as WakeLastStopReason, locale),
      });
    default:
      return t(`wakeWord.state.${status.phase}`, values);
  }
}

export function stopReasonText(reason: WakeLastStopReason, locale: Locale): string {
  return t(`wakeWord.stopReason.${reason}`, { lng: locale });
}
