import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE } from '../test/builtInTypes';
import {
  allContexts,
  busyDay,
  entry,
  EVERY_COMMAND,
  evening,
  MIN,
  night,
} from '../test/handsFreeContexts';
import handsFreeVectors from '../voice/handsFreeCommandVectors.json';
import type { HandsFreeCommand } from '../voice/commandParser';
import type { SpeechLocale } from '../voice/numberWords';
import corpus from './adversarialCorpus.json';
import { planHandsFree, type HandsFreeContext, type HandsFreePlan } from './handsFreeRules';
import {
  contextFromSlice,
  PLANNING_SLICE_KEYS,
  planningSlice,
  RECENT_CREATED_MS,
  FREE_TEXT_KEYS,
  withoutFreeText,
  type PlanningSlice,
} from './planningSlice';
import wakeVectors from './wakeCommandVectors.json';
import { planWake, TWIN_WINDOW_MS, understandWake, wakeTier } from './wakeRules';

/*
 * The snapshot slice of design 51 section 3.3: the guard (every vector plans the same on the slice as on the full
 * context) and its minimality (nothing the section does not list).
 */

/** A plan without the family's words, which the slice never keeps (the drain plans again on the real data). */
const decision = (plan: HandsFreePlan) => ({
  ...plan,
  writes: plan.writes.map((w) =>
    'payload' in w ? { ...w, payload: withoutFreeText(w.payload) } : w,
  ),
});
const plan = (command: HandsFreeCommand, context: HandsFreeContext) =>
  decision(planHandsFree(command, context));

const sliceOf = (context: HandsFreeContext): PlanningSlice =>
  planningSlice(context, { units: 'metric', consentOk: true });
const onSlice = (context: HandsFreeContext) => contextFromSlice(sliceOf(context), context.now);

const commandsOf = (cases: readonly { expect: object }[]) =>
  cases
    .map((c) => c.expect as { kind?: string })
    .filter((e): e is HandsFreeCommand => e.kind !== undefined);

/** Every command of every vector file, and every command with every slot. */
const COMMANDS: HandsFreeCommand[] = [
  ...EVERY_COMMAND,
  ...commandsOf(handsFreeVectors.cases),
  ...commandsOf(handsFreeVectors.nBest),
  ...commandsOf(wakeVectors.commands),
  ...commandsOf(wakeVectors.cases),
];

/** Every phrase of the vector files and of the corpus, as the recogniser could hand it over. */
const PHRASES: { text: string; locale: SpeechLocale }[] = [
  ...handsFreeVectors.cases,
  ...wakeVectors.commands,
  ...wakeVectors.cases,
  ...corpus.cases,
].map((c) => ({ text: c.text, locale: c.locale as SpeechLocale }));

describe('planningSlice: the guard of design 51 section 3.3', () => {
  it.each(allContexts())('%s: every command plans the same on the slice', (_, context) => {
    const slice = onSlice(context);
    for (const command of COMMANDS) {
      expect(plan(command, slice), JSON.stringify(command)).toEqual(plan(command, context));
    }
  });

  it.each(allContexts())('%s: every phrase is understood the same on the slice', (_, context) => {
    const slice = onSlice(context);
    for (const { text, locale } of PHRASES) {
      const heard = { alternatives: [text], confidences: [null] };
      const full = understandWake(heard, { ...context, locale, units: 'metric' });
      expect(understandWake(heard, { ...slice, locale, units: 'metric' }), text).toEqual(full);
    }
  });

  it('plans the same later in the day on the slice taken earlier (the locked phone plans on it for hours)', () => {
    const context = busyDay();
    const slice = sliceOf(context);
    for (const minutes of [1, 30, 90]) {
      const later = new Date(context.now.getTime() + minutes * 60_000);
      for (const command of COMMANDS) {
        expect(plan(command, contextFromSlice(slice, later))).toEqual(
          plan(command, { ...context, now: later }),
        );
      }
    }
  });
});

describe('planningSlice holds nothing more than design 51 section 3.3 lists', () => {
  it('has exactly the listed members', () => {
    expect(Object.keys(sliceOf(busyDay()))).toEqual(PLANNING_SLICE_KEYS);
  });

  it.each(allContexts())(
    '%s: keeps only the entries the rules read, without notes',
    (_, context) => {
      const slice = sliceOf(context);
      const now = context.now.getTime();
      const stored = new Map(context.events.map((e) => [e.id, e]));
      for (const event of slice.events) {
        const original = stored.get(event.id) as BabyEvent;
        expect(event.notes).toBeNull();
        const running = original.endedAt === null && original.deletedAt === null;
        const recent = now - Date.parse(original.startedAt) <= 8 * 24 * 60 * 60_000;
        expect(running || recent, event.id).toBe(true);
        expect(original.deletedAt === null || running, event.id).toBe(true);
      }
      expect(slice.types.map((t) => t.key).sort()).toEqual(['diaper', 'feeding', 'sleep']);
    },
  );

  it('drops every finished entry that is neither the last feed, a bottle of today, the last breastfeed nor a recent bed time', () => {
    const context = busyDay();
    const kept = new Set(sliceOf(context).events.map((e) => e.id));
    const byPayload = (test: (e: BabyEvent) => boolean) =>
      context.events.filter(test).map((e) => e.id);
    const of = (key: string, value: unknown) => (e: BabyEvent) => e.payload[key] === value;
    // Kept: today's two finished bottles, the running breastfeed, the last breastfeed of the week, the bottle timer
    // that starts later (running, as the rules count it), the bed time 100 minutes ago, the running pump, yesterday's
    // nap (the newest sleep: the last-sleep question), the newest diaper of each kind (the last-diaper question);
    // dropped: the deleted bottle, yesterday's bottle, the old breastfeed, the bed time 5 hours ago, the deleted timer.
    expect(context.events.filter((e) => kept.has(e.id)).map((e) => e.payload)).toEqual([
      { method: 'bottle', amount_ml: 120, drunk_ml: 100 },
      { method: 'bottle', amount_ml: 90, formula_id: 'f-now', formula_name: 'Stage 1' },
      expect.objectContaining({ method: 'breast', side: 'left', via: 'handsfree' }),
      expect.objectContaining({ method: 'breast', last_side: 'right' }),
      { method: 'bottle', amount_ml: 80 },
      { method: 'bottle', amount_ml: 70 },
      { kind: 'nap' },
      { kind: 'bed_time' },
      { content: 'DIRTY' },
      { amount_left_ml: 40, note_text: 'family words' },
      { content: 'WET', via: 'handsfree' },
    ]);
    expect(byPayload(of('amount_ml', 150)).some((id) => kept.has(id))).toBe(false);
  });

  it("keeps only the pause state of a timer the rules never write (its fields are the family's)", () => {
    const pump = sliceOf(busyDay()).events.find(
      (e) =>
        e.typeId !== busyDay().types[0].id && e.payload.method === undefined && e.endedAt === null,
    );
    expect(pump?.payload).toEqual({});
  });

  it("keeps the current formula's id and name only", () => {
    expect(sliceOf(busyDay()).formulas).toEqual([
      expect.objectContaining({
        id: 'f-now',
        name: 'Stage 1',
        brand: null,
        stage: null,
        notes: null,
        startedOn: null,
        createdBy: null,
      }),
    ]);
  });

  it('keeps the undo slot and its entry, the units and the consent', () => {
    const context = night();
    const slice = planningSlice(context, { units: 'us', consentOk: false });
    expect(slice.last).toEqual(context.last);
    expect(slice.lastStored).toEqual({ ...context.lastStored, notes: null });
    expect(slice.units).toBe('us');
    expect(slice.consentOk).toBe(false);
    expect(slice.timeBottles).toBe(true);
    expect(planningSlice(evening(), { units: 'metric', consentOk: true }).lastStored).toBeNull();
  });

  it("never keeps the family's own words (food, mood, custom)", () => {
    for (const [, context] of allContexts()) {
      const text = JSON.stringify(sliceOf(context));
      expect(text).not.toContain('vovó Rita');
      expect(text).not.toContain('briga com o pai');
      for (const event of sliceOf(context).events) {
        for (const key of FREE_TEXT_KEYS) expect(Object.hasOwn(event.payload, key)).toBe(false);
      }
    }
  });

  it('plans the same as the full context once the spoken moment passes an entry dated after now', () => {
    const context = busyDay();
    const slice = sliceOf(context);
    const later = new Date(context.now.getTime() + 60 * 60_000);
    for (const command of [{ kind: 'ask_last_feed' }, { kind: 'ask_milk_today' }] as const) {
      expect(plan(command, contextFromSlice(slice, later))).toEqual(
        plan(command, { ...context, now: later }),
      );
    }
  });

  it('survives a JSON round trip (the snapshot file) with the same plans', () => {
    const context = busyDay();
    const revived = JSON.parse(JSON.stringify(sliceOf(context))) as PlanningSlice;
    for (const command of COMMANDS) {
      expect(plan(command, contextFromSlice(revived, context.now))).toEqual(plan(command, context));
    }
  });
});

describe('T10: the snapshot a locked phone plans on for a whole night', () => {
  /** The plan and the tier the core gives (the repeat check included), without the family's words. */
  const decided = (command: HandsFreeCommand, context: HandsFreeContext) => {
    const planned = planWake(command, context);
    return {
      plan: decision(planned),
      tier: wakeTier(planned, context, { noisy: false, amountsAgree: true, checkTwins: true }),
    };
  };

  it.each(allContexts())(
    '%s: plans and tiers the same up to 24 h after the snapshot, with no other writer',
    (_, context) => {
      const slice = sliceOf(context);
      for (const minutes of [0, 1, 30, 90, 180, 360, 720, 1080, 1440]) {
        const later = new Date(context.now.getTime() + minutes * MIN);
        for (const command of COMMANDS) {
          expect(
            decided(command, contextFromSlice(slice, later)),
            `${minutes} min: ${JSON.stringify(command)}`,
          ).toEqual(decided(command, { ...context, now: later }));
        }
      }
    },
  );

  it('keeps the entries created in the last 2 minutes, so a repeat asks on the locked phone too', () => {
    expect(RECENT_CREATED_MS).toBeGreaterThanOrEqual(Math.max(...Object.values(TWIN_WINDOW_MS)));
    const base = busyDay();
    const at = (minutes: number) => new Date(base.now.getTime() - minutes * MIN);
    const recentDiaper = entry(
      DIAPER_TYPE.id,
      at(1),
      { endedAt: at(1).toISOString() },
      { content: 'WET' },
    );
    const recentBottle = entry(
      FEEDING_TYPE.id,
      at(1.5),
      { endedAt: at(1).toISOString(), createdAt: at(1).toISOString() },
      { method: 'bottle', amount_ml: 120 },
    );
    // An older wet diaper: not the newest of its kind (the last-diaper question reads `recentDiaper`).
    const older = entry(
      DIAPER_TYPE.id,
      at(3),
      { endedAt: at(3).toISOString() },
      { content: 'WET' },
    );
    const context = { ...base, events: [...base.events, recentDiaper, recentBottle, older] };
    const kept = sliceOf(context).events.map((e) => e.id);
    expect(kept).toContain(recentDiaper.id);
    expect(kept).toContain(recentBottle.id);
    expect(kept).not.toContain(older.id);
    for (const minutes of [0, 1, 2, 3]) {
      const later = new Date(context.now.getTime() + minutes * MIN);
      for (const command of COMMANDS) {
        expect(decided(command, contextFromSlice(sliceOf(context), later))).toEqual(
          decided(command, { ...context, now: later }),
        );
      }
    }
    expect(
      decided({ kind: 'diaper', diaper: 'wet' }, contextFromSlice(sliceOf(context), context.now))
        .tier,
    ).toEqual({ tier: 'B', reasons: ['duplicate'] });
  });
});
