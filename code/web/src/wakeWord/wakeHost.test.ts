import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent, editEvent } from '../db/eventCommands';
import type { BabyRole } from '../db/models';
import { rememberLastWrite } from '../handsFree/lastWrite';
import corpusPt from '../handsFree/adversarialCorpus.json';
import corpusEn from '../handsFree/adversarialCorpus.en.json';
import vectors from '../handsFree/wakeCommandVectors.json';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import type { WakeLanguage, WakeUtterance } from '../platform/wakeWordTypes';
import { FakeWakePlatform } from './fakeWakePlatform';
import { readWakeActivity } from './wakeActivity';
import { WakeHost, wakeAccountKey, type WakeAppState } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * The web host of the wake word mode against a fake plugin and a real local store (docs/design/51-wake-word.md
 * section 3.6): claim before any write, the deadline, the session and the account on every message, ask then
 * yes / no / silence, the plan made again after a "sim", sign-out during an utterance, listen-only, and the
 * adversarial corpora (medicines included) never reaching a write.
 */

const T0 = Date.parse('2026-11-28T10:00:00.000Z');
const KEY = wakeAccountKey('lotties-test');
const OTHER_KEY = wakeAccountKey('lotties-other');

let db: BabyRoutineDb;
let clock: number;
let fake: FakeWakePlatform;
let host: WakeHost;
let app: WakeAppState;
let ids: number;
/**
 * The policy "ask before every write" (design 51 section 17, D6). The tests written before it run with it off, as the
 * tiers were then; the T10 tests below turn it on or leave it to the stored setting.
 */
let policy: boolean | null;

const owner = (role: BabyRole = 'Owner') => ({ id: BABY_ID, role, userId: 'me' });

beforeEach(async () => {
  db = testDatabase();
  clock = T0;
  ids = 0;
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
  app = { baby: owner(), consentOk: true, units: 'metric' };
  policy = false;
  // Hosts a test makes itself read the stored choice: off too, as the tiers were before T10.
  writeWakeSettings(KEY, { ...DEFAULT_WAKE_SETTINGS, confirmEveryWrite: false });
  host = new WakeHost({
    platform: fake,
    db,
    accountKey: KEY,
    app: () => app,
    confirmEveryWrite: () => policy ?? undefined,
    now: () => clock,
    newToken: () => `token-${++ids}`,
    timeBottles: false,
  });
  await host.mount();
});

afterEach(async () => {
  await host.dispose();
  clearWakeSettings();
  rememberLastWrite(null);
  await db.delete();
});

let serial = 0;
function utterance(
  text: string | string[],
  sessionId: string,
  patch: Partial<WakeUtterance> = {},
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
    ...patch,
  };
}

async function say(u: WakeUtterance) {
  fake.utter(u);
  await host.idle();
}

const live = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

describe('the wake host: tier A', () => {
  it('claims before it writes, then writes with the utterance id at the spoken moment, marked handsfree', async () => {
    const session = fake.running(KEY, 'pt-BR');
    let storedAtClaim = -1;
    fake.duringClaim = async () => {
      storedAtClaim = (await db.events.count()) + (await db.outbox.count());
    };
    const u = utterance('lótis, mamadeira de 120 ml', session);
    await say(u);
    expect(storedAtClaim).toBe(0);
    expect(fake.claims.map((c) => c.id)).toEqual([u.id]);
    const stored = await db.events.get(u.id);
    expect(stored).toMatchObject({
      startedAt: new Date(u.spokenAt).toISOString(),
      clientUpdatedAt: new Date(u.spokenAt).toISOString(),
      payload: { method: 'bottle', amount_ml: 120, via: 'handsfree' },
    });
    expect(await db.outbox.count()).toBe(1);
    expect(fake.answers).toEqual([
      expect.objectContaining({
        id: u.id,
        kind: 'logged',
        speech: 'Mamadeira de 120 mililitros anotada.',
      }),
    ]);
  });

  it('answers in the session language: English parser and sentence', async () => {
    const session = fake.running(KEY, 'en');
    const u = utterance('lotties, wet diaper', session, {}, 'en');
    await say(u);
    expect(fake.answers.map((a) => [a.kind, 'speech' in a ? a.speech : ''])).toEqual([
      ['logged', 'Wet diaper logged.'],
    ]);
    expect(await live()).toHaveLength(1);
  });

  it('writes nothing when the claim is refused, and answers nothing', async () => {
    const session = fake.running(KEY, 'pt-BR');
    fake.grantClaims = false;
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.claims).toHaveLength(1);
    expect(await live()).toEqual([]);
    expect(await db.outbox.count()).toBe(0);
    expect(fake.answers).toEqual([]);
  });

  it('does nothing once the deadline passed: no claim, no write, no answer', async () => {
    const session = fake.running(KEY, 'pt-BR');
    const u = utterance('lótis, fralda de xixi', session, { answerBy: clock });
    await say(u);
    expect(fake.claims).toEqual([]);
    expect(fake.calls.filter((c) => c.startsWith('answer'))).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('ignores an utterance of another session or another account', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, fralda de xixi', 'session-old'));
    // The plugin filters other accounts; the host checks again on its own.
    const foreign = utterance('lótis, fralda de xixi', session, { accountKey: OTHER_KEY });
    fake.utter({ ...foreign, accountKey: KEY, sessionId: 'session-x' });
    await host.idle();
    await say(utterance('lótis, fralda de xixi', session, {}, 'en'));
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('stops another account’s running session at mount (account switch)', async () => {
    await host.dispose();
    fake.running(OTHER_KEY, 'pt-BR');
    host = new WakeHost({ platform: fake, db, accountKey: KEY, app: () => app, now: () => clock });
    await host.mount();
    expect(fake.stops).toEqual(['account_switch']);
    expect(host.current()).toBeNull();
  });

  it('refuses and stops when the consent is lost or the role cannot log', async () => {
    let session = fake.running(KEY, 'pt-BR');
    app = { ...app, consentOk: false };
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'refused' });
    expect(fake.stops).toEqual(['consent_required']);
    session = fake.running(KEY, 'pt-BR');
    app = { ...app, consentOk: true, baby: owner('Viewer') };
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.stops).toEqual(['consent_required', 'role_cannot_log']);
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('answers a question with info and a session control with control, writing nothing', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, quando foi a última mamada', session));
    await say(utterance('lótis, pare de ouvir', session));
    expect(fake.answers.map((a) => a.kind)).toEqual(['info', 'control']);
    expect(fake.answers[1]).toMatchObject({ control: 'stop', speech: 'Parei de ouvir.' });
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('publishes the running session so the Speak button keeps off the microphone', async () => {
    expect(readWakeActivity().active).toBe(false);
    fake.running(KEY, 'en');
    expect(readWakeActivity()).toEqual({ active: true, language: 'en', word: 'Lotties' });
    fake.emitState({ phase: 'stopped', reason: 'user' });
    expect(readWakeActivity().active).toBe(false);
  });
});

describe('the wake host: tier B', () => {
  async function ask(text: string, session: string) {
    const u = utterance(text, session);
    await say(u);
    const asked = fake.answers.at(-1);
    expect(asked).toMatchObject({ id: u.id, kind: 'ask' });
    return { u, token: (asked as { token: string }).token };
  }

  const confirm = (
    u: WakeUtterance,
    token: string,
    answer: 'yes' | 'no' | 'none',
    by = clock + 3000,
  ) =>
    fake.confirm({
      id: u.id,
      sessionId: u.sessionId,
      accountKey: KEY,
      language: u.language,
      token,
      answer,
      answerBy: answer === 'yes' ? by : null,
    });

  it('asks first, instruction first, and writes only after a yes', async () => {
    const session = fake.running(KEY, 'pt-BR');
    const { u, token } = await ask('lótis, mamadeira de 350 ml', session);
    expect(fake.answers[0]).toMatchObject({
      speech: 'Diga sim para anotar uma mamadeira de 350 mililitros.',
    });
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
    confirm(u, token, 'yes');
    await host.idle();
    expect(fake.claims.map((c) => c.id)).toEqual([u.id]);
    expect(await db.events.get(u.id)).toMatchObject({ payload: { amount_ml: 350 } });
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'logged' });
  });

  it.each(['no', 'none'] as const)(
    'writes nothing and answers nothing after %s',
    async (answer) => {
      const session = fake.running(KEY, 'pt-BR');
      const { u, token } = await ask('lótis, mamadeira de 350 ml', session);
      confirm(u, token, answer);
      await host.idle();
      expect(fake.claims).toEqual([]);
      expect(fake.answers).toHaveLength(1);
      expect(await live()).toEqual([]);
    },
  );

  it('writes nothing for a yes after its deadline, a wrong token or a second yes', async () => {
    const session = fake.running(KEY, 'pt-BR');
    const first = await ask('lótis, mamadeira de 350 ml', session);
    confirm(first.u, first.token, 'yes', clock);
    await host.idle();
    const second = await ask('lótis, mamadeira de 400 ml', session);
    confirm(second.u, 'not-the-token', 'yes');
    await host.idle();
    confirm(first.u, first.token, 'yes');
    await host.idle();
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('plans again after the yes and writes nothing when the log changed meanwhile', async () => {
    const session = fake.running(KEY, 'pt-BR');
    // A breastfeed someone started with a tap: pausing it by voice is tier B (others' entry).
    const nursing = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: FEEDING_TYPE.id,
        startedAt: new Date(T0 - 20 * 60_000).toISOString(),
        endedAt: null,
        payload: { method: 'breast', side: 'left' },
      },
      { now: () => new Date(T0 - 20 * 60_000) },
    );
    const { u, token } = await ask('lótis, pausa a mamada', session);
    // Another phone stops it before the "sim".
    await editEvent(
      db,
      nursing.id,
      { endedAt: new Date(T0 - 500).toISOString() },
      { now: () => new Date(T0 - 400) },
    );
    const before = await db.events.get(nursing.id);
    confirm(u, token, 'yes');
    await host.idle();
    expect(fake.claims).toEqual([]);
    expect(fake.answers.at(-1)).toMatchObject({
      kind: 'refused',
      speech: 'Não anotei: o registro mudou nesse meio tempo.',
    });
    expect(await db.events.get(nursing.id)).toEqual(before);
  });

  it('forgets a question when the session stops', async () => {
    const session = fake.running(KEY, 'pt-BR');
    const { u, token } = await ask('lótis, mamadeira de 350 ml', session);
    fake.emitState({ phase: 'stopped', reason: 'user' });
    confirm(u, token, 'yes');
    await host.idle();
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });
});

describe('the wake host: sign-out and listen-only', () => {
  it('writes nothing when signed out while the utterance is handled', async () => {
    const session = fake.running(KEY, 'pt-BR');
    fake.utter(utterance('lótis, fralda de xixi', session));
    await host.dispose();
    await host.idle();
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
    expect(fake.listeners()).toBe(0);
  });

  it('writes nothing when signed out during the claim, even if native grants it', async () => {
    const session = fake.running(KEY, 'pt-BR');
    fake.duringClaim = () => host.dispose();
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.claims).toHaveLength(1);
    expect(await live()).toEqual([]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('answers ignored in listen-only and never claims, whatever native would grant', async () => {
    const session = fake.running(KEY, 'pt-BR', { listenOnly: false });
    fake.grantClaims = true;
    await say(utterance('lótis, mamadeira de 120 ml', session, { listenOnly: true }));
    fake.emitState({ listenOnly: true });
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.answers.map((a) => a.kind)).toEqual(['ignored', 'ignored']);
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('keeps the listen-only answer away from every writer (structural)', () => {
    const source = readFileSync(path.join(__dirname, 'listenOnly.ts'), 'utf8');
    const imports = [...source.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    expect(imports).toEqual(['../platform/wakeWordTypes']);
  });
});

describe('the wake host: fix round 1', () => {
  const lastAnswer = () => fake.answers.at(-1) as { kind: string; speech?: string; token?: string };

  const confirmYes = (u: WakeUtterance, token: string) =>
    fake.confirm({
      id: u.id,
      sessionId: u.sessionId,
      accountKey: KEY,
      language: u.language,
      token,
      answer: 'yes',
      answerBy: clock + 3000,
    });

  it.each([
    ['ela dormiu', 'Diga sim para começar uma soneca.'],
    ['fez cocô', 'Diga sim para anotar uma fralda de cocô.'],
    ['fez xixi', 'Diga sim para anotar uma fralda de xixi.'],
    ['já tomou mamadeira de 120', 'Diga sim para anotar uma mamadeira de 120 mililitros.'],
  ])(
    'asks before writing "%s" (it could be a question asked by intonation)',
    async (text, asked) => {
      const session = fake.running(KEY, 'pt-BR');
      const u = utterance(`lótis, ${text}`, session);
      await say(u);
      expect(fake.claims).toEqual([]);
      expect(await live()).toEqual([]);
      expect(lastAnswer()).toMatchObject({ kind: 'ask', speech: asked });
      confirmYes(u, lastAnswer().token as string);
      await host.idle();
      expect(await live()).toHaveLength(1);
    },
  );

  it('asks before stopping a running sleep on "ela acordou", and in English on "she woke up"', async () => {
    await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: SLEEP_TYPE.id,
        startedAt: new Date(T0 - 60 * 60_000).toISOString(),
        endedAt: null,
        payload: { kind: 'nap', via: 'handsfree' },
      },
      { now: () => new Date(T0 - 60 * 60_000) },
    );
    let session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, ela acordou', session));
    expect(lastAnswer()).toMatchObject({ kind: 'ask' });
    session = fake.running(KEY, 'en');
    await say(utterance('Lotties, she woke up', session, {}, 'en'));
    expect(lastAnswer()).toMatchObject({
      kind: 'ask',
      speech: 'Say yes to log that the baby woke up.',
    });
    expect(fake.claims).toEqual([]);
    expect((await live()).filter((e) => e.endedAt !== null)).toEqual([]);
  });

  it('keeps clear commands and request-verb sentences at tier A', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, fralda de xixi', session));
    await say(utterance('lótis, marque que ela dormiu', session));
    expect(fake.answers.map((a) => a.kind)).toEqual(['logged', 'logged']);
  });

  it('never writes a question opener without its mark', async () => {
    let session = fake.running(KEY, 'pt-BR');
    for (const text of ['será que ela dormiu', 'quando ela dormiu', 'será que fez cocô']) {
      await say(utterance(`lótis, ${text}`, session));
    }
    session = fake.running(KEY, 'en');
    for (const text of ['did she poop', 'has he pooped', 'is she asleep', 'did she fall asleep']) {
      await say(utterance(`Lotties, ${text}`, session, {}, 'en'));
    }
    // "quando ela dormiu", "is she asleep", "did she fall asleep" ask for the last sleep: answered, never written.
    expect(fake.answers.map((a) => a.kind).every((kind) => kind === 'refused' || kind === 'info')).toBe(
      true,
    );
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
  });

  it('asks before a repeat of the same entry within 2 minutes, saying it was just logged; not after', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, mamadeira de 120 ml', session));
    clock += 20_000;
    const again = utterance('lótis, mamadeira de 120 ml', session);
    await say(again);
    expect(lastAnswer()).toMatchObject({
      kind: 'ask',
      speech: 'Já existe uma mamadeira anotada agora há pouco. Diga sim para anotar de novo.',
    });
    expect(await live()).toHaveLength(1);
    confirmYes(again, lastAnswer().token as string);
    await host.idle();
    expect(await live()).toHaveLength(2);
    // Another amount is not a repeat; the same one three minutes later is not either.
    await say(utterance('lótis, mamadeira de 90 ml', session));
    expect(lastAnswer()).toMatchObject({ kind: 'logged' });
    clock += 3 * 60_000;
    await say(utterance('lótis, mamadeira de 120 ml', session));
    expect(lastAnswer()).toMatchObject({ kind: 'logged' });
  });

  it('asks before a bottle that adds a detail to one just logged, and before what was just tapped', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, mamadeira de 120 ml', session));
    clock += 20_000;
    await say(utterance('lótis, mamadeira de 120 ml de fórmula', session));
    expect(lastAnswer()).toMatchObject({ kind: 'ask' });
    // A diaper tapped in the app a moment ago (no origin mark), then said by voice.
    await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: DIAPER_TYPE.id,
        startedAt: new Date(clock - 30_000).toISOString(),
        endedAt: new Date(clock - 30_000).toISOString(),
        payload: { content: 'WET' },
      },
      { now: () => new Date(clock - 30_000) },
    );
    await say(utterance('lótis, fralda de xixi', session));
    expect(lastAnswer()).toMatchObject({
      kind: 'ask',
      speech: 'Já existe uma fralda anotada agora há pouco. Diga sim para anotar de novo.',
    });
    expect(fake.claims).toHaveLength(1);
  });

  it('does not stop an entry edited after the spoken moment, and says so', async () => {
    const nursing = await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: FEEDING_TYPE.id,
        startedAt: new Date(T0 - 20 * 60_000).toISOString(),
        endedAt: null,
        payload: { method: 'breast', side: 'left', via: 'handsfree' },
      },
      { now: () => new Date(T0 - 20 * 60_000) },
    );
    const session = fake.running(KEY, 'pt-BR');
    // Spoken 30 s ago; someone changed the entry 10 s ago.
    const u = utterance('lótis, pausa a mamada', session, { spokenAt: clock - 30_000 });
    await editEvent(db, nursing.id, { notes: 'x' }, { now: () => new Date(clock - 10_000) });
    const before = await db.events.get(nursing.id);
    await say(u);
    expect(fake.claims).toEqual([]);
    expect(lastAnswer()).toMatchObject({ kind: 'refused' });
    expect(await db.events.get(nursing.id)).toEqual(before);
  });

  it('checks the consent again right before the claim', async () => {
    const session = fake.running(KEY, 'pt-BR');
    let reads = 0;
    await host.dispose();
    host = new WakeHost({
      platform: fake,
      db,
      accountKey: KEY,
      app: () => {
        reads += 1;
        return reads === 1 ? app : { ...app, consentOk: false };
      },
      now: () => clock,
      timeBottles: false,
    });
    await host.mount();
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.claims).toEqual([]);
    expect(lastAnswer()).toMatchObject({ kind: 'refused' });
    expect(fake.stops).toContain('consent_required');
    expect(await live()).toEqual([]);
  });

  it('writes nothing for an utterance spoken more than 2 minutes ago, even before its answerBy', async () => {
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, fralda de xixi', session, { spokenAt: clock - 3 * 60 * 60_000 }));
    expect(fake.claims).toEqual([]);
    expect(lastAnswer()).toMatchObject({ kind: 'refused' });
    expect(await live()).toEqual([]);
  });

  it('never writes a replayed utterance id again, so an undone entry stays undone', async () => {
    const session = fake.running(KEY, 'pt-BR');
    const u = utterance('lótis, fralda de xixi', session);
    await say(u);
    await say(utterance('lótis, desfazer', session));
    const undo = lastAnswer();
    expect(undo).toMatchObject({ kind: 'ask' });
    // (The undo is tier B; removing the entry is the runner's job: done here directly as the app's own delete would.)
    await db.events.update(u.id, { deletedAt: new Date(clock).toISOString() });
    // The same id again, on this page and on a fresh page (another host).
    fake.utter({ ...u, answerBy: clock + 3000 });
    await host.idle();
    await host.dispose();
    host = new WakeHost({ platform: fake, db, accountKey: KEY, app: () => app, now: () => clock });
    await host.mount();
    fake.running(KEY, 'pt-BR', { sessionId: session });
    fake.utter({ ...u, answerBy: clock + 3000 });
    await host.idle();
    expect(fake.claims.map((c) => c.id)).toEqual([u.id]);
    expect((await db.events.get(u.id))?.deletedAt).not.toBeNull();
  });
});

describe('the wake host: the adversarial corpora on a real store', () => {
  type PtCase = { id: string; locale: string; text: string };
  const ptCases = (corpusPt as { cases: PtCase[] }).cases;
  const enGroups = (corpusEn as { groups: Record<string, string[]> }).groups;

  async function runAll(language: WakeLanguage, texts: string[]) {
    const session = fake.running(KEY, language);
    for (const text of texts) fake.utter(utterance(text, session, {}, language));
    await host.idle();
    // Every sentence was answered (the pipeline ran), and none was claimed or written.
    expect(fake.answers).toHaveLength(texts.length);
    expect(fake.claims).toEqual([]);
    expect(await db.events.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    for (const a of fake.answers) expect(['refused', 'info', 'ignored']).toContain(a.kind);
  }

  it('writes none of the pt-BR corpus after a wake form', async () => {
    await runAll(
      'pt-BR',
      ptCases.filter((c) => c.locale === 'pt-BR').map((c) => `lótis, ${c.text}`),
    );
  }, 60_000);

  it('writes none of the English corpus after a wake form', async () => {
    await runAll(
      'en',
      Object.values(enGroups)
        .flat()
        .map((text) => `Lotties, ${text}`),
    );
  }, 60_000);

  it('never writes a medicine sentence after any wake form, in either language', async () => {
    const pt = ptCases
      .filter((c) => c.locale === 'pt-BR' && /medicine/.test(c.id))
      .map((c) => c.text);
    const en = enGroups.medicine;
    expect(pt.length).toBeGreaterThan(40);
    expect(en.length).toBeGreaterThan(50);
    await runAll(
      'pt-BR',
      vectors.prefixes['pt-BR'].flatMap((prefix) => pt.map((text) => prefix + text)),
    );
    fake.answers.length = 0;
    await runAll(
      'en',
      vectors.prefixes.en.flatMap((prefix) => en.map((text) => prefix + text)),
    );
  }, 120_000);
});

describe('T10 D6: the policy "ask before every write" on Android', () => {
  const confirmYes = (u: WakeUtterance, token: string) =>
    fake.confirm({
      id: u.id,
      sessionId: u.sessionId,
      accountKey: KEY,
      language: u.language,
      token,
      answer: 'yes',
      answerBy: clock + 3000,
    });

  it('on: every write asks first, in both languages, and writes after a yes', async () => {
    policy = true;
    const session = fake.running(KEY, 'pt-BR');
    const u = utterance('lótis, mamadeira de 120 ml', session);
    await say(u);
    expect(fake.answers).toEqual([
      expect.objectContaining({
        id: u.id,
        kind: 'ask',
        speech: 'Diga sim para anotar uma mamadeira de 120 mililitros.',
      }),
    ]);
    expect(fake.claims).toEqual([]);
    expect(await live()).toEqual([]);
    confirmYes(u, (fake.answers[0] as { token: string }).token);
    await host.idle();
    expect(await db.events.get(u.id)).toMatchObject({ payload: { amount_ml: 120 } });
    expect(fake.answers.at(-1)).toMatchObject({
      kind: 'logged',
      speech: 'Mamadeira de 120 mililitros anotada.',
    });

    const en = fake.running(KEY, 'en');
    const w = utterance('lotties, wet diaper', en, {}, 'en');
    await say(w);
    expect(fake.answers.at(-1)).toMatchObject({
      kind: 'ask',
      speech: 'Say yes to log a wet diaper.',
    });
  });

  it('on: a repeat still asks with the repeat question', async () => {
    policy = true;
    const session = fake.running(KEY, 'pt-BR');
    await createEvent(
      db,
      {
        babyId: BABY_ID,
        typeId: DIAPER_TYPE.id,
        startedAt: new Date(clock - 60_000).toISOString(),
        endedAt: new Date(clock - 60_000).toISOString(),
        payload: { content: 'WET' },
      },
      { now: () => new Date(clock - 60_000) },
    );
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.answers.at(-1)).toMatchObject({
      kind: 'ask',
      speech: 'Já existe uma fralda anotada agora há pouco. Diga sim para anotar de novo.',
    });
  });

  it('on: questions, refusals and session controls answer at once, as before', async () => {
    policy = true;
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, quanto leite hoje', session));
    await say(utterance('lótis, pare de ouvir', session));
    expect(fake.answers.map((a) => a.kind)).toEqual(['info', 'control']);
  });

  it('reads the stored setting per utterance: absent means on, an explicit off writes at once', async () => {
    policy = null;
    clearWakeSettings();
    const session = fake.running(KEY, 'pt-BR');
    await say(utterance('lótis, fralda de cocô', session));
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'ask' });
    // An older stored object without the member reads on too.
    const stored = { owner: KEY, ...DEFAULT_WAKE_SETTINGS, optedIn: true } as Record<
      string,
      unknown
    >;
    delete stored.confirmEveryWrite;
    window.localStorage.setItem('lotties.wake-word.settings', JSON.stringify(stored));
    await say(utterance('lótis, fralda de xixi', session));
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'ask' });
    writeWakeSettings(KEY, { ...DEFAULT_WAKE_SETTINGS, optedIn: true, confirmEveryWrite: false });
    const u = utterance('lótis, mamadeira de 90 ml', session);
    await say(u);
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'logged' });
    expect(await db.events.get(u.id)).toBeTruthy();
    // Another account's choice is not this one's: on.
    writeWakeSettings(OTHER_KEY, {
      ...DEFAULT_WAKE_SETTINGS,
      optedIn: true,
      confirmEveryWrite: false,
    });
    clock += 3 * 60_000;
    await say(utterance('lótis, mamadeira de 150 ml', session));
    expect(fake.answers.at(-1)).toMatchObject({ kind: 'ask' });
  });
});
