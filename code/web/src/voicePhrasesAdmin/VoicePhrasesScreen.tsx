import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box, Button, Skeleton, Stack, Tab, Tabs, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { useApiClient } from '../api/ApiClientContext';
import { SegmentedControl } from '../ui/form';
import { checkDraftInBrowser, type BrowserCheck } from './browserCheck';
import { HistoryPanel } from './HistoryPanel';
import { useModelWords } from './modelWords';
import { PhraseList } from './PhraseList';
import { PublishPanel } from './PublishPanel';
import { useScreenLanguage } from './screenLanguageContext';
import { TryPanel } from './TryPanel';
import { draftKey } from './voicePhrasesQueries';
import {
  fetchDraft,
  PHRASE_LANGUAGES,
  type Draft,
  type PhraseLanguage,
  type VoicePhrasesMe,
} from './voicePhrasesApi';

const TABS = ['phrases', 'try', 'publish', 'history'] as const;
type TabId = (typeof TABS)[number];

/** The browser check of the draft, once the model word lists are known (a 404 counts as known). */
function useBrowserCheck(draft: Draft | undefined): BrowserCheck | null {
  const { 'pt-BR': pt, en } = useModelWords();
  return useMemo(() => {
    if (!draft || pt === 'loading' || en === 'loading') return null;
    return checkDraftInBrowser(draft.draftSha256, draft.entries, { 'pt-BR': pt, en });
  }, [draft, pt, en]);
}

interface Props {
  me: VoicePhrasesMe;
}

/**
 * The voice phrases admin screen (docs/design/53-voice-synonym-catalog.md section 6): the draft per language, the try
 * box, publish with the browser and server checks, and the version history with republish and turn-off. One language
 * switch above the tabs picks the phrases (list, built-in, try) and the language the whole screen is shown in.
 */
export function VoicePhrasesScreen({ me }: Props) {
  const { t } = useTranslation();
  const api = useApiClient();
  const { choice, choose } = useScreenLanguage();
  const [tab, setTab] = useState<TabId>('phrases');
  const [status, setStatus] = useState<{ text: string; n: number }>({ text: '', n: 0 });
  const announce = (text: string) => setStatus((s) => ({ text, n: s.n + 1 }));
  const draft = useQuery({
    queryKey: draftKey,
    queryFn: ({ signal }) => fetchDraft(api, signal),
    retry: false,
    refetchOnWindowFocus: false,
  });
  const check = useBrowserCheck(draft.data);

  let content;
  if (draft.isPending && tab !== 'history') {
    content = (
      <Stack spacing={1.5} aria-busy="true" data-testid="voice-phrases-skeleton">
        <Skeleton variant="rounded" height={48} />
        <Skeleton variant="rounded" height={160} />
      </Stack>
    );
  } else if (draft.isError && tab !== 'history') {
    content = (
      <Alert
        severity="error"
        action={
          <Button color="inherit" onClick={() => void draft.refetch()} sx={{ minHeight: 44 }}>
            {t('voicePhrasesAdmin.retry')}
          </Button>
        }
      >
        {t('voicePhrasesAdmin.list.loadFailed')}
      </Alert>
    );
  } else if (tab === 'phrases' && draft.data) {
    content = <PhraseList draft={draft.data} check={check} announce={announce} />;
  } else if (tab === 'try' && draft.data) {
    content = <TryPanel check={check} />;
  } else if (tab === 'publish' && draft.data) {
    content = <PublishPanel draft={draft.data} check={check} announce={announce} />;
  } else {
    content = (
      <HistoryPanel
        currentVersion={draft.data?.currentVersion ?? me.currentVersion}
        announce={announce}
      />
    );
  }

  return (
    <Stack spacing={2}>
      <Typography color="text.secondary">{t('voicePhrasesAdmin.intro')}</Typography>
      <SegmentedControl<PhraseLanguage>
        value={choice}
        onChange={(next) => next && choose(next)}
        aria-label={t('voicePhrasesAdmin.languages.label')}
        options={PHRASE_LANGUAGES.map((value) => ({
          value,
          label: t(`voicePhrasesAdmin.languages.${value}`),
        }))}
      />
      <Tabs
        value={tab}
        onChange={(_, next: TabId) => setTab(next)}
        variant="scrollable"
        allowScrollButtonsMobile
        aria-label={t('voicePhrasesAdmin.tabs.label')}
        sx={{ borderBottom: 1, borderColor: 'divider' }}
      >
        {TABS.map((id) => (
          <Tab
            key={id}
            value={id}
            label={t(`voicePhrasesAdmin.tabs.${id}`)}
            id={`voice-phrases-tab-${id}`}
            aria-controls="voice-phrases-panel"
            sx={{ minHeight: 48 }}
          />
        ))}
      </Tabs>
      <Box role="status" aria-live="polite" data-testid="voice-phrases-live">
        {status.text && (
          <Alert
            key={status.n}
            severity="success"
            role="none"
            onClose={() => setStatus({ text: '', n: status.n })}
          >
            {status.text}
          </Alert>
        )}
      </Box>
      <Box
        id="voice-phrases-panel"
        role="tabpanel"
        aria-labelledby={`voice-phrases-tab-${tab}`}
        sx={{ minWidth: 0 }}
      >
        {content}
      </Box>
    </Stack>
  );
}
