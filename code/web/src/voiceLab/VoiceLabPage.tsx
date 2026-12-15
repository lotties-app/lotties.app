import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Alert,
  Stack,
  Typography,
} from '@mui/material';
import { babyShownName } from '../baby/shownName';
import type { Baby } from '../db/models';
import { useLocale } from '../i18n/useLocale';
import { isNativeApp, nativePlatform } from '../platform/nativeApp';
import { speechPlatform } from '../platform/speech';
import type { SpeechPlatform } from '../platform/speechTypes';
import { SegmentedControl } from '../ui/form';
import { Icon } from '../ui/Icon';
import { CapabilitiesBox } from './CapabilitiesBox';
import { ExportResults } from './ExportResults';
import { KeyLogger } from './KeyLogger';
import { LabSetup } from './LabSetup';
import { PhraseRunner } from './PhraseRunner';
import { SpeakPanel } from './SpeakPanel';
import { SummaryTable } from './SummaryTable';
import { useCapabilities, type Capabilities } from './useCapabilities';
import { useHandsFree } from './useHandsFree';
import { useVoiceLab, type VoiceLab } from './useVoiceLab';
import { useWidgetListen } from './useWidgetListen';

interface Props {
  /** The baby "Speak" logs for (the selected one); without one only the guided test runs. */
  baby?: Baby;
  /** Test seam and the /dev preview: scripted engines instead of the phone's. */
  platform?: SpeechPlatform;
  /** Test seam for the export. */
  save?: (file: Blob, name: string) => Promise<boolean>;
}

type Mode = 'try' | 'guided' | 'wake';

/**
 * The guided wake test, the listen-only counters and their report (docs/design/51-wake-word.md section 6, task T5):
 * its chunk only in builds with VITE_WAKE_WORD (none today), and its mode only inside the Android app.
 */
const WakeLab =
  import.meta.env.VITE_WAKE_WORD === 'true' ? lazy(() => import('../wakeWord/WakeLab')) : null;
const wakeHere = () => WakeLab !== null && isNativeApp() && nativePlatform() === 'android';

const modes = (): readonly Mode[] => (wakeHere() ? ['try', 'guided', 'wake'] : ['try', 'guided']);

/** The phone said it cannot recognise this language on the device: the test cannot run (no fallback). */
function NoOnDevice({ capabilities }: { capabilities: Capabilities }) {
  const { t } = useTranslation();
  const { state } = capabilities;
  if (state.status !== 'ready' || state.value.onDeviceAvailable !== false) return null;
  return <Alert severity="warning">{t('voiceLab.noOnDevice')}</Alert>;
}

/** What the phone reports and the key logger, folded away by default. */
function TechnicalDetails({ capabilities }: { capabilities: Capabilities }) {
  const { t } = useTranslation();
  return (
    <Accordion
      disableGutters
      slotProps={{ transition: { unmountOnExit: true } }}
      data-testid="voice-lab-technical"
    >
      <AccordionSummary expandIcon={<Icon name="expand" />} sx={{ minHeight: 56 }}>
        <Typography variant="subtitle1" component="h2">
          {t('voiceLab.technical')}
        </Typography>
      </AccordionSummary>
      <AccordionDetails>
        <Stack spacing={2}>
          <CapabilitiesBox capabilities={capabilities} />
          <KeyLogger />
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}

/** The guided test: the fixed test phrases one by one, the summary and the export. */
function GuidedTest({
  lab,
  capabilities,
  save,
}: {
  lab: VoiceLab;
  capabilities: Capabilities;
  save: Props['save'];
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={2} data-testid="voice-lab-guided">
      <Typography variant="body2">{t('voiceLab.guided.hint')}</Typography>
      <LabSetup lab={lab} />
      <PhraseRunner lab={lab} />
      <SummaryTable records={lab.records} />
      <ExportResults records={lab.records} capabilities={capabilities.known} save={save} />
    </Stack>
  );
}

/**
 * /lab/voice, the experimental hands-free page (docs/design/49b-hands-free-logging.md; 49a for the
 * guided test; behind VITE_VOICE_LAB and the person's opt-in, see VoiceLabRoute): "Speak" first, which
 * logs for the selected baby through the hands-free runner (the only writer), then the guided test of
 * design 49 section 7.3 and 7.4, which never writes. No transcript is kept or logged anywhere: results
 * live in this page's memory and, for the guided test only, the file the person exports. Opened by the iPhone lock
 * screen widget's Speak (`?listen=widget`, design 51 section 18.11), it listens for one command at once, as Speak.
 */
export default function VoiceLabPage({ baby, platform, save }: Props) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [speech] = useState(() => platform ?? speechPlatform());
  const lab = useVoiceLab(speech, locale);
  const handsFree = useHandsFree(lab, baby);
  const capabilities = useCapabilities(speech, lab.settings.locale);
  const [mode, setMode] = useState<Mode>('try');
  useWidgetListen(() => {
    setMode('try');
    void handsFree.speakOnce();
  });
  return (
    <Stack spacing={2} sx={{ pb: 2 }} data-testid="voice-lab">
      <Stack spacing={0.5}>
        <Typography variant="h5" component="h1">
          {t('voiceLab.title')}
        </Typography>
        {baby && (
          <Typography sx={{ fontWeight: 600 }}>
            {t('voiceLab.recorded', { name: babyShownName(baby) })}
          </Typography>
        )}
        <Typography variant="body2" color="text.secondary">
          {t('voiceLab.intro')}
        </Typography>
      </Stack>
      <NoOnDevice capabilities={capabilities} />
      <SegmentedControl<Mode>
        aria-label={t('voiceLab.modes.label')}
        value={mode}
        disabled={lab.speaking !== null}
        options={modes().map((value) => ({ value, label: t(`voiceLab.modes.${value}`) }))}
        onChange={(next) => next && setMode(next)}
      />
      {mode === 'wake' && WakeLab ? (
        <Suspense fallback={null}>
          <WakeLab />
        </Suspense>
      ) : mode === 'try' ? (
        baby ? (
          <SpeakPanel lab={lab} handsFree={handsFree} />
        ) : (
          <Alert severity="info">{t('settings.createBabyFirst')}</Alert>
        )
      ) : (
        <GuidedTest lab={lab} capabilities={capabilities} save={save} />
      )}
      <TechnicalDetails capabilities={capabilities} />
    </Stack>
  );
}
