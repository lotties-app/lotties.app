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

  it('logs the natural English bottles and refuses the dose-like ones', async () => {
    for (const [text, ml] of [
      ['she drank 90 ml', 90],
      ['she had 4 ounces', 118],
      ['she took 3 ounces', 89],
      ['fed 100 ml', 100],
      ['four ounce', 118],
      ['she finished a 150 ml bottle', 150],
    ] as const) {
      expect((await hear('en', text)).outcome, text).toMatchObject({
        code: 'bottle_logged',
        amountMl: ml,
      });
    }
    const before = await snapshot();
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
    const reading = (amountMl: number, amountsAgree: boolean): TapReading => ({
      result: { outcome: 'command', command: { kind: 'bottle', amountMl, content: null } },
      index: 0,
      amountsAgree,
    });
    for (const [given, reason] of [
      [reading(15, true), 'small_bottle'],
      [reading(400, true), 'large_bottle'],
      [reading(120, false), 'amounts_disagree'],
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
    expect((await hear('pt-BR', 'parou de mamar')).outcome.code).toBe('nursing_stopped');
    expect((await hear('pt-BR', 'acordou')).outcome.code).toBe('sleep_ended');
    expect((await hear('pt-BR', 'fralda de xixi')).outcome.code).toBe('diaper_logged');
    expect((await hear('pt-BR', 'desfazer')).outcome.code).toBe('undone');
  });
});
