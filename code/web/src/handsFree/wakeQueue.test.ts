import { describe, expect, it } from 'vitest';
import type { BabyEvent } from '../db/models';
import { SLEEP_TYPE } from '../test/builtInTypes';
import { ACCOUNT, BABY, context, entry, MIN } from '../test/handsFreeContexts';
import type { HandsFreeCommand } from '../voice/commandParser';
import { planHandsFree } from './handsFreeRules';
import { contextFromSlice, planningSlice, type PlanningSlice } from './planningSlice';
import {
  pendingEntries,
  projectQueue,
  queuedCommandOf,
  queuedUndoTarget,
  queueEntryOf,
  type WakeQueueEntry,
} from './wakeQueue';

/* The native queue of parsed commands (design 51 sections 3.3 and 3.4): reading it back, the projection, the undo. */

const NOW = new Date('2026-11-29T02:00:00');
const ID = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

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
    preOutcome: 'sleep_started',
    ...extra,
  };
}

const sliceOf = (events: BabyEvent[] = []): PlanningSlice =>
  planningSlice(context(NOW, events), { units: 'metric', consentOk: true });
const planOn = (slice: PlanningSlice, command: HandsFreeCommand, at = NOW) =>
  planHandsFree(command, contextFromSlice(slice, at));

describe('queueEntryOf: native data is read strictly', () => {
  const valid = queued(1, 40, { kind: 'sleep_start' });
  const raw = JSON.parse(JSON.stringify(valid)) as Record<string, unknown>;

  it('reads a valid entry', () => {
    expect(queueEntryOf(raw)).toEqual(valid);
    const confirmed = { ...raw, tier: 'B', confirmedAt: valid.spokenAt + 3000 };
    expect(queueEntryOf(confirmed)).toMatchObject({
      tier: 'B',
      confirmedAt: valid.spokenAt + 3000,
    });
  });

  it.each([
    ['a member that is not in the contract (a transcript)', { text: 'ela dormiu' }],
    ['an id that is not a UUID', { id: 'abc' }],
    ['an empty account', { account: '' }],
    ['a spoken moment that is not a time', { spokenAt: 'now' }],
    ['a tier that does not exist', { tier: 'C' }],
    ['a "sim" before the command', { confirmedAt: valid.spokenAt - 1 }],
    ['an outcome that is not a code', { preOutcome: 'Mamadeira anotada' }],
    ['a question (never queued)', { command: { kind: 'ask_last_feed' } }],
    ['a bottle out of range', { command: { kind: 'bottle', amountMl: 900, content: null } }],
    [
      'a command with a free-text member',
      { command: { kind: 'diaper', diaper: 'wet', note: 'x' } },
    ],
    ['a side that does not exist', { command: { kind: 'nursing_start', side: 'both' } }],
  ])('refuses %s', (_, change) => {
    expect(queueEntryOf({ ...raw, ...change })).toBeNull();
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
    const projected = projectQueue(sliceOf(), [queued(1, 40, { kind: 'sleep_start' })]);
    const plan = planOn(projected, { kind: 'sleep_end' });
    expect(plan.outcome).toMatchObject({ code: 'sleep_ended', minutes: 40 });
    expect(plan.writes[0]).toMatchObject({ op: 'stop', id: ID(1) });
  });

  it('a second "dormiu" finds the queued sleep running', () => {
    const projected = projectQueue(sliceOf(), [queued(1, 40, { kind: 'sleep_start' })]);
    expect(planOn(projected, { kind: 'sleep_start' }).outcome.code).toBe('sleep_already_running');
  });

  it('skips an entry that would write nothing, and plans each one at its own spoken moment', () => {
    const running = entry(SLEEP_TYPE.id, new Date(NOW.getTime() - 90 * MIN), {}, { kind: 'night' });
    const projected = projectQueue(sliceOf([running]), [
      queued(1, 60, { kind: 'sleep_start' }),
      queued(2, 30, { kind: 'sleep_end' }),
    ]);
    const stopped = projected.events.find((e) => e.id === running.id);
    expect(stopped?.endedAt).toBe(new Date(NOW.getTime() - 30 * MIN).toISOString());
    expect(projected.events.some((e) => e.id === ID(1))).toBe(false);
    expect(projected.last).toMatchObject({ kind: 'stopped' });
  });

  it('never projects another account, another baby or an unconfirmed tier B entry', () => {
    const slice = sliceOf();
    const projected = projectQueue(slice, [
      queued(1, 10, { kind: 'sleep_start' }, { account: 'someone-else' }),
      queued(2, 10, { kind: 'sleep_start' }, { babyId: 'baby-2' }),
      queued(3, 10, { kind: 'sleep_start' }, { tier: 'B' }),
    ]);
    expect(projected).toEqual(slice);
  });

  it('leaves the slice it was given unchanged', () => {
    const slice = sliceOf();
    const copy = structuredClone(slice);
    projectQueue(slice, [queued(1, 10, { kind: 'diaper', diaper: 'wet' })]);
    expect(slice).toEqual(copy);
  });
});

describe('"desfazer" on a command still in the queue', () => {
  it('removes the queued entry instead of writing (own, last, within 60 minutes)', () => {
    const entries = [
      queued(1, 10, { kind: 'diaper', diaper: 'wet' }, { preOutcome: 'diaper_logged' }),
    ];
    const plan = planOn(projectQueue(sliceOf(), entries), { kind: 'undo' });
    expect(plan.outcome.code).toBe('undone');
    expect(queuedUndoTarget(plan, entries)).toBe(ID(1));
  });

  it('follows the undo rules: past 60 minutes, or after a stop, nothing is removed', () => {
    const old = [queued(1, 61, { kind: 'diaper', diaper: 'wet' })];
    const expired = planOn(projectQueue(sliceOf(), old), { kind: 'undo' });
    expect(expired.outcome.code).toBe('undo_expired');
    expect(queuedUndoTarget(expired, old)).toBeNull();

    const stopped = [queued(1, 30, { kind: 'sleep_start' }), queued(2, 10, { kind: 'sleep_end' })];
    const afterStop = planOn(projectQueue(sliceOf(), stopped), { kind: 'undo' });
    expect(afterStop.outcome.code).toBe('undo_stop');
    expect(queuedUndoTarget(afterStop, stopped)).toBeNull();
  });

  it('is not a queued undo when the entry to delete was already written', () => {
    const plan = {
      outcome: { code: 'undone' as const, entry: 'diaper' as const, at: NOW.toISOString() },
      writes: [{ op: 'delete' as const, id: 'e-written' }],
      remember: 'undone' as const,
    };
    expect(queuedUndoTarget(plan, [queued(1, 10, { kind: 'diaper', diaper: 'wet' })])).toBeNull();
  });
});
