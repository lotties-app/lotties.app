import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import { Alert, Button, Skeleton, Stack, Typography } from '@mui/material';
import { BoardFrame } from '../board/BoardPage';
import { isNativeApp } from '../platform/nativeApp';
import { useOnline } from '../sync/useOnline';
import { Icon } from '../ui/Icon';
import { useVoicePhrasesAccess } from './useVoicePhrasesAccess';
import { VoicePhrasesScreen } from './VoicePhrasesScreen';

/** The page frame: the project board's (Back to Hub, the title), outside the parents' shell. */
export function VoicePhrasesFrame({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  return <BoardFrame title={t('voicePhrasesAdmin.title')}>{children}</BoardFrame>;
}

/**
 * `/admin/voice-phrases` (docs/design/53-voice-synonym-catalog.md section 6): the global voice phrases, for people with
 * the `lotties-voice-admin` role while the feature is on (`GET /voice-phrases/admin/me` answers 200). Online only,
 * never in the native app; nothing of it is stored on the device and no baby data is near it.
 */
export default function VoicePhrasesAdminPage() {
  const { t } = useTranslation();
  const online = useOnline();
  const { access, failed, refetch } = useVoicePhrasesAccess();
  if (isNativeApp()) return <Navigate to="/hub" replace />;

  let content: ReactNode;
  if (!online) {
    content = (
      <Alert severity="info" icon={<Icon name="cloud-off" size={20} />}>
        <Typography component="h2" sx={{ fontWeight: 600 }}>
          {t('voicePhrasesAdmin.offline.title')}
        </Typography>
        {t('voicePhrasesAdmin.offline.text')}
      </Alert>
    );
  } else if (failed) {
    content = (
      <Alert
        severity="error"
        action={
          <Button color="inherit" onClick={refetch} sx={{ minHeight: 44 }}>
            {t('voicePhrasesAdmin.retry')}
          </Button>
        }
      >
        {t('voicePhrasesAdmin.access.failed')}
      </Alert>
    );
  } else if (access === undefined) {
    content = (
      <Stack spacing={1.5} aria-busy="true" aria-label={t('voicePhrasesAdmin.access.checking')}>
        <Skeleton variant="rounded" height={48} />
        <Skeleton variant="rounded" height={160} />
      </Stack>
    );
  } else if (access === null) {
    content = <Alert severity="info">{t('voicePhrasesAdmin.access.none')}</Alert>;
  } else {
    content = <VoicePhrasesScreen me={access} />;
  }
  return <VoicePhrasesFrame>{content}</VoicePhrasesFrame>;
}
