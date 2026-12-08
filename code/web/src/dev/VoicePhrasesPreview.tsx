import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Box } from '@mui/material';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ApiClientContext } from '../api/ApiClientContext';
import { fakeApi } from '../test/fakeApi';
import { VoicePhrasesFrame } from '../voicePhrasesAdmin/VoicePhrasesAdminPage';
import { VoicePhrasesScreen } from '../voicePhrasesAdmin/VoicePhrasesScreen';
import { fakeVoicePhrasesServer } from '../voicePhrasesAdmin/voicePhrasesTestKit';
import { PreviewToolbar } from './PreviewToolbar';

/*
 * Developer-only (route `/dev/voice-phrases`, never in production builds): the voice phrases admin screen
 * (docs/design/53-voice-synonym-catalog.md section 6) over an in-memory admin API with synthetic phrases. `?state=`
 * admin (one published version), empty (nothing published yet), none (no voice admin role). No sign-in, no server; the
 * model word lists are the site's own files (a 404 in dev: "vocabulary not checked").
 */

const SCENARIOS = ['admin', 'empty', 'none'] as const;
type Scenario = (typeof SCENARIOS)[number];

function Scenario({ scenario }: { scenario: Scenario }) {
  const { t } = useTranslation();
  const [setup] = useState(() => {
    const server = fakeVoicePhrasesServer({ published: scenario === 'empty' ? [] : undefined });
    return {
      api: fakeApi(server.handler).api,
      queries: new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    };
  });
  return (
    <ApiClientContext value={setup.api}>
      <QueryClientProvider client={setup.queries}>
        <VoicePhrasesFrame>
          {scenario === 'none' ? (
            <Alert severity="info">{t('voicePhrasesAdmin.access.none')}</Alert>
          ) : (
            <VoicePhrasesScreen
              me={{ name: 'Vini', currentVersion: scenario === 'empty' ? 0 : 1 }}
            />
          )}
        </VoicePhrasesFrame>
      </QueryClientProvider>
    </ApiClientContext>
  );
}

/** Developer-only: the voice phrases admin with fixture data (route `/dev/voice-phrases?state=admin`). */
export default function VoicePhrasesPreview() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('state');
  const scenario: Scenario = SCENARIOS.find((s) => s === requested) ?? 'admin';
  return (
    <>
      <Scenario key={scenario} scenario={scenario} />
      <Box sx={{ maxWidth: 480, mx: 'auto', px: 2, pb: 2 }}>
        <PreviewToolbar
          scenarios={SCENARIOS}
          scenario={scenario}
          onScenario={(next) => setParams({ state: next }, { replace: true })}
        />
      </Box>
    </>
  );
}
