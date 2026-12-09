import { afterEach, describe, expect, it, vi } from 'vitest';
import { WAKE_LANGUAGES } from '../handsFree/wakeConfig';
import { wakeLanguageData } from '../handsFree/wakeLanguage';
import {
  readConfirmation,
  readModelProgress,
  readStatus,
  readUtterance,
  setWakePluginForTests,
  WAKE_PLATFORM_LANGUAGES,
  wakeErrorCode,
  wakeWordPlatform,
  type LottiesWakePlugin,
} from './wakeWord';
import type { WakeStartOptions, WakeStatus } from './wakeWordTypes';

/* The wake word contract (docs/design/51-wake-word.md "Contract (as built)"): the Android plugin only, checked input. */

type Listener = (event: Record<string, unknown>) => void;

function fakePlugin(overrides: Partial<LottiesWakePlugin> = {}) {
  const listeners = new Map<string, Listener[]>();
  const removed = vi.fn(async () => undefined);
  const plugin: LottiesWakePlugin = {
    status: vi.fn(async () => ({ available: true, phase: 'listening', since: 1000 })),
    checkPermissions: vi.fn(async () => ({ microphone: 'granted', notifications: 'prompt' })),
    requestPermissions: vi.fn(async () => ({ microphone: 'granted', notifications: 'granted' })),
    prepareModel: vi.fn(async () => ({
      state: 'ready',
      receivedBytes: 32453112,
      totalBytes: 32453112,
    })),
    deleteModel: vi.fn(async () => undefined),
    start: vi.fn(async () => ({ available: true, phase: 'starting' })),
    pause: vi.fn(async () => ({
      available: true,
      phase: 'paused',
      reason: 'user',
      pausedUntil: 5000,
    })),
    resume: vi.fn(async () => ({ available: true, phase: 'listening' })),
    stop: vi.fn(async () => ({ available: true, phase: 'stopped', reason: 'user' })),
    claim: vi.fn(async () => ({ granted: true })),
    answer: vi.fn(async () => ({ accepted: true })),
    lastStop: vi.fn(async () => ({ stoppedAt: 1700000000000, reason: 'reboot' })),
    clearLastStop: vi.fn(async () => undefined),
    addListener: vi.fn(async (name, listener) => {
      listeners.set(name, [...(listeners.get(name) ?? []), listener]);
      return { remove: removed };
    }),
    ...overrides,
  };
  const fire = (name: string, event: Record<string, unknown>) =>
    (listeners.get(name) ?? []).forEach((listener) => listener(event));
  return { plugin, removed, fire };
}

const inApp = (platform: 'android' | 'ios') =>
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => platform });

afterEach(() => {
  setWakePluginForTests(null);
  vi.unstubAllGlobals();
});

const SESSION = { sessionId: 'session-1', accountKey: 'acct-key-0001' };

const UTTERANCE = {
  id: '7c0e4f2e-8d1a-4a51-9a49-2f8a0f0f3b11',
  ...SESSION,
  language: 'pt-BR',
  spokenAt: 1700000000000,
  answerBy: 1700000003000,
  alternatives: ['marque uma mamadeira de 120', 'marque uma mamadeira de 20'],
  confidences: [0.9, -1],
  engine: 'system',
  audioPath: 'ours',
  wake: { phrase: 'lotes', confidence: 0.93 },
  paused: false,
  noisy: true,
  listenOnly: false,
};

describe('wake word platform', () => {
  it('exists only inside the apps (iOS: the WebKit platform, wakeWordIos.test.ts)', () => {
    expect(wakeWordPlatform()).toBeNull();
    inApp('ios');
    expect(wakeWordPlatform()).toMatchObject({ kind: 'ios' });
    inApp('android');
    expect(wakeWordPlatform()).not.toBeNull();
    expect(wakeWordPlatform()).not.toHaveProperty('kind');
  });

  it('reads the iOS reasons and keeps Android statuses without a queue', () => {
    expect(readStatus({ available: true, phase: 'paused', reason: 'interrupted' }).reason).toBe(
      'interrupted',
    );
    expect(readStatus({ available: true, phase: 'stopped', reason: 'core_problem' }).reason).toBe(
      'core_problem',
    );
    expect(readStatus({ available: true, phase: 'listening' })).not.toHaveProperty('queue');
    expect(readStatus({ available: true, phase: 'listening', queue: null }).queue).toBeNull();
    expect(wakeErrorCode({ code: 'core_problem' })).toBe('core_problem');
  });

  it('reads the failed resume tries (iOS only) and leaves Android statuses without them', () => {
    const base = { available: true, phase: 'paused', reason: 'interrupted' };
    expect(readStatus(base)).not.toHaveProperty('resumeTries');
    expect(readStatus({ ...base, resumeTries: 3 }).resumeTries).toBe(3);
    expect(readStatus({ ...base, resumeTries: 2.8 }).resumeTries).toBe(2);
    expect(readStatus({ ...base, resumeTries: -1 }).resumeTries).toBe(0);
    expect(readStatus({ ...base, resumeTries: 'many' }).resumeTries).toBe(0);
  });

  it('reads the iOS voice quality, beep setting and Live Activity only when sent and known', () => {
    const base = { available: true, phase: 'listening' };
    const android = readStatus(base);
    expect(android).not.toHaveProperty('voiceQuality');
    expect(android).not.toHaveProperty('beepOnWake');
    expect(android).not.toHaveProperty('liveActivity');
    expect(
      readStatus({ ...base, voiceQuality: 'premium', beepOnWake: false, liveActivity: 'disabled' }),
    ).toMatchObject({ voiceQuality: 'premium', beepOnWake: false, liveActivity: 'disabled' });
    const odd = readStatus({ ...base, voiceQuality: 'Luciana', beepOnWake: 1, liveActivity: 'x' });
    expect(odd).not.toHaveProperty('voiceQuality');
    expect(odd).not.toHaveProperty('beepOnWake');
    expect(odd).not.toHaveProperty('liveActivity');
  });

  it('answers unavailable (off) when the build has no plugin', async () => {
    inApp('android');
    const { plugin } = fakePlugin({
      status: vi.fn(async () =>
        Promise.reject(Object.assign(new Error('not implemented'), { code: 'UNIMPLEMENTED' })),
      ),
    });
    setWakePluginForTests(plugin);
    await expect(wakeWordPlatform()?.status()).resolves.toMatchObject({
      available: false,
      phase: 'off',
    });
  });

  it('passes the start options as they are and maps the errors', async () => {
    inApp('android');
    const { plugin } = fakePlugin({
      start: vi.fn(async () =>
        Promise.reject(Object.assign(new Error('x'), { code: 'command_engine_unavailable' })),
      ),
    });
    setWakePluginForTests(plugin);
    const options: WakeStartOptions = {
      language: 'pt-BR',
      locale: 'pt-BR',
      accountKey: 'acct-key-0001',
      limitHours: 12,
      night: false,
      listenOnly: false,
      commandEngine: 'auto',
      commandGrammar: null,
    };
    await expect(wakeWordPlatform()?.start(options)).rejects.toMatchObject({
      code: 'command_engine_unavailable',
    });
    expect(plugin.start).toHaveBeenCalledWith(options);
  });

  it('builds the start options of each language from its wake data (design 51 sections 3.6 and 16.5)', () => {
    const english = wakeLanguageData('en', ['pt-BR', 'en-GB']);
    const options: WakeStartOptions = {
      language: english.language,
      locale: english.recognizerTag,
      accountKey: 'acct-key-0001',
      limitHours: english.config.session.defaultLimitHours,
      night: false,
      listenOnly: false,
      commandEngine: 'auto',
      commandGrammar: english.commandGrammar,
    };
    expect(options).toMatchObject({ language: 'en', locale: 'en-GB' });
    expect(options.commandGrammar).toMatchObject({ language: 'en', model: english.model.name });
    const pt = wakeLanguageData('pt-BR', ['en-US']);
    expect([pt.language, pt.recognizerTag, pt.commandGrammar.language]).toEqual([
      'pt-BR',
      'pt-BR',
      'pt-BR',
    ]);
    // Never a bare "en": the phone's recogniser matches tags with a region.
    expect(wakeLanguageData('en', []).recognizerTag).toBe('en-US');
  });

  it('downloads and deletes the model of one language, or every model', async () => {
    inApp('android');
    const { plugin } = fakePlugin();
    setWakePluginForTests(plugin);
    const platform = wakeWordPlatform();
    await expect(platform?.prepareModel('https://lotties.app', 'en')).resolves.toMatchObject({
      state: 'ready',
    });
    expect(plugin.prepareModel).toHaveBeenCalledWith({
      origin: 'https://lotties.app',
      language: 'en',
    });
    await platform?.deleteModel('pt-BR');
    expect(plugin.deleteModel).toHaveBeenLastCalledWith({ language: 'pt-BR' });
    await platform?.deleteModel();
    expect(plugin.deleteModel).toHaveBeenLastCalledWith({});
  });

  it('claims, answers, stops with a reason and reads the last stop', async () => {
    inApp('android');
    const { plugin } = fakePlugin();
    setWakePluginForTests(plugin);
    const platform = wakeWordPlatform();
    await expect(platform?.claim({ id: 'abc', ...SESSION })).resolves.toBe(true);
    expect(plugin.claim).toHaveBeenCalledWith({ id: 'abc', ...SESSION });
    await expect(
      platform?.answer({ id: 'abc', kind: 'logged', speech: 'Anotado', ...SESSION }),
    ).resolves.toBe(true);
    await expect(platform?.stop('signed_out')).resolves.toMatchObject({
      phase: 'stopped',
      reason: 'user',
    });
    expect(plugin.stop).toHaveBeenCalledWith({ reason: 'signed_out' });
    await expect(platform?.lastStop()).resolves.toEqual({
      stoppedAt: 1700000000000,
      reason: 'reboot',
    });
    await expect(platform?.pause()).resolves.toMatchObject({
      phase: 'paused',
      reason: 'user',
      pausedUntil: 5000,
    });
  });

  it('fails closed: a claim or an answer that errors or times out is false', async () => {
    inApp('android');
    const { plugin } = fakePlugin({
      claim: vi.fn(async () => Promise.reject(new Error('bridge gone'))),
      answer: vi.fn(async () => Promise.reject(Object.assign(new Error('x'), { code: 'error' }))),
    });
    setWakePluginForTests(plugin);
    const platform = wakeWordPlatform();
    await expect(platform?.claim({ id: 'abc', ...SESSION })).resolves.toBe(false);
    await expect(platform?.answer({ id: 'abc', kind: 'ignored', ...SESSION })).resolves.toBe(false);
    vi.useFakeTimers();
    try {
      const { plugin: slow } = fakePlugin({
        claim: vi.fn(() => new Promise<never>(() => undefined)),
      });
      setWakePluginForTests(slow);
      const pending = wakeWordPlatform()?.claim({ id: 'abc', ...SESSION });
      await vi.advanceTimersByTimeAsync(9_000);
      await expect(pending).resolves.toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("delivers only well-formed events of the page's own account and removes its listeners", async () => {
    inApp('android');
    const { plugin, fire, removed } = fakePlugin();
    setWakePluginForTests(plugin);
    const utterances: unknown[] = [];
    const confirmations: unknown[] = [];
    const unsubscribe = await wakeWordPlatform()?.subscribe(
      {
        utterance: (u) => utterances.push(u),
        confirmation: (c) => confirmations.push(c),
      },
      SESSION.accountKey,
    );
    fire('wakeUtterance', UTTERANCE);
    fire('wakeUtterance', { ...UTTERANCE, id: '' });
    fire('wakeUtterance', { ...UTTERANCE, accountKey: 'another-account' });
    fire('wakeUtterance', { ...UTTERANCE, sessionId: undefined });
    fire('wakeUtterance', { ...UTTERANCE, language: 'es' });
    fire('wakeUtterance', { ...UTTERANCE, language: undefined });
    fire('wakeConfirmation', {
      id: 'a',
      ...SESSION,
      language: 'en',
      token: 't',
      answer: 'yes',
      answerBy: 9000,
    });
    fire('wakeConfirmation', { id: 'a', ...SESSION, language: 'en', token: 't', answer: 'maybe' });
    fire('wakeConfirmation', { id: 'a', ...SESSION, token: 't', answer: 'yes' });
    fire('wakeConfirmation', {
      id: 'a',
      sessionId: 's',
      accountKey: 'other-acct',
      language: 'en',
      token: 't',
      answer: 'yes',
    });
    expect(utterances).toHaveLength(1);
    expect(utterances[0]).toMatchObject({ language: 'pt-BR' });
    expect(confirmations).toEqual([
      { id: 'a', ...SESSION, language: 'en', token: 't', answer: 'yes', answerBy: 9000 },
    ]);
    await unsubscribe?.();
    expect(removed).toHaveBeenCalledTimes(2);
  });

  it("delivers only the page's own account's statuses, and statuses of no session", async () => {
    inApp('android');
    const { plugin, fire } = fakePlugin();
    setWakePluginForTests(plugin);
    const states: WakeStatus[] = [];
    const progress: unknown[] = [];
    await wakeWordPlatform()?.subscribe(
      { state: (s) => states.push(s), modelProgress: (p) => progress.push(p) },
      SESSION.accountKey,
    );
    const status = { available: true, phase: 'listening', language: 'en', ...SESSION };
    fire('wakeState', status);
    // Another account's session (an account switch that did not stop it): never shown as this page's.
    fire('wakeState', { ...status, accountKey: 'other-account-key' });
    fire('wakeState', {
      ...status,
      phase: 'stopped',
      reason: 'signed_out',
      accountKey: 'other-account-key',
    });
    // No session at all (off, nothing started): every account may see it.
    fire('wakeState', { available: true, phase: 'off', sessionId: null, accountKey: null });
    expect(states.map((s) => [s.phase, s.accountKey, s.language])).toEqual([
      ['listening', SESSION.accountKey, 'en'],
      ['off', null, null],
    ]);
    fire('wakeModelProgress', {
      language: 'en',
      state: 'downloading',
      receivedBytes: 10,
      totalBytes: 41205931,
    });
    fire('wakeModelProgress', { language: 'xx', state: 'downloading' });
    expect(progress).toEqual([
      {
        language: 'en',
        state: 'downloading',
        problem: null,
        receivedBytes: 10,
        totalBytes: 41205931,
      },
    ]);
  });

  it('delivers no status at all to a subscription without an account key', async () => {
    inApp('android');
    const { plugin, fire } = fakePlugin();
    setWakePluginForTests(plugin);
    const states: unknown[] = [];
    await wakeWordPlatform()?.subscribe({ state: (s) => states.push(s) }, '');
    fire('wakeState', { available: true, phase: 'off', accountKey: null });
    fire('wakeState', { available: true, phase: 'listening', accountKey: '' });
    expect(states).toEqual([]);
  });

  it('removes what it added and rejects with a wake error when listening fails', async () => {
    inApp('android');
    const removed = vi.fn(async () => undefined);
    let calls = 0;
    const { plugin } = fakePlugin({
      addListener: vi.fn(async () => {
        calls += 1;
        if (calls === 2) throw new Error('no listener');
        return { remove: removed };
      }),
    });
    setWakePluginForTests(plugin);
    await expect(
      wakeWordPlatform()?.subscribe(
        { state: () => undefined, utterance: () => undefined },
        SESSION.accountKey,
      ),
    ).rejects.toMatchObject({ name: 'WakeError', code: 'error' });
    expect(removed).toHaveBeenCalledTimes(1);
  });
});

describe('reading native payloads', () => {
  it('keeps an utterance and drops a confidence outside 0-1', () => {
    expect(readUtterance(UTTERANCE)).toEqual({
      ...UTTERANCE,
      confidences: [0.9, null],
      wake: { ...UTTERANCE.wake, partial: null },
    });
    expect(
      readUtterance({ ...UTTERANCE, wake: { ...UTTERANCE.wake, partial: true } })?.wake.partial,
    ).toBe(true);
    expect(readUtterance({ ...UTTERANCE, engine: 'cloud' })).toBeNull();
    expect(readUtterance({ ...UTTERANCE, accountKey: '' })).toBeNull();
    expect(readUtterance({ ...UTTERANCE, language: 'pt' })).toBeNull();
    expect(readUtterance({ ...UTTERANCE, language: 'en' })?.language).toBe('en');
  });

  it('knows the same wake languages as the wake data', () => {
    expect([...WAKE_PLATFORM_LANGUAGES]).toEqual([...WAKE_LANGUAGES]);
    expect(readModelProgress({ state: 'ready' })).toBeNull();
  });

  it("reads every language's model and the session's language", () => {
    const status = readStatus({
      available: true,
      phase: 'listening',
      language: 'pt-BR',
      ...SESSION,
      models: {
        'pt-BR': { state: 'ready', receivedBytes: 32453112, totalBytes: 32453112 },
        en: { state: 'downloading', receivedBytes: 5, totalBytes: 41205931 },
      },
    });
    expect(status.language).toBe('pt-BR');
    expect(status.models['pt-BR'].state).toBe('ready');
    expect(status.models.en).toEqual({
      state: 'downloading',
      problem: null,
      receivedBytes: 5,
      totalBytes: 41205931,
    });
    const partial = readStatus({ available: true, phase: 'off', language: 'fr', models: {} });
    expect(partial.language).toBeNull();
    expect(partial.models.en.state).toBe('absent');
    expect(readStatus(null).models['pt-BR'].state).toBe('absent');
  });

  it('reads the last wake and the meters, and drops what is not one (design 51 section 6.4)', () => {
    const status = readStatus({
      available: true,
      phase: 'listening',
      ...SESSION,
      lastWake: {
        phrase: 'lotes',
        confidence: 0.91,
        partial: true,
        at: 1700000000000,
        screenLocked: true,
      },
      meters: { cpuMs: 12345, batteryPercent: 81, charging: false, rejectedWakes: 3 },
    });
    expect(status.lastWake).toEqual({
      phrase: 'lotes',
      confidence: 0.91,
      partial: true,
      at: 1700000000000,
      screenLocked: true,
    });
    expect(status.meters).toEqual({
      cpuMs: 12345,
      batteryPercent: 81,
      charging: false,
      rejectedWakes: 3,
    });
    const older = readStatus({ available: true, phase: 'listening', ...SESSION });
    expect([older.lastWake, older.meters]).toEqual([null, null]);
    const broken = readStatus({
      available: true,
      phase: 'listening',
      lastWake: { phrase: '', confidence: 2, at: 0 },
      meters: { cpuMs: -1, batteryPercent: 140, charging: 'yes', rejectedWakes: 'x' },
    });
    expect(broken.lastWake).toBeNull();
    expect(broken.meters).toEqual({
      cpuMs: null,
      batteryPercent: null,
      charging: null,
      rejectedWakes: null,
    });
  });

  it('reads a stopped status with its reason and a missing word list', () => {
    expect(
      readStatus({
        available: true,
        phase: 'stopped',
        reason: 'model_problem',
        missingWords: ['lotes', 3],
        models: { 'pt-BR': { state: 'problem', problem: 'checksum' } },
      }),
    ).toMatchObject({
      phase: 'stopped',
      reason: 'model_problem',
      missingWords: ['lotes'],
      models: { 'pt-BR': { state: 'problem', problem: 'checksum' } },
    });
    expect(readStatus({ available: true, phase: 'listening', reason: 'user' }).reason).toBeNull();
    expect(readStatus(null).available).toBe(false);
  });

  it('gives a yes its deadline and nothing else one', () => {
    expect(
      readConfirmation({
        id: 'a',
        ...SESSION,
        language: 'pt-BR',
        token: '',
        answer: 'no',
        answerBy: 9,
      }),
    ).toEqual({
      id: 'a',
      ...SESSION,
      language: 'pt-BR',
      token: '',
      answer: 'no',
      answerBy: null,
    });
  });

  it('maps unknown error codes to error', () => {
    expect(wakeErrorCode({ code: 'not_visible' })).toBe('not_visible');
    expect(wakeErrorCode({ code: 'EXOTIC' })).toBe('error');
    expect(wakeErrorCode(null)).toBe('error');
  });
});
