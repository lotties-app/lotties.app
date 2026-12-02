import { useTranslation } from 'react-i18next';
import { Alert, Button, Stack } from '@mui/material';
import { useLocale } from '../i18n/useLocale';
import { formatTime } from '../i18n/format';
import { WAKE_CONFIGS } from '../handsFree/wakeConfig';
import { MissedAttemptButton } from '../voiceCheck/MissedAttemptButton';
import type { WakeController, WakeView } from './wakeController';
import { phaseHoldsMicrophone } from './wakeActivity';
import { phaseText, stopReasonText } from './wakeStateText';
import { wakePhrases } from './wakePhrases';

/**
 * The running state of the wake word mode under the header, on every screen of the shell (design 51 sections 4.1 and
 * 9): what it is doing, Pause or Resume, and Stop; after a stop the person did not cause, why it stopped, until she
 * dismisses it; how it stopped while the app was closed.
 */
export function WakeStatusLine({
  controller,
  view,
}: {
  controller: WakeController;
  view: WakeView;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const status = view.status;
  const running = status !== null && controller.running();

  if (running && status && phaseHoldsMicrophone(status.phase)) {
    const language = status.language ?? 'pt-BR';
    const phrases = wakePhrases(language);
    const paused = status.phase === 'paused';
    const notes = [
      status.night ? t('wakeWord.state.night') : null,
      status.noisy ? t('wakeWord.state.noisy', { yes: phrases.yes }) : null,
      status.speech === 'tones_only'
        ? // With "Ask before logging" on (design 51 D6) no question can be heard: nothing is logged at all.
          t(
            controller.settings().confirmEveryWrite
              ? 'wakeWord.state.tonesOnlyAsk'
              : 'wakeWord.state.tonesOnly',
            {
              yes: phrases.yes,
              language: t(`wakeWord.settings.languageNames.${language}`),
            },
          )
        : null,
      status.sessionEndsAt !== null
        ? t('wakeWord.state.endsAt', { time: formatTime(status.sessionEndsAt, locale) })
        : null,
    ].filter((note): note is string => note !== null);
    return (
      <Alert
        severity="info"
        sx={{ mx: 2, mb: 1 }}
        data-testid="wake-status"
        action={
          <Stack direction="row" spacing={0.5}>
            {status.phase !== 'starting' && (
              <Button
                color="inherit"
                size="small"
                onClick={() => void (paused ? controller.resume() : controller.pause())}
              >
                {paused
                  ? t('wakeWord.settings.resume')
                  : t('wakeWord.settings.pause', {
                      minutes: WAKE_CONFIGS[language].session.pauseMinutes,
                    })}
              </Button>
            )}
            <Button color="inherit" size="small" onClick={() => void controller.stop('user')}>
              {t('wakeWord.settings.stop')}
            </Button>
          </Stack>
        }
      >
        {phaseText(status, locale)}
        {notes.map((note) => (
          <div key={note}>{note}</div>
        ))}
        {/* Design 51 17.10, "The missed case": a wake attempt that logged nothing leaves no entry to check. */}
        <div style={{ marginTop: 8 }}>
          <MissedAttemptButton language={language} />
        </div>
      </Alert>
    );
  }

  const notice = view.stopNotice;
  const lastStop = view.lastStop;
  if (!notice && !lastStop) return null;
  return (
    <Alert
      severity="warning"
      sx={{ mx: 2, mb: 1 }}
      data-testid="wake-stop-notice"
      action={
        <Button color="inherit" size="small" onClick={() => controller.dismissNotices()}>
          {t('wakeWord.state.dismiss')}
        </Button>
      }
    >
      {notice
        ? phaseText(notice, locale)
        : lastStop &&
          t('wakeWord.state.lastStop', {
            time: formatTime(lastStop.stoppedAt, locale),
            reason: stopReasonText(lastStop.reason, locale),
          })}
      {notice?.reason === 'model_problem' && notice.missingWords.length > 0 && (
        <div>{t('wakeWord.state.missingWords', { words: notice.missingWords.join(', ') })}</div>
      )}
      {/* The attempt that did not work may be the reason it stopped: the button stays usable here. */}
      <div style={{ marginTop: 8 }}>
        <MissedAttemptButton {...(notice?.language ? { language: notice.language } : {})} />
      </div>
    </Alert>
  );
}
