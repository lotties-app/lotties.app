import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { Medication, Prescription } from '../db/models';
import { loadLocale } from '../i18n/i18n';
import corpus from './adversarialCorpus.json';
import corpusEn from './adversarialCorpus.en.json';
import vectors from './wakeCommandVectors.json';
import { MEDICATION_TYPE, DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { busyDay, entry, MEDICINE, MIN, withMedicine, withTold } from '../test/handsFreeContexts';
import { parseTapAlternatives } from '../voice/tapParser';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import { pageSpeechText } from '../wakeWord/pageSpeechText';
import { infoSpeech, medicationNotice, type SpeechContext } from '../wakeWord/wakeSpeech';
import { planHandsFree, type HandsFreeContext } from './handsFreeRules';
import { drainWakeEntry, planWakeHeard, writeWake, type WakeRunContext } from './handsFreeRunner';
import { rememberLastWrite } from './lastWrite';
import { medicationFacts } from './medicationFacts';
import { planningSlice, planningSliceOf, withoutMedicineDetails } from './planningSlice';
import { tapGate } from './tapRules';
import {
  medicationCommandIn,
  medicationCommandOf,
  WAKE_MEDICATION_PHRASES,
} from './wakeMedication';
import { parseWakeAlternatives } from './wakeParser';
import { toldOf, type WakeQueueEntry } from './wakeQueue';
import { planOnSlice, planWake, understandWake, wakeTier, type WakePlan } from './wakeRules';
import { buildWakeSnapshot } from './wakeSnapshot';

/*
 * Medication in the wake word mode (docs/design/51-wake-word.md section 18.7, owner decision 2026-12-07): only the
 * exact sentences, only with exactly one medicine with a fixed dose, the app's own "given" entry, never written without
 * a spoken "sim" (live and queued), the reminder answer only while it holds, always with the notice, and nothing of a
 * name, an amount, a unit or an interval in the iPhone snapshot. Adversarial: every other shape writes nothing.
 */

const prefixes = vectors.prefixes as Record<SpeechLocale, string[]>;
const parseCtx = (locale: SpeechLocale) => ({ locale, units: 'metric' as const });
const parsed = (locale: SpeechLocale, ...alternatives: string[]) =>
  parseWakeAlternatives(alternatives, parseCtx(locale));
const kindOf = (result: ReturnType<typeof parsed>['result']) =>
  result.outcome === 'command' ? result.command.kind : null;
const MEDICATION_KINDS: ReadonlySet<string> = new Set([
  'log_medication',
  'ask_medication_reminder',
]);

const LOG: HandsFreeCommand = { kind: 'log_medication' };
const ASK: HandsFreeCommand = { kind: 'ask_medication_reminder' };

/** Sentences close to the medicine commands that must never log a dose. */
const NEAR_MISSES: Record<SpeechLocale, string[]> = {
  'pt-BR': [
    'não dei o remédio',
    'nao dei o remedio',
    'dei o remédio?',
    'dei o remédio de 5 ml',
    'dei o remédio 2',
    'dei 2 remédios',
    'dei 5 ml do remédio',
    'dei o remédio dipirona',
    'dei o remédio da garganta',
    'dei o remédio agora',
    'ela dei o remédio',
    'eu dei o remédio',
    'já dei o remédio',
    'dei o remedinho',
    'dei a dipirona',
    'dei o xarope',
    'dá o remédio',
    'dar o remédio',
    'vou dar o remédio',
    'dei o remédio e a mamadeira',
    'mamadeira de 120 e dei o remédio',
    'dei o',
    'remédio',
    'o remédio',
    'tem algum remédio para dar amanhã',
    'tem algum remédio para dar 2',
    'tem algum remédio',
    'não tem remédio para dar',
  ],
  en: [
    "didn't give the medicine",
    'did not give the medicine',
    'never gave the medicine',
    'gave the medicine?',
    'gave the medicine 5 ml',
    'gave 5 ml of the medicine',
    'gave the medicine twice',
    'gave her the medicine',
    'i gave the medicine',
    'gave the tylenol',
    'gave the medicines',
    'give the medicine',
    'gave the medicine and a bottle',
    'medicine',
    'the medicine',
    'is any medicine due tomorrow',
    'is any medicine due at 5',
    'any medicine due',
  ],
};

describe('the medicine sentences', () => {
  it.each(['pt-BR', 'en'] as const)(
    '%s: each phrase after every wake form is its command',
    (locale) => {
      const logs = locale === 'pt-BR' ? ['dei o remédio', 'dei o remedio'] : ['gave the medicine'];
      const asks =
        locale === 'pt-BR'
          ? ['tem algum remédio para dar', 'tem remédio para dar', 'tem algum remédio para dar?']
          : ['is any medicine due', 'is any medicine due?'];
      for (const prefix of prefixes[locale]) {
        for (const text of logs) {
          const read = parsed(locale, prefix + text);
          expect(read.result, `${prefix}${text}`).toEqual({ outcome: 'command', command: LOG });
          expect(read.loose).toBe(false);
        }
        for (const text of asks) {
          expect(parsed(locale, prefix + text).result, `${prefix}${text}`).toEqual({
            outcome: 'command',
            command: ASK,
          });
        }
      }
    },
  );

  it.each(['pt-BR', 'en'] as const)(
    '%s: a near miss after any wake form is never a dose',
    (locale) => {
      for (const prefix of prefixes[locale]) {
        for (const text of NEAR_MISSES[locale]) {
          const result = parsed(locale, prefix + text).result;
          expect(kindOf(result), `${prefix}${text}`).not.toBe('log_medication');
        }
      }
    },
  );

  it('logs only when every alternative of the list says the same sentence', () => {
    expect(kindOf(parsed('pt-BR', 'dei o remédio', 'dei o remédio').result)).toBe('log_medication');
    for (const other of [
      'dei o remédio de 5 ml',
      'não dei o remédio',
      'dei a dipirona',
      'tem remédio para dar',
    ]) {
      expect(kindOf(parsed('pt-BR', 'dei o remédio', other).result), other).not.toBe(
        'log_medication',
      );
      expect(kindOf(parsed('pt-BR', other, 'dei o remédio').result), other).not.toBe(
        'log_medication',
      );
    }
    expect(kindOf(parsed('en', 'gave the medicine', 'gave her the medicine').result)).not.toBe(
      'log_medication',
    );
    expect(medicationCommandOf([], 'pt-BR')).toBeNull();
  });

  it('the pooled reading never gives a medicine command', () => {
    const lists: [SpeechLocale, string[]][] = [];
    for (const locale of ['pt-BR', 'en'] as const) {
      const near = NEAR_MISSES[locale];
      const exact = WAKE_MEDICATION_PHRASES[locale].log[0].join(' ');
      for (const a of near) {
        lists.push([locale, [a]]);
        lists.push([locale, [exact, a]]);
        lists.push([locale, [a, exact]]);
        for (const b of near.slice(0, 6)) lists.push([locale, [a, b, exact]]);
      }
    }
    for (const [locale, list] of lists) {
      const read = parsed(locale, ...list);
      const kind = kindOf(read.result);
      if (kind !== null && MEDICATION_KINDS.has(kind)) {
        expect(read.loose, list.join(' | ')).toBe(false);
        expect(list.every((text) => medicationCommandIn(text, locale) !== null)).toBe(true);
      }
    }
  });

  it('tap and speak keeps refusing every medicine sentence', () => {
    for (const locale of ['pt-BR', 'en'] as const) {
      const phrases = [
        ...WAKE_MEDICATION_PHRASES[locale].log,
        ...WAKE_MEDICATION_PHRASES[locale].ask,
      ];
      for (const words of phrases) {
        const reading = parseTapAlternatives([words.join(' ')], parseCtx(locale));
        expect(reading.result.outcome, words.join(' ')).not.toBe('command');
      }
    }
  });
});

const createOf = (plan: WakePlan) =>
  plan.writes[0] as Extract<WakePlan['writes'][number], { op: 'create' }>;

describe('log_medication: the app\'s "given" entry, only for one medicine with a fixed dose', () => {
  it('writes the registered medicine, prescription and dose as the app copies them', () => {
    const ctx = withMedicine();
    const plan = planHandsFree(LOG, ctx);
    expect(plan.outcome).toEqual({ code: 'medication_logged', at: ctx.now.toISOString() });
    expect(plan.remember).toBe('created');
    expect(plan.writes).toEqual([
      expect.objectContaining({
        op: 'create',
        typeId: MEDICATION_TYPE.id,
        startedAt: ctx.now.toISOString(),
        endedAt: ctx.now.toISOString(),
        undoable: 'medication',
        payload: {
          medications: [
            {
              medicationId: MEDICINE.medicationId,
              name: MEDICINE.name,
              dose: { amount: 2.5, unit: 'ml' },
              prescriptionId: MEDICINE.prescriptionId,
            },
          ],
          via: 'handsfree',
        },
      }),
    ]);
  });

  it('refuses with none, two, a per-kg dose, no medication type, or a role that cannot log', () => {
    const second = { ...MEDICINE, medicationId: 'med-b', prescriptionId: 'rx-b' };
    const cases: [HandsFreeContext, string][] = [
      [withMedicine(busyDay(), { medicines: [] }), 'no_medicine'],
      [withMedicine(busyDay(), { medicines: [MEDICINE, second] }), 'several_medicines'],
      [withMedicine(busyDay(), { medicines: [{ ...MEDICINE, perKg: true }] }), 'medicine_per_kg'],
      [{ ...withMedicine(), types: busyDay().types }, 'not_available'],
      [{ ...withMedicine(), medication: undefined }, 'no_medicine'],
      [{ ...withMedicine(), baby: { ...busyDay().baby, role: 'Viewer' } }, 'not_allowed'],
      [{ ...withMedicine(), baby: { ...busyDay().baby, role: 'Doctor' } }, 'not_allowed'],
    ];
    for (const [ctx, code] of cases) {
      const plan = planHandsFree(LOG, ctx);
      expect(plan.outcome.code, code).toBe(code);
      expect(plan.writes).toEqual([]);
    }
  });

  it('is always tier B with the reason medication, whatever the other signals say', () => {
    const ctx = withMedicine();
    const plan = planWake(LOG, ctx);
    for (const confirmEveryWrite of [false, true]) {
      for (const noisy of [false, true]) {
        const tier = wakeTier(plan, ctx, { noisy, amountsAgree: true, confirmEveryWrite });
        expect(tier.tier).toBe('B');
        if (tier.tier === 'B') expect(tier.reasons).toContain('medication');
      }
    }
    // Tap and speak has no "sim": the same plan is refused there.
    expect(tapGate(plan, ctx, { amountsAgree: true, statement: false })).toEqual({
      outcome: { code: 'not_understood', reason: 'medication' },
      writes: [],
      remember: null,
    });
  });

  it('a second dose of the same medicine a moment later asks about the repeat too', () => {
    const ctx = withMedicine();
    const given = entry(
      MEDICATION_TYPE.id,
      new Date(ctx.now.getTime() - MIN),
      {},
      {
        medications: [
          { medicationId: MEDICINE.medicationId, prescriptionId: MEDICINE.prescriptionId },
        ],
      },
    );
    const again = { ...ctx, events: [...ctx.events, given] };
    const tier = wakeTier(planWake(LOG, again), again, {
      noisy: false,
      amountsAgree: true,
      checkTwins: true,
    });
    expect(tier).toEqual({
      tier: 'B',
      reasons: expect.arrayContaining(['medication', 'duplicate']),
    });
  });
});

describe('the adversarial corpora on a log with one medicine', () => {
  const heard = (text: string) => ({ alternatives: [text], confidences: [null] });
  const allPt = corpus.cases.filter((c) => c.locale === 'pt-BR').map((c) => c.text);
  const allEn = Object.values(corpusEn.groups).flat();
  const exact: Record<SpeechLocale, readonly string[]> = {
    'pt-BR': ['dei o remédio'],
    en: ['gave the medicine'],
  };

  it.each([
    ['pt-BR', allPt],
    ['en', allEn],
  ] as const)(
    '%s: only the exact sentence plans a dose, and always behind a "sim"',
    (locale, texts) => {
      const ctx = withMedicine();
      for (const text of texts) {
        for (const prefix of prefixes[locale]) {
          const understood = understandWake(heard(prefix + text), {
            ...ctx,
            locale,
            units: 'metric',
          });
          if (!understood.ok || 'session' in understood) continue;
          const plan = planWake(understood.command, ctx);
          if (plan.writes.length === 0) continue;
          expect(exact[locale], `${prefix}${text}`).toContain(text);
          const tier = wakeTier(plan, ctx, { noisy: false, amountsAgree: understood.amountsAgree });
          expect(tier.tier).toBe('B');
          if (tier.tier === 'B') expect(tier.reasons).toContain('medication');
        }
      }
    },
    60_000,
  );
});

describe("ask_medication_reminder: the family's own reminders, while they hold", () => {
  it('answers the count and the next time between `at` and `until`', () => {
    const ctx = withMedicine();
    const plan = planHandsFree(ASK, { ...ctx, now: new Date(ctx.now.getTime() + 30 * MIN) });
    expect(plan).toEqual({
      outcome: {
        code: 'medication_reminder',
        due: 1,
        nextAt: new Date(ctx.now.getTime() + 120 * MIN).toISOString(),
      },
      writes: [],
      remember: null,
    });
  });

  it('says only that the app tells it before `at`, from `until`, after a dose, without facts', () => {
    const ctx = withMedicine();
    const at = ctx.now.getTime();
    const dose = entry(MEDICATION_TYPE.id, new Date(at + MIN), {}, { medications: [] });
    const onlyAt = withMedicine(busyDay(), {
      reminder: { at: ctx.now.toISOString(), due: 0, nextAt: null, until: null },
    });
    // `until: null` holds at `at` only.
    expect(planHandsFree(ASK, onlyAt).outcome.code).toBe('medication_reminder');
    const cases: HandsFreeContext[] = [
      { ...ctx, now: new Date(at - MIN) },
      { ...ctx, now: new Date(at + 120 * MIN) },
      { ...ctx, now: new Date(at + 5 * MIN), events: [...ctx.events, dose] },
      {
        ...ctx,
        medication: {
          medicines: [MEDICINE],
          medicinesValid: ctx.medication?.medicinesValid ?? null,
          reminder: null,
        },
      },
      { ...ctx, medication: undefined },
      { ...onlyAt, now: new Date(at + 1) },
    ];
    for (const c of cases) {
      expect(planHandsFree(ASK, c)).toEqual({
        outcome: { code: 'reminder_unknown' },
        writes: [],
        remember: null,
      });
    }
  });

  it('a Doctor never gets reminders; a Viewer and a Caregiver do', () => {
    const ctx = withMedicine();
    expect(planHandsFree(ASK, { ...ctx, baby: { ...ctx.baby, role: 'Doctor' } }).outcome.code).toBe(
      'not_allowed',
    );
    for (const role of ['Viewer', 'Caregiver'] as const) {
      expect(planHandsFree(ASK, { ...ctx, baby: { ...ctx.baby, role } }).outcome.code).toBe(
        'medication_reminder',
      );
    }
  });
});

describe('the spoken reminder answer', () => {
  beforeAll(async () => {
    await loadLocale('pt-BR');
    await loadLocale('en');
  });

  it.each(['pt-BR', 'en'] as const)(
    '%s: always ends with the notice, the stale note before it',
    (language) => {
      const context: SpeechContext = {
        language,
        units: 'metric',
        now: new Date('2026-11-28T10:00:00.000Z'),
        text: pageSpeechText,
      };
      const notice = medicationNotice(context);
      expect(notice.length).toBeGreaterThan(40);
      const outcomes = [
        { code: 'medication_reminder' as const, due: 0, nextAt: null },
        { code: 'medication_reminder' as const, due: 2, nextAt: '2026-11-28T12:00:00.000Z' },
        { code: 'medication_reminder' as const, due: 0, nextAt: '2026-11-28T12:00:00.000Z' },
        { code: 'reminder_unknown' as const },
      ];
      for (const outcome of outcomes) {
        const said = infoSpeech(outcome, context) as string;
        expect(said.endsWith(notice), said).toBe(true);
        const stale = infoSpeech(outcome, context, 'AS-OF') as string;
        expect(stale.endsWith(`AS-OF ${notice}`), stale).toBe(true);
        expect(said).not.toMatch(
          /\d+([.,]\d+)?\s*(ml|mililitros?|milliliters?|mg|gotas?|drops?)\b/i,
        );
      }
    },
  );
});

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

describe('medicationFacts', () => {
  const NOW = new Date('2026-11-28T10:00:00.000Z');
  const rows = (prescriptions: Prescription[]) => ({
    medications: [medicationRow('m1', 'Um'), medicationRow('m2', 'Dois')],
    prescriptions,
    events: [],
    medicationTypeIds: new Set([MEDICATION_TYPE.id]),
  });

  it('lists only the active prescriptions of today with a registered medicine, by id', () => {
    const facts = medicationFacts(
      rows([
        prescriptionRow('p3', 'm2'),
        prescriptionRow('p1', 'm1', {
          dose: { amount: 1, unit: 'gota', perKg: true, roundingStep: null },
        }),
        prescriptionRow('p2', 'm1', { status: 'stopped' }),
        prescriptionRow('p4', 'm1', { deletedAt: '2026-11-20T00:00:00.000Z' }),
        prescriptionRow('p5', 'm1', { endDate: '2026-11-27' }),
        prescriptionRow('p6', 'm1', { startDate: '2026-11-29' }),
        prescriptionRow('p7', 'missing'),
      ]),
      NOW,
      0,
    );
    expect(facts.medicines).toEqual([
      {
        medicationId: 'm1',
        prescriptionId: 'p1',
        perKg: true,
        name: 'Um',
        revision: expect.any(String) as unknown as string,
        dose: { amount: 1, unit: 'gota' },
      },
      {
        medicationId: 'm2',
        prescriptionId: 'p3',
        perKg: false,
        name: 'Dois',
        revision: expect.any(String) as unknown as string,
        dose: { amount: 2.5, unit: 'ml' },
      },
    ]);
  });

  it('answers a scheduled reminder and holds it until the answer changes, never past the next time', () => {
    const scheduled = prescriptionRow('p1', 'm1', {
      kind: 'scheduled',
      timesOfDay: ['14:00', '22:00'],
      minIntervalMinutes: null,
    });
    const facts = medicationFacts(rows([scheduled]), NOW, 0, 12 * 60 * MIN);
    expect(facts.reminder?.at).toBe(NOW.toISOString());
    expect(facts.reminder?.nextAt).toBe('2026-11-28T14:00:00.000Z');
    const until = Date.parse(facts.reminder?.until as string);
    expect(until).toBeGreaterThan(NOW.getTime());
    expect(until).toBeLessThanOrEqual(Date.parse('2026-11-28T14:00:00.000Z'));
    // Live (no horizon): the answer holds only at `now`.
    expect(medicationFacts(rows([scheduled]), NOW, 0).reminder?.until).toBeNull();
  });
});

describe('the iPhone snapshot keeps no name, amount, unit or interval', () => {
  const given = (ctx: HandsFreeContext) =>
    entry(
      MEDICATION_TYPE.id,
      new Date(ctx.now.getTime() - MIN),
      { createdAt: new Date(ctx.now.getTime() - MIN).toISOString() },
      {
        medications: [
          {
            medicationId: MEDICINE.medicationId,
            name: MEDICINE.name,
            dose: { amount: 7.5, unit: 'gotas' },
            prescriptionId: MEDICINE.prescriptionId,
          },
        ],
        via: 'handsfree',
      },
    );

  it('holds ids, the per-kg flag and the reminder facts only, and reads back the same', () => {
    const base = withMedicine();
    const ctx = { ...base, events: [...base.events, given(base)] };
    const slice = planningSlice(ctx, { units: 'metric', consentOk: true });
    const text = JSON.stringify(slice);
    for (const forbidden of [MEDICINE.name, 'Paracetamol', 'gotas', '7.5', '2.5', '"dose"']) {
      expect(text).not.toContain(forbidden);
    }
    expect(slice.medication).toEqual({
      medicines: [
        {
          medicationId: 'med-a',
          prescriptionId: 'rx-a',
          perKg: false,
          revision: MEDICINE.revision,
        },
      ],
      medicinesValid: base.medication?.medicinesValid,
      reminder: base.medication?.reminder,
    });
    expect(slice.events.some((e) => e.typeId === MEDICATION_TYPE.id)).toBe(true);
    expect(planningSliceOf(JSON.parse(text))).toEqual(slice);
  });

  it('the phone plans the same dose and the same fingerprint as the page, without the details', () => {
    const ctx = withMedicine();
    const slice = planningSlice(ctx, { units: 'metric', consentOk: true });
    const page = planWake(LOG, ctx);
    const phone = planOnSlice(LOG, slice, ctx.now);
    expect(phone.outcome).toEqual(page.outcome);
    expect(createOf(phone).payload).toEqual(withoutMedicineDetails(createOf(page).payload));
    expect(toldOf(phone, slice.events)).toBe(toldOf(page, ctx.events));
    expect(planOnSlice(ASK, slice, ctx.now).outcome).toEqual(planHandsFree(ASK, ctx).outcome);
  });
});

/* ---------- the local store: no dose without a spoken "sim", live and queued ---------- */

const NOW_MS = Date.parse('2026-11-28T15:00:00.000Z');
const KEY = 'a0123456789abcdef0123456789abcdef01234567';
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const baby = { id: BABY_ID, role: 'Owner' as const, userId: 'me' };
const FAMILY_NAME = 'Xarope da família';
const STORED_DOSE = {
  medicationId: 'm1',
  name: FAMILY_NAME,
  dose: { amount: 2.5, unit: 'ml' },
  prescriptionId: 'p1',
};

describe('the store', () => {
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
    await db.prescriptions.put(prescriptionRow('p1', 'm1'));
  });

  afterEach(async () => {
    rememberLastWrite(null);
    await db.delete();
  });

  const doses = async () =>
    (await db.events.toArray()).filter(
      (e) => e.typeId === MEDICATION_TYPE.id && e.deletedAt === null,
    );

  async function addSecondMedicine() {
    await db.medications.put(medicationRow('m2', 'Outro'));
    await db.prescriptions.put(prescriptionRow('p2', 'm2'));
  }

  describe('Android: writeWake', () => {
    const run = (n: number, patch: Partial<WakeRunContext> = {}): WakeRunContext => ({
      baby,
      locale: 'pt-BR',
      units: 'metric',
      timeBottles: false,
      eventId: ID(n),
      spokenAt: NOW_MS - 2000,
      noisy: false,
      confirmEveryWrite: false,
      plannedAt: () => NOW_MS,
      ...patch,
    });
    const heard = { alternatives: ['dei o remédio'], confidences: [0.95] };

    it('asks first, writes nothing without a "sim", and writes the app\'s entry after one', async () => {
      const ctx = run(1);
      const decision = await planWakeHeard(db, heard, ctx);
      if (decision.kind !== 'plan') throw new Error('not a plan');
      // "dei" is also a past form (may_be_question): tier B either way, and the dose needs the "sim" by itself.
      expect(decision.tier).toEqual({
        tier: 'B',
        reasons: expect.arrayContaining(['medication']) as unknown,
      });
      let claims = 0;
      const claim = () => {
        claims += 1;
        return Promise.resolve(true);
      };
      for (const asked of [undefined, 'none'] as const) {
        expect(
          await writeWake(db, decision.command, { ...ctx, asked }, decision.plan, claim),
        ).toEqual({ status: 'changed', claimed: false });
      }
      expect(claims).toBe(0);
      expect(await doses()).toEqual([]);
      expect(await db.outbox.count()).toBe(0);
      const written = await writeWake(
        db,
        decision.command,
        { ...ctx, asked: 'yes' },
        decision.plan,
        claim,
      );
      expect(written).toMatchObject({ status: 'written', outcome: { code: 'medication_logged' } });
      expect(await db.events.get(ID(1))).toMatchObject({
        typeId: MEDICATION_TYPE.id,
        startedAt: new Date(ctx.spokenAt).toISOString(),
        payload: { medications: [STORED_DOSE], via: 'handsfree' },
      });
    });

    it('with two medicines or a per-kg dose plans nothing at all', async () => {
      await addSecondMedicine();
      expect(await planWakeHeard(db, heard, run(2))).toMatchObject({
        kind: 'plan',
        plan: { outcome: { code: 'several_medicines' }, writes: [] },
      });
      await db.prescriptions.delete('p2');
      await db.prescriptions.put(
        prescriptionRow('p1', 'm1', {
          dose: { amount: 1, unit: 'ml', perKg: true, roundingStep: null },
        }),
      );
      expect(await planWakeHeard(db, heard, run(3))).toMatchObject({
        kind: 'plan',
        plan: { outcome: { code: 'medicine_per_kg' }, writes: [] },
      });
    });
  });

  describe('iPhone: the queue drain', () => {
    const queued = (n: number, patch: Partial<WakeQueueEntry> = {}): WakeQueueEntry => ({
      id: ID(n),
      account: KEY,
      babyId: BABY_ID,
      spokenAt: NOW_MS - 10 * MIN,
      command: LOG,
      tier: 'B',
      confirmedAt: null,
      preOutcome: 'medication_logged',
      asked: ['medication'],
      target: null,
      told: '',
      ...patch,
    });

    async function tell(entries: WakeQueueEntry[]): Promise<WakeQueueEntry[]> {
      const file = await buildWakeSnapshot(db, {
        accountKey: KEY,
        baby,
        consentOk: true,
        units: 'metric',
        confirmEveryWrite: false,
        nowMs: NOW_MS - 20 * MIN,
      });
      if (!file.slice) throw new Error('blocked');
      const text = JSON.stringify(file);
      expect(text).not.toContain('Xarope');
      expect(text).not.toContain('2.5');
      expect(text).not.toContain('360');
      return withTold(file.slice, entries);
    }

    const drain = (e: WakeQueueEntry) =>
      drainWakeEntry(db, e, { accountKey: KEY, units: 'metric', nowMs: NOW_MS });
    const confirmed = (e: WakeQueueEntry) => ({ ...e, confirmedAt: e.spokenAt + 4000 });

    it('never writes a dose without its "sim", even when the file says tier A', async () => {
      const [first] = await tell([queued(1)]);
      expect(await drain(first)).toEqual({ verdict: 'needs_confirmation', outcome: null });
      expect(await drain({ ...first, tier: 'A', asked: [] })).toEqual({
        verdict: 'needs_confirmation',
        outcome: null,
      });
      expect(await doses()).toEqual([]);
      expect((await drain(confirmed(first))).verdict).toBe('written');
      expect(await db.events.get(ID(1))).toMatchObject({
        payload: { medications: [STORED_DOSE], via: 'handsfree' },
      });
    });

    it('a second queued dose a moment later is a duplicate unless the question named the repeat', async () => {
      const [first, second] = await tell([queued(1), queued(2, { spokenAt: NOW_MS - 9 * MIN })]);
      expect((await drain(confirmed(first))).verdict).toBe('written');
      expect(await drain(confirmed(second))).toEqual({ verdict: 'duplicate', outcome: null });
      expect(await doses()).toHaveLength(1);
      const named = { ...confirmed(second), asked: ['medication', 'duplicate'] as const };
      expect((await drain({ ...named, asked: [...named.asked] })).verdict).toBe('written');
      expect(await doses()).toHaveLength(2);
    });

    it('a dose logged in the app since it was spoken makes it a duplicate', async () => {
      const [e] = await tell([queued(1)]);
      const at = new Date(NOW_MS - 8 * MIN);
      await createEvent(
        db,
        {
          babyId: BABY_ID,
          typeId: MEDICATION_TYPE.id,
          startedAt: at.toISOString(),
          endedAt: at.toISOString(),
          payload: { medications: [STORED_DOSE] },
        },
        { now: () => at },
      );
      expect(await drain(confirmed(e))).toEqual({ verdict: 'duplicate', outcome: null });
      expect(await doses()).toHaveLength(1);
    });

    it('a stopped prescription, another prescription or a second medicine writes nothing', async () => {
      const [e] = await tell([queued(1)]);
      await db.prescriptions.put(prescriptionRow('p1', 'm1', { status: 'stopped' }));
      expect(await drain(confirmed(e))).toEqual({ verdict: 'changed', outcome: null });
      await db.prescriptions.put(prescriptionRow('p0', 'm1'));
      expect(await drain(confirmed(e))).toEqual({ verdict: 'changed', outcome: null });
      await db.prescriptions.delete('p0');
      await db.prescriptions.put(prescriptionRow('p1', 'm1'));
      await addSecondMedicine();
      expect(await drain(confirmed(e))).toEqual({ verdict: 'changed', outcome: null });
      expect(await doses()).toEqual([]);
    });
  });
});
