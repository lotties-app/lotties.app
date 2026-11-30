import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, LinearProgress, Stack, Typography } from '@mui/material';
import { WAKE_MODELS, type WakeLanguage } from '../handsFree/wakeConfig';
import type { WakeController, WakeView } from './wakeController';
import { megabytes } from './wakeFormat';

/**
 * One language's speech model on this phone (design 51 sections 3.6 and 9): its size and the Wi-Fi hint, the download
 * with its progress (resumable), every failure the service reports, and deleting it to free the space.
 */
export function WakeModelPanel({
  controller,
  view,
  language,
  disabled,
}: {
  controller: WakeController;
  view: WakeView;
  language: WakeLanguage;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const model = view.models[language];
  const languageName = t(`wakeWord.settings.languageNames.${language}`);
  const total = model?.totalBytes || WAKE_MODELS[language].bytes;
  const downloading = view.downloading === language || model?.state === 'downloading';
  const percent = model && total > 0 ? Math.min(100, (model.receivedBytes / total) * 100) : 0;
  return (
    <Stack spacing={1} data-testid={`wake-model-${language}`}>
      <Typography variant="subtitle2">
        {t('wakeWord.model.title', { language: languageName })}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('wakeWord.model.size', { size: megabytes(WAKE_MODELS[language].bytes) })}
      </Typography>
      {downloading ? (
        <Box>
          <LinearProgress variant="determinate" value={percent} aria-label={languageName} />
          <Typography variant="body2" sx={{ mt: 0.5 }}>
            {t('wakeWord.model.downloading', {
              received: megabytes(model?.receivedBytes ?? 0),
              total: megabytes(total),
            })}
          </Typography>
        </Box>
      ) : model?.state === 'ready' ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}>
          <Typography variant="body2">{t('wakeWord.model.ready')}</Typography>
          <Button
            size="small"
            disabled={disabled}
            onClick={() => void controller.deleteModel(language)}
          >
            {t('wakeWord.model.delete')}
          </Button>
        </Stack>
      ) : (
        <Stack spacing={1}>
          {model?.state === 'problem' && model.problem && (
            <Alert severity="error">{t(`wakeWord.model.problem.${model.problem}`)}</Alert>
          )}
          {model?.state !== 'problem' && (
            <Typography variant="body2">{t('wakeWord.model.absent')}</Typography>
          )}
          <Button
            variant="outlined"
            sx={{ alignSelf: 'flex-start', minHeight: 44 }}
            disabled={view.downloading !== null}
            onClick={() => void controller.prepareModel(language)}
          >
            {model?.state === 'problem' ? t('wakeWord.model.retry') : t('wakeWord.model.download')}
          </Button>
        </Stack>
      )}
      {view.downloadBusy && <Alert severity="info">{t('wakeWord.model.busy')}</Alert>}
    </Stack>
  );
}
