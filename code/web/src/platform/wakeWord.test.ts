import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  readConfirmation,
  readStatus,
  readUtterance,
  setWakePluginForTests,
  wakeErrorCode,
  wakeWordPlatform,
  type LottiesWakePlugin,
} from './wakeWord';
import type { WakeStartOptions } from './wakeWordTypes';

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
  it('exists only inside the Android app', () => {
    expect(wakeWordPlatform()).toBeNull();
    inApp('ios');
    expect(wakeWordPlatform()).toBeNull();
    inApp('android');
    expect(wakeWordPlatform()).not.toBeNull();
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
    fire('wakeConfirmation', { id: 'a', ...SESSION, token: 't', answer: 'yes', answerBy: 9000 });
    fire('wakeConfirmation', { id: 'a', ...SESSION, token: 't', answer: 'maybe' });
    fire('wakeConfirmation', {
      id: 'a',
      sessionId: 's',
      accountKey: 'other-acct',
      token: 't',
      answer: 'yes',
    });
    expect(utterances).toHaveLength(1);
    expect(confirmations).toEqual([
      { id: 'a', ...SESSION, token: 't', answer: 'yes', answerBy: 9000 },
    ]);
    await unsubscribe?.();
    expect(removed).toHaveBeenCalledTimes(2);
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
    expect(readUtterance(UTTERANCE)).toEqual({ ...UTTERANCE, confidences: [0.9, null] });
    expect(readUtterance({ ...UTTERANCE, engine: 'cloud' })).toBeNull();
    expect(readUtterance({ ...UTTERANCE, accountKey: '' })).toBeNull();
  });

  it('reads a stopped status with its reason and a missing word list', () => {
    expect(
      readStatus({
        available: true,
        phase: 'stopped',
        reason: 'model_problem',
        missingWords: ['lotes', 3],
        model: { state: 'problem', problem: 'checksum' },
      }),
    ).toMatchObject({
      phase: 'stopped',
      reason: 'model_problem',
      missingWords: ['lotes'],
      model: { state: 'problem', problem: 'checksum' },
    });
    expect(readStatus({ available: true, phase: 'listening', reason: 'user' }).reason).toBeNull();
    expect(readStatus(null).available).toBe(false);
  });

  it('gives a yes its deadline and nothing else one', () => {
    expect(readConfirmation({ id: 'a', ...SESSION, token: '', answer: 'no', answerBy: 9 })).toEqual(
      {
        id: 'a',
        ...SESSION,
        token: '',
        answer: 'no',
        answerBy: null,
      },
    );
  });

  it('maps unknown error codes to error', () => {
    expect(wakeErrorCode({ code: 'not_visible' })).toBe('not_visible');
    expect(wakeErrorCode({ code: 'EXOTIC' })).toBe('error');
    expect(wakeErrorCode(null)).toBe('error');
  });
});
