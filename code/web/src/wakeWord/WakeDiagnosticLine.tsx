import { useTranslation } from 'react-i18next';
import { Alert, Typography } from '@mui/material';
import { formatNumber } from '../i18n/format';
import type { WakeDiagnostic, WakeStatus } from '../platform/wakeWordTypes';
import type { WakeController } from './wakeController';
import { useLiveDiagnostic } from './useLiveDiagnostic';

/*
 * The wake recogniser's counters of an iPhone session (docs/design/51-wake-word.md 17.10, package N1): how much audio
 * reached the recogniser, how often it was armed, when it was last fed, the audio session mode of the build, and a
 * warning when the session is listening and audio arrives but the recogniser was fed nothing for 5 s (the 63.4 test: a
 * recogniser that seemed deaf after a call). Numbers and codes only, never a word. Shown only when native sends the
 * counters (the iPhone wake build); the status carries them at every change and this line reads them again every
 * 2 s while the session runs.
 */

const seconds = (ms: number) => formatNumber(ms / 1000, { maximumFractionDigits: 1 });

const dbfs = (value: number) => `${value} dBFS`;

function useDiagnosticTexts(diagnostic: WakeDiagnostic): { line: string; levels: string } {
  const { t } = useTranslation();
  const line = t('wakeLab.diagnostic.line', {
    fed: seconds(diagnostic.spotterFedMs),
    audio: seconds(diagnostic.audioFedMs),
    arms: diagnostic.spotArms,
    last:
      diagnostic.lastSpotFeedAtMs === null
        ? t('wakeLab.diagnostic.lastNever')
        : t('wakeLab.diagnostic.lastAt', { seconds: seconds(diagnostic.lastSpotFeedAtMs) }),
    mode: t(`wakeLab.diagnostic.mode.${diagnostic.audioMode ?? 'unknown'}`),
    session: t('wakeLab.diagnostic.sessionAge', { seconds: seconds(diagnostic.sessionMs) }),
  });
  const none = t('wakeLab.diagnostic.levelNone');
  const levels = t('wakeLab.diagnostic.levels', {
    peak: diagnostic.inputPeakDb === null ? none : dbfs(diagnostic.inputPeakDb),
    rms: diagnostic.inputRmsDb === null ? none : dbfs(diagnostic.inputRmsDb),
    silent: diagnostic.silentChunks,
    chunks: diagnostic.audioChunks,
    partials: diagnostic.spotterPartials,
    finals: diagnostic.spotterFinals,
    rejected: diagnostic.rejectedWakes,
  });
  return { line, levels };
}

function Line({ diagnostic, stalled }: { diagnostic: WakeDiagnostic; stalled: boolean }) {
  const { t } = useTranslation();
  const { line, levels } = useDiagnosticTexts(diagnostic);
  return (
    <>
      <Typography
        variant="caption"
        color="text.secondary"
        component="p"
        data-testid="wake-diagnostic"
      >
        {line}
      </Typography>
      <Typography
        variant="caption"
        color="text.secondary"
        component="p"
        data-testid="wake-diagnostic-levels"
      >
        {levels}
      </Typography>
      {stalled && (
        <Alert severity="warning" data-testid="wake-diagnostic-stalled">
          {t('wakeLab.diagnostic.stalled')}
        </Alert>
      )}
    </>
  );
}

/** The diagnostic line of the running session; nothing when native sends no counters. */
export function WakeDiagnosticLine({
  controller,
  status,
}: {
  controller: WakeController;
  status: WakeStatus | null;
}) {
  const live = useLiveDiagnostic(controller, status);
  return live ? <Line diagnostic={live.diagnostic} stalled={live.stalled} /> : null;
}
