import { useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import { readBuildInfo } from '../config/buildInfo';
import { formatDateTime, formatDuration, formatNumber } from '../i18n/format';
import { useLocale } from '../i18n/useLocale';
import { SwitchRow } from '../ui/form';
import { useUnits } from '../units/useUnits';
import { useWakeController } from './useWakeController';
import { WakeDiagnosticLine } from './WakeDiagnosticLine';
import type { WakeController, WakeView } from './wakeController';
import { stepOutcome, type GuidedRun } from './wakeGuided';
import { wakePhrases } from './wakePhrases';
import { buildReport, deviceFromUserAgent, type WakeReport } from './wakeReport';
import {
  copyWakeReport,
  deleteWakeReportFiles,
  shareWakeReport,
  type ShareOutcome,
} from './wakeReportShare';
import { phaseText } from './wakeStateText';

/*
 * The wake word part of /lab/voice (docs/design/51-wake-word.md sections 6.3 to 6.6 and 9, task T5), loaded only in
 * builds with VITE_WAKE_WORD inside the Android app: the guided wake test (prompts one at a time, in a listen-only
 * session that logs nothing and says nothing), the listen-only soak counters, and the report the tester previews, then
 * shares (the app's share sheet) or copies. Recognised text goes into the report only for guided steps and only while
 * the tester's switch is on, with the notice next to it.
 */

const noSubscribe = () => () => undefined;
const zero = () => 0;

export interface WakeLabProps {
  /** Test seams for the report's share sheet and clipboard. */
  share?: (text: string) => Promise<ShareOutcome>;
  copy?: (text: string) => Promise<ShareOutcome>;
}

/** Re-renders on every change of the measurement. */
function useMeasure(controller: WakeController) {
  useSyncExternalStore(controller.measure.subscribe, controller.measure.snapshot, zero);
  return controller.measure;
}

function Guided({ controller, view }: { controller: WakeController; view: WakeView }) {
  const { t } = useTranslation();
  const measure = useMeasure(controller);
  const [includeText, setIncludeText] = useState(false);
  const status = view.status;
  const running = controller.running();
  const listenOnlyRunning = running && status?.listenOnly === true;
  const language = (listenOnlyRunning ? status?.language : null) ?? controller.sessionLanguage();
  const run = measure.active;
  const last = measure.runs.at(-1) ?? null;

  async function start() {
    if (!language) return;
    measure.startGuided(language, includeText);
    if (listenOnlyRunning) return;
    const started = await controller.start({ listenOnly: true });
    if (started) measure.guidedStartedSession(true);
    else measure.endGuided();
  }

  async function end() {
    const owned = measure.endGuided();
    if (owned && controller.running()) await controller.stop('user');
  }

  function toggleText(on: boolean) {
    setIncludeText(on);
    measure.setIncludeText(on);
  }

  return (
    <Stack spacing={1.5} data-testid="wake-lab-guided">
      <Typography variant="h6" component="h2">
        {t('wakeLab.guided.title')}
      </Typography>
      <Typography variant="body2">{t('wakeLab.guided.intro')}</Typography>
      <SwitchRow
        checked={includeText}
        onChange={toggleText}
        label={t('wakeLab.guided.includeText')}
        description={t('wakeLab.guided.includeTextNotice')}
      />
      {includeText && <Alert severity="warning">{t('wakeLab.guided.includeTextOn')}</Alert>}
      {run ? (
        <RunPanel controller={controller} view={view} run={run} onEnd={() => void end()} />
      ) : (
        <Stack spacing={1}>
          {running && !listenOnlyRunning && (
            <Alert severity="info">{t('wakeLab.guided.stopFirst')}</Alert>
          )}
          <Button
            variant="contained"
            sx={{ alignSelf: 'flex-start', minHeight: 44 }}
            disabled={!language || view.starting || (running && !listenOnlyRunning)}
            onClick={() => void start()}
          >
            {t('wakeLab.guided.start')}
          </Button>
        </Stack>
      )}
      {last && <Summary run={last} />}
      {measure.runs.length > 0 && !run && (
        <Button
          sx={{ alignSelf: 'flex-start', minHeight: 44 }}
          onClick={() => measure.clearGuided()}
        >
          {t('wakeLab.guided.clear')}
        </Button>
      )}
    </Stack>
  );
}

function RunPanel({
  controller,
  view,
  run,
  onEnd,
}: {
  controller: WakeController;
  view: WakeView;
  run: GuidedRun;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const measure = controller.measure;
  const step = run.current;
  const prompt = run.currentPrompt;
  const previous = run.steps.at(-1) ?? null;
  return (
    <Stack spacing={1.5} data-testid="wake-lab-run">
      {view.status && controller.running() && (
        <Typography variant="body2" color="text.secondary">
          {phaseText(view.status, locale)}
        </Typography>
      )}
      {previous && (
        <Typography variant="body2" role="status">
          {t('wakeLab.guided.previous', {
            id: previous.promptId,
            outcome: t(`wakeLab.guided.outcome.${stepOutcome(previous)}`),
          })}
        </Typography>
      )}
      {step && prompt ? (
        <Stack spacing={0.5}>
          <Typography variant="overline">
            {t('wakeLab.guided.step', { n: run.index + 1, total: run.prompts.length })}
          </Typography>
          <Typography variant="body2">
            {t(`wakeLab.guided.kind.${prompt.kind}`, { seconds: prompt.seconds ?? 0 })}
          </Typography>
          <Typography variant="h5" component="p" lang={run.language} data-testid="wake-lab-prompt">
            {prompt.say}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {step.wake
              ? t('wakeLab.guided.woke', {
                  spelling: step.wake.phrase ?? '?',
                  confidence:
                    step.wake.confidence === null
                      ? '?'
                      : formatNumber(step.wake.confidence, { maximumFractionDigits: 2 }),
                })
              : t('wakeLab.guided.notYet')}
          </Typography>
        </Stack>
      ) : (
        <Typography variant="body2">
          {run.finished ? t('wakeLab.guided.done') : t('wakeLab.guided.waiting')}
        </Typography>
      )}
      <Stack direction="row" spacing={1} useFlexGap sx={{ flexWrap: 'wrap' }}>
        {step && (
          <>
            <Button variant="contained" sx={{ minHeight: 44 }} onClick={() => measure.guidedNext()}>
              {t('wakeLab.guided.next')}
            </Button>
            <Button
              variant="outlined"
              sx={{ minHeight: 44 }}
              onClick={() => measure.guidedRepeat()}
            >
              {t('wakeLab.guided.repeat')}
            </Button>
            <Button variant="outlined" sx={{ minHeight: 44 }} onClick={() => measure.guidedSkip()}>
              {t('wakeLab.guided.skip')}
            </Button>
          </>
        )}
        <Button sx={{ minHeight: 44 }} onClick={onEnd}>
          {t('wakeLab.guided.end')}
        </Button>
      </Stack>
    </Stack>
  );
}

function Summary({ run }: { run: GuidedRun }) {
  const { t } = useTranslation();
  const s = run.summary;
  return (
    <Typography variant="body2" data-testid="wake-lab-summary">
      {t('wakeLab.guided.summary', {
        hits: s.hits,
        wakeSteps: s.wakeSteps,
        falseWakes: s.falseWakes,
        negativeSteps: s.negativeSteps,
        skipped: s.skipped,
      })}
      {s.medianLatencyMs !== null &&
        ` ${t('wakeLab.guided.latency', { ms: formatNumber(s.medianLatencyMs) })}`}
    </Typography>
  );
}

function Soak({ controller }: { controller: WakeController }) {
  const { t } = useTranslation();
  const measure = useMeasure(controller);
  const soak = measure.soak;
  const d = soak.data;
  const hours = d.listeningMs / 3_600_000;
  const commands = Object.entries(d.outcomes)
    .filter(([code]) => code.startsWith('command'))
    .reduce((sum, [, n]) => sum + n, 0);
  const stops = d.events.filter((e) => e.kind === 'stop' || e.kind === 'last_stop').length;
  const pauses = d.events.filter((e) => e.kind === 'pause').length;
  const first = d.sessions.find((s) => s.batteryStart)?.batteryStart ?? null;
  const lastBattery = [...d.sessions].reverse().find((s) => s.batteryLast)?.batteryLast ?? null;
  const cpu = soak.cpuMs;
  const rejected = soak.rejectedWakes;
  const battery = (b: typeof first) =>
    b && b.percent !== null
      ? t(b.charging ? 'wakeLab.soak.batteryCharging' : 'wakeLab.soak.batteryValue', {
          percent: b.percent,
          time: formatDateTime(b.at),
        })
      : t('wakeLab.soak.notReported');
  return (
    <Stack spacing={1} data-testid="wake-lab-soak">
      <Typography variant="h6" component="h2">
        {t('wakeLab.soak.title')}
      </Typography>
      <Typography variant="body2">{t('wakeLab.soak.intro')}</Typography>
      {soak.empty ? (
        <Typography variant="body2" color="text.secondary">
          {t('wakeLab.soak.empty')}
        </Typography>
      ) : (
        <Stack spacing={0.25}>
          <Typography variant="body2">
            {t('wakeLab.soak.since', {
              time: formatDateTime(d.since ?? 0),
              sessions: d.sessions.length,
            })}
          </Typography>
          <Typography variant="body2">
            {t('wakeLab.soak.listening', {
              listening: formatDuration(d.listeningMs),
              paused: formatDuration(soak.pausedTotalMs),
            })}
          </Typography>
          <Typography variant="body2">
            {t('wakeLab.soak.wakes', {
              count: d.wakes,
              perHour:
                hours > 0 ? formatNumber(d.wakes / hours, { maximumFractionDigits: 2 }) : '-',
            })}
          </Typography>
          <Typography variant="body2">{t('wakeLab.soak.commands', { count: commands })}</Typography>
          <Typography variant="body2">
            {rejected === null
              ? t('wakeLab.soak.rejectedUnknown')
              : t('wakeLab.soak.rejected', { count: rejected })}
          </Typography>
          <Typography variant="body2">
            {t('wakeLab.soak.events', { pauses, stops, errors: d.errors })}
          </Typography>
          <Typography variant="body2">
            {t('wakeLab.soak.battery', { first: battery(first), last: battery(lastBattery) })}
          </Typography>
          <Typography variant="body2">
            {cpu === null
              ? t('wakeLab.soak.cpuUnknown')
              : t('wakeLab.soak.cpu', {
                  seconds: formatNumber(cpu / 1000, { maximumFractionDigits: 0 }),
                })}
          </Typography>
        </Stack>
      )}
      <Button
        sx={{ alignSelf: 'flex-start', minHeight: 44 }}
        disabled={soak.empty}
        onClick={() => measure.resetSoak()}
      >
        {t('wakeLab.soak.reset')}
      </Button>
    </Stack>
  );
}

function Report({
  controller,
  view,
  share,
  copy,
}: {
  controller: WakeController;
  view: WakeView;
} & WakeLabProps) {
  const { t } = useTranslation();
  const { system } = useUnits();
  const [report, setReport] = useState<WakeReport | null>(null);
  const [result, setResult] = useState<ShareOutcome | null>(null);

  function preview() {
    const measure = controller.measure;
    measure.flush();
    const build = readBuildInfo();
    setResult(null);
    setReport(
      buildReport({
        runs: measure.runs,
        soak: measure.soak,
        status: view.status,
        lastStop: view.lastStop,
        language: view.status?.language ?? controller.sessionLanguage(),
        units: system,
        generatedAt: Date.now(),
        build: { version: build.version, commit: build.commit },
        device: deviceFromUserAgent(typeof navigator === 'undefined' ? '' : navigator.userAgent),
      }),
    );
  }

  function close() {
    // The report lived in this dialog's memory only; a shared copy's file in the cache goes too.
    setReport(null);
    setResult(null);
    void deleteWakeReportFiles();
  }

  return (
    <Stack spacing={1} data-testid="wake-lab-report">
      <Typography variant="h6" component="h2">
        {t('wakeLab.report.title')}
      </Typography>
      <Typography variant="body2">{t('wakeLab.report.intro')}</Typography>
      <Button variant="outlined" sx={{ alignSelf: 'flex-start', minHeight: 44 }} onClick={preview}>
        {t('wakeLab.report.preview')}
      </Button>
      <Dialog open={report !== null} onClose={close} fullWidth maxWidth="md" scroll="paper">
        <DialogTitle>{t('wakeLab.report.previewTitle')}</DialogTitle>
        <DialogContent dividers>
          <Stack spacing={1.5}>
            {report?.holdsText && <Alert severity="warning">{t('wakeLab.report.holdsText')}</Alert>}
            <Typography variant="body2">{t('wakeLab.report.review')}</Typography>
            <Box
              component="pre"
              data-testid="wake-report-preview"
              sx={{
                m: 0,
                p: 1,
                fontFamily: 'monospace',
                fontSize: 12,
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                bgcolor: 'action.hover',
                borderRadius: 1,
              }}
            >
              {report?.text}
            </Box>
            {result && (
              <Typography
                variant="body2"
                role="status"
                color={result === 'failed' ? 'error' : undefined}
              >
                {t(`wakeLab.report.${result}`)}
              </Typography>
            )}
          </Stack>
        </DialogContent>
        <DialogActions sx={{ flexWrap: 'wrap', gap: 1 }}>
          <Button
            variant="contained"
            onClick={async () => report && setResult(await (share ?? shareWakeReport)(report.text))}
          >
            {t('wakeLab.report.share')}
          </Button>
          <Button
            variant="outlined"
            onClick={async () => report && setResult(await (copy ?? copyWakeReport)(report.text))}
          >
            {t('wakeLab.report.copy')}
          </Button>
          <Button onClick={close}>{t('wakeLab.report.close')}</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

/** The wake word test and report of /lab/voice (absent where the mode does not exist). */
export default function WakeLab({ share, copy }: WakeLabProps) {
  const { t } = useTranslation();
  const { controller, view, settings } = useWakeController();
  useSyncExternalStore(
    controller?.measure.subscribe ?? noSubscribe,
    controller?.measure.snapshot ?? zero,
    zero,
  );
  // Not on iOS (design 51 section 17, D10): the guided test and the soak are Android's; /lab/voice hides the mode too.
  if (!controller || !view?.available || controller.ios) {
    return <Alert severity="info">{t('wakeLab.unavailable')}</Alert>;
  }
  const word = wakePhrases(controller.sessionLanguage() ?? 'pt-BR').word;
  if (!settings?.optedIn) {
    return <Alert severity="info">{t('wakeLab.optInFirst', { word })}</Alert>;
  }
  return (
    <Stack spacing={3} data-testid="wake-lab">
      <Typography variant="body2">{t('wakeLab.intro', { word })}</Typography>
      <WakeDiagnosticLine controller={controller} status={view.status} />
      <Guided controller={controller} view={view} />
      <Soak controller={controller} />
      <Report controller={controller} view={view} share={share} copy={copy} />
    </Stack>
  );
}
