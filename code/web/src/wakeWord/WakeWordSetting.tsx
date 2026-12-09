import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Button, Stack, TextField, Typography } from '@mui/material';
import { WAKE_CONFIGS, WAKE_LANGUAGES, type WakeLanguage } from '../handsFree/wakeConfig';
import { wakeLanguageFor } from '../handsFree/wakeLanguage';
import { useLocale } from '../i18n/useLocale';
import type { WakePermissionState, WakeVoiceQuality } from '../platform/wakeWordTypes';
import { SwitchRow } from '../ui/form';
import { LockedResults } from './LockedResultsList';
import { useWakeController } from './useWakeController';
import { WakeDiagnosticLine } from './WakeDiagnosticLine';
import type { WakeController, WakeView } from './wakeController';
import { WakeExplainer } from './WakeExplainer';
import { WakeModelPanel } from './WakeModelPanel';
import { WakeReportPanel } from './WakeReportPanel';
import { wakePhrases } from './wakePhrases';
import { phaseText } from './wakeStateText';
import { limitChoices, type WakeLanguageChoice, type WakeSettings } from './wakeSettings';

/*
 * Settings > Experimental > Hands-free > Listen for "lótis" / "Lotties" (docs/design/51-wake-word.md sections 7 and
 * 9): shown only where the shell's wake host found the service (the Android app of a build with VITE_WAKE_WORD, or the
 * iOS wake build, section 17), under the hands-free switch. Off until the explainer's two boxes are ticked; then the
 * session language, the speech model, the permissions, the battery guide, the session limit, "Ask before logging"
 * (D6), night tones, listen-only, Start / Pause / Stop and the state. On iOS: no model download (the models are part
 * of the app), no notifications row, no battery guide, no listen-only, "Beep when listening" (T11), the voice's quality
 * while listening with a hint when it is the basic voice (D7), the "Said while the phone was locked" list under the
 * state, and the "Wake report" (design 51 17.11: the wake test build's cycle log, preview, share, copy). A listen-only
 * session (the guided test's) says so while it runs: it logs nothing and says nothing (F3).
 */

const START_PROBLEMS = new Set([
  'busy',
  'not_visible',
  'microphone_denied',
  'notifications_denied',
  'model_absent',
  'model_problem',
  'command_engine_unavailable',
  'battery',
  'invalid',
  'core_problem',
] as const);
type KnownStartProblem = typeof START_PROBLEMS extends Set<infer T> ? T : never;

/** iOS has the models in the app: its two model problems say so. */
function startProblemKey(
  code: string,
  ios: boolean,
):
  | `wakeWord.startError.${KnownStartProblem | 'other'}`
  | `wakeWord.startErrorIos.${'model_absent' | 'model_problem'}` {
  if (ios && (code === 'model_absent' || code === 'model_problem')) {
    return `wakeWord.startErrorIos.${code}`;
  }
  return START_PROBLEMS.has(code as KnownStartProblem)
    ? `wakeWord.startError.${code as KnownStartProblem}`
    : 'wakeWord.startError.other';
}

function Permission({ label, state }: { label: string; state: WakePermissionState | undefined }) {
  const { t } = useTranslation();
  return (
    <Typography variant="body2">
      {label}: {t(`wakeWord.permissions.${state ?? 'prompt'}`)}
    </Typography>
  );
}

/** iOS (design 51 D7): the quality of the session's voice, and where to get a better one when it is the basic voice. */
function VoiceQualityLine({ quality }: { quality: WakeVoiceQuality }) {
  const { t } = useTranslation();
  return (
    <Stack spacing={0.5} data-testid="wake-voice-quality">
      <Typography variant="body2">
        {t('wakeWord.settings.voiceQuality', {
          quality: t(`wakeWord.settings.voiceQualityNames.${quality}`),
        })}
      </Typography>
      {quality === 'default' && (
        <Typography variant="body2" color="text.secondary">
          {t('wakeWord.settings.voiceHint')}
        </Typography>
      )}
    </Stack>
  );
}

function Controls({
  controller,
  view,
  language,
}: {
  controller: WakeController;
  view: WakeView;
  language: WakeLanguage;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const status = view.status;
  const running = controller.running();
  const paused = status?.phase === 'paused';
  return (
    <Stack spacing={1}>
      {status && running && <Typography variant="body2">{phaseText(status, locale)}</Typography>}
      {running && status?.listenOnly && (
        <Alert severity="warning" data-testid="wake-listen-only-active">
          {t('wakeWord.settings.listenOnlyActive')}
        </Alert>
      )}
      {running && <WakeDiagnosticLine controller={controller} status={status} />}
      {running && controller.ios && status?.voiceQuality && (
        <VoiceQualityLine quality={status.voiceQuality} />
      )}
      {controller.ios && <LockedResults accountKey={controller.accountKey} />}
      {view.startProblem && (
        <Alert severity="warning">{t(startProblemKey(view.startProblem, controller.ios))}</Alert>
      )}
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {!running && (
          <Button
            variant="contained"
            sx={{ minHeight: 44 }}
            disabled={view.starting}
            onClick={() => void controller.start()}
          >
            {view.starting ? t('wakeWord.settings.starting') : t('wakeWord.settings.start')}
          </Button>
        )}
        {running && status?.phase !== 'starting' && (
          <Button
            variant="outlined"
            sx={{ minHeight: 44 }}
            onClick={() => void (paused ? controller.resume() : controller.pause())}
          >
            {paused
              ? t('wakeWord.settings.resume')
              : t('wakeWord.settings.pause', {
                  minutes: WAKE_CONFIGS[language].session.pauseMinutes,
                })}
          </Button>
        )}
        {running && (
          <Button
            variant="outlined"
            sx={{ minHeight: 44 }}
            onClick={() => void controller.stop('user')}
          >
            {t('wakeWord.settings.stop')}
          </Button>
        )}
      </Stack>
    </Stack>
  );
}

/** "Ask before logging" (design 51 D6), the same on both platforms; read at the next command, so never locked. */
function confirmDescriptionKey(
  on: boolean,
  ios: boolean,
): `wakeWord.settings.confirmEveryWrite${'Off' | 'OffIos' | 'On' | 'OnIos'}` {
  // iOS: while Lotties is not on the screen a command enters the log when it is opened (design 51 D1).
  if (!on)
    return ios
      ? 'wakeWord.settings.confirmEveryWriteOffIos'
      : 'wakeWord.settings.confirmEveryWriteOff';
  return ios ? 'wakeWord.settings.confirmEveryWriteOnIos' : 'wakeWord.settings.confirmEveryWriteOn';
}

function Choices({
  controller,
  settings,
  locked,
}: {
  controller: WakeController;
  settings: WakeSettings;
  locked: boolean;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const appLanguage = wakeLanguageFor(locale);
  const language = controller.sessionLanguage() ?? 'pt-BR';
  const { yes, word } = wakePhrases(language);
  return (
    <Stack spacing={1.5}>
      <TextField
        select
        label={t('wakeWord.settings.language')}
        value={settings.language}
        disabled={locked}
        helperText={t('wakeWord.settings.languageNote')}
        onChange={(e) =>
          controller.saveSettings({ language: e.target.value as WakeLanguageChoice })
        }
        slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      >
        {appLanguage && (
          <option value="app">
            {t('wakeWord.settings.languageApp', {
              language: t(`wakeWord.settings.languageNames.${appLanguage}`),
            })}
          </option>
        )}
        {WAKE_LANGUAGES.map((code) => (
          <option key={code} value={code} lang={code}>
            {t(`wakeWord.settings.languageNames.${code}`)}
          </option>
        ))}
      </TextField>
      <TextField
        select
        label={t('wakeWord.settings.limit')}
        value={settings.limitHours === null ? 'none' : String(settings.limitHours)}
        disabled={locked}
        onChange={(e) =>
          controller.saveSettings({
            limitHours: e.target.value === 'none' ? null : Number(e.target.value),
          })
        }
        slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}
      >
        {limitChoices().map((hours) =>
          hours === null ? (
            <option key="none" value="none">
              {t('wakeWord.settings.limitUntilStopped')}
            </option>
          ) : (
            <option key={hours} value={String(hours)}>
              {t('wakeWord.settings.limitHours', { count: hours })}
            </option>
          ),
        )}
      </TextField>
      <SwitchRow
        checked={settings.confirmEveryWrite}
        onChange={(confirmEveryWrite) => controller.saveSettings({ confirmEveryWrite })}
        label={t('wakeWord.settings.confirmEveryWrite')}
        description={t(confirmDescriptionKey(settings.confirmEveryWrite, controller.ios))}
      />
      <SwitchRow
        checked={settings.night}
        disabled={locked}
        onChange={(night) => controller.saveSettings({ night })}
        label={t('wakeWord.settings.night')}
        description={t('wakeWord.settings.nightDescription', { yes })}
      />
      {settings.night && settings.confirmEveryWrite && (
        <Alert severity="warning">{t('wakeWord.settings.nightAskWarning')}</Alert>
      )}
      {controller.ios && (
        <SwitchRow
          checked={settings.beepOnWake}
          disabled={locked}
          onChange={(beepOnWake) => controller.saveSettings({ beepOnWake })}
          label={t('wakeWord.settings.beepOnWake')}
          description={t('wakeWord.settings.beepOnWakeDescription', { word })}
        />
      )}
      {!controller.ios && (
        <SwitchRow
          checked={settings.listenOnly}
          disabled={locked}
          onChange={(listenOnly) => controller.saveSettings({ listenOnly })}
          label={t('wakeWord.settings.listenOnly')}
          description={t('wakeWord.settings.listenOnlyDescription')}
        />
      )}
    </Stack>
  );
}

function Opted({
  controller,
  view,
  settings,
}: {
  controller: WakeController;
  view: WakeView;
  settings: WakeSettings;
}) {
  const { t } = useTranslation();
  const language = controller.sessionLanguage() ?? 'pt-BR';
  const running = controller.running();
  const ios = controller.ios;
  const permissions = view.permissions;
  const missing =
    permissions !== null &&
    (permissions.microphone !== 'granted' || (!ios && permissions.notifications !== 'granted'));
  return (
    <Stack spacing={2} data-testid="wake-word-settings">
      <Typography variant="body2">{t('wakeWord.settings.on')}</Typography>
      {language === 'en' && (
        <Alert severity="warning">{t('wakeWord.settings.lottieWarning')}</Alert>
      )}
      <Choices controller={controller} settings={settings} locked={running} />
      {!ios && (
        <WakeModelPanel
          controller={controller}
          view={view}
          language={language}
          disabled={running}
        />
      )}
      <Stack spacing={0.5}>
        <Typography variant="subtitle2">{t('wakeWord.permissions.title')}</Typography>
        <Permission label={t('wakeWord.permissions.microphone')} state={permissions?.microphone} />
        {!ios && (
          <Permission
            label={t('wakeWord.permissions.notifications')}
            state={permissions?.notifications}
          />
        )}
        {missing && (
          <Button
            variant="outlined"
            sx={{ alignSelf: 'flex-start', minHeight: 44 }}
            onClick={() => void controller.requestPermissions()}
          >
            {t('wakeWord.permissions.ask')}
          </Button>
        )}
      </Stack>
      {!ios && (
        <Stack spacing={0.5}>
          <Typography variant="subtitle2">{t('wakeWord.battery.title')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {t('wakeWord.battery.text', {
              percent: WAKE_CONFIGS[language].session.stopBelowBatteryPercent,
            })}
          </Typography>
        </Stack>
      )}
      <Controls controller={controller} view={view} language={language} />
      {ios && <WakeReportPanel controller={controller} view={view} />}
      <Stack spacing={0.5}>
        <Button
          color="error"
          sx={{ alignSelf: 'flex-start', minHeight: 44 }}
          onClick={() => void controller.optOut()}
        >
          {t('wakeWord.settings.turnOff')}
        </Button>
        <Typography variant="body2" color="text.secondary">
          {ios ? t('wakeWord.settings.turnOffNoteIos') : t('wakeWord.settings.turnOffNote')}
        </Typography>
      </Stack>
    </Stack>
  );
}

/** The wake word choice under the hands-free switch (absent where the mode does not exist). */
export default function WakeWordSetting() {
  const { t } = useTranslation();
  const { controller, view, settings } = useWakeController();
  const [asking, setAsking] = useState(false);
  if (!controller || !view?.available || !settings) return null;
  const language = controller.sessionLanguage() ?? 'pt-BR';
  const word = wakePhrases(language).word;
  return (
    <Stack spacing={1.5} data-testid="wake-word-setting">
      <SwitchRow
        checked={settings.optedIn}
        onChange={(next) => (next ? setAsking(true) : void controller.optOut())}
        label={t('wakeWord.settings.title', { word })}
        description={
          controller.ios
            ? t('wakeWord.settings.descriptionIos', { word })
            : t('wakeWord.settings.description', { word })
        }
      />
      {settings.optedIn && <Opted controller={controller} view={view} settings={settings} />}
      {asking && (
        <WakeExplainer
          language={language}
          ios={controller.ios}
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            setAsking(false);
            void controller.optIn();
          }}
        />
      )}
    </Stack>
  );
}
