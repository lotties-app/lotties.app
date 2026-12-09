import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../../db/models';
import { planningSlice } from '../../handsFree/planningSlice';
import {
  queueEntryOf,
  WAKE_FILE_VERSION,
  WAKE_QUEUE_FORMAT,
  WAKE_SNAPSHOT_FORMAT,
  type WakeQueueEntry,
  type WakeSnapshotFile,
} from '../../handsFree/wakeQueue';
import { DIAPER_TYPE, SLEEP_TYPE } from '../../test/builtInTypes';
import { ACCOUNT, BABY, context, entry, MIN, withTold } from '../../test/handsFreeContexts';
import { coreBundleId } from './coreBundle';
import type { CoreDecision, CorePending, Lang } from './coreContract';
import { call, confirm, decide, selfCheck, STALE_SNAPSHOT_MS, wakeData } from './wakeCore';

/*
 * The decisions of the iOS wake core (docs/design/51-wake-word.md section 17, D1, D2, D6, D7 and 17.3.3), on the
 * TypeScript modules directly (wakeCore.bundle.test.ts checks the bundle gives the same answers).
 */

const NOW = new Date('2026-11-29T10:00:00');
let serial = 0;
const nextId = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`;

function snapshot(
  events: BabyEvent[] = [],
  patch: Partial<WakeSnapshotFile> = {},
  units: 'metric' | 'us' = 'metric',
): WakeSnapshotFile {
  const file: WakeSnapshotFile = {
    format: WAKE_SNAPSHOT_FORMAT,
    version: WAKE_FILE_VERSION,
    accountKey: ACCOUNT,
    writtenAt: NOW.getTime() - MIN,
    confirmEveryWrite: false,
    blocked: null,
    slice: planningSlice(context(NOW, events), { units, consentOk: true }),
    ...patch,
  };
  return JSON.parse(JSON.stringify(file)) as WakeSnapshotFile;
}

const queueFile = (entries: unknown[]) => ({
  format: WAKE_QUEUE_FORMAT,
  version: WAKE_FILE_VERSION,
  accountKey: ACCOUNT,
  entries,
});

function say(
  text: string,
  options: { snapshot?: unknown; queue?: unknown; language?: Lang; nowMs?: number } = {},
): CoreDecision & { id: string; spokenAt: number; nowMs: number } {
  const spokenAt = NOW.getTime() + 1000;
  const nowMs = options.nowMs ?? spokenAt + 1500;
  const id = nextId();
  const decision = decide({
    language: options.language ?? 'pt-BR',
    nowMs,
    accountKey: ACCOUNT,
    utterance: { id, spokenAt, alternatives: [text], confidences: [null] },
    snapshot: options.snapshot === undefined ? snapshot() : options.snapshot,
    queue: options.queue ?? null,
  });
  return { ...decision, id, spokenAt, nowMs };
}

const yes = (
  pending: CorePending,
  nowMs: number,
  options: { snapshot?: unknown; queue?: unknown } = {},
) =>
  confirm({
    language: pending.language,
    nowMs,
    accountKey: ACCOUNT,
    pending: JSON.parse(JSON.stringify(pending)) as CorePending,
    snapshot: options.snapshot === undefined ? snapshot() : options.snapshot,
    queue: options.queue ?? null,
  });

const appended = (d: CoreDecision) => {
  if (d.kind !== 'write' || d.apply.op !== 'append') throw new Error(JSON.stringify(d));
  return d.apply.entry;
};

describe('decide: the policy (D6)', () => {
  it('off: a clear bottle is a tier A write, appended with exactly the members of the queue file', () => {
    const d = say('lótis, mamadeira de 120 ml');
    expect(d).toMatchObject({ kind: 'write', code: 'bottle_logged' });
    const e = appended(d);
    expect(e).toEqual({
      id: d.id,
      account: ACCOUNT,
      babyId: BABY,
      spokenAt: d.spokenAt,
      command: { kind: 'bottle', amountMl: 120, content: null },
      tier: 'A',
      confirmedAt: null,
      preOutcome: 'bottle_logged',
      asked: [],
      target: null,
      told: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(queueEntryOf(JSON.parse(JSON.stringify(e)))).toEqual(e);
    expect((d as { speech: string }).speech).toBe('Mamadeira de 120 mililitros anotada.');
    // The Live Activity's few words (design 51 T11).
    expect(d).toMatchObject({ label: 'Mamadeira 120 ml' });
  });

  it('on: every write asks; the "sim" appends a tier B entry with what was asked and when', () => {
    const on = snapshot([], { confirmEveryWrite: true });
    const d = say('lótis, mamadeira de 120 ml', { snapshot: on });
    expect(d).toMatchObject({
      kind: 'ask',
      speech: 'Diga sim para anotar uma mamadeira de 120 mililitros.',
    });
    if (d.kind !== 'ask') return;
    expect(d.label).toBe('Mamadeira 120 ml');
    expect(d.pending.asked).toEqual(['always_ask']);
    const c = yes(d.pending, d.nowMs + 3000, { snapshot: on });
    expect(c).toMatchObject({ kind: 'write', label: 'Mamadeira 120 ml' });
    const e = appended(c);
    expect(e).toMatchObject({ tier: 'B', asked: ['always_ask'], confirmedAt: d.nowMs + 3000 });
    expect(queueEntryOf(JSON.parse(JSON.stringify(e)))).toEqual(e);
    expect((c as { speech: string }).speech).toBe('Mamadeira de 120 mililitros anotada.');
  });

  it.each([
    ['pt-BR', 'lótis, acaba de dormir'],
    ['pt-BR', 'lótis, ela acaba de dormir'],
    ['en', 'lotties, just fell asleep'],
    ['en', 'lotties, she just fell asleep'],
  ] as const)('D2: %s "%s" always asks, policy off', (language, text) => {
    const d = say(text, { language });
    expect(d.kind).toBe('ask');
    if (d.kind === 'ask') expect(d.pending.asked).toContain('may_be_question');
  });

  it('the owner\'s example: "lótis, acaba de dormir", "sim" logs the sleep start at the spoken moment', () => {
    const d = say('lótis, acaba de dormir', {
      snapshot: snapshot([], { confirmEveryWrite: true }),
    });
    if (d.kind !== 'ask') throw new Error(d.kind);
    expect(d.pending.asked).toEqual(['may_be_question', 'always_ask']);
    expect(d.speech.startsWith('Diga sim para')).toBe(true);
    const e = appended(
      yes(d.pending, d.nowMs + 4000, { snapshot: snapshot([], { confirmEveryWrite: true }) }),
    );
    expect(e).toMatchObject({
      command: { kind: 'sleep_start' },
      preOutcome: 'sleep_started',
      spokenAt: d.spokenAt,
    });
  });
});

describe('decide: on the snapshot plus the queue', () => {
  const queuedSleep = (minutes: number): WakeQueueEntry => ({
    id: '00000000-0000-4000-9000-000000000001',
    account: ACCOUNT,
    babyId: BABY,
    spokenAt: NOW.getTime() - minutes * MIN,
    command: { kind: 'sleep_start' },
    tier: 'A',
    confirmedAt: null,
    preOutcome: 'sleep_started',
    asked: [],
    target: null,
    told: '',
  });

  it('"acordou" stops the sleep a queued "dormiu" started (asked: a past form), naming it as the target', () => {
    const queue = queueFile(withTold(snapshot().slice!, [queuedSleep(40)]));
    const d = say('lótis, acordou', { queue });
    if (d.kind !== 'ask') throw new Error(d.kind);
    expect(d.pending.asked).toEqual(['may_be_question']);
    expect(appended(yes(d.pending, d.nowMs + 3000, { queue }))).toMatchObject({
      command: { kind: 'sleep_end' },
      preOutcome: 'sleep_ended',
      target: queuedSleep(40).id,
      tier: 'B',
    });
  });

  it('"desfazer" on a queued diaper asks, then removes it from the queue (it was never written)', () => {
    const diaper = {
      ...queuedSleep(10),
      command: { kind: 'diaper', diaper: 'wet' } as const,
      preOutcome: 'diaper_logged' as const,
    };
    const queue = queueFile(withTold(snapshot().slice!, [diaper]));
    const d = say('lótis, desfazer', { queue });
    if (d.kind !== 'ask') throw new Error(d.kind);
    expect(d.pending.undoQueued).toBe(diaper.id);
    expect(yes(d.pending, d.nowMs + 3000, { queue })).toMatchObject({
      kind: 'write',
      apply: { op: 'remove', id: diaper.id },
    });
    // Drained meanwhile: the snapshot has it and the queue does not; the app shows it.
    const written = entry(
      DIAPER_TYPE.id,
      new Date(diaper.spokenAt),
      { id: diaper.id, createdBy: null },
      {
        content: 'WET',
        via: 'handsfree',
      },
    );
    const after = snapshot([written], {
      slice: {
        ...snapshot([written]).slice!,
        last: {
          kind: 'created',
          account: ACCOUNT,
          babyId: BABY,
          eventId: diaper.id,
          entry: 'diaper',
          at: written.startedAt,
          stamp: written.clientUpdatedAt as string,
        },
        lastStored: written,
      },
    });
    expect(yes(d.pending, d.nowMs + 3000, { snapshot: after, queue: queueFile([]) })).toMatchObject(
      {
        kind: 'refused',
        code: 'drained',
        speech: 'Confira no aplicativo se foi anotado.',
      },
    );
  });

  it('D5 race: a queued entry the drain holds (in flight) is never removed; it is undone as a written entry', () => {
    const diaper = withTold(snapshot().slice!, [
      {
        ...queuedSleep(10),
        command: { kind: 'diaper', diaper: 'wet' } as const,
        preOutcome: 'diaper_logged' as const,
      },
    ])[0];
    const queue = queueFile([diaper]);
    const asked = decide({
      language: 'pt-BR',
      nowMs: NOW.getTime() + 2500,
      accountKey: ACCOUNT,
      utterance: {
        id: nextId(),
        spokenAt: NOW.getTime() + 1000,
        alternatives: ['lótis, desfazer'],
        confidences: [null],
      },
      snapshot: snapshot(),
      queue,
      inFlight: [diaper.id.toUpperCase()],
    });
    if (asked.kind !== 'ask') throw new Error(asked.kind);
    expect(asked.pending.undoQueued).toBeNull();
    const undo = confirm({
      language: 'pt-BR',
      nowMs: NOW.getTime() + 5000,
      accountKey: ACCOUNT,
      pending: asked.pending,
      snapshot: snapshot(),
      queue,
      inFlight: [diaper.id],
    });
    expect(appended(undo)).toMatchObject({
      command: { kind: 'undo' },
      target: diaper.id,
      tier: 'B',
    });
    // Asked while not in flight, confirmed while the drain holds it: nothing removed, the app shows it.
    const d = say('lótis, desfazer', { queue });
    if (d.kind !== 'ask') throw new Error(d.kind);
    expect(d.pending.undoQueued).toBe(diaper.id);
    expect(
      confirm({
        language: 'pt-BR',
        nowMs: d.nowMs + 2000,
        accountKey: ACCOUNT,
        pending: d.pending,
        snapshot: snapshot(),
        queue,
        inFlight: [diaper.id],
      }),
    ).toMatchObject({
      kind: 'refused',
      code: 'drained',
      speech: 'Confira no aplicativo se foi anotado.',
    });
  });

  it('a "sim" after the plan changed, after a repeat appeared, or later than a minute writes nothing', () => {
    const d = say('lótis, fralda de xixi', { snapshot: snapshot([], { confirmEveryWrite: true }) });
    if (d.kind !== 'ask') throw new Error(d.kind);
    const twin = entry(DIAPER_TYPE.id, new Date(d.spokenAt - MIN), {}, { content: 'WET' });
    expect(yes(d.pending, d.nowMs + 3000, { snapshot: snapshot([twin]) })).toMatchObject({
      kind: 'refused',
      code: 'changed',
    });
    expect(yes(d.pending, d.spokenAt + 61_000)).toMatchObject({ kind: 'refused', code: 'late' });
    const other = {
      ...snapshot(),
      slice: { ...snapshot().slice!, baby: { id: 'baby-2', role: 'Owner' as const, userId: 'me' } },
    };
    expect(yes(d.pending, d.nowMs + 3000, { snapshot: other })).toMatchObject({ kind: 'refused' });
  });

  it('a repeat asks with the repeat question, and its "sim" carries duplicate', () => {
    const twin = entry(DIAPER_TYPE.id, new Date(NOW.getTime() - MIN), {}, { content: 'WET' });
    const s = snapshot([twin]);
    const d = say('lótis, fralda de xixi', { snapshot: s });
    if (d.kind !== 'ask') throw new Error(d.kind);
    expect(d.speech).toBe(
      'Já existe uma fralda anotada agora há pouco. Diga sim para anotar de novo.',
    );
    expect(appended(yes(d.pending, d.nowMs + 2000, { snapshot: s })).asked).toEqual(['duplicate']);
  });

  it("stopping someone else's sleep asks (others_entry)", () => {
    const sleep = entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 90 * MIN), {}, { kind: 'nap' });
    const d = say('lótis, acordou', { snapshot: snapshot([sleep]) });
    expect(d.kind).toBe('ask');
    if (d.kind === 'ask') expect(d.pending.asked).toContain('others_entry');
  });
});

describe('decide: what is said without writing (D7)', () => {
  it('answers a question, adding "as far as this phone knows" from a snapshot older than 15 minutes', () => {
    expect(say('lótis, quanto leite hoje')).toMatchObject({ kind: 'info', code: 'no_milk_today' });
    const old = snapshot([], { writtenAt: NOW.getTime() - STALE_SNAPSHOT_MS - 2 * MIN });
    const d = say('lótis, quanto leite hoje', { snapshot: old });
    expect(d).toMatchObject({ kind: 'info' });
    expect((d as { speech: string }).speech.endsWith('Pelo que este celular sabe.')).toBe(true);
  });

  it('pauses with the iPhone sentence, stops with the control sentence', () => {
    expect(say('lótis, pausa a escuta')).toMatchObject({
      kind: 'control',
      control: 'pause',
      speech:
        'Escuta pausada por 30 minutos. Ela volta quando você abrir o aplicativo depois disso.',
    });
    expect(say('lotties, stop listening', { language: 'en' })).toMatchObject({
      kind: 'control',
      control: 'stop',
    });
  });

  it('says nothing for silence or the wake word alone', () => {
    expect(say('')).toMatchObject({ kind: 'ignored' });
    expect(say('lótis')).toMatchObject({ kind: 'ignored' });
  });

  it('refuses a question-shaped or negated sentence with its reason', () => {
    expect(say('lótis, ela não dormiu')).toMatchObject({ kind: 'refused', code: 'negation' });
  });

  it.each([
    ['consent_required', 'Não anotei: abra o aplicativo para aceitar os termos.'],
    ['no_baby', null],
    ['role_cannot_log', null],
  ] as const)('refuses on a blocked snapshot (%s)', (blocked, speech) => {
    const d = say('lótis, fralda de xixi', { snapshot: snapshot([], { blocked, slice: null }) });
    expect(d).toMatchObject({ kind: 'refused', code: blocked });
    if (speech) expect((d as { speech: string }).speech).toBe(speech);
  });

  it("refuses with the open-the-app sentence without a snapshot, with another account's, or a broken queue", () => {
    const openApp = 'Não consegui anotar agora. Abra o aplicativo.';
    expect(say('lótis, fralda de xixi', { snapshot: null })).toMatchObject({
      kind: 'refused',
      speech: openApp,
    });
    expect(
      say('lótis, fralda de xixi', { snapshot: { ...snapshot(), accountKey: 'another-account' } }),
    ).toMatchObject({ kind: 'refused', speech: openApp });
    expect(say('lótis, fralda de xixi', { queue: { format: 'x' } })).toMatchObject({
      kind: 'refused',
      speech: openApp,
    });
  });

  it('refuses a spoken moment the clock cannot have', () => {
    expect(say('lótis, fralda de xixi', { nowMs: NOW.getTime() - 10 * MIN })).toMatchObject({
      kind: 'refused',
      code: 'clock',
    });
  });
});

describe('call, wakeData, selfCheck', () => {
  it('never throws and names no message', () => {
    expect(call('nothing', '{}')).toBe('{"ok":false,"error":"unknown_entry"}');
    expect(call('toString', '{}')).toBe('{"ok":false,"error":"unknown_entry"}');
    expect(call('decide', '{')).toBe('{"ok":false,"error":"bad_input"}');
    expect(call('decide', 'null')).toBe('{"ok":false,"error":"bad_input"}');
    expect(
      call(
        'decide',
        JSON.stringify({
          language: 'pt-BR',
          nowMs: NOW.getTime(),
          accountKey: ACCOUNT,
          utterance: {
            id: nextId(),
            spokenAt: NOW.getTime(),
            alternatives: ['fralda'],
            confidences: [null],
          },
          snapshot: { ...snapshot(), slice: { ...snapshot().slice!, events: 'x' } },
          queue: null,
        }),
      ),
    ).toMatch(/^\{"ok":true/);
    expect(JSON.parse(call('version', '{}'))).toEqual({
      ok: true,
      value: { core: 1, snapshotFormat: 1, queueFormat: 1, bundle: coreBundleId() },
    });
  });

  it('gives native the committed data of each language', () => {
    for (const [language, file] of [
      ['pt-BR', 'commandGrammar.json'],
      ['en', 'commandGrammar.en.json'],
    ] as const) {
      const data = wakeData(language);
      const committed = JSON.parse(
        readFileSync(path.resolve(__dirname, '../../handsFree', file), 'utf8'),
      ) as unknown;
      expect(data.commandGrammar).toEqual(committed);
      expect(data.wake.unk).toBe('[unk]');
      expect(data.timings.commandMaxMs).toBe(8000);
      expect(data.confirm.listenMs).toBe(4000);
    }
    expect(wakeData('pt-BR').selfWake).toEqual(
      expect.arrayContaining(['lótis', 'lotes', 'lotties']),
    );
    expect(wakeData('en').locale).toBe('en-US');
    expect(wakeData('pt-BR').sentences).toEqual({
      notConfirmed: 'Não anotei.',
      openApp: 'Não consegui anotar agora. Abra o aplicativo.',
      checkInApp: 'Confira no aplicativo se foi anotado.',
      notLoggedNight:
        'Nada anotado: no modo noturno não posso pedir confirmação. Anote no aplicativo.',
    });
    expect(wakeData('en').sentences.notConfirmed).toBe("Okay, I didn't log it.");
  });

  it('passes its own check', () => {
    expect(selfCheck()).toEqual({ ok: true, problems: [] });
  });
});

describe('decide: a list read by pooling it (design 51 section 18)', () => {
  const sayList = (alternatives: string[], options: { snapshot?: unknown } = {}) => {
    const spokenAt = NOW.getTime() + 1000;
    return decide({
      language: 'pt-BR',
      nowMs: spokenAt + 1500,
      accountKey: ACCOUNT,
      utterance: {
        id: nextId(),
        spokenAt,
        alternatives,
        confidences: alternatives.map(() => null),
      },
      snapshot: options.snapshot === undefined ? snapshot() : options.snapshot,
      queue: null,
    });
  };

  it('a write read loosely asks for a "sim" even with the policy off, and says what it would log', () => {
    const d = sayList(['lótis, fralda de cocô', 'lótis, de cocô', 'lótis, a fralda de cocô']);
    expect(d).toMatchObject({ kind: 'ask', code: 'diaper_logged' });
    if (d.kind !== 'ask') throw new Error('not asked');
    expect(d.pending.asked).toContain('heard_loosely');
    expect(d.speech).toMatch(/^Diga sim para anotar/);
  });

  it('the same words in one clear alternative stay a tier A write with the policy off', () => {
    expect(sayList(['lótis, fralda de cocô'])).toMatchObject({ kind: 'write' });
  });

  it('a question read loosely is answered at once', () => {
    const d = sayList(['lótis, quanto leite hoje', 'lótis, quanto', 'lótis, quanto dois']);
    expect(d).toMatchObject({ kind: 'info', code: 'no_milk_today' });
  });

  it('a question the app cannot answer says so', () => {
    const d = sayList(['lótis, quando foi a última', 'lótis, quando foi a última parou de']);
    expect(d).toMatchObject({ kind: 'refused', code: 'question' });
    expect((d as { speech: string }).speech).toMatch(/^Ainda não sei responder isso\./);
  });

  it('answers the last diaper and the last sleep from the snapshot', () => {
    const events = [
      entry(DIAPER_TYPE.id, new Date(NOW.getTime() - 40 * MIN), {}, { content: 'DIRTY' }),
      entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 30 * MIN), {}, { kind: 'nap' }),
    ];
    const file = snapshot(events);
    expect(
      sayList(['lótis, quando foi a última fralda de cocô'], { snapshot: file }),
    ).toMatchObject({ kind: 'info', code: 'last_diaper' });
    expect(sayList(['lótis, quando ela dormiu'], { snapshot: file })).toMatchObject({
      kind: 'info',
      code: 'last_sleep',
    });
  });
});
