import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { commandGrammar } from '../handsFree/commandGrammar';
import { WAKE_FILE_VERSION, WAKE_SNAPSHOT_FORMAT } from '../handsFree/wakeQueue';
import { wakeWordPlatform } from './wakeWord';
import { iosWakeErrorCode, readQueueChange, WAKE_EVENT } from './wakeWordIos';
import {
  isWakeQueuePlatform,
  WakeError,
  type IosWakeWordPlatform,
  type WakeSnapshotFile,
  type WakeStartOptions,
  type WakeStatus,
} from './wakeWordTypes';

/*
 * The iOS wake platform over the app's WebKit handler (docs/design/51-wake-word.md section 17.3.1 and 17.3.2): every
 * method's body and reply, `unavailable` from a build without the wake package, the error codes, the statuses of
 * another account dropped, the queue events, the start options iOS takes.
 */

type Reply = (body: Record<string, unknown>) => unknown;

const KEY = 'a0123456789abcdef0123456789abcdef01234567';
const OTHER = 'affffffffffffffffffffffffffffffffffffffff';

let posted: Record<string, unknown>[];
let replies: Record<string, Reply>;

const STATUS = {
  available: true,
  sessionId: 's1',
  accountKey: KEY,
  language: 'pt-BR',
  phase: 'listening',
  speech: 'offline_voice',
  models: { 'pt-BR': { state: 'ready', source: 'bundled', receivedBytes: 0, totalBytes: 1 } },
  queue: { count: 2, oldestSpokenAt: 1764561000000 },
};

function installHandler() {
  posted = [];
  replies = {};
  vi.stubGlobal('webkit', {
    messageHandlers: {
      lotties: {
        postMessage: vi.fn(async (body: Record<string, unknown>) => {
          posted.push(body);
          const reply = replies[body.method as string];
          if (!reply) throw new Error(`unavailable: no ${String(body.method)}`);
          return reply(body);
        }),
      },
    },
  });
}

function ios(): IosWakeWordPlatform {
  const platform = wakeWordPlatform();
  if (!isWakeQueuePlatform(platform)) throw new Error('not the iOS platform');
  return platform;
}

beforeEach(() => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios' });
  installHandler();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const START: WakeStartOptions = {
  language: 'pt-BR',
  locale: 'pt-BR',
  accountKey: KEY,
  limitHours: 12,
  night: false,
  listenOnly: false,
  commandEngine: 'auto',
  commandGrammar: commandGrammar('pt-BR'),
};

describe('the iOS wake platform', () => {
  it('is the platform inside the iOS app', () => {
    expect(isWakeQueuePlatform(wakeWordPlatform())).toBe(true);
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android' });
    expect(isWakeQueuePlatform(wakeWordPlatform())).toBe(false);
  });

  it('reads the status with the queue, the bundled model and the iOS reasons', async () => {
    replies.wakeStatus = () => STATUS;
    const status = await ios().status();
    expect(posted).toEqual([{ method: 'wakeStatus' }]);
    expect(status).toMatchObject({
      available: true,
      accountKey: KEY,
      phase: 'listening',
      queue: { count: 2, oldestSpokenAt: 1764561000000 },
    });
    expect(status.models['pt-BR']).toMatchObject({ state: 'ready', source: 'bundled' });
    replies.wakeStatus = () => ({ ...STATUS, phase: 'paused', reason: 'interrupted' });
    expect((await ios().status()).reason).toBe('interrupted');
    replies.wakeStatus = () => ({ ...STATUS, phase: 'stopped', reason: 'core_problem' });
    expect((await ios().status()).reason).toBe('core_problem');
  });

  it('reads the recogniser counters of a status tolerantly (N1) and none from an older build', async () => {
    replies.wakeStatus = () => STATUS;
    expect(await ios().status()).not.toHaveProperty('diagnostic');
    const diagnostic = {
      sessionMs: 20_000,
      spotterFedMs: 12_340,
      lastSpotFeedAtMs: 15_000,
      spotArms: 3,
      audioFedMs: 20_000,
      audioChunks: 200,
      silentChunks: 4,
      inputPeakDb: -23,
      inputRmsDb: -38,
      spotterPartials: 17,
      spotterFinals: 3,
      rejectedWakes: 1,
      stalled: true,
      audioMode: 'measurement',
    };
    replies.wakeStatus = () => ({ ...STATUS, diagnostic });
    expect((await ios().status()).diagnostic).toEqual(diagnostic);
    replies.wakeStatus = () => ({ ...STATUS, diagnostic: null });
    expect((await ios().status()).diagnostic).toBeNull();
    replies.wakeStatus = () => ({ ...STATUS, diagnostic: 'x' });
    expect((await ios().status()).diagnostic).toBeNull();
    // Wrong types and unknown codes fall back: counts to 0, no level and no last feed to null, the mode to null.
    replies.wakeStatus = () => ({
      ...STATUS,
      diagnostic: {
        spotterFedMs: -5,
        lastSpotFeedAtMs: 'soon',
        spotArms: 2.9,
        audioFedMs: null,
        inputPeakDb: 'loud',
        inputRmsDb: null,
        stalled: 'yes',
        audioMode: 'loud',
      },
    });
    expect((await ios().status()).diagnostic).toEqual({
      sessionMs: 0,
      spotterFedMs: 0,
      lastSpotFeedAtMs: null,
      spotArms: 2,
      audioFedMs: 0,
      audioChunks: 0,
      silentChunks: 0,
      inputPeakDb: null,
      inputRmsDb: null,
      spotterPartials: 0,
      spotterFinals: 0,
      rejectedWakes: 0,
      stalled: false,
      audioMode: null,
    });
    // Levels are whole dBFS between -90 and 0.
    replies.wakeStatus = () => ({
      ...STATUS,
      diagnostic: { inputPeakDb: 12, inputRmsDb: -140.4, lastSpotFeedAtMs: 0 },
    });
    expect((await ios().status()).diagnostic).toMatchObject({
      inputPeakDb: 0,
      inputRmsDb: -90,
      lastSpotFeedAtMs: 0,
    });
  });

  it('reads the stage 2, decision and answer counters of a diagnostic (F1), codes and counts only', async () => {
    const diagnostic = {
      sessionMs: 1,
      spotterFedMs: 1,
      spotArms: 1,
      audioFedMs: 1,
      audioChunks: 1,
      silentChunks: 0,
      spotterPartials: 0,
      spotterFinals: 0,
      rejectedWakes: 0,
      stalled: false,
      audioMode: 'default',
    };
    replies.wakeStatus = () => ({
      ...STATUS,
      diagnostic: {
        ...diagnostic,
        cycles: {
          wakes: 3,
          partial_unk_only: 2.7,
          'Not a code': 9,
          answer_yes: -1,
          decide_ask: 'x',
        },
      },
    });
    expect((await ios().status()).diagnostic?.cycles).toEqual({
      wakes: 3,
      partial_unk_only: 2,
      answer_yes: 0,
      decide_ask: 0,
    });
    replies.wakeStatus = () => ({ ...STATUS, diagnostic });
    expect((await ios().status()).diagnostic).not.toHaveProperty('cycles');
  });

  it('reads the cycle log of an account and deletes every one (design 51 17.11)', async () => {
    replies.wakeCycles = () => '{"format":"lotties-wake-cycles"}';
    replies.wakeClearCycles = () => 'ok';
    expect(await ios().readCycles(KEY)).toBe('{"format":"lotties-wake-cycles"}');
    await ios().clearCycles();
    expect(posted).toEqual([
      { method: 'wakeCycles', accountKey: KEY },
      { method: 'wakeClearCycles' },
    ]);
  });

  it('answers off when the build has no wake package (every wake method is unavailable)', async () => {
    await expect(ios().status()).resolves.toMatchObject({ available: false, phase: 'off' });
    await expect(ios().pause()).rejects.toMatchObject({ code: 'unavailable' });
    await expect(ios().writeSnapshot(KEY, {} as WakeSnapshotFile)).rejects.toMatchObject({
      code: 'unavailable',
    });
  });

  it('answers off without a WebKit handler at all', async () => {
    vi.stubGlobal('webkit', undefined);
    await expect(ios().status()).resolves.toMatchObject({ available: false });
    await expect(ios().readQueue(KEY)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('maps the error text to its code: the code before ": ", anything else error', async () => {
    expect(iosWakeErrorCode(new Error('not_visible: the app is not active'))).toBe('not_visible');
    expect(iosWakeErrorCode(new Error('core_problem: selfCheck'))).toBe('core_problem');
    expect(iosWakeErrorCode(new Error('invalid'))).toBe('invalid');
    expect(iosWakeErrorCode('microphone_denied: no')).toBe('microphone_denied');
    expect(iosWakeErrorCode(new Error('Something else: x'))).toBe('error');
    expect(iosWakeErrorCode(new Error('weird_code: x'))).toBe('error');
    replies.wakeStart = () => {
      throw new Error('model_absent: pt-BR');
    };
    await expect(ios().start(START)).rejects.toMatchObject({ code: 'model_absent' });
  });

  it('times out a call native never answers', async () => {
    vi.useFakeTimers();
    try {
      replies.wakePause = () => new Promise(() => undefined);
      const pending = ios().pause();
      const check = expect(pending).rejects.toMatchObject({ code: 'timeout' });
      await vi.advanceTimersByTimeAsync(8000);
      await check;
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends every method with its body', async () => {
    replies.wakePermissions = () => ({ microphone: 'granted', notifications: 'denied' });
    replies.wakeRequestPermissions = () => ({ microphone: 'denied' });
    replies.wakePrepareModel = () => ({ state: 'ready', source: 'bundled' });
    replies.wakeDeleteModel = () => 'ok';
    replies.wakeStart = () => ({ ...STATUS, phase: 'starting' });
    replies.wakeStop = () => ({ ...STATUS, phase: 'stopped', reason: 'user' });
    replies.wakePause = () => ({ ...STATUS, phase: 'paused', reason: 'user', pausedUntil: 9 });
    replies.wakeResume = () => STATUS;
    replies.wakeLastStop = () => ({ stoppedAt: 1764561000000, reason: 'killed' });
    replies.wakeClearLastStop = () => 'ok';
    replies.wakeWriteSnapshot = () => 'ok';
    replies.wakeReadQueue = () => '{"format":"lotties-wake-queue"}';
    replies.wakeAckQueue = () => 3;
    replies.wakeClearAccount = () => 'ok';
    replies.wakeClearOthers = () => 'ok';
    const p = ios();
    // iOS has no notification: never asked, never missing.
    expect(await p.permissions()).toEqual({ microphone: 'granted', notifications: 'granted' });
    expect(await p.requestPermissions()).toEqual({
      microphone: 'denied',
      notifications: 'granted',
    });
    expect(await p.prepareModel('https://ignored.example', 'en')).toMatchObject({
      state: 'ready',
      source: 'bundled',
    });
    await p.deleteModel();
    await p.deleteModel('en');
    expect((await p.start(START)).phase).toBe('starting');
    await p.stop('signed_out');
    await p.pause();
    await p.resume();
    expect(await p.lastStop()).toEqual({ stoppedAt: 1764561000000, reason: 'killed' });
    await p.clearLastStop();
    const snapshot: WakeSnapshotFile = {
      format: WAKE_SNAPSHOT_FORMAT,
      version: WAKE_FILE_VERSION,
      accountKey: KEY,
      writtenAt: 1,
      confirmEveryWrite: true,
      blocked: 'no_baby',
      slice: null,
    };
    await p.writeSnapshot(KEY, snapshot);
    expect(await p.readQueue(KEY)).toBe('{"format":"lotties-wake-queue"}');
    expect(await p.ackQueue(KEY, ['x', 'y'], ['x'])).toBe(3);
    await p.clearAccount(KEY);
    await p.clearOthers(KEY);
    expect(posted).toEqual([
      { method: 'wakePermissions' },
      { method: 'wakeRequestPermissions' },
      { method: 'wakePrepareModel', language: 'en' },
      { method: 'wakeDeleteModel' },
      { method: 'wakeDeleteModel', language: 'en' },
      { method: 'wakeStart', options: START },
      { method: 'wakeStop', reason: 'signed_out' },
      { method: 'wakePause' },
      { method: 'wakeResume' },
      { method: 'wakeLastStop' },
      { method: 'wakeClearLastStop' },
      { method: 'wakeWriteSnapshot', accountKey: KEY, json: JSON.stringify(snapshot) },
      { method: 'wakeReadQueue', accountKey: KEY },
      { method: 'wakeAckQueue', accountKey: KEY, ids: ['x', 'y'], written: ['x'] },
      { method: 'wakeClearAccount', accountKey: KEY },
      { method: 'wakeClearOthers', accountKey: KEY },
    ]);
  });

  it('never claims nor answers: native decides on iOS', async () => {
    const p = ios();
    expect(await p.claim({ id: 'u', sessionId: 's1', accountKey: KEY })).toBe(false);
    expect(await p.answer({ id: 'u', sessionId: 's1', accountKey: KEY, kind: 'ignored' })).toBe(
      false,
    );
    expect(posted).toEqual([]);
  });

  it('refuses the system recogniser and a grammar that is not the core one', async () => {
    replies.wakeStart = () => STATUS;
    const p = ios();
    await expect(p.start({ ...START, commandEngine: 'system' })).rejects.toBeInstanceOf(WakeError);
    await expect(
      p.start({ ...START, commandGrammar: { ...commandGrammar('pt-BR'), version: 1 } }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(
      p.start({ ...START, commandGrammar: { ...commandGrammar('pt-BR'), model: 'other' } }),
    ).rejects.toMatchObject({ code: 'invalid' });
    await expect(p.start({ ...START, commandGrammar: commandGrammar('en') })).rejects.toMatchObject(
      { code: 'invalid' },
    );
    expect(posted).toEqual([]);
    await p.start({ ...START, commandEngine: 'vosk', commandGrammar: null });
    await p.start({
      ...START,
      language: 'en',
      locale: 'en-US',
      commandGrammar: commandGrammar('en'),
    });
    expect(posted.map((b) => b.method)).toEqual(['wakeStart', 'wakeStart']);
  });

  it("delivers this account's statuses and those of no session, never another account's", async () => {
    const states: WakeStatus[] = [];
    const unsubscribe = await ios().subscribe({ state: (s) => states.push(s) }, KEY);
    const send = (detail: unknown) => window.dispatchEvent(new CustomEvent(WAKE_EVENT, { detail }));
    send({ type: 'state', status: STATUS });
    send({ type: 'state', status: { ...STATUS, accountKey: OTHER } });
    send({ type: 'state', status: { ...STATUS, accountKey: null, sessionId: null } });
    send({ type: 'queue', accountKey: KEY, count: 1 });
    send({ type: 'utterance', alternatives: ['x'] });
    expect(states.map((s) => s.accountKey)).toEqual([KEY, null]);
    await unsubscribe();
    send({ type: 'state', status: STATUS });
    expect(states).toHaveLength(2);
  });

  it('passes queue events on, checked, and stops on removal', () => {
    const changes: unknown[] = [];
    const stop = ios().onQueue((change) => changes.push(change));
    const send = (detail: unknown) => window.dispatchEvent(new CustomEvent(WAKE_EVENT, { detail }));
    send({ type: 'queue', accountKey: KEY, count: 2 });
    send({ type: 'queue', accountKey: OTHER, count: -4 });
    send({ type: 'queue', count: 1 });
    send({ type: 'state', status: STATUS });
    stop();
    send({ type: 'queue', accountKey: KEY, count: 3 });
    expect(changes).toEqual([
      { accountKey: KEY, count: 2 },
      { accountKey: OTHER, count: 0 },
    ]);
    expect(readQueueChange({ type: 'queue', accountKey: '', count: 1 })).toBeNull();
  });
});
