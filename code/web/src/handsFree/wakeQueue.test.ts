import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { DIAPER_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { ACCOUNT, BABY, context, entry, ME, MIN, withTold } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { planHandsFree, type HandsFreeCode } from './handsFreeRules';
import { contextFromSlice, planningSlice, type PlanningSlice } from './planningSlice';
import {
  CONFIRM_WITHIN_MS,
  drainCheck,
  needsConfirmation,
  pendingEntries,
  planTarget,
  projectQueue,
  queuedCommandOf,
  queuedUndoTarget,
  queueEntryOf,
  toldOf,
  type WakeQueueEntry,
} from './wakeQueue';
import { sha256Hex, utf8Bytes } from '../session/sha256';

/* The native queue of parsed commands (design 51 sections 3.3 and 3.4): reading it back, the projection, the undo. */

const NOW = new Date('2026-11-29T02:00:00');
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** The outcome code the phone says for a command that writes (the entry's `preOutcome`). */
const SAID: Partial<Record<HandsFreeCommand['kind'], HandsFreeCode>> = {
  bottle: 'bottle_logged',
  nursing_start: 'nursing_started',
  nursing_stop: 'nursing_stopped',
  sleep_start: 'sleep_started',
  sleep_end: 'sleep_ended',
  diaper: 'diaper_logged',
  undo: 'undone',
  pause: 'timer_paused',
  resume: 'timer_resumed',
};

function queued(
  n: number,
  minutesAgo: number,
  command: HandsFreeCommand,
  extra: Partial<WakeQueueEntry> = {},
): WakeQueueEntry {
  return {
    id: ID(n),
    account: ACCOUNT,
    babyId: BABY,
    spokenAt: NOW.getTime() - minutesAgo * MIN,
    command,
    tier: 'A',
    confirmedAt: null,
    preOutcome: SAID[command.kind] ?? 'sleep_started',
    asked: [],
    target: null,
    told: '',
    ...extra,
  };
}

const sliceOf = (events: BabyEvent[] = []): PlanningSlice =>
  planningSlice(context(NOW, events), { units: 'metric', consentOk: true });
const planOn = (slice: PlanningSlice, command: HandsFreeCommand, at = NOW) =>
  planHandsFree(command, contextFromSlice(slice, at));
/** `projectQueue` with each entry's `told` filled in as the core fills it at speak time. */
const project = (slice: PlanningSlice, entries: WakeQueueEntry[]) =>
  projectQueue(slice, withTold(slice, entries));
/** An entry told on `events` (what the phone saw when it was spoken). */
const toldOn = (queuedEntry: WakeQueueEntry, events: BabyEvent[] = []) =>
  withTold(sliceOf(events), [queuedEntry])[0];

describe('queueEntryOf: native data is read strictly', () => {
  const valid = queued(1, 40, { kind: 'sleep_start' }, { told: 'ab'.repeat(32) });
  const raw = JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;

  it('reads a valid entry', () => {
    expect(queueEntryOf(raw)).toEqual(valid);
    const confirmed = {
      ...raw,
      tier: 'B',
      asked: ['may_be_question', 'always_ask'],
      confirmedAt: valid.spokenAt + 3000,
    };
    expect(queueEntryOf(confirmed)).toMatchObject({
      tier: 'B',
      asked: ['may_be_question', 'always_ask'],
      confirmedAt: valid.spokenAt + 3000,
    });
    const stop = { ...raw, command: { kind: 'sleep_end' }, target: 'e-0001' };
    expect(queueEntryOf(stop)?.target).toBe('e-0001');
  });

  it('reads the reason of a voice phrase an admin added (design 53 section 2.5)', () => {
    const asked = {
      ...raw,
      tier: 'B',
      asked: ['added_phrase'],
      confirmedAt: valid.spokenAt + 1000,
    };
    expect(queueEntryOf(asked)?.asked).toEqual(['added_phrase']);
  });

  it.each([
    ['a member that is not in the contract (a transcript)', { text: 'ela dormiu' }],
    ['an id that is not a UUID', { id: 'abc' }],
    ['an empty account', { account: '' }],
    ['a spoken moment that is not a time', { spokenAt: 'now' }],
    ['a tier that does not exist', { tier: 'C' }],
    ['a "sim" before the command', { confirmedAt: valid.spokenAt - 1 }],
    ['a "sim" days after the command', { confirmedAt: valid.spokenAt + 3 * 24 * 60 * MIN }],
    ['a "sim" past the answer window', { confirmedAt: valid.spokenAt + CONFIRM_WITHIN_MS + 1 }],
    ['an outcome that is not a code', { preOutcome: 'Mamadeira anotada' }],
    ['an outcome code that does not exist', { preOutcome: 'bottle_poured' }],
    ['a spoken moment in 1970', { spokenAt: 1 }],
    ['a question (never queued)', { command: { kind: 'ask_last_feed' } }],
    ['a bottle out of range', { command: { kind: 'bottle', amountMl: 900, content: null } }],
    [
      'a command with a free-text member',
      { command: { kind: 'diaper', diaper: 'wet', note: 'x' } },
    ],
    ['a side that does not exist', { command: { kind: 'nursing_start', side: 'both' } }],
    ['a reason that does not exist', { tier: 'B', asked: ['tv'], confirmedAt: valid.spokenAt + 1 }],
    ['a reason twice', { tier: 'B', asked: ['undo', 'undo'], confirmedAt: valid.spokenAt + 1 }],
    ['asked reasons that are not a list', { asked: 'duplicate' }],
    ['a tier A entry that says it asked', { asked: ['always_ask'] }],
    ['a tier A entry with a "sim"', { confirmedAt: valid.spokenAt + 1 }],
    ['a tier B entry without a "sim"', { tier: 'B', asked: ['always_ask'] }],
    ['a tier B entry that asked nothing', { tier: 'B', confirmedAt: valid.spokenAt + 1 }],
    ['a target that is not an id', { target: 7 }],
    ['an empty target', { target: '' }],
  ])('refuses %s', (_, change) => {
    expect(queueEntryOf({ ...raw, ...change })).toBeNull();
  });

  it.each(['asked', 'target', 'confirmedAt', 'tier'])('refuses an entry without "%s"', (key) => {
    const copy: Record<string, unknown> = { ...raw };
    delete copy[key];
    expect(queueEntryOf(copy)).toBeNull();
  });

  it('reads an upper-case UUID as the same id, in lower case', () => {
    expect(queueEntryOf({ ...raw, id: ID(1).toUpperCase() })?.id).toBe(ID(1));
  });

  it('reads back every command the parser gives, and nothing else', () => {
    const commands: HandsFreeCommand[] = [
      { kind: 'bottle', amountMl: 120, content: 'formula' },
      { kind: 'nursing_start', side: null },
      { kind: 'nursing_stop' },
      { kind: 'sleep_start' },
      { kind: 'sleep_end' },
      { kind: 'diaper', diaper: 'both' },
      { kind: 'undo' },
      { kind: 'pause', target: null },
      { kind: 'resume', target: 'bottle' },
    ];
    for (const command of commands) expect(queuedCommandOf(command)).toEqual(command);
    expect(queuedCommandOf(null)).toBeNull();
    expect(queuedCommandOf({ kind: 'medication' })).toBeNull();
  });
});

describe('pendingEntries', () => {
  it('keeps this account and baby, oldest first, and a tier B entry only with its "sim"', () => {
    const entries = [
      queued(3, 5, { kind: 'diaper', diaper: 'wet' }),
      queued(1, 50, { kind: 'sleep_start' }),
      queued(2, 20, { kind: 'diaper', diaper: 'dirty' }, { account: 'someone-else' }),
      queued(4, 10, { kind: 'diaper', diaper: 'dirty' }, { babyId: 'baby-2' }),
      queued(5, 8, { kind: 'undo' }, { tier: 'B' }),
      queued(6, 7, { kind: 'diaper', diaper: 'both' }, { tier: 'B', confirmedAt: NOW.getTime() }),
    ];
    expect(pendingEntries(entries, ACCOUNT, BABY).map((e) => e.id)).toEqual([ID(1), ID(6), ID(3)]);
  });
});

describe('projectQueue: the next command is planned as if the queue were written', () => {
  it('"acordou" stops the sleep a queued "dormiu" started 40 minutes ago', () => {
    const projected = project(sliceOf(), [queued(1, 40, { kind: 'sleep_start' })]);
    const plan = planOn(projected, { kind: 'sleep_end' });
    expect(plan.outcome).toMatchObject({ code: 'sleep_ended', minutes: 40 });
    expect(plan.writes[0]).toMatchObject({ op: 'stop', id: ID(1) });
  });

  it('a second "dormiu" finds the queued sleep running', () => {
    const projected = project(sliceOf(), [queued(1, 40, { kind: 'sleep_start' })]);
    expect(planOn(projected, { kind: 'sleep_start' }).outcome.code).toBe('sleep_already_running');
  });

  it('skips an entry that would write nothing, and plans each one at its own spoken moment', () => {
    const running = entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 90 * MIN), {}, { kind: 'night' });
    const projected = project(sliceOf([running]), [
      queued(1, 60, { kind: 'sleep_start' }),
      // Someone else's sleep: tier B whatever the file says, so it needs its "sim".
      queued(
        2,
        30,
        { kind: 'sleep_end' },
        {
          tier: 'B',
          asked: ['others_entry'],
          confirmedAt: NOW.getTime() - 30 * MIN + 3000,
          target: running.id,
        },
      ),
    ]);
    const stopped = projected.events.find((e) => e.id === running.id);
    expect(stopped?.endedAt).toBe(new Date(NOW.getTime() - 30 * MIN).toISOString());
    expect(projected.events.some((e) => e.id === ID(1))).toBe(false);
    expect(projected.last).toMatchObject({ kind: 'stopped' });
  });

  it('never projects another account, another baby or an unconfirmed tier B entry', () => {
    const slice = sliceOf();
    const projected = project(slice, [
      queued(1, 10, { kind: 'sleep_start' }, { account: 'someone-else' }),
      queued(2, 10, { kind: 'sleep_start' }, { babyId: 'baby-2' }),
      queued(3, 10, { kind: 'sleep_start' }, { tier: 'B' }),
    ]);
    expect(projected).toEqual(slice);
  });

  it('leaves the slice it was given unchanged', () => {
    const slice = sliceOf();
    const copy = structuredClone(slice);
    project(slice, [queued(1, 10, { kind: 'diaper', diaper: 'wet' })]);
    expect(slice).toEqual(copy);
  });
});

describe('"desfazer" on a command still in the queue', () => {
  it('removes the queued entry instead of writing (own, last, within 60 minutes)', () => {
    const entries = [
      queued(1, 10, { kind: 'diaper', diaper: 'wet' }, { preOutcome: 'diaper_logged' }),
    ];
    const plan = planOn(project(sliceOf(), entries), { kind: 'undo' });
    expect(plan.outcome.code).toBe('undone');
    expect(queuedUndoTarget(plan, entries, sliceOf())).toBe(ID(1));
  });

  it('follows the undo rules: past 60 minutes, or after a stop, nothing is removed', () => {
    const old = [queued(1, 61, { kind: 'diaper', diaper: 'wet' })];
    const expired = planOn(project(sliceOf(), old), { kind: 'undo' });
    expect(expired.outcome.code).toBe('undo_expired');
    expect(queuedUndoTarget(expired, old, sliceOf())).toBeNull();

    const stopped = [
      queued(1, 30, { kind: 'sleep_start' }),
      queued(2, 10, { kind: 'sleep_end' }, { target: ID(1) }),
    ];
    const afterStop = planOn(project(sliceOf(), stopped), { kind: 'undo' });
    expect(afterStop.outcome.code).toBe('undo_stop');
    expect(queuedUndoTarget(afterStop, stopped, sliceOf())).toBeNull();
  });

  it('is not a queued undo when the entry to delete was already written', () => {
    const plan = {
      outcome: { code: 'undone' as const, entry: 'diaper' as const, at: NOW.toISOString() },
      writes: [{ op: 'delete' as const, id: 'e-written' }],
      remember: 'undone' as const,
    };
    expect(
      queuedUndoTarget(plan, [queued(1, 10, { kind: 'diaper', diaper: 'wet' })], sliceOf()),
    ).toBeNull();
  });
});

describe('fix round 1: the stored tier is never trusted alone', () => {
  it('never applies an undo without its "sim", whatever tier the file says', () => {
    const undo = queued(2, 5, { kind: 'undo' }, { tier: 'A' });
    expect(pendingEntries([undo], ACCOUNT, BABY)).toEqual([]);
    const confirmed = { ...undo, confirmedAt: undo.spokenAt + 2000 };
    expect(pendingEntries([confirmed], ACCOUNT, BABY)).toEqual([confirmed]);
  });

  it('needs a "sim" for a change of an entry of another origin, or a large bottle, stored as tier A', () => {
    const running = entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 90 * MIN), {}, { kind: 'nap' });
    const slice = sliceOf([running]);
    const wakeUp = queued(1, 10, { kind: 'sleep_end' }, { tier: 'A', target: running.id });
    expect(needsConfirmation(wakeUp, planOn(slice, wakeUp.command), slice)).toBe(true);
    const stopped = project(slice, [wakeUp]).events.find((e) => e.id === running.id);
    expect(stopped?.endedAt).toBeNull();
    const big = queued(2, 10, { kind: 'bottle', amountMl: 400, content: null }, { tier: 'A' });
    expect(needsConfirmation(big, planOn(slice, big.command), slice)).toBe(true);
    expect(project(slice, [big]).events.some((e) => e.id === ID(2))).toBe(false);
    const fine = queued(3, 10, { kind: 'bottle', amountMl: 120, content: null });
    expect(needsConfirmation(fine, planOn(slice, fine.command), slice)).toBe(false);
  });

  it('keeps a stored tier B (noisy, amounts disagreeing) even when the plan alone is tier A', () => {
    const noisy = queued(1, 10, { kind: 'diaper', diaper: 'wet' }, { tier: 'B' });
    expect(project(sliceOf(), [noisy]).events).toEqual([]);
  });
});

describe('fix round 1: drained, not yet acknowledged; consent', () => {
  const bottle = queued(
    8,
    20,
    { kind: 'bottle', amountMl: 120, content: null },
    { preOutcome: 'bottle_logged' },
  );

  it('projects an entry the drain already wrote only once', () => {
    const drained = project(sliceOf(), [bottle]);
    const again = project(drained, [bottle]);
    expect(again.events.filter((e) => e.id === ID(8))).toHaveLength(1);
    expect(planOn(again, { kind: 'ask_milk_today' }).outcome).toEqual({
      code: 'milk_today',
      drunkMl: 120,
      preparedMl: 120,
    });
  });

  it('never removes a queue entry whose event is already written: the runner undoes it', () => {
    const written = project(sliceOf(), [bottle]);
    const plan = planOn(project(written, [bottle]), { kind: 'undo' });
    expect(plan.outcome.code).toBe('undone');
    expect(queuedUndoTarget(plan, [bottle], written)).toBeNull();
    expect(queuedUndoTarget(plan, [bottle], sliceOf())).toBe(ID(8));
  });

  it('projects nothing without a current consent', () => {
    const slice = { ...sliceOf(), consentOk: false };
    expect(project(slice, [bottle])).toEqual(slice);
  });
});

describe('T10 D5: drainCheck, the one predicate the drain and the projection share', () => {
  const ctxOf = (events: BabyEvent[] = []) => contextFromSlice(sliceOf(events), NOW);
  const planFor = (entry: WakeQueueEntry, events: BabyEvent[] = []) =>
    planHandsFree(entry.command, contextFromSlice(sliceOf(events), new Date(entry.spokenAt)));

  it('writes the plan the phone said: same outcome code, same target, no "sim" missing', () => {
    const diaper = toldOn(queued(1, 1, { kind: 'diaper', diaper: 'wet' }));
    expect(drainCheck(diaper, planFor(diaper), ctxOf())).toBe('written');
  });

  it('is changed for another outcome, another target, or a plan that writes nothing', () => {
    const running = entry(
      SLEEP_TYPE.id,
      new Date(NOW.getTime() - 90 * MIN),
      { createdBy: ME },
      {
        kind: 'nap',
        via: 'handsfree',
      },
    );
    const stop = toldOn(queued(1, 1, { kind: 'sleep_end' }, { target: running.id }), [running]);
    expect(drainCheck(stop, planFor(stop, [running]), ctxOf([running]))).toBe('written');
    expect(
      drainCheck({ ...stop, target: 'e-other' }, planFor(stop, [running]), ctxOf([running])),
    ).toBe('changed');
    expect(
      drainCheck(
        { ...stop, preOutcome: 'diaper_logged' },
        planFor(stop, [running]),
        ctxOf([running]),
      ),
    ).toBe('changed');
    // Another phone stopped that sleep meanwhile: nothing to stop.
    expect(drainCheck(stop, planFor(stop), ctxOf())).toBe('changed');
  });

  it('needs the "sim" for a tier B plan on these data, or a stored tier B', () => {
    const others = entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 90 * MIN), {}, { kind: 'nap' });
    const stop = toldOn(queued(1, 1, { kind: 'sleep_end' }, { target: others.id }), [others]);
    expect(drainCheck(stop, planFor(stop, [others]), ctxOf([others]))).toBe('needs_confirmation');
    const confirmed = {
      ...stop,
      tier: 'B' as const,
      asked: ['others_entry' as const],
      confirmedAt: stop.spokenAt + 3000,
    };
    expect(drainCheck(confirmed, planFor(confirmed, [others]), ctxOf([others]))).toBe('written');
  });

  it('never writes a repeat the question did not name, whatever "sim" it carries', () => {
    const twin = entry(DIAPER_TYPE.id, new Date(NOW.getTime() - 2 * MIN), {}, { content: 'WET' });
    const plain = toldOn(queued(1, 1, { kind: 'diaper', diaper: 'wet' }), [twin]);
    expect(drainCheck(plain, planFor(plain, [twin]), ctxOf([twin]))).toBe('duplicate');
    const askedOther = {
      ...plain,
      tier: 'B' as const,
      asked: ['always_ask' as const],
      confirmedAt: plain.spokenAt + 3000,
    };
    expect(drainCheck(askedOther, planFor(askedOther, [twin]), ctxOf([twin]))).toBe('duplicate');
    const askedTwin = { ...askedOther, asked: ['duplicate' as const, 'always_ask' as const] };
    expect(drainCheck(askedTwin, planFor(askedTwin, [twin]), ctxOf([twin]))).toBe('written');
  });

  it('never applies the policy: a tier A entry spoken with it off is written after it was turned on', () => {
    // drainCheck has no policy input at all; the entry's tier A and empty `asked` are all it reads.
    const bottle = toldOn(queued(1, 1, { kind: 'bottle', amountMl: 120, content: null }));
    expect(drainCheck(bottle, planFor(bottle), ctxOf())).toBe('written');
  });

  it('projects only what the drain would write', () => {
    const twin = entry(DIAPER_TYPE.id, new Date(NOW.getTime() - 2 * MIN), {}, { content: 'WET' });
    const projected = project(sliceOf([twin]), [queued(1, 1, { kind: 'diaper', diaper: 'wet' })]);
    expect(projected.events.some((e) => e.id === ID(1))).toBe(false);
    const wrongCode = project(sliceOf(), [
      queued(2, 1, { kind: 'diaper', diaper: 'wet' }, { preOutcome: 'bottle_logged' }),
    ]);
    expect(wrongCode.events.some((e) => e.id === ID(2))).toBe(false);
  });

  it('gives the one entry a plan creates the entry id, as the drain does (a wake-up marker too)', () => {
    const projected = project(sliceOf(), [
      queued(1, 40, { kind: 'sleep_start' }),
      queued(2, 10, { kind: 'sleep_end' }, { target: ID(1) }),
    ]);
    expect(projected.events.map((e) => e.id)).toEqual([ID(1), ID(2)]);
  });

  it('orders entries of the same moment by code points, never a locale', () => {
    const a = queued(
      1,
      5,
      { kind: 'diaper', diaper: 'wet' },
      { id: 'b0000000-0000-4000-8000-000000000000' },
    );
    const b = queued(
      2,
      5,
      { kind: 'diaper', diaper: 'dirty' },
      { id: 'a0000000-0000-4000-8000-000000000000' },
    );
    expect(pendingEntries([a, b], ACCOUNT, BABY).map((e) => e.id)).toEqual([b.id, a.id]);
  });

  it('names the target of a plan: the first entry it stops, pauses, resumes or deletes', () => {
    expect(planTarget({ writes: [] })).toBeNull();
    expect(
      planTarget({
        writes: [
          { op: 'create', typeId: 't', startedAt: 'x', endedAt: null, payload: {} },
          { op: 'stop', id: 's', endedAt: 'x', payload: {} },
        ],
      }),
    ).toBe('s');
  });
});

describe('fix round 1: toldOf, the fingerprint of what the phone said and planned', () => {
  it('hashes UTF-8 as TextEncoder does, without TextEncoder (the core has none)', () => {
    for (const text of ['', 'abc', 'lótis, fralda de cocô', '€😀', '\ud800x', 'x\udc00', '日本']) {
      expect([...utf8Bytes(text)]).toEqual([...new TextEncoder().encode(text)]);
    }
    expect(sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });

  it('leaves the family words and the formula name out, keeps every value told or derived', () => {
    const plan = (payload: Record<string, unknown>) => ({
      outcome: {
        code: 'bottle_logged' as const,
        at: 'x',
        amountMl: 120,
        content: 'formula' as const,
      },
      writes: [
        {
          op: 'create' as const,
          typeId: 't',
          startedAt: 'x',
          endedAt: 'x',
          payload,
          undoable: 'bottle' as const,
        },
      ],
      remember: 'created' as const,
    });
    const base = toldOf(
      plan({ method: 'bottle', amount_ml: 120, formula_id: 'f1', formula_name: 'A' }),
      [],
    );
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(
      toldOf(
        plan({ formula_name: 'B', amount_ml: 120, method: 'bottle', formula_id: 'f1', mood: 'x' }),
        [],
      ),
    ).toBe(base);
    expect(
      toldOf(plan({ method: 'bottle', amount_ml: 120, formula_id: 'f2', formula_name: 'A' }), []),
    ).not.toBe(base);
  });
});

describe('fix round 2: a stop, pause or resume is fingerprinted by what it changes, never by untouched members', () => {
  const stored = (payload: Record<string, unknown>) =>
    entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 120 * MIN), { id: 'e-sleep' }, payload);
  const stop = (payload: Record<string, unknown>) => ({
    outcome: { code: 'sleep_ended' as const, at: 'x', minutes: 120 },
    writes: [{ op: 'stop' as const, id: 'e-sleep', endedAt: 'x', payload }],
    remember: 'stopped' as const,
  });

  it('ignores a member another phone set that the command leaves as it is', () => {
    const told = toldOf(stop({ kind: 'night', updated_via: 'handsfree' }), [
      stored({ kind: 'night' }),
    ]);
    expect(
      toldOf(stop({ kind: 'night', location: 'crib', updated_via: 'handsfree' }), [
        stored({ kind: 'night', location: 'crib' }),
      ]),
    ).toBe(told);
    expect(toldOf(stop({ kind: 'nap', updated_via: 'handsfree' }), [stored({ kind: 'nap' })])).toBe(
      told,
    );
  });

  it('keeps every member the command adds, changes or removes, with its new value', () => {
    const before = stored({ kind: 'nap', paused_at: 'p', paused_seconds: 60 });
    const told = toldOf(stop({ kind: 'nap', paused_seconds: 300 }), [before]);
    expect(toldOf(stop({ kind: 'nap', paused_seconds: 360 }), [before])).not.toBe(told);
    expect(toldOf(stop({ kind: 'nap', paused_seconds: 300, paused_at: 'p' }), [before])).not.toBe(
      told,
    );
    expect(
      toldOf(stop({ kind: 'nap', paused_seconds: 300 }), [
        { ...before, payload: { kind: 'nap', paused_seconds: 60 } },
      ]),
    ).not.toBe(told);
  });
});
