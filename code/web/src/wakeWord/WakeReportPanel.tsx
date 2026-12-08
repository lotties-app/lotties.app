import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Stack, Typography } from '@mui/material';
import { readBuildInfo } from '../config/buildInfo';
import { useUnits } from '../units/useUnits';
import type { WakeController, WakeView } from './wakeController';
import { wakePhrases } from './wakePhrases';
import { buildReport, deviceFromUserAgent, type WakeReport } from './wakeReport';
import { WakeReportDialog } from './WakeReportDialog';
import {
  copyWakeReport,
  deleteWakeReportFiles,
  shareWakeReport,
  type ShareOutcome,
} from './wakeReportShare';

/*
 * "Wake report" in Settings on the iPhone wake test build (docs/design/51-wake-word.md 17.11, owner decision
 * 2026-12-04): the iPhone has no /lab/voice wake mode, so this is where the person previews, then shares or copies, the
 * report with the cycle log native keeps (what the recognisers heard after each wake and what followed), the session's
 * counters, the state codes, the last wake, the app and build and the audio mode. It works while no session runs: the
 * cycle log carries the last saved diagnostic. The report is built only when the person asks, lives in this dialog's
 * memory, and leaves the phone only where she sends it.
 */

export interface WakeReportPanelProps {
  controller: WakeController;
  view: WakeView;
  /** Test seams for the share sheet and the clipboard. */
  share?: (text: string) => Promise<ShareOutcome>;
  copy?: (text: string) => Promise<ShareOutcome>;
}

export function WakeReportPanel({ controller, view, share, copy }: WakeReportPanelProps) {
  const { t } = useTranslation();
  const { system } = useUnits();
  const [report, setReport] = useState<WakeReport | null>(null);
  const [result, setResult] = useState<ShareOutcome | null>(null);
  const [loading, setLoading] = useState(false);
  const word = wakePhrases(controller.sessionLanguage() ?? 'pt-BR').word;

  async function preview() {
    setLoading(true);
    setResult(null);
    try {
      const [cycles, diagnostic] = await Promise.all([
        controller.readCycles(),
        controller.running() ? controller.readDiagnostic() : Promise.resolve(null),
      ]);
      const status = view.status && diagnostic ? { ...view.status, diagnostic } : view.status;
      const build = readBuildInfo();
      setReport(
        buildReport({
          runs: controller.measure.runs,
          soak: controller.measure.soak,
          status,
          lastStop: view.lastStop,
          language: view.status?.language ?? controller.sessionLanguage(),
          units: system,
          generatedAt: Date.now(),
          build: { version: build.version, commit: build.commit },
          device: deviceFromUserAgent(typeof navigator === 'undefined' ? '' : navigator.userAgent),
          platform: controller.ios ? 'ios' : 'android',
          cycles,
          phrases: controller.phraseCounts(),
        }),
      );
    } finally {
      setLoading(false);
    }
  }

  function close() {
    // The report lived in this dialog's memory only; a shared copy's file in the cache goes too.
    setReport(null);
    setResult(null);
    void deleteWakeReportFiles();
  }

  return (
    <Stack spacing={1} data-testid="wake-report-panel">
      <Typography variant="subtitle2" component="h3">
        {t('wakeWord.report.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('wakeWord.report.intro', { word })}
      </Typography>
      <Button
        variant="outlined"
        sx={{ alignSelf: 'flex-start', minHeight: 44 }}
        disabled={loading}
        onClick={() => void preview()}
      >
        {loading ? t('wakeWord.report.loading') : t('wakeWord.report.preview')}
      </Button>
      <WakeReportDialog
        report={report}
        holdsTextWarning={t('wakeWord.report.holdsText', { word })}
        result={result}
        onShare={async () => report && setResult(await (share ?? shareWakeReport)(report.text))}
        onCopy={async () => report && setResult(await (copy ?? copyWakeReport)(report.text))}
        onClose={close}
      />
    </Stack>
  );
}
