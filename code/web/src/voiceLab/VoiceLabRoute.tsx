import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router-dom';
import { CircularProgress } from '@mui/material';
import { useSelectedBaby } from '../baby/SelectedBabyContext';
import { voiceTestOffered } from './featureFlag';
import { useVoiceTestOptIn } from './useVoiceTestOptIn';
import VoiceLabPage from './VoiceLabPage';
import { widgetListenAsked, type FromSpeakWidget } from './useWidgetListen';

/** Where the voice test sends a person who has not turned it on (or cannot, outside the phone app). */
export const VOICE_TEST_SETTINGS = '/settings#experimental';

/**
 * /lab/voice: hands-free only inside the phone app and only after the person turned it on in
 * Settings > Experimental (with the explainer of this version); otherwise back to Settings, and
 * nothing starts. Turning it off (or signing out, which clears the opt-in) while the page is open
 * sends her back too: the page unmounts, which cancels a listen in progress and drops every result it
 * held in memory. "Speak" logs for the selected baby; switching babies starts the page again. The lock
 * screen widget's Speak (`?listen=widget`, design 51 section 18.11) with hands-free off lands on Settings
 * with a line saying the widget's Speak needs it; nothing listens.
 */
export default function VoiceLabRoute() {
  const { t } = useTranslation();
  const optedIn = useVoiceTestOptIn();
  const { babies, baby } = useSelectedBaby();
  const [params] = useSearchParams();
  if (!voiceTestOffered() || !optedIn) {
    const state: FromSpeakWidget | null = widgetListenAsked(params)
      ? { fromSpeakWidget: true }
      : null;
    return <Navigate to={VOICE_TEST_SETTINGS} replace state={state} />;
  }
  if (!babies) return <CircularProgress aria-label={t('common.loading')} />;
  return <VoiceLabPage key={baby?.id ?? 'none'} {...(baby ? { baby } : {})} />;
}
