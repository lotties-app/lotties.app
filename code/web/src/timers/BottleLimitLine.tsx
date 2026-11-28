import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Typography } from '@mui/material';
import type { BabyEvent, EventType } from '../db/models';
import { formatDuration, formatTime } from '../i18n/format';
import { palette } from '../ui/form/styles';
import { Icon } from '../ui/Icon';
import { limitStatus, type BottleLimit } from './bottleLimit';
import { useBottleLimit } from './useBottleLimit';

const MINUTE_MS = 60_000;

const hidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;

/** Says "Bottle limit passed at 14:05" once, when the limit passes while it is on screen. */
function PassedAnnouncer({ passed, time }: { passed: boolean; time: string }) {
  const { t } = useTranslation();
  const before = useRef(passed);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (passed && !before.current) setMessage(t('bottleLimit.announcePassed', { time }));
    before.current = passed;
  }, [passed, time, t]);
  return (
    <Box role="status" aria-live="polite" sx={hidden}>
      {message}
    </Box>
  );
}

/** The short note under the limit in the timer sheet: where the minutes come from and what they count from. */
function SourceNote({ limit }: { limit: BottleLimit }) {
  const { t } = useTranslation();
  const breastMilk = limit.content === 'breast_milk';
  const lines = [
    limit.source === 'label'
      ? t('bottleLimit.source.label', { name: limit.formulaName ?? '' })
      : limit.source === 'family'
        ? t('bottleLimit.source.family')
        : t(breastMilk ? 'bottleLimit.source.cdcBreastMilk' : 'bottleLimit.source.cdcFormula'),
    breastMilk ? t('bottleLimit.source.fromFinish') : t('bottleLimit.source.fromStart'),
    limit.content === 'unknown' ? t('bottleLimit.source.unknownContent') : null,
  ].filter((line): line is string => line !== null);
  return (
    <Typography
      variant="caption"
      component="p"
      color="text.secondary"
      data-testid="bottle-limit-source"
      sx={{ m: 0, mt: 0.5, overflowWrap: 'anywhere' }}
    >
      {lines.join(' ')}
    </Typography>
  );
}

/**
 * Until when this running bottle may still be used (docs/design/50-bottle-limit.md): a quiet
 * "Limit: 14:05 · 25 min left", then, once passed, a highlighted but calm "Limit passed at 14:05"
 * (its own icon, words and weight, not colour alone). A running breast milk bottle says the limit
 * is 2 h after the baby finishes. `withSource` adds the source note (the timer sheet). Not the
 * usual drinking time (the TargetBar): a clock icon and the word "Limit", never a progress bar.
 */
export function BottleLimitLine({
  babyId,
  event,
  type,
  nowMs,
  withSource = false,
  compact = false,
}: {
  babyId: string;
  event: BabyEvent;
  type: EventType | undefined;
  nowMs: number;
  withSource?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const limit = useBottleLimit(babyId, event, type);
  if (!limit) return null;
  const status = limit.kind === 'clock' ? limitStatus(limit, nowMs) : null;
  const time = limit.kind === 'clock' ? formatTime(limit.at) : '';
  const passed = status?.passed === true;
  const text =
    limit.kind === 'afterFinish'
      ? t('bottleLimit.afterFinish', { duration: formatDuration(limit.minutes * MINUTE_MS) })
      : passed
        ? t('bottleLimit.passed', { time })
        : t('bottleLimit.line', {
            time,
            left: formatDuration((status?.minutesLeft ?? 0) * MINUTE_MS),
          });
  return (
    <Box data-testid="bottle-limit" data-passed={passed || undefined} sx={{ minWidth: 0 }}>
      <PassedAnnouncer passed={passed} time={time} />
      <Box
        sx={(theme) => ({
          display: 'flex',
          alignItems: 'flex-start',
          gap: 0.75,
          minWidth: 0,
          color: passed ? palette(theme).text.primary : palette(theme).text.secondary,
          ...(passed
            ? {
                px: 1.25,
                py: 0.75,
                borderRadius: '12px',
                fontWeight: 600,
                backgroundColor: `color-mix(in srgb, ${palette(theme).warning.main} 16%, transparent)`,
                boxShadow: `inset 3px 0 0 ${palette(theme).warning.main}`,
              }
            : {}),
        })}
      >
        <Box component="span" sx={{ display: 'inline-flex', flexShrink: 0, mt: '1px' }}>
          <Icon name={passed ? 'info' : 'clock'} size={16} />
        </Box>
        <Typography
          variant={passed ? 'body2' : 'caption'}
          component="span"
          data-testid="bottle-limit-text"
          sx={{
            fontWeight: 'inherit',
            fontSize: compact && !passed ? '0.75rem' : undefined,
            fontVariantNumeric: 'tabular-nums',
            overflowWrap: 'anywhere',
          }}
        >
          {text}
        </Typography>
      </Box>
      {withSource && <SourceNote limit={limit} />}
    </Box>
  );
}
