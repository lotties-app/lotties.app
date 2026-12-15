import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Before any import below runs: this file is a build with the voice test (VITE_VOICE_LAB=true).
vi.hoisted(() => {
  vi.stubEnv('VITE_VOICE_LAB', 'true');
});

// Sign-out in the phone app also deletes a shared voice check report from the cache. That import loads the real Capacitor
// plugins, which replace this file's fake `Capacitor` global (the phone-app group would turn into a browser's): the file
// deletion has its own test (session/deviceState.reportFile.test.ts).
vi.mock('../voiceCheck/voiceCheckShare', async (original) => ({
  ...(await original<typeof import('../voiceCheck/voiceCheckShare')>()),
  deleteCheckReportFiles: async () => undefined,
}));

import { AppRoutes } from '../AppRoutes';
import type { BabyRoutineDb } from '../db/database';
import { setSpeechPluginForTests, type LottiesSpeechPlugin } from '../platform/speech';
import { clearAccountDeviceState } from '../session/deviceState';
import {
  readVoiceTestOptIn,
  readVoiceTestOptInChanged,
  writeVoiceTestOptIn,
} from '../settings/voiceTestOptIn';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { voiceLabEnabled } from './featureFlag';

/*
 * A build with hands-free (docs/design/49b-hands-free-logging.md section 6; 49a section 0): offered only
 * inside the phone app, off until the person turns it on in Settings > Experimental (after the
 * explainer of this version: an opt-in of the first, logging-free test does not carry over), and the
 * phone's permission is never asked by the switch: only a tap to speak inside it could ask. Once on,
 * Now has a button to it; off, Now looks as before.
 */

type Scope = { Capacitor?: unknown };
let db: BabyRoutineDb;
let pluginCalls: string[];

function fakePlugin(): LottiesSpeechPlugin {
  const call = (name: string) => {
    pluginCalls.push(name);
  };
  return {
    async capabilities() {
      call('capabilities');
      return {
        osVersion: '15 (API 35)',
        recognitionAvailable: true,
        onDeviceAvailable: true,
        languageInstalled: true,
        canDownload: false,
        biasing: true,
        microphonePermission: 'prompt',
        speechPermission: 'not_needed',
      };
    },
    async listenOnce() {
      call('listenOnce');
      return new Promise(() => undefined);
    },
    async cancel() {
      call('cancel');
    },
    async downloadModel() {
      call('downloadModel');
      return { status: 'unsupported' };
    },
    async addListener() {
      call('addListener');
      return { remove: async () => undefined };
    },
  };
}

function insideTheApp(native: boolean) {
  (globalThis as Scope).Capacitor = native
    ? { isNativePlatform: () => true, getPlatform: () => 'android' }
    : undefined;
}

beforeEach(async () => {
  db = testDatabase();
  pluginCalls = [];
  setSpeechPluginForTests(fakePlugin());
  writeVoiceTestOptIn(false);
  await seedBaby(db);
});

afterEach(async () => {
  await settleSync();
  await db.delete();
  delete (globalThis as Scope).Capacitor;
  setSpeechPluginForTests(null);
  writeVoiceTestOptIn(false);
});

afterAll(() => {
  vi.unstubAllEnvs();
});

const experimental = () => screen.findByRole('button', { name: 'Experimental' });

describe('a build with the voice test, in a browser', () => {
  it('has no Experimental group, and /lab/voice goes back to Settings without starting anything', async () => {
    expect(voiceLabEnabled()).toBe(true);
    insideTheApp(false);
    writeVoiceTestOptIn(true);
    const settings = renderWithDb(db, <AppRoutes />, { route: '/settings' });
    expect(await screen.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Experimental' })).toBeNull();
    settings.unmount();

    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    expect(await screen.findByRole('heading', { name: 'Settings', level: 1 })).toBeTruthy();
    expect(screen.queryByTestId('voice-lab')).toBeNull();
    expect(pluginCalls).toEqual([]);
  });
});

describe('a build with the voice test, inside the phone app', () => {
  beforeEach(() => insideTheApp(true));

  it('is off by default: no button to the test, and /lab/voice goes back to Settings', async () => {
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    const group = await experimental();
    expect(group.getAttribute('aria-expanded')).toBe('true');
    const row = screen.getByRole('switch', { name: /Hands-free \(experimental\)/ });
    expect(row.getAttribute('aria-checked')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Open hands-free' })).toBeNull();
    expect(screen.queryByTestId('voice-lab')).toBeNull();
    expect(pluginCalls).toEqual([]);
  });

  it('explains before turning on, asks for no permission, then opens the test', async () => {
    const settings = renderWithDb(db, <AppRoutes />, { route: '/settings#experimental' });
    await experimental();
    fireEvent.click(screen.getByRole('switch', { name: /Hands-free \(experimental\)/ }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Turn on hands-free?' }));
    expect(dialog.getByText(/logs it at once for the baby on screen/)).toBeTruthy();
    expect(
      dialog.getByText(
        /pause or resume a running breastfeed, bottle or sleep, also one someone else started/,
      ),
    ).toBeTruthy();
    expect(dialog.getByText(/never changes anything else someone logged/)).toBeTruthy();
    expect(dialog.getByText(/never reverts a stop, a pause or a resume/)).toBeTruthy();
    expect(dialog.getByText(/within 60 minutes/)).toBeTruthy();
    expect(dialog.getByText(/The guided test logs nothing/)).toBeTruthy();
    expect(dialog.getByText(/only after you tap to speak/)).toBeTruthy();
    expect(dialog.getByText(/Lotties does not record or send the audio/)).toBeTruthy();
    expect(dialog.getByText(/turn it off at any time/)).toBeTruthy();

    fireEvent.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(readVoiceTestOptIn()).toBe(false);
    expect(screen.getByRole('switch', { name: /Hands-free/ }).getAttribute('aria-checked')).toBe(
      'false',
    );

    fireEvent.click(screen.getByRole('switch', { name: /Hands-free/ }));
    fireEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Turn on' }),
    );
    expect(readVoiceTestOptIn()).toBe(true);
    const link = await screen.findByRole('link', { name: 'Open hands-free' });
    expect(link.getAttribute('href')).toBe('/lab/voice');
    // Toggling never reached the speech plugin: the phone asks only at the first tap to speak.
    expect(pluginCalls).toEqual([]);
    settings.unmount();

    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    expect(
      await screen.findByRole('heading', { name: 'Hands-free (experimental)', level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByText('What you say is logged for Lia, marked “Added by Hands-free”.'),
    ).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Speak' }).getAttribute('aria-checked')).toBe('true');
    // Opening the page only asks what the phone can do (no permission prompt): nothing listens.
    expect(pluginCalls.filter((name) => name !== 'capabilities')).toEqual([]);
  });

  it('turning it off sends the open test back to Settings and drops what it held', async () => {
    writeVoiceTestOptIn(true);
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    await screen.findByTestId('voice-lab');
    act(() => writeVoiceTestOptIn(false));
    expect(await experimental()).toBeTruthy();
    expect(screen.queryByTestId('voice-lab')).toBeNull();
  });

  it('is part of the account: sign-out and another account start with it off', async () => {
    writeVoiceTestOptIn(true);
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    await screen.findByTestId('voice-lab');
    act(() => clearAccountDeviceState());
    expect(readVoiceTestOptIn()).toBe(false);
    expect(await experimental()).toBeTruthy();
    expect(screen.queryByTestId('voice-lab')).toBeNull();
  });

  it.each([
    ['the first version (it logged nothing)', 'on'],
    ['policy 19 (it only stopped others timers)', 'logs'],
  ])(
    'does not carry over an opt-in of %s: it reads off, says it changed, explains again',
    async (_, earlier) => {
      window.localStorage.setItem('lotties.voice-test.opt-in', earlier);
      expect(readVoiceTestOptIn()).toBe(false);
      expect(readVoiceTestOptInChanged()).toBe(true);
      renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
      await experimental();
      expect(
        screen.getByText(
          'Hands-free changed: it now logs entries and can pause and resume running timers, also ones someone else started. Turn it on again if you want to use it.',
        ),
      ).toBeTruthy();
      const row = screen.getByRole('switch', { name: /Hands-free \(experimental\)/ });
      expect(row.getAttribute('aria-checked')).toBe('false');
      fireEvent.click(row);
      const dialog = within(await screen.findByRole('dialog', { name: 'Turn on hands-free?' }));
      fireEvent.click(dialog.getByRole('button', { name: 'Turn on' }));
      expect(readVoiceTestOptIn()).toBe(true);
      expect(readVoiceTestOptInChanged()).toBe(false);
      expect(await screen.findByRole('link', { name: 'Open hands-free' })).toBeTruthy();
      expect(screen.queryByText(/Hands-free changed/)).toBeNull();
    },
  );

  it("sends the lock screen widget's Speak to Settings while it is off, saying why, and listens to nothing", async () => {
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice?listen=widget' });
    const group = await experimental();
    expect(group.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('speak-widget-needs-hands-free').textContent).toBe(
      'The Speak button of the lock screen widget uses hands-free. Turn it on here, then tap Speak on the widget again.',
    );
    expect(screen.queryByTestId('voice-lab')).toBeNull();
    expect(pluginCalls).toEqual([]);
  });

  it('says nothing about the widget when Settings was opened another way', async () => {
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice' });
    await experimental();
    expect(screen.queryByTestId('speak-widget-needs-hands-free')).toBeNull();
  });

  it("listens once at once when the widget's Speak opens it, and not again after", async () => {
    writeVoiceTestOptIn(true);
    renderWithDb(db, <AppRoutes />, { route: '/lab/voice?listen=widget' });
    await screen.findByTestId('voice-lab-listening');
    expect(pluginCalls.filter((name) => name === 'listenOnce')).toHaveLength(1);
    await settleSync();
    expect(pluginCalls.filter((name) => name === 'listenOnce')).toHaveLength(1);
  });

  it('puts a button to it on Now only once it is on', async () => {
    const off = renderWithDb(db, <AppRoutes />, { route: '/' });
    expect(await screen.findByRole('heading', { name: 'Now', level: 1 })).toBeTruthy();
    await settleSync();
    expect(screen.queryByTestId('hands-free-entry')).toBeNull();
    off.unmount();

    writeVoiceTestOptIn(true);
    renderWithDb(db, <AppRoutes />, { route: '/' });
    const entry = await screen.findByTestId('hands-free-entry');
    expect(entry.getAttribute('href')).toBe('/lab/voice');
    expect(entry.textContent).toBe('Hands-free');
    expect(pluginCalls).toEqual([]);
  });
});
