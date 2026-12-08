import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { commandGrammar, commandGrammarProblems } from '../handsFree/commandGrammar';
import { rememberLastWrite } from '../handsFree/lastWrite';
import { wakeLanguageData } from '../handsFree/wakeLanguage';
import type { WakeLanguage, WakeUtterance } from '../platform/wakeWordTypes';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { phraseDoc } from '../test/voicePhraseLists';
import { applyPhrases } from '../voice/phrases/phraseGate';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import { FakeIosWakePlatform, FakeWakePlatform } from './fakeWakePlatform';
import { WakeController } from './wakeController';
import { WakeHost, wakeAccountKey, type WakeAppState } from './wakeHost';
import { buildReport, phraseCodes } from './wakeReport';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';
import { Soak } from './wakeSoak';

/*
 * The voice phrases in the Android wake mode (docs/design/53-voice-synonym-catalog.md sections 5.2 and 5.5): the page
 * parses with the list captured when the session started (the one its grammar was built from), reads it once for a
 * session it did not start, uses nothing without a list (the built-in reading, as before), never lets a phrase near a
 * medicine write, and reports the version and counts. The controller hands native the grammar with `extra` on Android
 * only, and the committed grammar when the phone kept no phrase.
 */

const T0 = Date.parse('2026-12-08T10:00:00.000Z');
const KEY = wakeAccountKey('lotties-test');

let db: BabyRoutineDb;
let clock: number;
let fake: FakeWakePlatform;
let app: WakeAppState;
let serial = 0;

let ids = 0;
const entry = (
  phrase: string,
  intent: string,
  slots: Record<string, unknown> = {},
  trusted = true,
) => ({ id: `w${(ids += 1)}`, phrase, intent, slots, trusted });

const listOf = (...entries: ReturnType<typeof entry>[]): AppliedPhrases =>
  applyPhrases(phraseDoc('pt-BR', entries), 'pt-BR');

const CACA = (trusted = true) => entry('fralda de caca', 'diaper', { diaper: 'dirty' }, trusted);

beforeEach(async () => {
  db = testDatabase();
  clock = T0;
  rememberLastWrite(null);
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
  writeWakeSettings(KEY, { ...DEFAULT_WAKE_SETTINGS, confirmEveryWrite: false });
});

afterEach(async () => {
  clearWakeSettings();
  rememberLastWrite(null);
  await db.delete();
});

function utterance(
  text: string | string[],
  sessionId: string,
  language: WakeLanguage = 'pt-BR',
): WakeUtterance {
  serial += 1;
  const alternatives = Array.isArray(text) ? text : [text];
  return {
    id: `00000000-0000-4000-8000-${String(serial).padStart(12, '0')}`,
    sessionId,
    accountKey: KEY,
    language,
    spokenAt: clock - 1000,
    answerBy: clock + 3000,
    alternatives,
    confidences: alternatives.map(() => 0.9),
    engine: 'vosk',
    audioPath: 'ours',
    wake: { phrase: 'lotes', confidence: 0.9, partial: false },
    paused: false,
    noisy: false,
    listenOnly: false,
  };
}

async function hostWith(phrases?: (language: WakeLanguage) => Promise<AppliedPhrases | null>) {
  const host = new WakeHost({
    platform: fake,
    db,
    accountKey: KEY,
    app: () => app,
    confirmEveryWrite: () => false,
    now: () => clock,
    newToken: () => `token-${serial}`,
    timeBottles: false,
    ...(phrases ? { phrases } : {}),
  });
  await host.mount();
  return host;
}

async function say(host: WakeHost, u: WakeUtterance) {
  fake.utter(u);
  await host.idle();
}

const live = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

describe('the wake host with voice phrases', () => {
  it('without a list reads as before: the phrase is not understood and nothing is written', async () => {
    const host = await hostWith();
    const session = fake.running(KEY, 'pt-BR');
    await say(host, utterance('lótis, fralda de caca', session));
    expect(await live()).toEqual([]);
    expect(fake.answers.at(-1)?.kind).toBe('refused');
    await host.dispose();
  });

  it('a list where nothing was kept reads exactly as no list', async () => {
    const dropped = listOf(entry('pronto', 'sleep_end'));
    expect(dropped.entries).toEqual([]);
    const host = await hostWith(async () => dropped);
    const session = fake.running(KEY, 'pt-BR');
    await say(host, utterance('lótis, fralda de caca', session));
    expect(await live()).toEqual([]);
    expect(fake.answers.at(-1)?.kind).toBe('refused');
    await host.dispose();
  });

  it('writes a trusted phrase, and asks first for an untrusted one (tier B added_phrase)', async () => {
    let list = listOf(CACA(true));
    const host = await hostWith(async () => list);
    const session = fake.running(KEY, 'pt-BR');
    await say(host, utterance('lótis, fralda de caca', session));
    const written = await live();
    expect(written).toHaveLength(1);
    expect(written[0]?.payload).toMatchObject({ via: 'handsfree' });
    expect(fake.answers.at(-1)?.kind).toBe('logged');

    list = listOf(CACA(false));
    const next = fake.running(KEY, 'pt-BR');
    clock += 10 * 60_000;
    await say(host, utterance('lótis, fralda de caca', next));
    expect(fake.answers.at(-1)?.kind).toBe('ask');
    expect(await live()).toHaveLength(1);
    await host.dispose();
  });

  it('keeps the list a session started with, and reads it once for a session it did not start', async () => {
    let reads = 0;
    const host = await hostWith(async () => {
      reads += 1;
      return null;
    });
    const session = fake.running(KEY, 'pt-BR');
    host.setSessionPhrases(session, 'pt-BR', listOf(CACA(true)));
    await say(host, utterance('lótis, fralda de caca', session));
    expect(reads).toBe(0);
    expect(await live()).toHaveLength(1);
    expect(host.sessionPhraseList()?.version).toBe(9);

    const other = fake.running(KEY, 'pt-BR');
    clock += 10 * 60_000;
    await say(host, utterance('lótis, fralda de caca', other));
    await say(host, utterance('lótis, fralda de caca', other));
    expect(reads).toBe(1);
    expect(await live()).toHaveLength(1);
    await host.dispose();
    expect(host.sessionPhraseList()).toBeNull();
  });

  it('never writes when a medicine is said in any alternative, and a medicine sentence stays the medicine command', async () => {
    const host = await hostWith(async () => listOf(CACA(true)));
    const session = fake.running(KEY, 'pt-BR');
    await say(host, utterance(['lótis, fralda de caca', 'lótis, dei o remédio'], session));
    expect(await live()).toEqual([]);
    expect(fake.answers.at(-1)?.kind).toBe('refused');
    expect(fake.claims).toEqual([]);
    await host.dispose();
  });
});

describe('the controller with voice phrases', () => {
  const make = (
    platform: FakeWakePlatform,
    phrases?: (language: WakeLanguage, refresh: boolean) => Promise<AppliedPhrases | null>,
  ) =>
    new WakeController({
      platform,
      db,
      app: () => app,
      modelOrigin: 'https://lotties.test',
      appLanguage: () => 'pt-BR',
      recordConsent: () => undefined,
      ...(phrases ? { phrases } : {}),
    });

  const optIn = (key: string) =>
    writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, confirmEveryWrite: false });

  it('starts Android with the committed grammar plus extra, asks the server first, and reports the counts', async () => {
    const asked: boolean[] = [];
    const c = make(fake, async (language, refresh) => {
      asked.push(refresh);
      return language === 'pt-BR' ? listOf(CACA(true), entry('pronto', 'sleep_end')) : null;
    });
    optIn(c.accountKey);
    await c.mount();
    expect(await c.start()).toBe(true);
    const grammar = fake.starts.at(-1)?.commandGrammar;
    expect(asked).toEqual([true]);
    expect(grammar?.phrases).toEqual(commandGrammar('pt-BR').phrases);
    expect(grammar?.extra).toEqual({ phrasesVersion: 9, phrases: ['fralda de caca'] });
    expect(commandGrammarProblems(grammar!)).toEqual([]);
    expect(c.phraseCounts()).toEqual({ version: 9, kept: 1, dropped: 1 });
    await c.dispose();
  });

  it('starts with the committed grammar alone without a source, without a copy, or with nothing kept', async () => {
    for (const source of [
      undefined,
      async () => null,
      async () => listOf(entry('pronto', 'sleep_end')),
      async () => {
        throw new Error('store closed');
      },
    ]) {
      const platform = new FakeWakePlatform({ now: () => clock });
      const c = make(platform, source);
      optIn(c.accountKey);
      await c.mount();
      expect(await c.start()).toBe(true);
      expect(platform.starts.at(-1)?.commandGrammar).toEqual(
        wakeLanguageData('pt-BR').commandGrammar,
      );
      expect(platform.starts.at(-1)?.commandGrammar?.extra).toBeUndefined();
      await c.dispose();
    }
  });

  it('leaves the iPhone as it is until the snapshot carries the phrases (design 53 task V7)', async () => {
    const ios = new FakeIosWakePlatform();
    let asked = 0;
    const c = make(ios, async () => {
      asked += 1;
      return listOf(CACA(true));
    });
    optIn(c.accountKey);
    await c.mount();
    await c.start();
    expect(asked).toBe(0);
    expect(ios.starts.at(-1)?.commandGrammar?.extra).toBeUndefined();
    expect(c.phraseCounts()).toBeNull();
    await c.dispose();
  });
});

describe('the report', () => {
  it('says the version and the counts, never a phrase', async () => {
    expect(phraseCodes(null)).toEqual([]);
    expect(phraseCodes({ version: 7, kept: 3, dropped: 1 })).toEqual([
      'voice phrases version 7, kept 3, dropped 1',
    ]);
    const report = buildReport({
      runs: [],
      soak: new Soak(),
      status: { ...(await fake.status()), extraDropped: 2 },
      lastStop: null,
      language: 'pt-BR',
      units: 'metric',
      generatedAt: T0,
      build: { version: '1', commit: 'c' },
      device: { model: null, android: null },
      phrases: { version: 7, kept: 3, dropped: 1 },
    });
    expect(report.text).toContain('voice phrases version 7, kept 3, dropped 1');
    expect(report.text).toContain('voice phrase grammar extras dropped by the model 2');
    expect(report.text).not.toContain('caca');
  });
});
