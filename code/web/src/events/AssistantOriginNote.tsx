import { useTranslation } from 'react-i18next';
import { Typography } from '@mui/material';
import type { BabyEvent } from '../db/models';
import { createdVia, updatedVia } from './assistantOrigin';

const ADDED_BY = {
  alexa: 'assistants.origin.addedByAlexa',
  siri: 'assistants.origin.addedBySiri',
  android: 'assistants.origin.addedByAndroid',
  handsfree: 'assistants.origin.addedByHandsFree',
  assistant: 'assistants.origin.addedByAssistant',
} as const;

const FINISHED_BY = {
  alexa: 'assistants.origin.finishedByAlexa',
  siri: 'assistants.origin.finishedBySiri',
  android: 'assistants.origin.finishedByAndroid',
  // Hands-free also pauses and resumes running timers: "Changed", true whether it stopped, paused or resumed.
  handsfree: 'assistants.origin.changedByHandsFree',
  assistant: 'assistants.origin.finishedByAssistant',
} as const;

/**
 * A quiet line when an assistant or the hands-free mode made or finished the entry ("Added by Alexa", "Added by
 * Hands-free", "Finished by an AI assistant"), or hands-free changed it ("Changed by Hands-free": it stopped, paused or
 * resumed a timer another origin made, so "Finished" would be wrong while it runs or after a person stopped it);
 * nothing for an entry made in the app. The command still ran as the
 * linked parent (hands-free: as the person on the phone).
 */
export function AssistantOriginNote({ event }: { event: Pick<BabyEvent, 'payload'> }) {
  const { t } = useTranslation();
  const created = createdVia(event);
  const updated = updatedVia(event);
  const text = created ? t(ADDED_BY[created]) : updated ? t(FINISHED_BY[updated]) : null;
  if (!text) return null;
  return (
    <Typography variant="caption" color="text.secondary" data-testid="assistant-origin">
      {text}
    </Typography>
  );
}
