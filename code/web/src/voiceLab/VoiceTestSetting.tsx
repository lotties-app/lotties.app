import { lazy, Suspense, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Link as RouterLink, useLocation } from 'react-router-dom';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Stack,
  Typography,
} from '@mui/material';
import {
  readVoiceTestOptInChanged,
  subscribeVoiceTestOptIn,
  writeVoiceTestOptIn,
} from '../settings/voiceTestOptIn';
import { useVoiceCheckLedger } from '../voiceCheck/useVoiceCheck';
import { SettingsSection } from '../settings/SettingsSection';
import { VoiceCheckSection } from '../settings/VoiceCheckSection';
import { SwitchRow } from '../ui/form';
import { voiceTestOffered } from './featureFlag';
import { useVoiceTestOptIn } from './useVoiceTestOptIn';
import { cameFromSpeakWidget } from './useWidgetListen';

/**
 * Listen for "lótis" / "Lotties" under the hands-free switch (docs/design/51-wake-word.md section 9): absent, with
 * its chunk, from builds without VITE_WAKE_WORD; in a build with it, shown only where the wake host found the service.
 */
const WakeWordSetting =
  import.meta.env.VITE_WAKE_WORD === 'true'
    ? lazy(() => import('../wakeWord/WakeWordSetting'))
    : null;

/** The points of the explainer, in order (voiceLab.optIn.points.*). */
const POINTS = ['experimental', 'records', 'microphone', 'onPhone', 'turnOff'] as const;

/**
 * Shown before the switch turns on: what hands-free does (it logs entries, marked as hands-free's) and does
 * not. Never asks for a permission.
 */
function Explainer({ onCancel, onConfirm }: { onCancel: () => void; onConfirm: () => void }) {
  const { t } = useTranslation();
  return (
    <Dialog open onClose={onCancel} aria-labelledby="voice-test-optin-title">
      <DialogTitle id="voice-test-optin-title">{t('voiceLab.optIn.title')}</DialogTitle>
      <DialogContent>
        <DialogContentText component="div">
          <Box component="ul" sx={{ m: 0, pl: 3 }}>
            {POINTS.map((point) => (
              <Typography key={point} component="li" variant="body2" sx={{ mb: 1 }}>
                {t(`voiceLab.optIn.points.${point}`)}
              </Typography>
            ))}
          </Box>
        </DialogContentText>
      </DialogContent>
      <DialogActions>
        <Button onClick={onCancel} sx={{ minHeight: 44 }}>
          {t('common.cancel')}
        </Button>
        <Button variant="contained" onClick={onConfirm} sx={{ minHeight: 44 }}>
          {t('voiceLab.optIn.turnOn')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

/**
 * Settings > Experimental, the hands-free switch (docs/design/49b-hands-free-logging.md section 6): off by
 * default; turning it on first shows the explainer; on, a button opens it. A switch turned on in the first
 * version (a test that logged nothing) reads off, with a line saying it changed. The microphone permission
 * is asked by the phone only at the first tap to speak, never here.
 */
export function VoiceTestSection({ expanded }: { expanded: boolean }) {
  const { t } = useTranslation();
  const on = useVoiceTestOptIn();
  const changed = useSyncExternalStore(
    subscribeVoiceTestOptIn,
    readVoiceTestOptInChanged,
    () => false,
  );
  const [asking, setAsking] = useState(false);
  // The iPhone lock screen widget's Speak opened the app with hands-free off (design 51 section 18.11).
  const fromSpeakWidget = cameFromSpeakWidget(useLocation().state);
  const ledger = useVoiceCheckLedger();
  const hasResults = ledger.rows.length > 0 || ledger.missed.length > 0;
  return (
    <SettingsSection
      id="experimental"
      title={t('voiceLab.settings.section')}
      defaultExpanded={expanded}
    >
      <Stack spacing={1.5} data-testid="voice-test-setting">
        {changed && !on && <Alert severity="info">{t('voiceLab.settings.changed')}</Alert>}
        {fromSpeakWidget && !on && (
          <Alert severity="info" data-testid="speak-widget-needs-hands-free">
            {t('voiceLab.settings.fromSpeakWidget')}
          </Alert>
        )}
        <SwitchRow
          checked={on}
          onChange={(next) => (next ? setAsking(true) : writeVoiceTestOptIn(false))}
          label={t('voiceLab.settings.switch')}
          description={t('voiceLab.settings.description')}
        />
        {on && (
          <Button
            component={RouterLink}
            to="/lab/voice"
            variant="outlined"
            sx={{ alignSelf: 'flex-start', minHeight: 44 }}
          >
            {t('voiceLab.settings.open')}
          </Button>
        )}
        {on && WakeWordSetting && (
          <Suspense fallback={null}>
            <WakeWordSetting />
          </Suspense>
        )}
        {/* Design 51 17.10: check what hands-free logged, share or clear the results. */}
        {on && <VoiceCheckSection />}
        {/* After opt-out the results stay: the person may still share or clear them (design 51 17.10). */}
        {!on && hasResults && <VoiceCheckSection reduced />}
      </Stack>
      {asking && (
        <Explainer
          onCancel={() => setAsking(false)}
          onConfirm={() => {
            writeVoiceTestOptIn(true);
            setAsking(false);
          }}
        />
      )}
    </SettingsSection>
  );
}

/**
 * The Experimental group, only inside the phone app of a build with the voice test (SettingsPage loads
 * this lazily behind VITE_VOICE_LAB, so other builds hold none of it).
 */
export default function VoiceTestSetting({ expanded }: { expanded: boolean }) {
  if (!voiceTestOffered()) return null;
  return <VoiceTestSection expanded={expanded} />;
}
