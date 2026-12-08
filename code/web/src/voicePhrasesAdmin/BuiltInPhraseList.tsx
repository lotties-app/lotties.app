import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Chip,
  Stack,
  Typography,
} from '@mui/material';
import { Icon } from '../ui/Icon';
import type { PhraseIntent } from '../voice/phrases/phraseIntents';
import { builtInPhrases, matchesSearch, type BuiltInGroup } from './builtInPhrases';
import { commandSummary } from './phraseTexts';
import type { PhraseLanguage, Slots } from './voicePhrasesApi';

interface GroupProps {
  group: BuiltInGroup;
  phrases: readonly string[];
  language: PhraseLanguage;
  defaultExpanded: boolean;
  onAdd: (intent: PhraseIntent, slots: Slots) => void;
}

function BuiltInGroupRow({ group, phrases, language, defaultExpanded, onAdd }: GroupProps) {
  const { t } = useTranslation();
  const summary = commandSummary(group.intent, group.slots, language);
  const id = `builtin-${language}-${group.key.replace(/[^a-z0-9_-]/gi, '-')}`;
  return (
    <Accordion
      variant="outlined"
      disableGutters
      defaultExpanded={defaultExpanded}
      slotProps={{ transition: { unmountOnExit: true } }}
      data-testid={`builtin-group-${group.key}`}
    >
      <AccordionSummary
        expandIcon={<Icon name="expand" />}
        aria-controls={`${id}-content`}
        id={`${id}-header`}
        sx={{ minHeight: 48 }}
      >
        <Stack
          direction="row"
          spacing={1}
          sx={{ alignItems: 'center', minWidth: 0, flexWrap: 'wrap' }}
        >
          <Icon name="lock" size={16} label={t('voicePhrasesAdmin.builtIn.locked')} />
          <Typography component="span" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>
            {summary}
          </Typography>
          <Chip
            size="small"
            variant="outlined"
            label={t('voicePhrasesAdmin.list.count', { count: phrases.length })}
          />
        </Stack>
      </AccordionSummary>
      <AccordionDetails id={`${id}-content`}>
        <Stack spacing={1.5}>
          <Box component="ul" lang={language} sx={{ m: 0, pl: 2.5 }}>
            {phrases.map((phrase) => (
              <Typography component="li" key={phrase} sx={{ overflowWrap: 'anywhere' }}>
                {phrase}
              </Typography>
            ))}
          </Box>
          <Box>
            <Button
              variant="outlined"
              startIcon={<Icon name="add" size={20} />}
              onClick={() => onAdd(group.intent, { ...group.slots })}
              aria-label={t('voicePhrasesAdmin.builtIn.addTo', { command: summary })}
              sx={{ minHeight: 44 }}
            >
              {t('voicePhrasesAdmin.list.add')}
            </Button>
          </Box>
        </Stack>
      </AccordionDetails>
    </Accordion>
  );
}

interface Props {
  language: PhraseLanguage;
  /** The search text; groups and phrases that do not hold it are left out. */
  query: string;
  /** Opens the add dialog with this command and fixed values. */
  onAdd: (intent: PhraseIntent, slots: Slots) => void;
}

/**
 * The built-in phrases of a language (builtInPhrases.ts), read only: grouped by command, collapsed unless a search is
 * running, each group with "Add a phrase" for its command. Nothing here can be edited, removed or trusted.
 */
export function BuiltInPhraseList({ language, query, onAdd }: Props) {
  const { t } = useTranslation();
  const groups = useMemo(() => builtInPhrases(language), [language]);
  const searching = query.trim() !== '';
  const shown = groups
    .map((group) => ({
      group,
      phrases: group.phrases.filter((phrase) => matchesSearch(phrase, query)),
    }))
    .filter(({ phrases }) => phrases.length > 0);
  const total = shown.reduce((sum, { phrases }) => sum + phrases.length, 0);
  return (
    <Box component="section" aria-labelledby="phrases-builtin" data-testid="builtin-phrases">
      <Typography
        component="h2"
        variant="h6"
        id="phrases-builtin"
        sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}
      >
        <Icon name="lock" size={20} />
        {t('voicePhrasesAdmin.builtIn.title')}{' '}
        <Typography component="span" color="text.secondary">
          {t('voicePhrasesAdmin.list.count', { count: total })}
        </Typography>
      </Typography>
      <Typography variant="body2" color="text.secondary" sx={{ mb: 1.5 }}>
        {t('voicePhrasesAdmin.builtIn.help')}
      </Typography>
      {shown.length === 0 && (
        <Typography color="text.secondary">{t('voicePhrasesAdmin.builtIn.noMatch')}</Typography>
      )}
      {/* Remounted when a search starts or ends: groups open while searching, collapsed otherwise. */}
      <Stack spacing={1} key={searching ? 'search' : 'all'}>
        {shown.map(({ group, phrases }) => (
          <BuiltInGroupRow
            key={group.key}
            group={group}
            phrases={phrases}
            language={language}
            defaultExpanded={searching}
            onAdd={onAdd}
          />
        ))}
      </Stack>
    </Box>
  );
}
