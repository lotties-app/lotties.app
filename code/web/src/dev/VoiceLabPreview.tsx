import { useEffect, useMemo, useState } from 'react';
import { Box } from '@mui/material';
import { useSearchParams } from 'react-router-dom';
import { dayKeyOf } from '../appointments/calendarModel';
import { createDatabase, type BabyRoutineDb } from '../db/database';
import { DatabaseProvider } from '../db/DatabaseProvider';
import type { Baby } from '../db/models';
import { rememberLastWrite } from '../handsFree/lastWrite';
import { addDays } from '../vaccines/vaccineStatus';
import { LAB_PHRASES } from '../voiceLab/labPhrases';
import VoiceLabPage from '../voiceLab/VoiceLabPage';
import { VoiceTestSection } from '../voiceLab/VoiceTestSetting';
import { fakeSpeech, type FakeReply, type FakeSpeechOptions } from '../voiceLab/fakeSpeech';
import { PREVIEW_BABY_ID, PREVIEW_TYPES } from './previewData';
import { PreviewToolbar } from './PreviewToolbar';

/*
 * Developer-only (route `/dev/voice-lab`, only in a dev server with VITE_VOICE_LAB=true): the hands-free
 * page over a scripted speech platform (no microphone, no plugin, no account) and a throw-away local
 * database with one baby, so "Speak" really logs there. `?state=run` hears one pt-BR bottle for the first
 * Speak, then each pt-BR test phrase in order (the third one misheard as 105 ml, right on its retry);
 * `speak` hears a bottle, a medicine, a diaper and "desfazer" twice; `hang` keeps listening until Cancel,
 * `no-device` is a phone without on-device pt-BR, `settings` is the Settings > Experimental group as the
 * phone app shows it (its switch writes this browser's opt-in); `&scheme=light|dark|night`.
 */

const SCENARIOS = ['run', 'speak', 'hang', 'no-device', 'settings'] as const;
type Scenario = (typeof SCENARIOS)[number];

const BABY: Baby = {
  id: PREVIEW_BABY_ID,
  name: 'Lia',
  birthDate: addDays(dayKeyOf(Date.now()), -82),
  role: 'Owner',
  userId: 'dev-me',
};

function optionsFor(scenario: Scenario): FakeSpeechOptions {
  if (scenario === 'hang') return { replies: ['hang'] };
  if (scenario === 'speak') {
    return {
      replies: [
        ['mamadeira de 120 ml'],
        ['dei o remédio'],
        ['fralda de xixi'],
        ['desfazer'],
        ['desfazer'],
      ],
    };
  }
  if (scenario === 'no-device') {
    return {
      replies: [{ error: 'on_device_unavailable' }],
      capabilities: {
        osVersion: '11 (API 30)',
        onDeviceAvailable: false,
        onDeviceReason: 'api_below_31',
        languageInstalled: null,
        languageDownloadable: null,
        languagePending: null,
        canDownload: false,
        biasing: false,
        microphone: 'prompt',
        speech: 'unknown',
      },
    };
  }
  // One Speak first; then the guided run: phrase 3 is misheard first, its retry hears it right.
  const replies: FakeReply[] = LAB_PHRASES['pt-BR'].flatMap((phrase, index): FakeReply[] =>
    index === 2
      ? [['mamadeira de cento e cinco mililitros', phrase.text], [phrase.text]]
      : [[phrase.text, `${phrase.text} a`]],
  );
  return { replies: [['mamadeira de 120 ml'], ...replies] };
}

async function seed(db: BabyRoutineDb) {
  await Promise.all([
    db.babies.clear(),
    db.eventTypes.clear(),
    db.events.clear(),
    db.outbox.clear(),
  ]);
  await db.babies.put(BABY);
  await db.eventTypes.bulkPut(PREVIEW_TYPES);
}

/** Developer-only: the hands-free page with scripted engines (`/dev/voice-lab?state=run`). */
export default function VoiceLabPreview() {
  const [params, setParams] = useSearchParams();
  const requested = params.get('state');
  const scenario: Scenario = SCENARIOS.find((s) => s === requested) ?? 'run';
  const platform = useMemo(() => fakeSpeech(optionsFor(scenario)), [scenario]);
  const [db] = useState(() => createDatabase('dev-voice-lab-preview'));
  const [ready, setReady] = useState<Scenario | null>(null);

  useEffect(() => {
    let live = true;
    void (async () => {
      await seed(db);
      rememberLastWrite(null);
      if (live) setReady(scenario);
    })();
    return () => {
      live = false;
    };
  }, [db, scenario]);

  return (
    <DatabaseProvider db={db}>
      <Box sx={{ bgcolor: 'background.default', color: 'text.primary', minHeight: '100dvh' }}>
        <Box component="main" sx={{ maxWidth: 480, mx: 'auto', px: 2, pt: 1, pb: 4 }}>
          {scenario === 'settings' ? (
            <VoiceTestSection expanded />
          ) : (
            ready === scenario && (
              <VoiceLabPage
                key={scenario}
                baby={BABY}
                platform={platform}
                save={async () => true}
              />
            )
          )}
          <PreviewToolbar
            scenarios={SCENARIOS}
            scenario={scenario}
            onScenario={(next) => setParams({ state: next }, { replace: true })}
          />
        </Box>
      </Box>
    </DatabaseProvider>
  );
}
