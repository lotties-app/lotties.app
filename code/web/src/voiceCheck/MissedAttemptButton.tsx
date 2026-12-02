import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@mui/material';
import { useLocale } from '../i18n/useLocale';
import { nativePlatform } from '../platform/nativeApp';
import { addMissed } from './voiceCheckLedger';
import type { VoiceCheckLanguage, VoiceCheckPlatform } from './voiceCheckModel';

/** How long "Noted" stays before the button comes back. */
const NOTED_MS = 2500;

/** The platform the ledger names: the phone app's, or the browser. */
function ledgerPlatform(): VoiceCheckPlatform {
  const platform = nativePlatform();
  return platform === 'android' || platform === 'ios' ? platform : 'web';
}

/**
 * "I spoke and nothing happened" (docs/design/51-wake-word.md section 17.10, "The missed case"): one tap adds a row with
 * the platform, the language and the time, never any words or audio. The app is in the foreground when it is tapped, so
 * the screen was not locked.
 */
export function MissedAttemptButton({
  size = 'small',
  language,
}: {
  size?: 'small' | 'medium';
  /** The language the wake word listens in (the running session's); without a session, the app's language. */
  language?: VoiceCheckLanguage;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [noted, setNoted] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const note = () => {
    addMissed({
      platform: ledgerPlatform(),
      language: language ?? (locale === 'pt-BR' ? 'pt-BR' : 'en'),
      at: new Date().toISOString(),
      locked: false,
    });
    setNoted(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setNoted(false), NOTED_MS);
  };
  return (
    <Button
      variant="outlined"
      size={size}
      onClick={note}
      disabled={noted}
      aria-live="polite"
      sx={{ alignSelf: 'flex-start', minHeight: 44 }}
    >
      {noted ? t('voiceCheckSettings.missed.noted') : t('voiceCheckSettings.missed.button')}
    </Button>
  );
}
