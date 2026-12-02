import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button, Stack, Typography } from '@mui/material';
import type { BabyEvent } from '../db/models';
import { useVoiceCheckRow } from '../voiceCheck/useVoiceCheck';
import { setVerdict } from '../voiceCheck/voiceCheckLedger';
import {
  CHECK_WINDOW_MS,
  ENTRY_KINDS,
  isTapVerdict,
  type TapVerdict,
  type VoiceCheckEntry,
  type VoiceCheckRow as Row,
} from '../voiceCheck/voiceCheckModel';
import { createdVia } from './assistantOrigin';

/** The app's own name of each kind hands-free writes. */
const KIND_NAME = {
  bottle: 'presets.bottle',
  nursing: 'presets.nursing',
  sleep: 'eventTypes.sleep.name',
  diaper: 'presets.diaper',
} as const satisfies Record<VoiceCheckEntry, string>;

const TARGET = { minHeight: 44, textTransform: 'none' } as const;

function inWindow(row: Row): boolean {
  const age = Date.now() - Date.parse(row.spokenAt);
  return Number.isFinite(age) && age <= CHECK_WINDOW_MS;
}

function Marked({ verdict, onChange }: { verdict: TapVerdict; onChange: () => void }) {
  const { t } = useTranslation();
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
      <Typography variant="caption" color="text.secondary" data-testid="voice-check-marked">
        {t(verdict === 'right' ? 'voiceCheck.markedRight' : 'voiceCheck.markedWrong')}
      </Typography>
      <Button size="small" variant="text" onClick={onChange} sx={TARGET}>
        {t('voiceCheck.change')}
      </Button>
    </Stack>
  );
}

function WrongChoices({ row, onDone }: { row: Row; onDone: () => void }) {
  const { t } = useTranslation();
  const answer = (verdict: TapVerdict, meant?: VoiceCheckEntry) => {
    setVerdict(row.eventId, verdict, meant);
    onDone();
  };
  return (
    <Stack spacing={0.5} role="group" aria-label={t('voiceCheck.meantQuestion')}>
      <Typography variant="body2">{t('voiceCheck.meantQuestion')}</Typography>
      {ENTRY_KINDS.filter((kind) => kind !== row.entry).map((kind) => (
        <Button
          key={kind}
          size="small"
          variant="outlined"
          onClick={() => answer('wrong_kind', kind)}
          sx={TARGET}
        >
          {t(KIND_NAME[kind])}
        </Button>
      ))}
      <Button size="small" variant="outlined" onClick={() => answer('not_requested')} sx={TARGET}>
        {t('voiceCheck.notRequested')}
      </Button>
      <Button size="small" variant="outlined" onClick={() => answer('wrong_value')} sx={TARGET}>
        {t('voiceCheck.wrongValue')}
      </Button>
    </Stack>
  );
}

function Question({ row, onWrong }: { row: Row; onWrong: () => void }) {
  const { t } = useTranslation();
  return (
    <Stack spacing={0.5} role="group" aria-label={t('voiceCheck.question')}>
      <Typography variant="body2">{t('voiceCheck.question')}</Typography>
      <Stack direction="row" spacing={1}>
        <Button
          size="small"
          variant="outlined"
          onClick={() => setVerdict(row.eventId, 'right')}
          sx={{ ...TARGET, minWidth: 88 }}
        >
          {t('voiceCheck.right')}
        </Button>
        <Button size="small" variant="outlined" onClick={onWrong} sx={{ ...TARGET, minWidth: 88 }}>
          {t('voiceCheck.wrong')}
        </Button>
      </Stack>
    </Stack>
  );
}

/**
 * "Was this logged right?" for an entry hands-free created, in the sheet that shows it (docs/design/51-wake-word.md
 * section 17.10): the person's own answer, kept on this phone. Nothing for an entry without a ledger row, one made
 * more than 7 days ago or one another origin made; an automatic verdict (undone, deleted, edited) is not her answer,
 * so the question shows again. Whoever mounts it decides who may answer (a Viewer is never asked).
 */
export function VoiceCheckRow({ event }: { event: Pick<BabyEvent, 'id' | 'payload'> }) {
  const row = useVoiceCheckRow(event.id);
  const [step, setStep] = useState<'ask' | 'wrong'>('ask');
  const [changing, setChanging] = useState(false);
  if (!row || createdVia(event) !== 'handsfree' || !inWindow(row)) return null;
  const done = () => {
    setStep('ask');
    setChanging(false);
  };
  return (
    <Box data-testid="voice-check">
      {!changing && isTapVerdict(row.verdict) ? (
        <Marked verdict={row.verdict} onChange={() => setChanging(true)} />
      ) : step === 'wrong' ? (
        <WrongChoices row={row} onDone={done} />
      ) : (
        <Question row={row} onWrong={() => setStep('wrong')} />
      )}
    </Box>
  );
}
