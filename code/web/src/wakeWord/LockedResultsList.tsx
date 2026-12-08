import { useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button, IconButton, List, ListItem, ListItemText, Stack, Typography } from '@mui/material';
import type { Locale } from '../i18n/config';
import { formatDate, formatTime } from '../i18n/format';
import { t as translate } from '../i18n/i18n';
import { useLocale } from '../i18n/useLocale';
import { Icon } from '../ui/Icon';
import { AppSnackbar } from '../ui/AppSnackbar';
import { formatVolume } from '../units/format';
import type { UnitSystem } from '../units/system';
import { useUnits } from '../units/useUnits';
import type { HandsFreeCommand } from '../voice/commandParser';
import {
  dismissLockedResults,
  readLockedResults,
  subscribeLockedResults,
  type LockedResult,
} from './lockedResults';
import type { WakeController } from './wakeController';

/*
 * "Voice commands not logged" (docs/design/51-wake-word.md section 17, D5): the iOS drain's rows of this account
 * (lockedResults.ts: every drained command that was not written, with its spoken moment, the parsed command and why),
 * in the wake word settings under the status line, only when there are rows. What was said is rebuilt from the parsed
 * command with the app's words for commands (voiceLab.command.*) in the person's units, never from speech. Each row can
 * be dismissed, or all of them. And the notice the shell shows when a drain left commands not written.
 */

const PAUSE_TARGET = { nursing: 'Nursing', bottle: 'Bottle', sleep: 'Sleep', none: '' } as const;
const DIAPER_ASKED = { wet: 'Wet', dirty: 'Dirty', both: 'Both', any: '' } as const;

/** What the command was, in the app's words and the person's units. */
function lockedCommandText(command: HandsFreeCommand, units: UnitSystem, locale: Locale): string {
  const lng = { lng: locale };
  switch (command.kind) {
    case 'bottle': {
      const values = { amount: formatVolume(command.amountMl, units, locale), lng: locale };
      if (command.content === 'formula') return translate('voiceLab.command.bottleFormula', values);
      if (command.content === 'breast_milk') {
        return translate('voiceLab.command.bottleBreastMilk', values);
      }
      return translate('voiceLab.command.bottle', values);
    }
    case 'nursing_start':
      if (command.side === 'left') return translate('voiceLab.command.nursingLeft', lng);
      if (command.side === 'right') return translate('voiceLab.command.nursingRight', lng);
      return translate('voiceLab.command.nursingStart', lng);
    case 'nursing_stop':
      return translate('voiceLab.command.nursingStop', lng);
    case 'sleep_start':
      return translate('voiceLab.command.sleepStart', lng);
    case 'sleep_end':
      return translate('voiceLab.command.sleepEnd', lng);
    case 'diaper':
      if (command.diaper === 'wet') return translate('voiceLab.command.diaperWet', lng);
      if (command.diaper === 'dirty') return translate('voiceLab.command.diaperDirty', lng);
      return translate('voiceLab.command.diaperBoth', lng);
    case 'ask_milk_today':
      return translate('voiceLab.command.askMilkToday', lng);
    case 'ask_last_feed':
      return translate('voiceLab.command.askLastFeed', lng);
    case 'ask_last_diaper':
      return translate(
        `voiceLab.command.askLastDiaper${DIAPER_ASKED[command.diaper ?? 'any']}`,
        lng,
      );
    case 'ask_last_sleep':
      return translate('voiceLab.command.askLastSleep', lng);
    case 'undo':
      return translate('voiceLab.command.undo', lng);
    case 'pause':
    case 'resume':
      return translate(
        `voiceLab.command.${command.kind}${PAUSE_TARGET[command.target ?? 'none']}`,
        lng,
      );
    case 'log_medication':
      return translate('voiceLab.command.logMedication', lng);
    case 'ask_medication_reminder':
      return translate('voiceLab.command.askMedicationReminder', lng);
  }
}

/* The rows as an external store: one stable array per change (useSyncExternalStore needs a stable snapshot). */
let version = 0;
subscribeLockedResults(() => {
  version += 1;
});
let cache: { owner: string; version: number; rows: LockedResult[] } | null = null;

function rowsOf(owner: string): LockedResult[] {
  if (!cache || cache.owner !== owner || cache.version !== version) {
    cache = { owner, version, rows: readLockedResults(owner) };
  }
  return cache.rows;
}

const noRows: LockedResult[] = [];

function useLockedRows(accountKey: string): LockedResult[] {
  return useSyncExternalStore(
    subscribeLockedResults,
    () => rowsOf(accountKey),
    () => noRows,
  );
}

function Row({ owner, row, units }: { owner: string; row: LockedResult; units: UnitSystem }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const what = lockedCommandText(row.command, units, locale);
  const when = t('wakeWord.locked.when', {
    date: formatDate(row.spokenAt, 'weekdayDayMonth', locale),
    time: formatTime(row.spokenAt, locale),
  });
  return (
    <ListItem
      disableGutters
      secondaryAction={
        <IconButton
          edge="end"
          aria-label={t('wakeWord.locked.dismissOne', { what })}
          onClick={() => dismissLockedResults(owner, row.id)}
          sx={{ width: 44, height: 44 }}
        >
          <Icon name="close" size={20} />
        </IconButton>
      }
    >
      <ListItemText
        primary={what}
        secondary={t('wakeWord.locked.detail', {
          when,
          reason: t(`wakeWord.locked.reason.${row.verdict}`),
        })}
      />
    </ListItem>
  );
}

/** The list, rendered only when this account has rows (iOS only: the caller checks the platform). */
export function LockedResults({ accountKey }: { accountKey: string }) {
  const { t } = useTranslation();
  const { system } = useUnits();
  const rows = useLockedRows(accountKey);
  if (rows.length === 0) return null;
  return (
    <Stack
      spacing={0.5}
      component="section"
      aria-labelledby="wake-locked-title"
      data-testid="wake-locked"
    >
      <Typography id="wake-locked-title" variant="subtitle2">
        {t('wakeWord.locked.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('wakeWord.locked.note')}
      </Typography>
      <List dense disablePadding>
        {rows.map((row) => (
          <Row key={row.id} owner={accountKey} row={row} units={system} />
        ))}
      </List>
      <Button
        sx={{ alignSelf: 'flex-start', minHeight: 44 }}
        onClick={() => dismissLockedResults(accountKey)}
      >
        {t('wakeWord.locked.dismissAll')}
      </Button>
    </Stack>
  );
}

const NOTICE_MS = 8_000;

/** "N commands were not logged", with View (the wake word settings); mounted with the shell's wake host. */
export function LockedResultsNotice({
  controller,
  count,
}: {
  controller: WakeController;
  count: number;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <AppSnackbar
      open={count > 0}
      autoHideDuration={NOTICE_MS}
      onClose={(_, reason) => reason !== 'clickaway' && controller.dismissLockedNotice()}
      message={count > 0 ? t('wakeWord.locked.notice', { count }) : ''}
      action={
        <Button
          color="inherit"
          size="small"
          onClick={() => {
            controller.dismissLockedNotice();
            void navigate('/settings#experimental');
          }}
        >
          {t('wakeWord.locked.view')}
        </Button>
      }
    />
  );
}
