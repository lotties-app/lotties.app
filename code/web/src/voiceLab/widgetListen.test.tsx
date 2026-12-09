import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import type { Baby } from '../db/models';
import { rememberLastWrite } from '../handsFree/lastWrite';
import type { SpeechPlatform } from '../platform/speechTypes';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { FakeWakePlatform } from '../wakeWord/fakeWakePlatform';
import { registerWakeController, WakeController } from '../wakeWord/wakeController';
import { fakeSpeech, type FakeReply, type FakeSpeech } from './fakeSpeech';
import VoiceLabPage from './VoiceLabPage';

/*
 * The iPhone lock screen widget's Speak (docs/design/51-wake-word.md section 18.11, T13) opens the hands-free page with
 * `?listen=widget`: it listens for one command at once, as Speak. In a build with the wake word, a running session of
 * this account pauses before the listen (never two listeners at once) and listens again after it, whatever happened:
 * a command, Cancel, the page closing. A session the person paused stays paused; one that does not pause keeps the
 * microphone and the page does not listen.
 */

let db: BabyRoutineDb;
let wake: FakeWakePlatform;
let controller: WakeController;

const BABY: Baby = {
  id: BABY_ID,
  name: 'Lia',
  birthDate: '2026-08-01',
  role: 'Owner',
  userId: 'me',
};

beforeEach(async () => {
  vi.stubEnv('VITE_WAKE_WORD', 'true');
  rememberLastWrite(null);
  db = testDatabase();
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  wake = new FakeWakePlatform();
  controller = new WakeController({
    platform: wake,
    db,
    app: () => ({ baby: null, consentOk: true, units: 'metric' }),
    modelOrigin: 'https://lotties.test',
    appLanguage: () => 'pt-BR',
    recordConsent: () => undefined,
  });
  registerWakeController(controller);
});

afterEach(async () => {
  registerWakeController(null);
  await controller.dispose();
  await settleSync();
  await db.delete();
  rememberLastWrite(null);
  vi.unstubAllEnvs();
});

/** The phone's speech engine, noting the wake session's phase at each listen. */
function speechNoting(
  replies: readonly FakeReply[],
  phases: string[],
): SpeechPlatform & FakeSpeech {
  const speech = fakeSpeech({ replies });
  return {
    ...speech,
    engine: () => {
      const engine = speech.engine();
      if (!engine) return null;
      return {
        ...engine,
        listen: (request, onState) => {
          phases.push(wake.state.phase);
          return engine.listen(request, onState);
        },
      };
    },
  };
}

function open(replies: readonly FakeReply[], route = '/lab/voice?listen=widget') {
  const phases: string[] = [];
  const platform = speechNoting(replies, phases);
  const view = renderWithDb(db, <VoiceLabPage baby={BABY} platform={platform} />, { route });
  return { phases, platform, view };
}

const pausesAndResumes = () => wake.calls.filter((call) => call === 'pause' || call === 'resume');
const liveEvents = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

describe("the lock screen widget's Speak", () => {
  it('listens once at once and logs what was said, as Speak', async () => {
    const { platform } = open([['wet diaper']]);
    expect(await screen.findByTestId('hands-free-outcome')).toBeTruthy();
    const events = await liveEvents();
    expect(events).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ via: 'handsfree' });
    await settleSync();
    expect(platform.calls).toHaveLength(1);
    expect(pausesAndResumes()).toEqual([]);
  });

  it('without the parameter nothing listens', async () => {
    const { platform } = open([['wet diaper']], '/lab/voice');
    expect(await screen.findByRole('button', { name: 'Tap to speak' })).toBeTruthy();
    await settleSync();
    expect(platform.calls).toHaveLength(0);
  });

  it('pauses a running wake session for the command and gives the microphone back', async () => {
    const sessionId = wake.running(controller.accountKey, 'pt-BR');
    const { phases } = open([['wet diaper']]);
    expect(await screen.findByTestId('hands-free-outcome')).toBeTruthy();
    await waitFor(() => expect(wake.state.phase).toBe('listening'));
    expect(phases).toEqual(['paused']);
    expect(wake.state).toMatchObject({ sessionId, reason: null, pausedUntil: null });
    expect(pausesAndResumes()).toEqual(['pause', 'resume']);
    expect(await liveEvents()).toHaveLength(1);
  });

  it('gives it back after Cancel', async () => {
    wake.running(controller.accountKey, 'pt-BR');
    const { phases } = open(['hang']);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(wake.state.phase).toBe('listening'));
    expect(phases).toEqual(['paused']);
    expect(pausesAndResumes()).toEqual(['pause', 'resume']);
    expect(await liveEvents()).toEqual([]);
  });

  it('gives it back when the page closes while it listens', async () => {
    wake.running(controller.accountKey, 'pt-BR');
    const { view } = open(['hang']);
    await screen.findByTestId('voice-lab-listening');
    expect(wake.state.phase).toBe('paused');
    view.unmount();
    await waitFor(() => expect(wake.state.phase).toBe('listening'));
    expect(pausesAndResumes()).toEqual(['pause', 'resume']);
  });

  it('gives it back when the app goes to the background while it listens', async () => {
    wake.running(controller.accountKey, 'pt-BR');
    open(['hang']);
    await screen.findByTestId('voice-lab-listening');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitFor(() => expect(wake.state.phase).toBe('listening'));
    visibility.mockRestore();
    expect(pausesAndResumes()).toEqual(['pause', 'resume']);
  });

  it('leaves a session the person paused as it is, and listens', async () => {
    wake.running(controller.accountKey, 'pt-BR');
    await wake.pause();
    const until = wake.state.pausedUntil;
    const { phases } = open([['wet diaper']]);
    expect(await screen.findByTestId('hands-free-outcome')).toBeTruthy();
    expect(phases).toEqual(['paused']);
    await settleSync();
    expect(wake.state).toMatchObject({ phase: 'paused', reason: 'user', pausedUntil: until });
    expect(pausesAndResumes()).toEqual(['pause']);
  });

  it('does not listen while a session that did not pause holds the microphone', async () => {
    wake.running(controller.accountKey, 'pt-BR');
    wake.pause = async () => {
      wake.calls.push('pause');
      return wake.state;
    };
    const { platform } = open([['wet diaper']]);
    await waitFor(() => expect(pausesAndResumes()).toEqual(['pause']));
    await settleSync();
    expect(platform.calls).toHaveLength(0);
    expect(wake.state.phase).toBe('listening');
    expect(await liveEvents()).toEqual([]);
  });

  it('waits to be in front before it listens', async () => {
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { platform } = open([['wet diaper']]);
    await settleSync();
    expect(platform.calls).toHaveLength(0);
    visibility.mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByTestId('hands-free-outcome')).toBeTruthy();
    expect(platform.calls).toHaveLength(1);
    visibility.mockRestore();
  });
});
