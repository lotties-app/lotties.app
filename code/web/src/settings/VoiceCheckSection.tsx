import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router-dom';
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  List,
  ListItemButton,
  ListItemText,
  Stack,
  Typography,
} from '@mui/material';
import { readBuildInfo } from '../config/buildInfo';
import { formatDateTime } from '../i18n/format';
import { useLocale } from '../i18n/useLocale';
import { isNativeApp, nativePlatform } from '../platform/nativeApp';
import { dayLinkFor } from './voiceCheckDayLink';
import { MissedAttemptButton } from '../voiceCheck/MissedAttemptButton';
import { clearLedger } from '../voiceCheck/voiceCheckLedger';
import type { VoiceCheckEntry, VoiceCheckPlatform } from '../voiceCheck/voiceCheckModel';
import { buildVoiceCheckReport } from '../voiceCheck/voiceCheckReport';
import {
  copyCheckReport,
  deleteCheckReportFiles,
  shareCheckReport,
  type CheckShareOutcome,
} from '../voiceCheck/voiceCheckShare';
import {
  useUncheckedVoiceEntries,
  useVoiceCheckLedger,
  useVoiceCheckSummary,
} from '../voiceCheck/useVoiceCheck';

/*
 * Settings > Experimental > Hands-free, "Check voice entries" (docs/design/51-wake-word.md section 17.10): the unchecked
 * voice entries of the last 7 days (kind and time, never words), the results in a few lines, "Share results" (the
 * system share sheet, as the wake report) and "Clear results" (asks first), and, where the wake word mode exists, "I
 * spoke and nothing happened". Only the closed fields of the voice check ledger are ever shown or shared.
 */

/** Test seams for the share sheet and the clipboard. */
export interface VoiceCheckSectionProps {
  share?: (text: string) => Promise<CheckShareOutcome>;
  copy?: (text: string) => Promise<CheckShareOutcome>;
  /** Hands-free is off: the results, Share and Clear only (no list to check, no missed button). */
  reduced?: boolean;
}

const KIND_KEYS = {
  bottle: 'presets.bottle',
  nursing: 'presets.nursing',
  sleep: 'eventTypes.sleep.name',
  diaper: 'presets.diaper',
} as const satisfies Record<VoiceCheckEntry, string>;

function ledgerPlatform(): VoiceCheckPlatform {
  const platform = nativePlatform();
  return platform === 'android' || platform === 'ios' ? platform : 'web';
}

function ToCheck() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const rows = useUncheckedVoiceEntries();
  return (
    <Stack spacing={0.5} data-testid="voice-check-list">
      <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
        <Typography variant="subtitle2" component="h3">
          {t('voiceCheckSettings.toCheck.title')}
        </Typography>
        {rows.length > 0 && (
          <Chip size="small" color="primary" label={rows.length} data-testid="voice-check-count" />
        )}
      </Stack>
      {rows.length === 0 ? (
        <Typography variant="body2" color="text.secondary">
          {t('voiceCheckSettings.toCheck.empty')}
        </Typography>
      ) : (
        <List dense disablePadding aria-label={t('voiceCheckSettings.toCheck.title')}>
          {rows.map((row) => (
            <ListItemButton
              key={row.eventId}
              component={RouterLink}
              to={dayLinkFor(row.spokenAt)}
              aria-label={`${t('voiceCheckSettings.toCheck.item', {
                kind: t(KIND_KEYS[row.entry]),
                time: formatDateTime(row.spokenAt, locale),
              })}. ${t('voiceCheckSettings.toCheck.open')}`}
              sx={{ minHeight: 48 }}
            >
              <ListItemText
                primary={t(KIND_KEYS[row.entry])}
                secondary={formatDateTime(row.spokenAt, locale)}
              />
              <Typography aria-hidden color="text.secondary" component="span" sx={{ fontSize: 24 }}>
                ›
              </Typography>
            </ListItemButton>
          ))}
        </List>
      )}
    </Stack>
  );
}

function Results() {
  const { t } = useTranslation();
  const summary = useVoiceCheckSummary();
  const { all } = summary;
  if (all.total === 0 && summary.missed === 0) {
    return (
      <Typography variant="body2" color="text.secondary" data-testid="voice-check-results-empty">
        {t('voiceCheckSettings.results.empty')}
      </Typography>
    );
  }
  return (
    <Stack spacing={0.5} data-testid="voice-check-results">
      {all.total > 0 && (
        <Typography variant="body2">
          {t('voiceCheckSettings.results.line', {
            count: all.total,
            checked: all.checked,
            right: all.right,
            wrong: all.wrong_kind + all.wrong_value + all.not_requested,
            unchecked: all.unchecked,
            changed: all.undone + all.deleted + all.edited,
          })}
        </Typography>
      )}
      {summary.missed > 0 && (
        <Typography variant="body2">
          {t('voiceCheckSettings.results.missed', { count: summary.missed })}
        </Typography>
      )}
      <Typography variant="caption" color="text.secondary">
        {t('voiceCheckSettings.results.note')}
      </Typography>
    </Stack>
  );
}

/** The check of voice entries, for a phone with the hands-free mode (mounted by VoiceTestSetting while it is on). */
export function VoiceCheckSection({ share, copy, reduced = false }: VoiceCheckSectionProps) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const ledger = useVoiceCheckLedger();
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState<'shared' | 'copied' | 'failed' | 'cleared' | null>(null);
  const empty = ledger.rows.length === 0 && ledger.missed.length === 0;
  // The wake word mode is the one a spoken attempt can silently miss; absent from builds without it.
  const wakeHere = import.meta.env.VITE_WAKE_WORD === 'true' && isNativeApp();

  const report = () =>
    buildVoiceCheckReport(ledger, new Date().toISOString(), {
      version: readBuildInfo().version,
      platform: ledgerPlatform(),
      language: locale === 'pt-BR' ? 'pt-BR' : 'en',
    });

  // One share sheet at a time: a second tap while it is open does nothing (a browser rejects the second one).
  const sharing = useRef(false);
  const doShare = async () => {
    if (sharing.current) return;
    sharing.current = true;
    try {
      const outcome = await (share ?? shareCheckReport)(report());
      // A closed share sheet says nothing (not "shared").
      setMessage(outcome === 'cancelled' ? null : outcome);
    } finally {
      sharing.current = false;
    }
  };
  const doCopy = async () => {
    const outcome = await (copy ?? copyCheckReport)(report());
    setMessage(outcome === 'cancelled' ? null : outcome);
  };

  return (
    <Stack spacing={1.5} data-testid="voice-check-section">
      <Typography variant="subtitle1" component="h3">
        {t('voiceCheckSettings.title')}
      </Typography>
      {!reduced && (
        <Typography variant="body2" color="text.secondary">
          {t('voiceCheckSettings.intro')}
        </Typography>
      )}
      {!reduced && <ToCheck />}
      <Results />
      {wakeHere && !reduced && <MissedAttemptButton />}
      <Stack direction="row" spacing={1} sx={{ flexWrap: 'wrap', rowGap: 1 }}>
        <Button
          variant="outlined"
          disabled={empty}
          onClick={() => void doShare()}
          sx={{ minHeight: 44 }}
        >
          {t('voiceCheckSettings.share')}
        </Button>
        <Button
          variant="outlined"
          color="error"
          disabled={empty}
          onClick={() => setConfirming(true)}
          sx={{ minHeight: 44 }}
        >
          {t('voiceCheckSettings.clear')}
        </Button>
      </Stack>
      {message && (
        <Alert
          severity={message === 'failed' ? 'warning' : 'success'}
          data-testid="voice-check-message"
          action={
            message === 'failed' ? (
              <Button color="inherit" size="small" onClick={() => void doCopy()}>
                {t('voiceCheckSettings.copy')}
              </Button>
            ) : undefined
          }
        >
          {t(`voiceCheckSettings.${message}`)}
        </Alert>
      )}
      <Dialog open={confirming} onClose={() => setConfirming(false)}>
        <DialogTitle>{t('voiceCheckSettings.clearTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>{t('voiceCheckSettings.clearBody')}</DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setConfirming(false)} sx={{ minHeight: 44 }}>
            {t('common.cancel')}
          </Button>
          <Button
            color="error"
            variant="contained"
            onClick={() => {
              clearLedger();
              void deleteCheckReportFiles();
              setConfirming(false);
              setMessage('cleared');
            }}
            sx={{ minHeight: 44 }}
          >
            {t('voiceCheckSettings.clear')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}
