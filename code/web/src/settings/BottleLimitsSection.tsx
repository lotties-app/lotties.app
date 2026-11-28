import { useContext, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Stack, Typography } from '@mui/material';
import { ApiClientContext } from '../api/ApiClientContext';
import { canWrite } from '../baby/permissions';
import { useDatabase } from '../db/DatabaseContext';
import type { Baby } from '../db/models';
import { formatDuration } from '../i18n/format';
import { BOTTLE_LIMIT_BOUNDS, isLimitMinutes, type BottleLimitsRequest } from '../sync/contract';
import {
  DEFAULT_BREAST_MILK_LIMIT_MINUTES,
  DEFAULT_FORMULA_LIMIT_MINUTES,
  LIMIT_STEP_MINUTES,
} from '../timers/bottleLimit';
import { Field, NumberStepper } from '../ui/form';
import { ErrorNotice } from './ErrorNotice';
import { saveBottleLimits } from './bottleLimitsApi';
import { useServerAction } from './useServerAction';

const MINUTE_MS = 60_000;

type Key = keyof BottleLimitsRequest;

const requestOf = (baby: Baby): BottleLimitsRequest => ({
  formulaLimitMinutes: isLimitMinutes(baby.formulaLimitMinutes) ? baby.formulaLimitMinutes : null,
  breastMilkLimitMinutes: isLimitMinutes(baby.breastMilkLimitMinutes)
    ? baby.breastMilkLimitMinutes
    : null,
});

const DEFAULTS: Record<Key, number> = {
  formulaLimitMinutes: DEFAULT_FORMULA_LIMIT_MINUTES,
  breastMilkLimitMinutes: DEFAULT_BREAST_MILK_LIMIT_MINUTES,
};

function LimitField({
  name,
  label,
  value,
  onChange,
}: {
  name: Key;
  label: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  const { t } = useTranslation();
  const fallback = DEFAULTS[name];
  return (
    <Field
      label={label}
      help={
        value === null
          ? t('bottleLimit.settings.usingDefault', {
              duration: formatDuration(fallback * MINUTE_MS),
            })
          : undefined
      }
    >
      <Stack spacing={1}>
        <NumberStepper
          value={value ?? fallback}
          onChange={(next) => {
            if (next === null || next === fallback) onChange(null);
            else if (isLimitMinutes(next)) onChange(next);
          }}
          step={LIMIT_STEP_MINUTES}
          min={BOTTLE_LIMIT_BOUNDS.min}
          max={BOTTLE_LIMIT_BOUNDS.max}
          unit={t('bottleLimit.settings.unit')}
        />
        {value !== null && (
          <Button onClick={() => onChange(null)} sx={{ alignSelf: 'flex-start', minHeight: 44 }}>
            {t('bottleLimit.settings.restore')}
          </Button>
        )}
      </Stack>
    </Field>
  );
}

/**
 * The baby's bottle limits (docs/design/50-bottle-limit.md), next to the feeding settings: minutes
 * after the start for formula and after the baby finished for breast milk; empty = the CDC
 * default (choosing the default value is the same as restoring it). Owners and Parents change them
 * (online, `PUT /babies/{id}/bottle-limits`); everybody else reads the values in use. The values
 * reach every member's device with the baby and stay cached for offline use.
 */
export function BottleLimitsSection({ baby }: { baby: Baby }) {
  const { t } = useTranslation();
  const api = useContext(ApiClientContext);
  const db = useDatabase();
  const save = useServerAction();
  const [draft, setDraft] = useState<BottleLimitsRequest>(() => requestOf(baby));
  const [saved, setSaved] = useState(false);
  const stored = requestOf(baby);
  const dirty =
    draft.formulaLimitMinutes !== stored.formulaLimitMinutes ||
    draft.breastMilkLimitMinutes !== stored.breastMilkLimitMinutes;
  const change = (key: Key) => (value: number | null) => {
    setDraft((current) => ({ ...current, [key]: value }));
    setSaved(false);
  };
  const submit = async () => {
    if (!api) return;
    if (await save.run(() => saveBottleLimits(api, db, baby.id, draft))) setSaved(true);
  };
  const shown = (key: Key) => formatDuration((stored[key] ?? DEFAULTS[key]) * MINUTE_MS);

  return (
    <Box
      component="section"
      aria-labelledby="bottle-limits-title"
      data-testid="bottle-limits"
      sx={{ display: 'grid', gap: 2 }}
    >
      <Box>
        <Typography
          id="bottle-limits-title"
          variant="subtitle1"
          component="h3"
          sx={{ fontWeight: 600 }}
        >
          {t('bottleLimit.settings.title')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {t('bottleLimit.settings.intro')}
        </Typography>
      </Box>
      {canWrite(baby) ? (
        <>
          <LimitField
            name="formulaLimitMinutes"
            label={t('bottleLimit.settings.formula')}
            value={draft.formulaLimitMinutes}
            onChange={change('formulaLimitMinutes')}
          />
          <LimitField
            name="breastMilkLimitMinutes"
            label={t('bottleLimit.settings.breastMilk')}
            value={draft.breastMilkLimitMinutes}
            onChange={change('breastMilkLimitMinutes')}
          />
          {!save.online && <Alert severity="warning">{t('errors.offline')}</Alert>}
          <ErrorNotice message={save.error} />
          {dirty && (
            <Button
              variant="contained"
              disabled={!save.online || save.pending || !api}
              onClick={() => void submit()}
              sx={{ minHeight: 48, borderRadius: '999px', justifySelf: 'start' }}
            >
              {t('bottleLimit.settings.save')}
            </Button>
          )}
          {saved && !dirty && (
            <Typography role="status" variant="body2" color="text.secondary">
              {t('bottleLimit.settings.saved')}
            </Typography>
          )}
        </>
      ) : (
        <Stack component="ul" spacing={0.5} sx={{ m: 0, p: 0, listStyle: 'none' }}>
          <Typography component="li" variant="body2">
            {t('bottleLimit.settings.summaryFormula', { duration: shown('formulaLimitMinutes') })}
          </Typography>
          <Typography component="li" variant="body2">
            {t('bottleLimit.settings.summaryBreastMilk', {
              duration: shown('breastMilkLimitMinutes'),
            })}
          </Typography>
          <Typography component="li" variant="caption" color="text.secondary">
            {t('bottleLimit.settings.readOnly')}
          </Typography>
        </Stack>
      )}
      <Typography variant="caption" color="text.secondary" component="p" sx={{ m: 0 }}>
        {t('bottleLimit.settings.note')}
      </Typography>
    </Box>
  );
}
