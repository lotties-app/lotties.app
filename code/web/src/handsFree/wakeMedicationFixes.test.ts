import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import type { Medication, Prescription } from '../db/models';
import { loadLocale } from '../i18n/i18n';
import enWake from '../i18n/locales/en/wakeWord.json';
import ptWake from '../i18n/locales/pt-BR/wakeWord.json';
import { MEDICATION_TYPE, DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { withTold } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { pageSpeechText } from '../wakeWord/pageSpeechText';
import {
  askSpeech,
  endsWithConfirmWord,
  namesWakeWord,
  twinAskSpeech,
  type SpeechContext,
} from '../wakeWord/wakeSpeech';
import { drainWakeEntry } from './handsFreeRunner';
import { rememberLastWrite } from './lastWrite';
import { reminderFacts } from './medicationFacts';
import { planningSliceOf } from './planningSlice';
import { WAKE_CONFIGS, WAKE_LANGUAGES } from './wakeConfig';
import type { WakeQueueEntry } from './wakeQueue';
import { planOnSlice } from './wakeRules';
import { buildWakeSnapshot } from './wakeSnapshot';

/*
 * Fix round 1 of the wake word medicine commands (design 51 section 18.7, tester findings of 2026-12-08): the medicine
 * list of the iPhone snapshot holds only for its local day; a queued dose carries the revision of the prescription and
 * medicine it was told about; the reminder answer holds up to its next time; every dose question warns that this phone
 * may not know of doses given by others; the opt-in screen no longer says that it never logs a medicine.
 */

const LOG: HandsFreeCommand = { kind: 'log_medication' };
const KEY = 'a0123456789abcdef0123456789abcdef01234567';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const MIN = 60_000;
const baby = { id: BABY_ID, role: 'Owner' as const, userId: 'me' };
const FAMILY_NAME = 'Xarope da família';

const prescriptionRow = (
  id: string,
  medicationId: string,
  patch: Partial<Prescription> = {},
): Prescription => ({
  id,
  babyId: BABY_ID,
  medicationId,
  status: 'active',
  kind: 'asNeeded',
  dose: { amount: 2.5, unit: 'ml', perKg: false, roundingStep: null },
  timesOfDay: null,
  everyMinutes: null,
  dayParts: null,
  dayPartReminders: null,
  minIntervalMinutes: 360,
  maxDosesPer24h: null,
  indication: null,
  intervalGroup: null,
  startDate: '2026-01-01',
  endDate: null,
  prescriber: null,
  instructions: null,
  createdBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...patch,
});

const medicationRow = (id: string, name: string): Medication => ({
  id,
  babyId: BABY_ID,
  name,
  defaultDosage: null,
  notes: null,
  isUsual: false,
  createdAt: '2026-01-01T00:00:00.000Z',
});

let db: BabyRoutineDb;

beforeEach(async () => {
  db = testDatabase();
  rememberLastWrite(null);
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE, MEDICATION_TYPE]);
  await db.medications.put(medicationRow('m1', FAMILY_NAME));
});

afterEach(async () => {
  rememberLastWrite(null);
  await db.delete();
});

async function snapshotAt(nowMs: number) {
  const file = await buildWakeSnapshot(db, {
    accountKey: KEY,
    baby,
    consentOk: true,
    units: 'metric',
    confirmEveryWrite: false,
    nowMs,
  });
  const slice = planningSliceOf(JSON.parse(JSON.stringify(file.slice)));
  if (!slice) throw new Error('no slice');
  return slice;
}

const doses = async () =>
  (await db.events.toArray()).filter(
    (e) => e.typeId === MEDICATION_TYPE.id && e.deletedAt === null,
  );

describe('finding 1: the snapshot medicine list holds for its local day only', () => {
  // Local times (the device's day decides which prescriptions are active), in any time zone.
  const evening = new Date(2026, 10, 28, 23, 0).getTime();
  const afterMidnight = new Date(2026, 10, 29, 0, 30);

  it('a prescription ending today: a dose spoken after midnight is refused, never "logged"', async () => {
    await db.prescriptions.put(prescriptionRow('p1', 'm1', { endDate: '2026-11-28' }));
    const slice = await snapshotAt(evening);
    expect(planOnSlice(LOG, slice, new Date(evening + 10 * MIN)).outcome.code).toBe(
      'medication_logged',
    );
    const plan = planOnSlice(LOG, slice, afterMidnight);
    expect(plan.outcome.code).toBe('medicines_unknown');
    expect(plan.writes).toEqual([]);
  });

  it('a second medicine starting tomorrow: a dose spoken after midnight is refused', async () => {
    await db.prescriptions.put(prescriptionRow('p1', 'm1'));
    await db.medications.put(medicationRow('m2', 'Outro'));
    await db.prescriptions.put(prescriptionRow('p2', 'm2', { startDate: '2026-11-29' }));
    const slice = await snapshotAt(evening);
    expect(planOnSlice(LOG, slice, afterMidnight).outcome.code).toBe('medicines_unknown');
  });

  it('a dose spoken before the snapshot was written, on the day before, is refused too', async () => {
    await db.prescriptions.put(prescriptionRow('p1', 'm1'));
    const slice = await snapshotAt(afterMidnight.getTime());
    expect(planOnSlice(LOG, slice, new Date(evening)).outcome.code).toBe('medicines_unknown');
  });
});

describe('finding 3: a queued dose is written only as it was told', () => {
  const NOW_MS = Date.parse('2026-11-28T15:00:00.000Z');
  const queued = (n: number): WakeQueueEntry => ({
    id: ID(n),
    account: KEY,
    babyId: BABY_ID,
    spokenAt: NOW_MS - 10 * MIN,
    command: LOG,
    tier: 'B',
    confirmedAt: NOW_MS - 10 * MIN + 4000,
    preOutcome: 'medication_logged',
    asked: ['medication'],
    target: null,
    told: '',
  });
  const drain = (e: WakeQueueEntry) =>
    drainWakeEntry(db, e, { accountKey: KEY, units: 'metric', nowMs: NOW_MS });

  async function told(): Promise<WakeQueueEntry> {
    const slice = await snapshotAt(NOW_MS - 20 * MIN);
    const [entry] = withTold(slice, [queued(1)]);
    return entry;
  }

  beforeEach(async () => {
    await db.prescriptions.put(prescriptionRow('p1', 'm1'));
  });

  it('carries an opaque revision: no name, amount or unit', async () => {
    const entry = await told();
    expect(entry.revision).toMatch(/^[0-9a-f]{32,64}$/);
    const slice = await snapshotAt(NOW_MS - 20 * MIN);
    const text = JSON.stringify({ slice, entry });
    for (const word of [FAMILY_NAME, 'Xarope', '2.5']) expect(text).not.toContain(word);
    // The event types name units of their own fields; the medicines and the entry hold none.
    expect(JSON.stringify({ medication: slice.medication, entry })).not.toContain('ml');
    expect(slice.medication.medicines[0].revision).toBe(entry.revision);
  });

  it('writes nothing when the dose changed after it was spoken', async () => {
    const entry = await told();
    await db.prescriptions.put(
      prescriptionRow('p1', 'm1', {
        dose: { amount: 5, unit: 'ml', perKg: false, roundingStep: null },
      }),
    );
    expect(await drain(entry)).toEqual({ verdict: 'changed', outcome: null });
    expect(await doses()).toEqual([]);
  });

  it('writes nothing when the unit or the medicine name changed after it was spoken', async () => {
    const entry = await told();
    await db.prescriptions.put(
      prescriptionRow('p1', 'm1', {
        dose: { amount: 2.5, unit: 'gotas', perKg: false, roundingStep: null },
      }),
    );
    expect(await drain(entry)).toEqual({ verdict: 'changed', outcome: null });
    await db.prescriptions.put(prescriptionRow('p1', 'm1'));
    await db.medications.put(medicationRow('m1', 'Outro nome'));
    expect(await drain(entry)).toEqual({ verdict: 'changed', outcome: null });
    expect(await doses()).toEqual([]);
  });

  it('treats an entry without the revision, or with another one, as changed', async () => {
    const entry = await told();
    const without = { ...entry };
    delete without.revision;
    expect(await drain(without)).toEqual({ verdict: 'changed', outcome: null });
    expect(await drain({ ...entry, revision: '0'.repeat(32) })).toEqual({
      verdict: 'changed',
      outcome: null,
    });
    expect(await doses()).toEqual([]);
    // Unchanged: written, with the values it was told about.
    expect((await drain(entry)).verdict).toBe('written');
    expect(await doses()).toHaveLength(1);
  });
});

describe('the reminder answer holds up to its next time', () => {
  it('until is the next scheduled time itself, not a minute before', () => {
    const scheduled = prescriptionRow('p1', 'm1', {
      kind: 'scheduled',
      timesOfDay: ['14:00', '22:00'],
      minIntervalMinutes: null,
    });
    const facts = reminderFacts(
      { prescriptions: [scheduled], doses: [], utcOffsetMinutes: 0 },
      Date.parse('2026-11-28T10:00:00.000Z'),
      12 * 60 * MIN,
    );
    expect(facts.nextAt).toBe('2026-11-28T14:00:00.000Z');
    expect(facts.until).toBe('2026-11-28T14:00:00.000Z');
  });
});

describe('owner item: every dose question warns that this phone may not know of doses given by others', () => {
  beforeAll(async () => {
    await loadLocale('pt-BR');
    await loadLocale('en');
  });

  const WARNING = {
    'pt-BR': 'Este celular pode não saber de doses dadas por outra pessoa.',
    en: 'This phone may not know about doses given by someone else.',
  } as const;

  it.each(WAKE_LANGUAGES)('%s: the question and the repeat question start with it', (language) => {
    const context: SpeechContext = {
      language,
      units: 'metric',
      now: new Date('2026-11-28T10:00:00.000Z'),
      text: pageSpeechText,
    };
    const outcome = { code: 'medication_logged' as const, at: '2026-11-28T09:59:00.000Z' };
    for (const said of [askSpeech(outcome, context), twinAskSpeech(outcome, context)]) {
      expect(said?.startsWith(`${WARNING[language]} `), said ?? '').toBe(true);
      expect(said?.length ?? 0).toBeGreaterThan(WARNING[language].length + 10);
      for (const other of WAKE_LANGUAGES) {
        expect(namesWakeWord(said as string, WAKE_CONFIGS[other])).toBe(false);
      }
      expect(endsWithConfirmWord(said as string, WAKE_CONFIGS[language])).toBe(false);
    }
  });
});

describe('finding 4: the opt-in screen tells the truth about medicines', () => {
  it('no longer says it never logs a medicine, and says a dose always asks first', () => {
    const screens = [
      [enWake.wakeWord.explainer.points.logs, /gave the medicine/],
      [enWake.wakeWord.explainer.pointsIos.logs, /gave the medicine/],
      [ptWake.wakeWord.explainer.points.logs, /dei o remédio/],
      [ptWake.wakeWord.explainer.pointsIos.logs, /dei o remédio/],
    ] as const;
    for (const [text, phrase] of screens) {
      expect(text).not.toMatch(/never logs a medicine|nunca anota um remédio/);
      expect(text).toMatch(phrase);
    }
  });
});
