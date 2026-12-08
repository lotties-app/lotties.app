import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Alert,
  Box,
  Button,
  Chip,
  IconButton,
  InputAdornment,
  Paper,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useApiClient } from '../api/ApiClientContext';
import { Icon } from '../ui/Icon';
import { SegmentedControl } from '../ui/form';
import { PHRASE_INTENTS, type PhraseIntent } from '../voice/phrases/phraseIntents';
import { BuiltInPhraseList } from './BuiltInPhraseList';
import { matchesSearch } from './builtInPhrases';
import type { BrowserCheck } from './browserCheck';
import { PhraseDialog } from './PhraseDialog';
import { adminErrorText, commandSummary, intentText, problemText } from './phraseTexts';
import { useVoicePhrasesRefresh } from './voicePhrasesQueries';
import {
  PHRASE_LANGUAGES,
  removeEntry,
  type Draft,
  type DraftEntry,
  type PhraseLanguage,
  type Slots,
} from './voicePhrasesApi';

/** Intents in the registry's order, then any key this build does not know. */
const INTENT_ORDER = Object.keys(PHRASE_INTENTS);
const intentRank = (intent: string) => {
  const at = INTENT_ORDER.indexOf(intent);
  return at < 0 ? INTENT_ORDER.length : at;
};

function groupByIntent(entries: readonly DraftEntry[]): [string, DraftEntry[]][] {
  const groups = new Map<string, DraftEntry[]>();
  for (const entry of entries)
    groups.set(entry.intent, [...(groups.get(entry.intent) ?? []), entry]);
  return [...groups.entries()].sort(([a], [b]) => intentRank(a) - intentRank(b));
}

interface RowProps {
  entry: DraftEntry;
  check: BrowserCheck | null;
  onEdit: () => void;
  onRemove: () => void;
  busy: boolean;
}

function PhraseRow({ entry, check, onEdit, onRemove, busy }: RowProps) {
  const { t } = useTranslation();
  const dropped = check?.dropped.find((d) => d.id === entry.id && d.language === entry.language);
  const unknown = check?.unknown.find((u) => u.entryId === entry.id);
  const writes = PHRASE_INTENTS[entry.intent as keyof typeof PHRASE_INTENTS]?.writes ?? false;
  return (
    <Paper
      variant="outlined"
      component="li"
      data-testid={`phrase-${entry.id}`}
      sx={{ listStyle: 'none', p: 1.5, display: 'flex', gap: 1, alignItems: 'flex-start' }}
    >
      <Box sx={{ flex: 1, minWidth: 0 }}>
        <Typography sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>{entry.phrase}</Typography>
        <Typography variant="body2" color="text.secondary">
          {commandSummary(entry.intent, entry.slots)}
        </Typography>
        <Stack direction="row" spacing={0.5} sx={{ mt: 0.5, flexWrap: 'wrap', rowGap: 0.5 }}>
          <Chip size="small" label={t(`voicePhrasesAdmin.states.${entry.state}`)} />
          {entry.trusted && (
            <Chip size="small" color="primary" label={t('voicePhrasesAdmin.states.trusted')} />
          )}
          {!entry.trusted && writes && (
            <Chip size="small" variant="outlined" label={t('voicePhrasesAdmin.states.asksFirst')} />
          )}
        </Stack>
        {dropped && (
          <Typography variant="body2" color="error" sx={{ mt: 0.5 }}>
            {t('voicePhrasesAdmin.list.dropped', { problem: problemText(dropped.code) })}
            {dropped.detail && (
              <Box
                component="span"
                sx={{ display: 'block', fontFamily: 'monospace', fontSize: '0.8rem' }}
              >
                {t('voicePhrasesAdmin.problems.detail', { detail: dropped.detail })}
              </Box>
            )}
          </Typography>
        )}
        {unknown && (
          <Typography variant="body2" color="warning.main" sx={{ mt: 0.5 }}>
            {t('voicePhrasesAdmin.list.unknownWords', { words: unknown.words.join(', ') })}
          </Typography>
        )}
      </Box>
      <IconButton
        onClick={onEdit}
        aria-label={t('voicePhrasesAdmin.list.edit', { phrase: entry.phrase })}
        sx={{ width: 44, height: 44 }}
      >
        <Icon name="edit" size={20} />
      </IconButton>
      <IconButton
        onClick={onRemove}
        disabled={busy}
        aria-label={t('voicePhrasesAdmin.list.remove', { phrase: entry.phrase })}
        sx={{ width: 44, height: 44 }}
      >
        <Icon name="delete" size={20} />
      </IconButton>
    </Paper>
  );
}

type Editing =
  | { mode: 'add'; preset?: { intent: PhraseIntent; slots: Slots } }
  | { mode: 'edit'; entry: DraftEntry }
  | null;

interface Props {
  draft: Draft;
  check: BrowserCheck | null;
  announce: (text: string) => void;
}

/**
 * The draft of one language at a time, grouped by command, with add, edit and remove, then the built-in phrases of
 * that language (read only), both filtered by one search.
 */
export function PhraseList({ draft, check, announce }: Props) {
  const { t } = useTranslation();
  const api = useApiClient();
  const refresh = useVoicePhrasesRefresh();
  const [language, setLanguage] = useState<PhraseLanguage>('pt-BR');
  const [editing, setEditing] = useState<Editing>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const inLanguage = draft.entries.filter((entry) => entry.language === language);
  const entries = inLanguage.filter((entry) => matchesSearch(entry.phrase, query));
  const removed = draft.removed.filter(
    (entry) => entry.language === language && matchesSearch(entry.phrase, query),
  );

  async function remove(entry: DraftEntry) {
    setBusy(entry.id);
    setFailure(null);
    try {
      await removeEntry(api, entry);
      announce(t('voicePhrasesAdmin.list.removed', { phrase: entry.phrase }));
    } catch (error) {
      setFailure(adminErrorText(error));
    } finally {
      setBusy(null);
      refresh();
    }
  }

  return (
    <Stack spacing={2}>
      <SegmentedControl<PhraseLanguage>
        value={language}
        onChange={(next) => next && setLanguage(next)}
        aria-label={t('voicePhrasesAdmin.languages.label')}
        options={PHRASE_LANGUAGES.map((value) => ({
          value,
          label: t(`voicePhrasesAdmin.languages.${value}`),
        }))}
      />
      <Typography variant="body2" color="text.secondary">
        {t('voicePhrasesAdmin.builtIn.explain')}
      </Typography>
      <Box component="form" role="search" onSubmit={(e) => e.preventDefault()}>
        <TextField
          type="search"
          fullWidth
          size="small"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          label={t('voicePhrasesAdmin.search.label')}
          autoComplete="off"
          slotProps={{
            htmlInput: { enterKeyHint: 'search', spellCheck: false },
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <Icon name="search" size={20} />
                </InputAdornment>
              ),
              endAdornment: searching ? (
                <InputAdornment position="end">
                  <IconButton
                    aria-label={t('voicePhrasesAdmin.search.clear')}
                    onClick={() => setQuery('')}
                    edge="end"
                    sx={{ width: 44, height: 44 }}
                  >
                    <Icon name="close" size={20} />
                  </IconButton>
                </InputAdornment>
              ) : undefined,
            },
          }}
        />
      </Box>
      <Stack
        direction="row"
        sx={{ alignItems: 'center', justifyContent: 'space-between', gap: 1, flexWrap: 'wrap' }}
      >
        <Typography component="h2" variant="h6">
          {t('voicePhrasesAdmin.list.title')}{' '}
          <Typography component="span" color="text.secondary">
            {t('voicePhrasesAdmin.list.count', { count: entries.length })}
          </Typography>
        </Typography>
        <Button
          variant="contained"
          startIcon={<Icon name="add" size={20} />}
          onClick={() => setEditing({ mode: 'add' })}
          sx={{ minHeight: 44 }}
        >
          {t('voicePhrasesAdmin.list.add')}
        </Button>
      </Stack>
      {failure && (
        <Alert severity="error" role="alert" onClose={() => setFailure(null)}>
          {failure}
        </Alert>
      )}
      {inLanguage.length === 0 && (
        <Typography color="text.secondary">{t('voicePhrasesAdmin.list.empty')}</Typography>
      )}
      {inLanguage.length > 0 && entries.length === 0 && (
        <Typography color="text.secondary">{t('voicePhrasesAdmin.search.noMatch')}</Typography>
      )}
      {groupByIntent(entries).map(([intent, group]) => (
        <Box component="section" key={intent} aria-labelledby={`intent-${intent}`}>
          <Typography component="h3" variant="subtitle2" id={`intent-${intent}`} sx={{ mb: 1 }}>
            {intentText(intent)}
          </Typography>
          <Stack component="ul" spacing={1} sx={{ p: 0, m: 0 }}>
            {group.map((entry) => (
              <PhraseRow
                key={entry.id}
                entry={entry}
                check={check}
                busy={busy === entry.id}
                onEdit={() => setEditing({ mode: 'edit', entry })}
                onRemove={() => void remove(entry)}
              />
            ))}
          </Stack>
        </Box>
      ))}
      {removed.length > 0 && (
        <Box component="section" aria-labelledby="phrases-removed">
          <Typography component="h3" variant="subtitle2" id="phrases-removed" sx={{ mb: 1 }}>
            {t('voicePhrasesAdmin.list.removedTitle')}
          </Typography>
          <Stack component="ul" spacing={0.5} sx={{ p: 0, m: 0 }}>
            {removed.map((entry) => (
              <Typography
                component="li"
                key={entry.id}
                sx={{ listStyle: 'none', textDecoration: 'line-through' }}
              >
                {entry.phrase}{' '}
                <Typography component="span" variant="body2" color="text.secondary">
                  {commandSummary(entry.intent, entry.slots)}
                </Typography>
              </Typography>
            ))}
          </Stack>
        </Box>
      )}
      <BuiltInPhraseList
        language={language}
        query={query}
        onAdd={(intent, slots) => setEditing({ mode: 'add', preset: { intent, slots } })}
      />
      {editing && (
        <PhraseDialog
          language={editing.mode === 'edit' ? (editing.entry.language as PhraseLanguage) : language}
          entry={editing.mode === 'edit' ? editing.entry : null}
          preset={editing.mode === 'add' ? editing.preset : undefined}
          onClose={() => setEditing(null)}
          onSaved={(text) => {
            setEditing(null);
            announce(text);
          }}
          onStale={(message) => {
            setEditing(null);
            setFailure(message);
          }}
        />
      )}
    </Stack>
  );
}
