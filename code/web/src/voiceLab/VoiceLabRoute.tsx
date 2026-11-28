import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router-dom';
import { CircularProgress } from '@mui/material';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { voiceTestOffered } from './featureFlag';
import { useVoiceTestOptIn } from './useVoiceTestOptIn';
import VoiceLabPage from './VoiceLabPage';

/** Where the voice test sends a person who has not turned it on (or cannot, outside the phone app). */
export const VOICE_TEST_SETTINGS = '/settings#experimental';

/**
 * /lab/voice: hands-free only inside the phone app and only after the person turned it on in
 * Settings > Experimental (with the explainer of this version); otherwise back to Settings, and
 * nothing starts. Turning it off (or signing out, which clears the opt-in) while the page is open
 * sends her back too: the page unmounts, which cancels a listen in progress and drops every result it
 * held in memory. "Speak" logs for the selected baby; switching babies starts the page again.
 */
export default function VoiceLabRoute() {
  const { t } = useTranslation();
  const optedIn = useVoiceTestOptIn();
  const { babies, baby } = useSelectedBaby();
  if (!voiceTestOffered() || !optedIn) return <Navigate to={VOICE_TEST_SETTINGS} replace />;
  if (!babies) return <CircularProgress aria-label={t('common.loading')} />;
  return <VoiceLabPage key={baby?.id ?? 'none'} {...(baby ? { baby } : {})} />;
}
