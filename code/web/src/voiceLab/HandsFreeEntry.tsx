import { useTranslation } from 'react-i18next';
import { Link as RouterLink } from 'react-router-dom';
import { Button } from '@mui/material';
import { Icon } from '../ui/Icon';
import { voiceTestOffered } from './featureFlag';
import { useVoiceTestOptIn } from './useVoiceTestOptIn';

/**
 * The Now screen's way to hands-free (docs/design/49b-hands-free-logging.md section 6): one button to the
 * speak screen, only in the phone app of a build with it and only after the person turned it on in
 * Settings > Experimental. Otherwise it renders nothing, so Now looks as before. NowScreen loads this
 * chunk lazily behind the inline VITE_VOICE_LAB comparison, so a build without it holds none of it.
 */
export default function HandsFreeEntry() {
  const { t } = useTranslation();
  const optedIn = useVoiceTestOptIn();
  if (!voiceTestOffered() || !optedIn) return null;
  return (
    <Button
      component={RouterLink}
      to="/lab/voice"
      variant="outlined"
      startIcon={<Icon name="microphone" size={20} />}
      data-testid="hands-free-entry"
      sx={{ alignSelf: 'flex-start', minHeight: 44, borderRadius: '999px' }}
    >
      {t('voiceLab.entry')}
    </Button>
  );
}
