import { useContext, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useLiveQuery } from 'dexie-react-hooks';
import { Box, Paper, Stack, Typography } from '@mui/material';
import { DatabaseContext } from '../db/DatabaseContext';
import { catalogText } from '../i18n/catalog';
import { appliedPhrasesOf, readCachedPhraseDocument } from '../voice/phrases/phraseCache';
import { phraseLocaleOf, phraseShown, shownPhrases } from './alsoUnderstoodList';
import { PHRASE_INTENTS } from '../voice/phrases/phraseIntents';
import type { AppliedPhrase } from '../voice/phrases/phraseReading';

/**
 * "Also understood": the published phrases the phone keeps in its copy (never fetched here), for the UI language,
 * shown only when there are any. Without a local store (the public page) it renders nothing.
 */
export function AlsoUnderstood({ mode }: { mode: 'wake' | 'handsfree' }) {
  const db = useContext(DatabaseContext);
  const { t, i18n } = useTranslation();
  const headingId = useId();
  const locale = phraseLocaleOf(i18n.language);
  const document = useLiveQuery(
    () => (db ? readCachedPhraseDocument(db).catch(() => null) : Promise.resolve(null)),
    [db],
  );
  const applied = document ? appliedPhrasesOf(document, locale) : null;
  const entries = shownPhrases(applied?.entries ?? null, mode);
  if (entries.length === 0) return null;

  const commandOf = (entry: AppliedPhrase) =>
    [
      catalogText('voiceCommands', 'alsoUnderstood', 'intents', entry.intent) ?? entry.intent,
      ...Object.keys(PHRASE_INTENTS[entry.intent].slots).flatMap((slot) => {
        const value = entry.slots[slot];
        if (value == null) return [];
        return [catalogText('voiceCommands', 'alsoUnderstood', 'slots', slot, value) ?? value];
      }),
    ].join(' · ');

  return (
    <Stack spacing={1} component="section" aria-labelledby={headingId}>
      <Typography variant="h6" component="h2" id={headingId}>
        {t('voiceCommands.alsoUnderstood.title')}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {t('voiceCommands.alsoUnderstood.intro')}
      </Typography>
      {entries.map((entry) => (
        <Paper key={entry.id} variant="outlined" component="article" sx={{ p: 1.5 }}>
          <Typography variant="caption" color="text.secondary" component="p">
            {t('voiceCommands.alsoUnderstood.addedBy')}
          </Typography>
          <Typography sx={{ fontWeight: 600 }}>
            {phraseShown(entry.phrase, t('voiceCommands.alsoUnderstood.amount'))}
          </Typography>
          <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 1 }}>
            {t('voiceCommands.alsoUnderstood.does')}
          </Typography>
          <Typography variant="body2">{commandOf(entry)}</Typography>
          {mode === 'wake' && entry.writes && !entry.trusted ? (
            <Box sx={{ mt: 1 }}>
              <Typography variant="body2" sx={{ fontStyle: 'italic' }}>
                {t('voiceCommands.alsoUnderstood.asksFirst')}
              </Typography>
            </Box>
          ) : null}
        </Paper>
      ))}
    </Stack>
  );
}
