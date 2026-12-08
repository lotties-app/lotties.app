import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import { isNativeApp, nativePlatform } from '../platform/nativeApp';
import { AlsoUnderstood } from './AlsoUnderstood';
import {
  commandsOf,
  defaultAssistant,
  shownAssistants,
  VOICE_TOPICS,
  type VoiceAssistant,
  type VoiceCommand,
  type VoiceTopic,
} from './voiceCommands';

const SAFETY = ['facts', 'cry', 'medication', 'names', 'undo', 'internet', 'baby'] as const;
/** Hands-free is not a remote assistant: its own notes (it logs offline, its undo removes). */
const HANDS_FREE_SAFETY = [
  'facts',
  'handsFreeStrict',
  'handsFreeMedication',
  'handsFreeScreen',
  'handsFreeUndo',
  'handsFreeOffline',
  'handsFreeExperimental',
] as const;

/** The hands-free tab: only in the phone app of a build with it (the inline flag keeps others free of it). */
const handsFreeHere = () => import.meta.env.VITE_VOICE_LAB === 'true' && isNativeApp();

/** The wake word tab: only in the Android or iPhone app of a build with VITE_WAKE_WORD (docs/design/51-wake-word.md). */
const wakeHere = () =>
  import.meta.env.VITE_WAKE_WORD === 'true' &&
  isNativeApp() &&
  (nativePlatform() === 'android' || nativePlatform() === 'ios');

/** The wake word mode's own notes: it listens all the time, some commands ask "yes", anyone is heard. */
const WAKE_SAFETY = [
  'facts',
  'wakeAlways',
  'wakeAnyone',
  'wakeYes',
  'wakeMedication',
  'wakeSpoken',
  'handsFreeUndo',
  'handsFreeOffline',
  'wakeExperimental',
] as const;

/**
 * Settings > Voice assistants > Voice commands (docs/VOICE-COMMANDS.md): what to say to Siri, Alexa
 * and Android (and, in the phone apps that have it, the experimental hands-free mode), what it does and
 * what the answer sounds like, grouped by topic. Static content any member can read; the tab of this
 * device's assistant opens first.
 */
export function VoiceCommandsScreen() {
  const { t } = useTranslation();
  const ids = useId();
  const [assistant, setAssistant] = useState<VoiceAssistant>(() =>
    defaultAssistant(nativePlatform()),
  );

  return (
    <Stack spacing={2}>
      <Typography color="text.secondary">{t('voiceCommands.intro')}</Typography>
      <Tabs
        value={assistant}
        onChange={(_, next: VoiceAssistant) => setAssistant(next)}
        aria-label={t('voiceCommands.tabsLabel')}
        variant="fullWidth"
      >
        {shownAssistants(handsFreeHere(), wakeHere()).map((id) => (
          <Tab
            key={id}
            value={id}
            id={`${ids}-${id}`}
            aria-controls={`${ids}-${id}-panel`}
            label={t(`voiceCommands.tabs.${id}`)}
            sx={{ minHeight: 48 }}
          />
        ))}
      </Tabs>
      <Stack
        spacing={2}
        role="tabpanel"
        id={`${ids}-${assistant}-panel`}
        aria-labelledby={`${ids}-${assistant}`}
      >
        <Alert severity="info">{t(`voiceCommands.status.${assistant}`)}</Alert>
        <Typography>{t(`voiceCommands.start.${assistant}`)}</Typography>
        {VOICE_TOPICS.map((topic) => (
          <TopicSection key={topic} assistant={assistant} topic={topic} />
        ))}
        {assistant === 'wake' || assistant === 'handsfree' ? (
          <AlsoUnderstood mode={assistant} />
        ) : null}
      </Stack>
      <Stack spacing={1} component="section" aria-labelledby={`${ids}-safety`}>
        <Typography variant="h6" component="h2" id={`${ids}-safety`}>
          {t('voiceCommands.safety.title')}
        </Typography>
        <Box component="ul" sx={{ m: 0, pl: 3 }}>
          {(assistant === 'handsfree'
            ? HANDS_FREE_SAFETY
            : assistant === 'wake'
              ? WAKE_SAFETY
              : SAFETY
          ).map((key) => (
            <Typography key={key} component="li" variant="body2" sx={{ mb: 0.5 }}>
              {t(`voiceCommands.safety.${key}`)}
            </Typography>
          ))}
        </Box>
      </Stack>
    </Stack>
  );
}

function TopicSection({ assistant, topic }: { assistant: VoiceAssistant; topic: VoiceTopic }) {
  const { t } = useTranslation();
  const headingId = useId();
  const commands = commandsOf(assistant, topic);
  if (commands.length === 0) return null;
  return (
    <Stack spacing={1} component="section" aria-labelledby={headingId}>
      <Typography variant="h6" component="h2" id={headingId}>
        {t(`voiceCommands.topics.${topic}`)}
      </Typography>
      {commands.map((command) => (
        <CommandCard
          key={command.say}
          command={command}
          phraseLabel={t(
            assistant === 'android' ? 'voiceCommands.labels.shortcut' : 'voiceCommands.labels.say',
          )}
        />
      ))}
    </Stack>
  );
}

function CommandCard({ command, phraseLabel }: { command: VoiceCommand; phraseLabel: string }) {
  const { t } = useTranslation();
  return (
    <Paper variant="outlined" component="article" sx={{ p: 1.5 }}>
      <Typography variant="caption" color="text.secondary" component="p">
        {phraseLabel}
      </Typography>
      <Typography sx={{ fontWeight: 600 }}>{t(`voiceCommands.say.${command.say}`)}</Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {t('voiceCommands.labels.does')}
      </Typography>
      <Typography variant="body2">{t(`voiceCommands.actions.${command.action}.does`)}</Typography>
      <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
        {t('voiceCommands.labels.answer')}
      </Typography>
      <Typography variant="body2" sx={{ fontStyle: 'italic' }}>
        {t(`voiceCommands.actions.${command.action}.answer`)}
      </Typography>
    </Paper>
  );
}
