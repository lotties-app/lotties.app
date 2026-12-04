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
import type { WakeReport } from './wakeReport';
import type { ShareOutcome } from './wakeReportShare';

/*
 * The wake report's preview (docs/design/51-wake-word.md 6.6 and 17.11): the whole text the person would share, a
 * warning when it holds recognised text, then Share (the app's share sheet), Copy (the clipboard, also the way out when
 * sharing fails) and Close. Shared by the /lab/voice report (Android) and the iPhone's "Wake report" in Settings.
 */

export interface WakeReportDialogProps {
  report: WakeReport | null;
  /** The warning shown when the report holds recognised text. */
  holdsTextWarning: string;
  result: ShareOutcome | null;
  onShare: () => void;
  onCopy: () => void;
  onClose: () => void;
}

export function WakeReportDialog({
  report,
  holdsTextWarning,
  result,
  onShare,
  onCopy,
  onClose,
}: WakeReportDialogProps) {
  const { t } = useTranslation();
  return (
    <Dialog open={report !== null} onClose={onClose} fullWidth maxWidth="md" scroll="paper">
      <DialogTitle>{t('wakeLab.report.previewTitle')}</DialogTitle>
      <DialogContent dividers>
        <Stack spacing={1.5}>
          {report?.holdsText && <Alert severity="warning">{holdsTextWarning}</Alert>}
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
        <Button variant="contained" onClick={onShare}>
          {t('wakeLab.report.share')}
        </Button>
        <Button variant="outlined" onClick={onCopy}>
          {t('wakeLab.report.copy')}
        </Button>
        <Button onClick={onClose}>{t('wakeLab.report.close')}</Button>
      </DialogActions>
    </Dialog>
  );
}
