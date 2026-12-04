import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Stack,
  Typography,
} from '@mui/material';
import { WAKE_MODELS, type WakeLanguage } from '../handsFree/wakeConfig';
import { megabytes } from './wakeFormat';
import { wakePhrases } from './wakePhrases';

/** The points of the explainer, in order (wakeWord.explainer.points.*). */
const POINTS = ['experimental', 'always', 'onPhone', 'anyone', 'logs', 'model', 'stop'] as const;

/**
 * Shown before the wake word mode turns on (design 51 section 7): what it does and does not, the household point, and
 * for English the Lottie warning; both boxes must be ticked before "Turn on". Asks for no permission itself. On iOS
 * (design 51 section 17) the points say what differs there (`wakeWord.explainer.pointsIos.*`): the microphone indicator
 * instead of a notification, the files kept on the phone, the beep before the "yes", no download.
 */
export function WakeExplainer({
  language,
  ios = false,
  onCancel,
  onConfirm,
}: {
  language: WakeLanguage;
  ios?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { t } = useTranslation();
  const [listens, setListens] = useState(false);
  const [household, setHousehold] = useState(false);
  const phrases = wakePhrases(language);
  const values = {
    word: phrases.word,
    yes: phrases.yes,
    stopPhrase: phrases.stop,
    size: megabytes(WAKE_MODELS[language].bytes),
  };
  return (
    <Dialog open onClose={onCancel} aria-labelledby="wake-explainer-title">
      <DialogTitle id="wake-explainer-title">{t('wakeWord.explainer.title', values)}</DialogTitle>
      <DialogContent>
        <Stack spacing={1.5}>
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {POINTS.map((point) => (
              <Typography key={point} component="li" variant="body2" sx={{ mb: 1 }}>
                {ios
                  ? t(`wakeWord.explainer.pointsIos.${point}`, values)
                  : t(`wakeWord.explainer.points.${point}`, values)}
              </Typography>
            ))}
          </Box>
          {language === 'en' && (
            <Alert severity="warning">{t('wakeWord.settings.lottieWarning')}</Alert>
          )}
          <FormControlLabel
            control={<Checkbox checked={listens} onChange={(e) => setListens(e.target.checked)} />}
            label={t('wakeWord.explainer.checkListens')}
          />
          <FormControlLabel
            control={
              <Checkbox checked={household} onChange={(e) => setHousehold(e.target.checked)} />
            }
            label={t('wakeWord.explainer.checkHousehold')}
          />
        </Stack>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} sx={{ minHeight: 44 }}>
          {t('common.cancel')}
        </Button>
        <Button
          variant="contained"
          disabled={!listens || !household}
          onClick={onConfirm}
          sx={{ minHeight: 44 }}
        >
          {t('wakeWord.explainer.turnOn')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
