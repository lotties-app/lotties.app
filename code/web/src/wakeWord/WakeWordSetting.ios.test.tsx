import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import axe from 'axe-core';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsentContext, SIGNED_OUT_CONSENT, type ConsentApi } from '../consent/ConsentContext';
import type { BabyRoutineDb } from '../db/database';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { useTestLocale } from '../test/locale';
import { renderWithDb, settleSync } from '../test/renderApp';
import { nightPeriodKey } from '../theme/nightFeed';
import { NIGHT_FEED_STATE_STORAGE_KEY } from '../theme/nightFeedStorage';
import { THEME_STORAGE_KEY } from '../theme/themeStorage';
import { FakeIosWakePlatform, FakeWakePlatform } from './fakeWakePlatform';
import HandsFreeWakeHost from './HandsFreeWakeHost';
import { addLockedResults, readLockedResults } from './lockedResults';
import { settleWakeQueue } from './iosQueueHost';
import { resetDrainFailures } from './queueDrain';
import { wakeAccountKey } from './wakeHost';
import { clearWakeCycles, stopWakeWordAtSignOut } from './wakeSignOut';
import {
  clearWakeSettings,
  DEFAULT_WAKE_SETTINGS,
  readWakeSettings,
  writeWakeSettings,
} from './wakeSettings';
import WakeWordSetting from './WakeWordSetting';

/*
 * The wake word screens inside the iOS app (docs/design/51-wake-word.md section 17, P3) with a fake iOS service: the
 * iOS explainer, no notifications row, model or battery guide, "Ask before logging" (D6, default on, both platforms),
 * the night warning, the tones-only line, "Voice commands not logged" and its notice, the start that writes the
 * snapshot first, opt-out and sign-out on iOS, and axe in light, dark and night, en and pt-BR.
 */

let fake: FakeWakePlatform;
vi.mock('../platform/wakeWord', async (original) => ({
  ...(await original<typeof import('../platform/wakeWord')>()),
  wakeWordPlatform: () => fake,
}));
vi.mock('../platform/nativeShell', async (original) => ({
  ...(await original<typeof import('../platform/nativeShell')>()),
  capacitorShell: {
    onResume: async () => () => undefined,
    onPause: async () => () => undefined,
  },
}));

let db: BabyRoutineDb;
let key: string;
let recordOptional: ReturnType<typeof vi.fn>;

const consent = (): ConsentApi => ({
  ...SIGNED_OUT_CONSENT,
  status: 'accepted',
  recordOptional: recordOptional as unknown as ConsentApi['recordOptional'],
});

const ios = () => fake as FakeIosWakePlatform;

beforeEach(async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios' });
  db = testDatabase();
  key = wakeAccountKey(db.name);
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  fake = new FakeIosWakePlatform();
  recordOptional = vi.fn();
  resetDrainFailures();
  clearWakeSettings();
  writeVoiceTestOptIn(true);
});

afterEach(async () => {
  vi.unstubAllGlobals();
  writeVoiceTestOptIn(false);
  clearWakeSettings();
  await settleSync();
  await db.delete();
});

function renderScreens() {
  return renderWithDb(
    db,
    <ConsentContext value={consent()}>
      <HandsFreeWakeHost />
      <Routes>
        <Route path="/" element={<WakeWordSetting />} />
        <Route path="/settings" element={<p>Settings page</p>} />
      </Routes>
    </ConsentContext>,
  );
}

function optedIn(patch: Partial<typeof DEFAULT_WAKE_SETTINGS> = {}) {
  writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, ...patch });
}

const ROWS = (spokenAt: number) => [
  {
    id: 'r1',
    spokenAt,
    command: { kind: 'diaper', diaper: 'wet' } as const,
    verdict: 'changed' as const,
  },
  {
    id: 'r2',
    spokenAt: spokenAt - 60_000,
    command: { kind: 'bottle', amountMl: 120, content: 'formula' } as const,
    verdict: 'needs_confirmation' as const,
  },
];

describe('Listen for “Lotties” on the iPhone', () => {
  it('explains what differs on iOS before it turns on', async () => {
    renderScreens();
    const toggle = await screen.findByRole('switch', { name: /Listen for “Lotties”/ });
    expect(toggle.textContent).not.toContain('Android only');
    fireEvent.click(toggle);
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('microphone indicator');
    expect(dialog.textContent).toContain('answer after the beep');
    expect(dialog.textContent).toContain('nothing is downloaded');
    expect(dialog.textContent).not.toContain('notification');
    // M4: a queued command is checked against the log when Lotties opens: logged, or listed as not logged.
    expect(dialog.textContent).toContain('listed as not logged with the reason');
    expect(dialog.textContent).not.toContain('which then logs it');
    expect(dialog.textContent).not.toContain('right away');
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /listens all the time/ }));
    fireEvent.click(within(dialog).getByRole('checkbox', { name: /tell the people at home/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Turn on' }));
    await screen.findByTestId('wake-word-settings');
    expect(recordOptional).toHaveBeenCalledWith('wake_word', true);
    // The snapshot exists before the first start.
    await waitFor(() => expect(ios().snapshots.length).toBeGreaterThan(0));
  });

  it('shows no notifications row, no model download, no battery guide and no listen-only', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    expect(screen.getByText(/Microphone/)).toBeTruthy();
    expect(screen.queryByText(/Notifications/)).toBeNull();
    expect(screen.queryByText(/Speech model/)).toBeNull();
    expect(screen.queryByText('Battery')).toBeNull();
    expect(screen.queryByRole('switch', { name: /Listen only/ })).toBeNull();
    expect(screen.getByText(/deletes what it kept on this phone/).textContent).toContain(
      'the choices made here',
    );
  });

  it('asks before logging by default, says to answer after the beep, and saves the choice', async () => {
    optedIn();
    renderScreens();
    const policy = await screen.findByRole('switch', { name: /^Ask before logging/ });
    expect(policy.getAttribute('aria-checked')).toBe('true');
    expect(policy.textContent).toContain('Answer after the beep.');
    // Placed just before the night tones row.
    const night = screen.getByRole('switch', { name: /^Night: tones only/ });
    expect(policy.compareDocumentPosition(night) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(policy);
    expect(readWakeSettings(key).confirmEveryWrite).toBe(false);
    // iOS (M4): never "logged right away" without saying when it enters the log on this phone.
    expect(policy.textContent).not.toContain('right away');
    expect(policy.textContent).toContain('they enter the log when you open it');
    // The snapshot carries the policy (native reads it at the next command).
    await waitFor(() =>
      expect(ios().snapshots[ios().snapshots.length - 1]?.snapshot.confirmEveryWrite).toBe(false),
    );
  });

  it('warns that tones only logs nothing while the policy is on', async () => {
    optedIn({ night: true });
    renderScreens();
    expect(await screen.findByText(/tones-only mode logs nothing/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: /^Ask before logging/ }));
    await waitFor(() => expect(screen.queryByText(/tones-only mode logs nothing/)).toBeNull());
  });

  it('says nothing is logged in the state line when the phone has no offline voice and the policy is on', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    act(() => fake.running(key, 'en', { speech: 'tones_only' }));
    expect((await screen.findByTestId('wake-status')).textContent).toContain(
      'with “Ask before logging” on nothing is logged',
    );
  });

  it('shows the iOS pause and stop texts', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    act(() => fake.running(key, 'en', { phase: 'paused', reason: 'interrupted' }));
    expect((await screen.findByTestId('wake-status')).textContent).toContain('Siri');
    act(() =>
      fake.emitState({ phase: 'paused', reason: 'user', pausedUntil: Date.now() + 60_000 }),
    );
    expect(screen.getByTestId('wake-status').textContent).toContain('when you open the app');
    act(() => fake.emitState({ phase: 'confirming', reason: null }));
    expect(screen.getByTestId('wake-status').textContent).toContain('after the beep');
    act(() => fake.emitState({ phase: 'stopped', reason: 'core_problem' }));
    expect((await screen.findByTestId('wake-stop-notice')).textContent).toContain(
      'understands commands',
    );
  });

  it('shows the recogniser counters and the stall warning while listening (N1)', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    expect(screen.queryByTestId('wake-diagnostic')).toBeNull();
    act(() =>
      fake.running(key, 'en', {
        diagnostic: {
          sessionMs: 12_000,
          spotterFedMs: 4_000,
          lastSpotFeedAtMs: 4_200,
          spotArms: 1,
          audioFedMs: 9_000,
          audioChunks: 90,
          silentChunks: 0,
          inputPeakDb: -20,
          inputRmsDb: -35,
          spotterPartials: 2,
          spotterFinals: 1,
          rejectedWakes: 0,
          stalled: true,
          audioMode: 'default',
        },
      }),
    );
    expect((await screen.findByTestId('wake-diagnostic')).textContent).toContain(
      'fed 4 s of 9 s of audio; armed 1x',
    );
    expect(screen.getByTestId('wake-diagnostic-levels').textContent).toContain('peak -20 dBFS');
    // One read is not enough to call it stalled.
    expect(screen.queryByTestId('wake-diagnostic-stalled')).toBeNull();
    act(() => fake.emitState({ phase: 'stopped', reason: 'user', diagnostic: null }));
    await waitFor(() => expect(screen.queryByTestId('wake-diagnostic')).toBeNull());
  });

  it('says that an interruption paused listening and how many tries to resume failed (D8)', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    act(() => fake.running(key, 'en', { phase: 'paused', reason: 'interrupted', resumeTries: 0 }));
    expect((await screen.findByTestId('wake-status')).textContent).not.toContain('failed so far');
    act(() => fake.emitState({ resumeTries: 1 }));
    expect(screen.getByTestId('wake-status').textContent).toContain('interrupted it');
    expect(screen.getByTestId('wake-status').textContent).toContain(
      '1 try to resume failed so far',
    );
    act(() => fake.emitState({ resumeTries: 3 }));
    expect(screen.getByTestId('wake-status').textContent).toContain(
      '3 tries to resume failed so far',
    );
    // The settings screen's own state line says it too.
    expect(screen.getByTestId('wake-word-settings').textContent).toContain(
      '3 tries to resume failed',
    );
    // Once listening is back the tries are not shown.
    act(() => fake.emitState({ phase: 'listening', reason: null, resumeTries: 0 }));
    expect(screen.getByTestId('wake-status').textContent).not.toContain('failed so far');
  });

  it('offers "Beep when listening", off by default, sends it at the start and locks it while listening (T11)', async () => {
    optedIn();
    renderScreens();
    const beep = await screen.findByRole('switch', { name: /^Beep when listening/ });
    expect(beep.getAttribute('aria-checked')).toBe('false');
    expect(beep.textContent).toContain('the lock screen shows “Go ahead” instead');
    fireEvent.click(beep);
    expect(readWakeSettings(key).beepOnWake).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    expect(fake.starts[0]).toMatchObject({ beepOnWake: true });
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: /^Beep when listening/ })).toHaveProperty(
        'disabled',
        true,
      ),
    );
  });

  it('shows the voice quality while listening, with the download hint for the basic voice (D7)', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    expect(screen.queryByTestId('wake-voice-quality')).toBeNull();
    act(() => fake.running(key, 'en', { voiceQuality: 'default' }));
    const line = await screen.findByTestId('wake-voice-quality');
    expect(line.textContent).toContain('Voice: basic');
    expect(line.textContent).toContain('Accessibility > Spoken Content > Voices');
    act(() => fake.emitState({ voiceQuality: 'premium' }));
    await waitFor(() =>
      expect(screen.getByTestId('wake-voice-quality').textContent).toBe('Voice: premium'),
    );
    act(() => fake.emitState({ phase: 'stopped', reason: 'user' }));
    await waitFor(() => expect(screen.queryByTestId('wake-voice-quality')).toBeNull());
  });

  it('writes the snapshot before it starts, with the core grammar', async () => {
    optedIn();
    renderScreens();
    fireEvent.click(await screen.findByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    const calls = fake.calls.filter((call) => call === 'writeSnapshot' || call === 'start');
    expect(calls.slice(-2)).toEqual(['writeSnapshot', 'start']);
    expect(fake.starts[0]).toMatchObject({
      accountKey: key,
      listenOnly: false,
      commandEngine: 'auto',
    });
  });

  it('turns off: drains first, stops, deletes this account folder and the choices', async () => {
    optedIn();
    addLockedResults(key, ROWS(Date.now()));
    renderScreens();
    fireEvent.click(
      await screen.findByRole('button', { name: 'Turn listening off on this phone' }),
    );
    await waitFor(() => expect(ios().cleared).toEqual([key]));
    expect(ios().reads).toBeGreaterThan(0);
    const order = fake.calls.filter((c) => c === 'deleteModel' || c.startsWith('clearAccount'));
    expect(order).toEqual(['deleteModel', `clearAccount ${key}`]);
    expect(recordOptional).toHaveBeenCalledWith('wake_word', false);
    expect(readLockedResults(key)).toEqual([]);
    expect(readWakeSettings(key).optedIn).toBe(false);
  });
});

describe('Voice commands not logged', () => {
  it('renders nothing without rows', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    expect(screen.queryByTestId('wake-locked')).toBeNull();
  });

  it('lists what was said from the parsed command, when and why, and dismisses one or all', async () => {
    optedIn();
    addLockedResults(key, ROWS(new Date(2026, 10, 30, 3, 12).getTime()));
    renderScreens();
    const list = await screen.findByTestId('wake-locked');
    expect(within(list).getByText('Voice commands not logged')).toBeTruthy();
    expect(within(list).getByText(/not written to the log/)).toBeTruthy();
    expect(within(list).getByText('Diaper, wet')).toBeTruthy();
    expect(within(list).getByText('Bottle 120 ml, formula')).toBeTruthy();
    expect(within(list).getByText(/03:12: the log changed after it was said\./)).toBeTruthy();
    expect(within(list).getByText(/it needed a confirmation first\./)).toBeTruthy();
    fireEvent.click(within(list).getByRole('button', { name: 'Dismiss: Diaper, wet' }));
    await waitFor(() => expect(within(list).queryByText('Diaper, wet')).toBeNull());
    fireEvent.click(within(list).getByRole('button', { name: 'Dismiss all' }));
    await waitFor(() => expect(screen.queryByTestId('wake-locked')).toBeNull());
    expect(readLockedResults(key)).toEqual([]);
  });

  it('says how many commands a drain did not log, and View opens the wake word settings', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    const now = Date.now();
    // Two entries of an unreadable account are never listed; one spoken 49 hours ago is (expired).
    const { buildWakeSnapshot } = await import('../handsFree/wakeSnapshot');
    const { withTold } = await import('../test/handsFreeContexts');
    const file = await buildWakeSnapshot(db, {
      accountKey: key,
      baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
      consentOk: true,
      units: 'metric',
      confirmEveryWrite: false,
      nowMs: now,
    });
    const entries = withTold(file.slice!, [
      {
        id: '00000000-0000-4000-8000-000000000001',
        account: key,
        babyId: BABY_ID,
        spokenAt: now - 49 * 3_600_000,
        command: { kind: 'diaper', diaper: 'wet' },
        tier: 'A',
        confirmedAt: null,
        preOutcome: 'diaper_logged',
        asked: [],
        target: null,
        told: '',
      },
    ]);
    act(() => ios().enqueue(key, entries));
    expect(await screen.findByText('1 command was not logged')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'View' }));
    expect(await screen.findByText('Settings page')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText('1 command was not logged')).toBeNull());
  });
});

describe('sign-out on iOS', () => {
  it('opening the sign-out stops listening quietly (the count first settles the queue): no notice, no state line', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    act(() => fake.running(key, 'en'));
    await screen.findByTestId('wake-status');
    await act(async () => settleWakeQueue());
    expect(fake.stops).toEqual(['user']);
    await waitFor(() => expect(screen.queryByTestId('wake-status')).toBeNull());
    expect(screen.queryByTestId('wake-stop-notice')).toBeNull();
    // She cancelled: Start is there again.
    expect(screen.getByRole('button', { name: 'Start listening' })).toBeTruthy();
  });

  it('stops, deletes this account folder, then the last state', async () => {
    await stopWakeWordAtSignOut(db.name);
    expect(fake.calls).toEqual(['stop signed_out', `clearAccount ${key}`, 'deleteModel']);
  });

  it('deletes every cycle log when another account takes the phone (design 51 17.11)', async () => {
    ios().cycleFiles.set(key, '{}');
    await clearWakeCycles();
    expect(ios().cyclesCleared).toBe(1);
    expect(ios().cycleFiles.size).toBe(0);
    fake = new FakeWakePlatform();
    await expect(clearWakeCycles()).resolves.toBeUndefined();
  });
});

describe('the wake report on iOS (design 51 17.11)', () => {
  const cycle = (at: number) => ({
    wakeAt: at,
    heardAt: at + 50,
    endedAt: at + 9_000,
    phrase: 'lotis',
    confidence: 0.9,
    partial: false,
    screenLocked: true,
    listenOnly: false,
    night: false,
    voice: true,
    steps: [{ step: 'wake', ms: 0 }],
    tone: true,
    speech: 'words',
    heard: ['acaba de dormir'],
    result: 'text',
    rewakes: 0,
    decide: { kind: 'ask', code: 'sleep_started' },
    question: 'spoken',
    cue: 'played',
    answer: { text: '[unk]', reading: 'none', windowOpened: true },
    outcome: 'not_confirmed',
    code: 'none',
  });

  it('previews what was heard after each wake while no session runs, warns, and copies it', async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      optedIn();
      const at = Date.now() - 60_000;
      ios().cycleFiles.set(
        key,
        JSON.stringify({
          format: 'lotties-wake-cycles',
          version: 1,
          accountKey: key,
          cycles: [cycle(at)],
          diagnostic: {
            savedAt: at + 10_000,
            sessionId: 'secret-session',
            language: 'en',
            running: false,
            stopReason: 'user',
            listenOnly: false,
            night: false,
            counters: { wakes: 1, answer_none: 1 },
            spotter: { spotterFedMs: 1000 },
            stalled: false,
            audioMode: 'default',
          },
        }),
      );
      renderScreens();
      const panel = await screen.findByTestId('wake-report-panel');
      expect(within(panel).getByText('Wake report')).toBeTruthy();
      fireEvent.click(within(panel).getByRole('button', { name: 'Preview the report' }));
      const dialog = await screen.findByRole('dialog');
      const text = within(dialog).getByTestId('wake-report-preview').textContent ?? '';
      expect(text).toMatch(/^Lotties wake word report \(iPhone\)/);
      expect(text).toContain('heard "acaba de dormir"');
      expect(text).toContain('-> not_confirmed none');
      expect(text).toContain('counters: wakes 1, answer_none 1');
      expect(text).not.toContain(key);
      expect(text).not.toContain('secret-session');
      expect(
        within(dialog).getByText(/includes what the phone understood after each “Lotties”/),
      ).toBeTruthy();
      expect(fake.calls).toContain('readCycles');
      fireEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(text));
      expect(await within(dialog).findByText('Copied.')).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says so while a session only listens', async () => {
    optedIn();
    renderScreens();
    await screen.findByTestId('wake-word-settings');
    expect(screen.queryByTestId('wake-listen-only-active')).toBeNull();
    act(() => fake.running(key, 'en', { listenOnly: true }));
    expect((await screen.findByTestId('wake-listen-only-active')).textContent).toContain(
      'nothing is logged and nothing is said',
    );
    act(() => fake.emitState({ phase: 'stopped', reason: 'user' }));
    await waitFor(() => expect(screen.queryByTestId('wake-listen-only-active')).toBeNull());
  });

  it('turning off says the report log goes too', async () => {
    optedIn();
    renderScreens();
    expect((await screen.findByTestId('wake-word-settings')).textContent).toContain(
      'the wake report’s log',
    );
  });
});

describe('Ask before logging on Android', () => {
  it('is on by default and never mentions a beep', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android' });
    fake = new FakeWakePlatform();
    optedIn();
    renderScreens();
    const policy = await screen.findByRole('switch', { name: /^Ask before logging/ });
    expect(policy.getAttribute('aria-checked')).toBe('true');
    expect(policy.textContent).toContain('logs only after your “yes”');
    expect(policy.textContent).not.toContain('beep');
    expect(screen.queryByTestId('wake-locked')).toBeNull();
    // No Live Activity on Android: no beep setting, and the start never carries it.
    expect(screen.queryByRole('switch', { name: /^Beep when listening/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    expect(fake.starts[0]).not.toHaveProperty('beepOnWake');
  });
});

describe('accessibility (axe)', () => {
  async function violations() {
    const result = await axe.run(document.body, {
      runOnly: ['wcag2a', 'wcag2aa'],
      rules: { 'color-contrast': { enabled: false } },
    });
    return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(' | ')}`);
  }

  const cases = [
    ['light', 'en'],
    ['dark', 'en'],
    ['night', 'en'],
    ['light', 'pt-BR'],
    ['dark', 'pt-BR'],
    ['night', 'pt-BR'],
  ] as const;

  it.each(cases)(
    'the iOS settings, the list and the warning have none (%s, %s)',
    async (mode, locale) => {
      if (locale === 'pt-BR') await useTestLocale('pt-BR');
      if (mode === 'night') {
        window.localStorage.setItem(
          NIGHT_FEED_STATE_STORAGE_KEY,
          JSON.stringify({ override: { on: true, key: nightPeriodKey(new Date()) } }),
        );
      } else {
        window.localStorage.setItem(THEME_STORAGE_KEY, mode);
      }
      try {
        optedIn({ night: true });
        addLockedResults(key, ROWS(Date.now()));
        renderScreens();
        await screen.findByTestId('wake-locked');
        expect(
          screen.getByText(
            locale === 'pt-BR' ? 'Comandos de voz não anotados' : 'Voice commands not logged',
          ),
        ).toBeTruthy();
        expect(await violations()).toEqual([]);
      } finally {
        window.localStorage.removeItem(NIGHT_FEED_STATE_STORAGE_KEY);
        window.localStorage.removeItem(THEME_STORAGE_KEY);
        if (locale === 'pt-BR') await useTestLocale('en');
      }
    },
  );
});
