import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';
import { CircularProgress, Typography } from '@mui/material';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { DayScreen } from '../day/DayScreen';

/** `?date=2026-12-01` (a link from Settings > voice entries to check) as that local day; anything else is today. */
function dayFromQuery(value: string | null): Date | undefined {
  const match = value ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(value) : null;
  if (!match) return undefined;
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const day = new Date(year, month - 1, date);
  // An impossible date (2026-13-45, 2026-02-30) rolls over in Date: ignore it instead.
  if (day.getFullYear() !== year || day.getMonth() !== month - 1 || day.getDate() !== date) {
    return undefined;
  }
  // The Day tab never goes past today: a future date opens today.
  return day.getTime() > Date.now() ? undefined : day;
}

/** The Day tab: the selected baby's day timeline. */
export function DayPage() {
  const { t } = useTranslation();
  const { babies, baby } = useSelectedBaby();
  const [params] = useSearchParams();
  const date = params.get('date');
  const initialDay = dayFromQuery(date);
  if (!babies) return <CircularProgress aria-label={t('common.loading')} />;
  if (!baby) {
    return (
      <Typography color="text.secondary" sx={{ py: 4, textAlign: 'center' }}>
        {t('timeline.noBaby')}
      </Typography>
    );
  }
  return (
    <DayScreen
      key={`${baby.id}:${date ?? ''}`}
      baby={baby}
      {...(initialDay ? { initialDay } : {})}
    />
  );
}
