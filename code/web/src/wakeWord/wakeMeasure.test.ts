import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { rememberLastWrite } from '../handsFree/lastWrite';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import type { WakeLanguage, WakeUtterance } from '../platform/wakeWordTypes';
import { FakeWakePlatform } from './fakeWakePlatform';
import { WakeController } from './wakeController';
import { guidedPrompts } from './wakeGuided';
import { wakeAccountKey, type WakeAppState } from './wakeHost';
import { WakeMeasure, wouldDo } from './wakeMeasure';
import { clearWakeSettings, writeWakeSettings, DEFAULT_WAKE_SETTINGS } from './wakeSettings';
import { readWakeSoak } from './wakeSoak';

/*
 * The guided wake test and the listen-only soak (docs/design/51-wake-word.md sections 6.3 to 6.5, task T5) through the
 * real controller and host, a fake Android service and a real local store: the guided test starts a listen-only session
 * whatever the person chose, scores each step from native's wakes and utterances, says what the parser would have done,
 * and never claims, writes or speaks; the soak counts time, wakes, outcomes, pauses and stops, keeps no speech, and goes
 * at reset, opt-out and sign-out. The measurement modules cannot reach a writer (their imports are walked).
 */

const T0 = Date.parse('2026-11-29T21:00:00.000Z');
let db: BabyRoutineDb;
let clock: number;
let fake: FakeWakePlatform;
let controller: WakeController;
let app: WakeAppState;
let serial = 0;

const KEY = () => wakeAccountKey(db.name);

beforeEach(async () => {
  db = testDatabase();
  clock = T0;
  rememberLastWrite(null);
  clearWakeSettings();
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  fake = new FakeWakePlatform({ now: () => clock });
  app = { baby: { id: BABY_ID, role: 'Owner', userId: 'me' }, consentOk: true, units: 'metric' };
  controller = new WakeController({
    platform: fake,
    db,
    app: () => app,
    modelOrigin: 'https://lotties.app',
    appLanguage: () => 'pt-BR',
    recordConsent: () => undefined,
    measure: { now: () => clock, visibility: () => 'hidden', timers: false },
  });
  // She opted in and chose to log (not listen only): the guided test must still listen only.
  writeWakeSettings(KEY(), { ...DEFAULT_WAKE_SETTINGS, optedIn: true, listenOnly: false });
  await controller.mount();
});

afterEach(async () => {
  await controller.dispose();
  clearWakeSettings();
  await db.delete();
});

function utterance(
  text: string,
  patch: Partial<WakeUtterance> = {},
  language: WakeLanguage = 'pt-BR',
): WakeUtterance {
  serial += 1;
  return {
    id: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    sessionId: fake.state.sessionId as string,
    accountKey: KEY(),
    language,
    spokenAt: clock,
    // The host checks the deadline on the real clock.
    answerBy: Math.max(clock, Date.now()) + 60_000,
    alternatives: [text],
    confidences: [0.9],
    engine: 'system',
    audioPath: 'ours',
    wake: { phrase: 'lotes', confidence: 0.91, partial: false },
    paused: false,
    noisy: false,
    listenOnly: true,
    ...patch,
  };
}

const idle = () => (controller as unknown as { host: { idle(): Promise<void> } }).host.idle();

/** A wake, then stage 2 heard `text` (an utterance), then listening again. */
async function wakeWithCommand(text: string, phrase = 'lotes', confidence = 0.91) {
  clock += 1000;
  fake.wake(phrase, confidence, { at: clock });
  clock += 1500;
  fake.utter(utterance(text, { wake: { phrase, confidence, partial: false } }));
  fake.emitState({ phase: 'waiting_page', since: clock });
  await idle();
  clock += 200;
  fake.emitState({ phase: 'listening', since: clock });
}

/** A wake with nothing after it (the wake word alone). */
function wakeAlone(phrase = 'lotes', confidence = 0.88, partial = false) {
  clock += 1000;
  fake.wake(phrase, confidence, { at: clock, phase: 'wake_heard', partial });
  clock += 1500;
  fake.emitState({ phase: 'listening', since: clock });
}

/** Next until the prompt `id` shows. */
function goTo(id: string) {
  for (let i = 0; i < 30 && controller.measure.active?.current?.promptId !== id; i += 1) {
    controller.measure.guidedNext();
  }
  expect(controller.measure.active?.current?.promptId).toBe(id);
}

async function startGuided(includeText = false) {
  controller.measure.startGuided('pt-BR', includeText);
  await controller.start({ listenOnly: true });
  clock += 500;
  fake.emitState({ phase: 'listening', since: clock });
}

const nothingWritten = async () => {
  expect(fake.claims).toEqual([]);
  expect(await db.events.count()).toBe(0);
  expect(await db.outbox.count()).toBe(0);
  for (const answer of fake.answers) expect(answer.kind).toBe('ignored');
};

describe('the guided wake test', () => {
  it('starts a listen-only session, scores every kind of step and never claims, writes or speaks', async () => {
    await startGuided();
    expect(fake.starts).toHaveLength(1);
    expect(fake.starts[0].listenOnly).toBe(true);
    const run = controller.measure.active;
    expect(run?.current?.promptId).toBe('w1');

    wakeAlone('lotes', 0.88, true);
    controller.measure.guidedNext(); // w2 (no wake: a miss)
    controller.measure.guidedNext(); // w3
    controller.measure.guidedSkip(); // w3 skipped, w4
    goTo('c3');
    await wakeWithCommand('lótis, mamadeira de 120 ml');
    controller.measure.guidedNext();
    expect(run?.current?.promptId).toBe('c4');
    await wakeWithCommand('lótis, mamadeira de 4 onças');
    goTo('n1');
    await wakeWithCommand('lotes de terreno', 'lotes', 0.82);
    controller.measure.guidedNext();
    await nothingWritten();

    const steps = run?.allSteps ?? [];
    const w1 = steps.find((s) => s.promptId === 'w1');
    expect(w1?.wake).toMatchObject({
      phrase: 'lotes',
      confidence: 0.88,
      partial: true,
      appState: 'hidden',
    });
    expect(w1?.command).toMatchObject({ reason: 'no_speech', text: null });
    expect(steps.find((s) => s.promptId === 'w2')?.wake).toBeNull();
    expect(steps.find((s) => s.promptId === 'w3')?.skipped).toBe(true);
    const c3 = steps.find((s) => s.promptId === 'c3');
    expect(c3?.wake?.latencyMs).toBe(1000);
    expect(c3?.command).toMatchObject({
      reason: 'final',
      durationMs: 1500,
      text: null,
      alternatives: null,
      engine: 'system',
      parse: { outcome: 'command', kind: 'bottle', amountMl: 120 },
    });
    const c4 = steps.find((s) => s.promptId === 'c4');
    expect(c4?.command?.parse).toMatchObject({ outcome: 'command', kind: 'bottle' });
    expect(c4?.command?.parse?.amountMl).toBeGreaterThan(100);
    const n1 = steps.find((s) => s.promptId === 'n1');
    expect(n1?.wake).not.toBeNull();
    expect(run?.falseWakes).toHaveLength(1);
    expect(run?.falseWakes[0]).toMatchObject({ promptId: 'n1', phrase: 'lotes' });
    expect(run?.summary).toMatchObject({ hits: 3, falseWakeSteps: 1, skipped: 1 });
  });

  it('keeps the recognised text only while the switch is on, and forgets it when turned off', async () => {
    await startGuided(true);
    goTo('c3');
    await wakeWithCommand('lótis, mamadeira de 120 ml');
    const run = controller.measure.active;
    expect(run?.current?.command).toMatchObject({
      text: 'lótis, mamadeira de 120 ml',
      alternatives: ['lótis, mamadeira de 120 ml'],
    });
    expect(run?.holdsText).toBe(true);
    controller.measure.setIncludeText(false);
    expect(run?.current?.command).toMatchObject({ text: null, alternatives: null });
    expect(run?.holdsText).toBe(false);
    await nothingWritten();
  });

  it('cannot reach a writer: a session that logs is never measured, and the guided start refuses to share it', async () => {
    // A session that logs (not listen only) runs: its utterances go to the writer path, never to the measurement.
    fake.running(KEY(), 'pt-BR', { listenOnly: false });
    controller.measure.startGuided('pt-BR', true);
    fake.wake('lotes', 0.9, { at: clock + 10 });
    expect(controller.measure.active?.current).toBeNull();
    expect(controller.measure.active?.allSteps).toEqual([]);
    expect(controller.measure.soak.empty).toBe(true);
  });

  it('pauses the running step when listening stops and goes on with the next prompt after a new start', async () => {
    await startGuided();
    const run = controller.measure.active;
    expect(run?.current?.promptId).toBe('w1');
    fake.emitState({ phase: 'stopped', reason: 'battery', since: clock });
    expect(run?.current).toBeNull();
    expect(run?.steps.map((s) => s.promptId)).toEqual(['w1']);
    await controller.start({ listenOnly: true });
    fake.emitState({ phase: 'listening', since: clock + 1 });
    expect(run?.current?.promptId).toBe('w2');
  });

  it('reads an older service without lastWake: the wake from the phases, the spelling from the utterance', async () => {
    await startGuided();
    goTo('c3');
    clock += 800;
    fake.emitState({ phase: 'command', since: clock, lastWake: null });
    clock += 1200;
    fake.utter(
      utterance('lótis, fralda de xixi', {
        wake: { phrase: 'lótus', confidence: 0.84, partial: null },
      }),
    );
    await idle();
    fake.emitState({ phase: 'listening', since: clock });
    const step = controller.measure.active?.current;
    expect(step?.wake).toMatchObject({
      phrase: 'lótus',
      confidence: 0.84,
      partial: null,
      latencyMs: 800,
    });
    expect(step?.command?.parse).toMatchObject({ outcome: 'command', kind: 'diaper' });
    await nothingWritten();
  });

  it('has the iPhone prototype prompt ids in both languages', () => {
    const ids = (language: WakeLanguage) => guidedPrompts(language).map((p) => p.id);
    const expected = [
      ...['w1', 'w2', 'w3', 'w4', 'w5', 'w6'],
      ...Array.from({ length: 10 }, (_, i) => `c${i + 1}`),
      ...['n1', 'n2', 'n3', 'n4', 'n5', 's1'],
    ];
    expect(ids('pt-BR')).toEqual(expected);
    expect(ids('en')).toEqual(expected);
    expect(guidedPrompts('pt-BR').find((p) => p.id === 'c4')?.say).toBe(
      'lótis, mamadeira de 4 onças',
    );
    expect(guidedPrompts('en').find((p) => p.id === 'c3')?.say).toBe(
      'Lotties, bottle of 120 milliliters',
    );
  });

  it('says what the parser would have done, codes and numbers only', () => {
    expect(wouldDo(['lótis, mamadeira de 120 ml'], 'pt-BR', 'metric')).toMatchObject({
      outcome: 'command',
      kind: 'bottle',
      amountMl: 120,
    });
    expect(wouldDo(['Lotties, bottle of 4 ounces'], 'en', 'us')).toMatchObject({
      outcome: 'command',
      kind: 'bottle',
    });
    expect(wouldDo(['lótis, pare de ouvir'], 'pt-BR', 'metric')).toMatchObject({
      outcome: 'session',
      kind: 'stop',
    });
    const refused = wouldDo(['ela tomou 5 ml de dipirona'], 'pt-BR', 'metric');
    expect(refused.outcome).not.toBe('command');
    expect(JSON.stringify(refused)).not.toMatch(/dipirona/);
  });
});

describe('the listen-only soak', () => {
  async function soakSession() {
    writeWakeSettings(KEY(), { ...DEFAULT_WAKE_SETTINGS, optedIn: true, listenOnly: true });
    await controller.start();
    expect(fake.starts.at(-1)?.listenOnly).toBe(true);
    fake.emitState({
      phase: 'listening',
      since: clock,
      meters: { cpuMs: 1000, batteryPercent: 90, charging: false, rejectedWakes: 0 },
    });
  }

  it('counts listening time, wakes with their outcome, pauses, stops and the meters, with no speech', async () => {
    await soakSession();
    clock += 60 * 60_000;
    await wakeWithCommand('lótis, mamadeira de 120 ml');
    wakeAlone('lótus', 0.81);
    clock += 10_000;
    fake.emitState({ phase: 'paused', reason: 'call', since: clock });
    clock += 5 * 60_000;
    fake.emitState({
      phase: 'listening',
      reason: null,
      since: clock,
      meters: { cpuMs: 61_000, batteryPercent: 86, charging: false, rejectedWakes: 4 },
    });
    clock += 60 * 60_000;
    fake.emitState({
      phase: 'stopped',
      reason: 'limit',
      since: clock,
      meters: { cpuMs: 121_000, batteryPercent: 82, charging: false, rejectedWakes: 5 },
    });
    await nothingWritten();

    const soak = controller.measure.soak;
    const d = soak.data;
    expect(d.wakes).toBe(2);
    expect(d.outcomes).toEqual({ 'command bottle': 1, no_command: 1 });
    expect(d.bySpelling.lotes).toMatchObject({ count: 1 });
    expect(d.bySpelling['lótus']).toMatchObject({ count: 1, min: 0.81 });
    expect(d.pausedMs.call).toBe(5 * 60_000);
    expect(d.listeningMs).toBeGreaterThan(2 * 60 * 60_000);
    expect(d.listeningMs).toBeLessThan(2 * 60 * 60_000 + 30_000);
    expect(soak.rejectedWakes).toBe(5);
    expect(soak.cpuMs).toBe(120_000);
    expect(d.sessions[0]).toMatchObject({
      stopReason: 'limit',
      batteryStart: { percent: 90, charging: false },
      batteryLast: { percent: 82, charging: false },
    });
    expect(d.events.map((e) => [e.kind, e.reason])).toEqual([
      ['pause', 'call'],
      ['stop', 'limit'],
    ]);
    // Stored for this account, without any word heard.
    const stored = JSON.stringify(readWakeSoak(KEY()));
    expect(stored).toContain('"wakes":2');
    expect(stored).not.toMatch(/mamadeira|120 ml/);
    expect(readWakeSoak(wakeAccountKey('another-account')).since).toBeNull();
  });

  it('does not count while a guided test runs', async () => {
    await soakSession();
    controller.measure.startGuided('pt-BR', false);
    wakeAlone();
    controller.measure.endGuided();
    expect(controller.measure.soak.data.wakes).toBe(0);
    wakeAlone();
    expect(controller.measure.soak.data.wakes).toBe(1);
  });

  it('is cleared by reset, opt-out and sign-out, and is not written back afterwards', async () => {
    await soakSession();
    wakeAlone();
    expect(readWakeSoak(KEY()).wakes).toBe(1);
    controller.measure.resetSoak();
    expect(readWakeSoak(KEY()).wakes).toBe(0);
    wakeAlone();
    expect(controller.measure.soak.data.wakes).toBe(1);

    // Sign-out (and an account switch) clear the phone's wake data; a later status must not save it again.
    clearWakeSettings();
    fake.emitState({ phase: 'stopped', reason: 'signed_out', since: clock + 1 });
    expect(readWakeSoak(KEY()).since).toBeNull();
    expect(controller.measure.soak.empty).toBe(true);
    await controller.dispose();
    expect(readWakeSoak(KEY()).since).toBeNull();
  });

  it('forgets everything at opt-out', async () => {
    await soakSession();
    wakeAlone();
    controller.measure.startGuided('pt-BR', true);
    await controller.optOut();
    expect(controller.measure.runs).toEqual([]);
    expect(controller.measure.soak.empty).toBe(true);
    expect(readWakeSoak(KEY()).since).toBeNull();
  });

  it('closes a session the page left open and names how it ended from native', () => {
    const owner = 'acct-key-test';
    const first = new WakeMeasure({ owner, now: () => clock, timers: false });
    first.status({
      ...fake.state,
      accountKey: owner,
      sessionId: 'session-x',
      listenOnly: true,
      phase: 'listening',
      since: clock,
    });
    clock += 30 * 60_000;
    first.flush();
    // The app was killed: no stop status. Next start of the app:
    const next = new WakeMeasure({ owner, now: () => clock + 3_600_000, timers: false });
    next.status({
      ...fake.state,
      accountKey: owner,
      sessionId: null,
      phase: 'off',
      listenOnly: false,
    });
    next.lastStop({ stoppedAt: clock + 60_000, reason: 'killed' });
    const d = next.soak.data;
    expect(d.sessions[0]).toMatchObject({ stopReason: 'killed', listeningMs: 30 * 60_000 });
    expect(d.events.at(-1)).toMatchObject({ kind: 'last_stop', reason: 'killed' });
    expect(d.errors).toBe(1);
    first.dispose();
    next.dispose();
  });
});

describe('the measurement modules', () => {
  const SRC = path.resolve(__dirname, '..');
  const STATIC = /^\s*(?:import|export)\s+(?!type\b)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm;
  const DYNAMIC = /import\(\s*['"]([^'"]+)['"]\s*\)/g;

  function graph(entry: string): string[] {
    const seen = new Set<string>();
    const queue = [entry];
    while (queue.length > 0) {
      const file = queue.pop() as string;
      if (seen.has(file)) continue;
      seen.add(file);
      const text = readFileSync(file, 'utf8');
      for (const match of [...text.matchAll(STATIC), ...text.matchAll(DYNAMIC)]) {
        if (!match[1].startsWith('.')) continue;
        const base = path.resolve(path.dirname(file), match[1]);
        const found = [`${base}.ts`, `${base}.tsx`, base].find((candidate) => {
          try {
            return statSync(candidate).isFile();
          } catch {
            return false;
          }
        });
        if (found) queue.push(found);
      }
    }
    return [...seen].map((file) => path.relative(SRC, file).replace(/\\/g, '/'));
  }

  it.each([
    'wakeMeasure.ts',
    'wakeGuided.ts',
    'wakeSoak.ts',
    'wakeReport.ts',
    'wakeReportShare.ts',
  ])('%s reaches neither the hands-free runner nor the local store', (file) => {
    const reached = graph(path.join(__dirname, file));
    expect(
      reached.filter((f) =>
        /handsFree\/handsFreeRunner|^db\/|eventCommands|outbox|wakeHost/.test(f),
      ),
    ).toEqual([]);
  });
});
