import { t } from '../i18n/i18n';
import type { Locale } from '../i18n/config';
import { formatTime } from '../i18n/format';
import { nativePlatform } from '../platform/nativeApp';
import type { WakeLastStopReason, WakeStatus } from '../platform/wakeWordTypes';
import { wakePhrases } from './wakePhrases';

/*
 * The state line of the wake word mode (docs/design/51-wake-word.md section 9, catalog wakeWord.state.*), in the app's
 * language, quoting the session language's words: every phase and reason the contract reports. On iOS (section 17) the
 * "yes" is answered after the beep, a `user` pause ends only when the app is opened after its time, and a session the
 * system ended is "the app was closed".
 */

const ios = () => nativePlatform() === 'ios';

const PAUSE_REASONS = ['call', 'mic_taken', 'interrupted'] as const;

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
    case 'confirming':
      return ios()
        ? t('wakeWord.state.confirmingIos', values)
        : t('wakeWord.state.confirming', values);
    case 'paused': {
      const reason = PAUSE_REASONS.find((known) => known === status.reason);
      // iOS (D8): an interruption that could not be undone yet says how many tries failed (the next one comes when the
      // app is opened, the interruption ends or the route changes).
      if (reason === 'interrupted' && (status.resumeTries ?? 0) > 0) {
        return t('wakeWord.state.pausedInterruptedTries', { ...values, count: status.resumeTries });
      }
      if (reason) return t(`wakeWord.state.paused.${reason}`, values);
      const time = status.pausedUntil === null ? '' : formatTime(status.pausedUntil, locale);
      return ios()
        ? t('wakeWord.state.pausedIos.user', { ...values, time })
        : t('wakeWord.state.paused.user', { ...values, time });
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
  if (reason === 'killed' && ios()) return t('wakeWord.stopReason.killedIos', { lng: locale });
  return t(`wakeWord.stopReason.${reason}`, { lng: locale });
}
