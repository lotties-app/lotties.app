import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Divider, Paper, Stack, Typography } from '@mui/material';
import { outcomeText } from '../handsFree/handsFreeText';
import { useLocale } from '../i18n/useLocale';
import { Icon } from '../ui/Icon';
import { useUnits } from '../units/useUnits';
import { LanguageField } from './LabSetup';
import { ListenControls } from './ListenControls';
import type { HandsFree, HandsFreeEntry } from './useHandsFree';
import type { VoiceLab } from './useVoiceLab';

/** One result: what the phone heard and what Lotties did (or why it did nothing). */
function Result({
  entry,
  spoken,
  undoable,
  disabled,
  onUndo,
}: {
  entry: HandsFreeEntry;
  spoken: string;
  undoable: boolean;
  disabled: boolean;
  onUndo: () => void;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { system: units } = useUnits();
  return (
    <Stack spacing={0.5} data-testid="voice-lab-attempt">
      {entry.heard !== null && (
        <>
          <Typography variant="body2" color="text.secondary">
            {t('voiceLab.tryIt.heard')}
          </Typography>
          {entry.heard ? (
            <Typography variant="h6" component="p" lang={spoken} sx={{ overflowWrap: 'anywhere' }}>
              {t('voiceLab.tryIt.quoted', { text: entry.heard })}
            </Typography>
          ) : (
            <Typography>{t('voiceLab.result.noText')}</Typography>
          )}
        </>
      )}
      {entry.error && <Typography>{t(`voiceLab.errors.${entry.error}`)}</Typography>}
      {entry.outcome && (
        <Typography sx={{ fontWeight: 600 }} data-testid="hands-free-outcome">
          {outcomeText(entry.outcome, locale, units, entry.at)}
        </Typography>
      )}
      {undoable && (
        <Box>
          <Button
            variant="outlined"
            startIcon={<Icon name="undo" size={20} />}
            disabled={disabled}
            onClick={onUndo}
            sx={{ minHeight: 44 }}
          >
            {t('voiceLab.tryIt.undo')}
          </Button>
        </Box>
      )}
    </Stack>
  );
}

/**
 * "Speak", the hands-free page's real mode (docs/design/49b-hands-free-logging.md section 6): say one
 * thing, Lotties logs it at once (or says why not) and shows what it did, with Undo while the rules of
 * the spoken "undo" allow it. The last results stay on this screen only.
 */
export function SpeakPanel({ lab, handsFree }: { lab: VoiceLab; handsFree: HandsFree }) {
  const { t } = useTranslation();
  const listening = lab.speaking === 'free';
  const error = lab.errorFor('free');
  const busy = lab.speaking !== null || handsFree.busy || handsFree.lending;
  // The widget's one command borrows the wake session's microphone: no "use the wake word" line meanwhile.
  const held = handsFree.wakeHold.active && !handsFree.lending;
  return (
    <Paper variant="outlined" sx={{ p: 2 }} data-testid="voice-lab-free">
      <Stack spacing={2}>
        <Typography variant="body2">{t('voiceLab.tryIt.hint')}</Typography>
        <LanguageField lab={lab} />
        <ListenControls
          label={t('voiceLab.tryIt.speak')}
          size="large"
          listening={listening}
          state={lab.listenState}
          disabled={busy || held}
          onSpeak={() => void handsFree.speak()}
          onCancel={lab.cancel}
        />
        {held && (
          <Alert severity="info" data-testid="speak-wake-held">
            {t('wakeWord.settings.speakBlocked', { word: handsFree.wakeHold.word ?? '' })}
          </Alert>
        )}
        {handsFree.busy && (
          <Typography variant="body2" color="text.secondary" role="status">
            {t('voiceLab.tryIt.working')}
          </Typography>
        )}
        {error && lab.speaking === null && (
          <Alert severity="info">{t(`voiceLab.errors.${error}`)}</Alert>
        )}
        {handsFree.failed && <Alert severity="error">{t('voiceLab.tryIt.failed')}</Alert>}
        {handsFree.entries.map((entry, index) => (
          <Stack key={entry.id} spacing={2}>
            {index > 0 && <Divider />}
            <Result
              entry={entry}
              spoken={lab.settings.locale}
              undoable={
                index === 0 && entry.createdId !== null && entry.createdId === handsFree.undoableId
              }
              disabled={busy}
              onUndo={() => void handsFree.undo()}
            />
          </Stack>
        ))}
        {handsFree.entries.length > 0 && (
          <Typography variant="body2" color="text.secondary">
            {t('voiceLab.tryIt.kept')}
          </Typography>
        )}
      </Stack>
    </Paper>
  );
}
