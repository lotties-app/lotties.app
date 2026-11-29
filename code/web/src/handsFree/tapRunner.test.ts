import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { EventPayload } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import type { SpeechLocale } from '../voice/numberWords';
import { parseTapAlternatives, type TapReading } from '../voice/tapParser';
import corpus from './adversarialCorpus.json';
import { runHeard, type HandsFreeRunContext } from './handsFreeRunner';
import { rememberLastWrite } from './lastWrite';
import english from './tapEnglishVectors.json';
import review from './tapReviewVectors.json';

/*
 * Tap and speak through its only writer, runHeard, over a real local store (docs/design/49b section 3a): the corpus and
 * the tester's medicine sentences write nothing and queue nothing, the bottles the wake mode would ask about are refused,
 * and the runner's own plan check (tapRules.ts `tapGate`) refuses them even when the parser lets one through (the parser
 * is wrapped so a test can make it return a reading it never gives today). Removing the strict reading from
 * `understand` or `tapGate` from the runner fails this file.
 */

vi.mock('../voice/tapParser', async (importOriginal) => {
  const real = await importOriginal<typeof import('../voice/tapParser')>();
  return { ...real, parseTapAlternatives: vi.fn(real.parseTapAlternatives) };
});

const T0 = new Date('2026-11-28T10:00:00.000Z');
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);

let db: BabyRoutineDb;
let ids: number;

beforeEach(async () => {
  db = testDatabase();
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
});

afterEach(async () => {
  rememberLastWrite(null);
  vi.mocked(parseTapAlternatives).mockClear();
  await db.delete();
});

const context = (locale: SpeechLocale): HandsFreeRunContext => ({
  baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
  locale,
  units: 'metric',
  timeBottles: false,
  options: {
    now: () => at(0),
    newId: () => {
      ids += 1;
      return `hf-${ids}`;
    },
  },
});

const hear = (locale: SpeechLocale, ...alternatives: string[]) =>
  runHeard(db, { alternatives, confidences: alternatives.map(() => 0.9) }, context(locale));

/** A breastfeed and a sleep someone started in the app: what a wrong stop or pause would reach. */
async function othersTimers() {
  const timers: [string, string, EventPayload][] = [
    [
      'nursing',
      FEEDING_TYPE.id,
      { method: 'breast', side: 'left', side_since: at(-10).toISOString() },
    ],
    ['sleep', SLEEP_TYPE.id, { kind: 'nap' }],
  ];
  for (const [id, typeId, payload] of timers) {
    await createEvent(
      db,
      { babyId: BABY_ID, typeId, startedAt: at(-10).toISOString(), endedAt: null, payload },
      { now: () => at(-10), newId: () => id },
    );
  }
}

async function snapshot() {
  return {
    events: await db.events.count(),
    outbox: await db.outbox.count(),
    running: (await db.events.toArray()).filter((e) => e.endedAt === null).map((e) => e.id),
  };
}

describe('runHeard writes nothing for what must never log', () => {
  it.each([false, true])(
    'the adversarial corpus and the medicine sentences (timers running: %s)',
    async (running) => {
      if (running) await othersTimers();
      const before = await snapshot();
      const sentences = [
        ...corpus.cases.map((c) => [c.locale, c.text] as const),
        ...review.medicine.map((c) => [c.locale, c.text] as const),
      ];
      for (const [locale, text] of sentences) {
        const run = await hear(locale as SpeechLocale, text);
        expect(run.createdId, text).toBeNull();
        expect(run.outcome.code, text).not.toMatch(
          /logged|started|stopped|ended|paused|resumed|undone/,
        );
      }
      expect(await snapshot()).toEqual(before);
    },
  );
});

describe('runHeard in English', () => {
  it.each([false, true])(
    "writes nothing for the English audit's must-not-write sentences (timers running: %s)",
    async (running) => {
      if (running) await othersTimers();
      const before = await snapshot();
      for (const c of english.mustNotWrite) {
        const run = await hear('en', c.text);
        expect(run.createdId, c.text).toBeNull();
      }
      expect(await snapshot()).toEqual(before);
    },
  );

  it('logs "four ounce", refuses the bottles worded as a statement and the dose-like ones', async () => {
    expect((await hear('en', 'four ounce')).outcome).toMatchObject({
      code: 'bottle_logged',
      amountMl: 118,
    });
    const before = await snapshot();
    // A feed verb makes the sentence a statement that could be a question (design 49b section 3c).
    for (const text of [
      'she drank 90 ml',
      'she had 4 ounces',
      'she took 3 ounces',
      'fed 100 ml',
      'she finished a 150 ml bottle',
    ]) {
      expect((await hear('en', text)).outcome, text).toEqual({
        code: 'not_understood',
        reason: 'may_be_question',
      });
    }
    for (const text of [
      'she had 5 ml',
      'she took 1 ounce',
      'gave 90 ml',
      'feed her on the right',
    ]) {
      expect((await hear('en', text)).createdId, text).toBeNull();
    }
    expect(await snapshot()).toEqual(before);
  });
});

/** Asked by intonation, written without the "?" the recogniser left out (design 49b section 3c). */
const QUESTION_SHAPED: Readonly<Record<SpeechLocale, readonly string[]>> = {
  'pt-BR': [
    'ela dormiu',
    'dormiu',
    'ele dormiu',
    'o bebê dormiu',
    'já dormiu',
    'ela já dormiu',
    'pegou no sono',
    'o bebê pegou um sono',
    'adormeceu',
    'ela acordou',
    'acordou',
    'já acordou',
    'fez xixi',
    'fez cocô',
    'ela fez xixi',
    'ela já fez cocô',
    'parou de mamar',
    'ela parou de mamar',
    'terminou a mamada',
    'acabou a mamada',
    'começou no peito direito',
    'ela começou no peito esquerdo',
    'o sono acabou',
    'troquei a fralda de xixi',
    'tomou mamadeira de 120',
    'ela tomou mamadeira de 120',
    'já tomou mamadeira de 120',
  ],
  en: [
    'she fell asleep',
    'fell asleep',
    'he fell asleep',
    'baby fell asleep',
    'she already fell asleep',
    'she just fell asleep',
    'she dozed off',
    'woke up',
    'she woke up',
    'she just woke up',
    'she pooped',
    'she peed',
    'he pooped',
    'pooped',
    'done nursing',
    'she stopped nursing',
    'sleep over',
    'nap over',
    'nursing over',
    'changed a wet diaper',
    'she drank 90 ml',
    'she had 4 ounces',
    'had a bottle of 120 ml',
  ],
};

describe('runHeard writes nothing for a command that could be a question (design 49b section 3c)', () => {
  it.each([false, true])('in both languages (timers running: %s)', async (running) => {
    if (running) await othersTimers();
    const before = await snapshot();
    for (const locale of ['pt-BR', 'en'] as const) {
      for (const text of QUESTION_SHAPED[locale]) {
        const run = await hear(locale, text);
        expect(run.createdId, text).toBeNull();
        expect(run.outcome.code, text).not.toMatch(
          /logged|started|stopped|ended|paused|resumed|undone/,
        );
        // Under a clean command too: a statement in any alternative refuses the list.
        const clean = locale === 'en' ? 'wet diaper' : 'fralda de xixi';
        expect((await hear(locale, clean, text)).createdId, `${clean} / ${text}`).toBeNull();
      }
    }
    expect(await snapshot()).toEqual(before);
  });

  it('still writes the noun and imperative forms at once', async () => {
    await othersTimers();
    expect((await hear('pt-BR', 'pausar a mamada')).outcome.code).toBe('timer_paused');
    expect((await hear('pt-BR', 'fim da mamada')).outcome.code).toBe('nursing_stopped');
    expect((await hear('pt-BR', 'fim do sono')).outcome.code).toBe('sleep_ended');
    expect((await hear('pt-BR', 'início do sono')).outcome.code).toBe('sleep_started');
    expect((await hear('en', 'wet diaper')).outcome.code).toBe('diaper_logged');
    expect((await hear('en', 'undo')).outcome.code).toBe('undone');
  });
});

describe('runHeard refuses what the wake mode would ask a "sim" for', () => {
  it('a bottle of 20 ml or less, above 300 ml, or two amounts', async () => {
    for (const alternatives of [
      ['mamadeira de 20'],
      ['mamadeira de 5 ml'],
      ['mamadeira de 350'],
      ['mamadeira de 120', 'mamadeira de 150'],
    ]) {
      const run = await hear('pt-BR', ...alternatives);
      expect(run.outcome.code, alternatives.join(' / ')).toBe('not_understood');
    }
    expect(await db.events.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect((await hear('pt-BR', 'mamadeira de 120')).outcome.code).toBe('bottle_logged');
  });

  it('even when the parser lets one through: the runner checks the plan (tapGate)', async () => {
    const reading = (amountMl: number, amountsAgree: boolean, statement = false): TapReading => ({
      result: { outcome: 'command', command: { kind: 'bottle', amountMl, content: null } },
      index: 0,
      amountsAgree,
      statement,
    });
    // A diaper worded as a statement that could be a question ("fez xixi"), let through by the parser.
    const diaper: TapReading = {
      result: { outcome: 'command', command: { kind: 'diaper', diaper: 'wet' } },
      index: 0,
      amountsAgree: true,
      statement: true,
    };
    for (const [given, reason] of [
      [reading(15, true), 'small_bottle'],
      [reading(400, true), 'large_bottle'],
      [reading(120, false), 'amounts_disagree'],
      [reading(120, true, true), 'may_be_question'],
      [diaper, 'may_be_question'],
    ] as const) {
      vi.mocked(parseTapAlternatives).mockReturnValueOnce(given);
      const run = await hear('pt-BR', 'anything');
      expect(run.outcome).toEqual({ code: 'not_understood', reason });
    }
    expect(await db.events.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('still stops and pauses a timer someone else started, and undoes its own entry', async () => {
    await othersTimers();
    expect((await hear('pt-BR', 'pausar a mamada')).outcome.code).toBe('timer_paused');
    expect((await hear('pt-BR', 'fim da mamada')).outcome.code).toBe('nursing_stopped');
    expect((await hear('pt-BR', 'fim do sono')).outcome.code).toBe('sleep_ended');
    expect((await hear('pt-BR', 'fralda de xixi')).outcome.code).toBe('diaper_logged');
    expect((await hear('pt-BR', 'desfazer')).outcome.code).toBe('undone');
  });
});
