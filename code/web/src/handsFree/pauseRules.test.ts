import { describe, expect, it } from 'vitest';
import type { BabyEvent, BabyRole, EventPayload } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { formatSegments } from '../events/bottleSegments';
import { pausedPayload, resumedPayload } from '../timers/pausePayload';
import { withoutOwn } from '../util/ownProperty';
import type { HandsFreeCommand, PauseTarget } from '../voice/commandParser';
import {
  pausesOnly,
  planHandsFree,
  understand,
  type HandsFreeContext,
  type HandsFreePlan,
} from './handsFreeRules';

/*
 * "Pausar" / "retomar" of hands-free (docs/design/49b-hands-free-logging.md section 4, owner decision of
 * 2026-11-28): on a running breastfeed, bottle, sleep or night waking made by anyone, writing only what the
 * app's Pause or Resume tap writes; every refusal on plain data (no database).
 */

const BABY = 'baby-1';
const ME = 'user-me';
const OTHER = 'user-other';
const NOW = new Date('2026-11-28T22:00:00');
const MIN = 60_000;
const TYPES = [FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE];
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * MIN).toISOString();

let counter = 0;
function event(overrides: Partial<BabyEvent> & Pick<BabyEvent, 'typeId'>): BabyEvent {
  counter += 1;
  const startedAt = overrides.startedAt ?? ago(30);
  return {
    id: `e-${counter}`,
    babyId: BABY,
    startedAt,
    endedAt: null,
    payload: {},
    notes: null,
    createdBy: OTHER,
    createdAt: startedAt,
    updatedAt: startedAt,
    clientUpdatedAt: startedAt,
    deletedAt: null,
    ...overrides,
  };
}

const sleep = (payload: EventPayload = { kind: 'night' }, extra: Partial<BabyEvent> = {}) =>
  event({ typeId: SLEEP_TYPE.id, payload, ...extra });
const waking = (payload: EventPayload = {}, extra: Partial<BabyEvent> = {}) =>
  event({ typeId: SLEEP_TYPE.id, payload: { kind: 'night_waking', ...payload }, ...extra });
const nursing = (payload: EventPayload = {}, extra: Partial<BabyEvent> = {}) =>
  event({
    typeId: FEEDING_TYPE.id,
    payload: { method: 'breast', side: 'left', side_since: ago(30), ...payload },
    ...extra,
  });
const bottle = (payload: EventPayload = {}, extra: Partial<BabyEvent> = {}) =>
  event({
    typeId: FEEDING_TYPE.id,
    payload: { method: 'bottle', amount_ml: 120, ...payload },
    ...extra,
  });

function context(events: BabyEvent[], role: BabyRole = 'Owner'): HandsFreeContext {
  return {
    baby: { id: BABY, role, userId: ME },
    types: TYPES,
    events,
    formulas: [],
    timeBottles: false,
    now: NOW,
    account: 'account',
    last: null,
    lastStored: null,
  };
}

const pause = (target: PauseTarget | null = null): HandsFreeCommand => ({ kind: 'pause', target });
const resume = (target: PauseTarget | null = null): HandsFreeCommand => ({
  kind: 'resume',
  target,
});
const plan = (command: HandsFreeCommand, events: BabyEvent[], role?: BabyRole) =>
  planHandsFree(command, context(events, role));

function nothingWritten(result: HandsFreePlan, code: string) {
  expect(result.outcome.code).toBe(code);
  expect(result.writes).toEqual([]);
  expect(result.remember).toBeNull();
}

const pausedAgo = (minutes: number) => ({ paused_at: ago(minutes) });

describe('a pause writes what the Pause tap writes, and nothing else', () => {
  it('pauses a breastfeed someone else started: paused_at, and updated_via (its via kept)', () => {
    const session = nursing({ via: 'alexa' });
    const result = plan(pause('nursing'), [session]);
    expect(result.outcome).toEqual({
      code: 'timer_paused',
      at: NOW.toISOString(),
      timer: 'nursing',
    });
    expect(result.writes).toEqual([
      {
        op: 'pause',
        id: session.id,
        payload: {
          ...pausedPayload(session, FEEDING_TYPE, NOW.getTime()),
          updated_via: 'handsfree',
        },
        updatedVia: 'handsfree',
      },
    ]);
    expect(result.writes[0]).toMatchObject({
      payload: {
        method: 'breast',
        side: 'left',
        side_since: session.payload.side_since,
        via: 'alexa',
        paused_at: NOW.toISOString(),
      },
    });
    expect(result.remember).toBe('paused');
  });

  it('adds no mark on its own entry', () => {
    const own = sleep({ kind: 'nap', via: 'handsfree' }, { createdBy: ME });
    const result = plan(pause('sleep'), [own]);
    expect(result.writes).toEqual([
      {
        op: 'pause',
        id: own.id,
        payload: { kind: 'nap', via: 'handsfree', paused_at: NOW.toISOString() },
        updatedVia: null,
      },
    ]);
  });

  it('closes a bottle drinking stretch with its level unknown, as the tap does', () => {
    const timed = bottle({}, { startedAt: ago(12) });
    const result = plan(pause('bottle'), [timed]);
    expect(result.outcome).toMatchObject({ code: 'timer_paused', timer: 'bottle' });
    const written = result.writes[0];
    if (written.op !== 'pause') throw new Error('expected a pause');
    expect(written.payload).toEqual({
      ...pausedPayload(timed, FEEDING_TYPE, NOW.getTime()),
      updated_via: 'handsfree',
    });
    expect(written.payload.segments).toBeDefined();
    expect(written.payload.amount_ml).toBe(120);
  });

  it('resumes a paused sleep: the pause folded into paused_seconds and pause_count', () => {
    const night = sleep({ kind: 'night', ...pausedAgo(10), paused_seconds: 60, pause_count: 1 });
    const result = plan(resume('sleep'), [night]);
    expect(result.outcome).toEqual({
      code: 'timer_resumed',
      at: NOW.toISOString(),
      timer: 'sleep',
    });
    expect(result.writes).toEqual([
      {
        op: 'resume',
        id: night.id,
        payload: { kind: 'night', paused_seconds: 660, pause_count: 2, updated_via: 'handsfree' },
        updatedVia: 'handsfree',
      },
    ]);
    expect(result.remember).toBe('resumed');
  });

  it('resumes a breastfeed: its side clock moves past the pause (the tap own rule)', () => {
    const session = nursing({ ...pausedAgo(5) }, { createdBy: ME });
    const result = plan(resume('nursing'), [session]);
    const written = result.writes[0];
    if (written.op !== 'resume') throw new Error('expected a resume');
    expect(written.payload).toEqual({
      ...resumedPayload(session, NOW.getTime()),
      updated_via: 'handsfree',
    });
    expect(written.payload.side_since).toBe(ago(25));
  });
});

describe('which timer: one candidate or nothing', () => {
  it('a bare "pause" reaches the only running timer', () => {
    const nap = sleep({ kind: 'nap' });
    expect(plan(pause(), [nap]).outcome).toMatchObject({ code: 'timer_paused', timer: 'sleep' });
  });

  it('two possible meanings write nothing and say what to say', () => {
    const result = plan(pause(), [nursing(), sleep()]);
    nothingWritten(result, 'several_timers');
    expect(result.outcome).toEqual({
      code: 'several_timers',
      command: 'pause',
      target: null,
      count: 2,
    });
    nothingWritten(plan(resume(), [nursing(pausedAgo(2)), bottle(pausedAgo(3))]), 'several_timers');
  });

  it('a bare command never picks by pause state: two running timers, whatever their state, write nothing', () => {
    // A paused breastfeed and a running sleep: "pausa" does not pause the sleep, "retomar" does not resume the feed.
    const feed = nursing(pausedAgo(2));
    const nap = sleep({ kind: 'nap' });
    expect(plan(pause(), [feed, nap]).outcome).toEqual({
      code: 'several_timers',
      command: 'pause',
      target: null,
      count: 2,
    });
    expect(plan(resume(), [feed, nap]).outcome).toEqual({
      code: 'several_timers',
      command: 'resume',
      target: null,
      count: 2,
    });
    expect(plan(pause(), [feed, nap]).writes).toEqual([]);
    // Naming the kind still works.
    expect(plan(pause('sleep'), [feed, nap]).writes).toMatchObject([{ op: 'pause', id: nap.id }]);
    expect(plan(resume('nursing'), [feed, nap]).writes).toMatchObject([
      { op: 'resume', id: feed.id },
    ]);
  });

  it('two of the kind named write nothing', () => {
    const result = plan(pause('bottle'), [bottle(), bottle()]);
    expect(result.outcome).toEqual({
      code: 'several_timers',
      command: 'pause',
      target: 'bottle',
      count: 2,
    });
    expect(result.writes).toEqual([]);
  });

  it('naming the kind settles it: "pause nursing" with a sleep also running', () => {
    const session = nursing();
    const result = plan(pause('nursing'), [session, sleep()]);
    expect(result.writes).toMatchObject([{ op: 'pause', id: session.id }]);
  });

  it('"sleep" never means a night waking; a bare pause counts both as possible meanings', () => {
    const night = sleep({ kind: 'night' });
    const up = waking();
    expect(plan(pause('sleep'), [night, up]).writes).toMatchObject([{ op: 'pause', id: night.id }]);
    nothingWritten(plan(pause(), [night, up]), 'several_timers');
    // "Pausa o sono" then "pausa": the second never reaches the night waking (two timers run).
    const pausedNight = sleep({ kind: 'night', ...pausedAgo(5) });
    nothingWritten(plan(pause(), [pausedNight, up]), 'several_timers');
    // A night waking alone is reached by a bare command.
    expect(plan(pause(), [up]).outcome).toMatchObject({ code: 'timer_paused', timer: 'waking' });
  });

  it('a timer hands-free does not pause counts as a meaning but is never written', () => {
    const other = event({ typeId: DIAPER_TYPE.id, payload: {} });
    nothingWritten(plan(pause(), [other]), 'pause_unsupported');
    nothingWritten(plan(resume(), [{ ...other, payload: pausedAgo(1) }]), 'pause_unsupported');
    nothingWritten(plan(pause(), [other, sleep()]), 'several_timers');
    expect(plan(pause('sleep'), [other, sleep()]).outcome.code).toBe('timer_paused');
  });

  it('already paused, not paused and nothing running write nothing, with the time', () => {
    expect(plan(pause('nursing'), [nursing(pausedAgo(4))]).outcome).toEqual({
      code: 'already_paused',
      timer: 'nursing',
      at: ago(4),
    });
    expect(plan(resume(), [sleep({ kind: 'nap' }, { startedAt: ago(40) })]).outcome).toEqual({
      code: 'not_paused',
      timer: 'sleep',
      at: ago(40),
    });
    expect(plan(pause('bottle'), [sleep()]).outcome).toEqual({
      code: 'pause_nothing_running',
      target: 'bottle',
    });
    expect(plan(resume(), []).outcome).toEqual({ code: 'pause_nothing_running', target: null });
    expect(plan(pause('sleep'), [sleep(pausedAgo(3)), sleep(pausedAgo(2))]).outcome).toEqual({
      code: 'none_to_pause',
      target: 'sleep',
    });
    expect(plan(resume('sleep'), [sleep(), sleep()]).outcome).toEqual({
      code: 'none_to_resume',
      target: 'sleep',
    });
    expect(plan(pause(), [nursing(pausedAgo(4))]).outcome).toEqual({
      code: 'already_paused',
      timer: 'nursing',
      at: ago(4),
    });
  });

  it('never touches an ended entry: a resume never reopens a stopped one', () => {
    const stopped = sleep({ kind: 'nap', paused_at: ago(20) }, { endedAt: ago(5) });
    nothingWritten(plan(resume('sleep'), [stopped]), 'pause_nothing_running');
    nothingWritten(
      plan(pause(), [stopped, nursing({}, { endedAt: ago(1) })]),
      'pause_nothing_running',
    );
    const deleted = nursing(pausedAgo(3), { deletedAt: ago(1) });
    nothingWritten(plan(resume('nursing'), [deleted]), 'pause_nothing_running');
  });
});

describe('roles: the same locks as the Pause and Resume buttons', () => {
  it('Viewer and Doctor write nothing', () => {
    for (const role of ['Viewer', 'Doctor'] as BabyRole[]) {
      nothingWritten(plan(pause(), [sleep()], role), 'not_allowed');
      nothingWritten(plan(resume(), [sleep(pausedAgo(1))], role), 'not_allowed');
    }
  });

  it('a Caregiver never pauses or resumes someone else breastfeed (its side clock moves on resume)', () => {
    nothingWritten(plan(pause('nursing'), [nursing()], 'Caregiver'), 'locked');
    nothingWritten(plan(resume('nursing'), [nursing(pausedAgo(2))], 'Caregiver'), 'locked');
  });

  it('a Caregiver may pause and resume someone else sleep and bottle, and her own breastfeed', () => {
    expect(plan(pause('sleep'), [sleep()], 'Caregiver').outcome.code).toBe('timer_paused');
    expect(plan(resume('sleep'), [sleep(pausedAgo(2))], 'Caregiver').outcome.code).toBe(
      'timer_resumed',
    );
    expect(plan(pause('bottle'), [bottle()], 'Caregiver').outcome.code).toBe('timer_paused');
    const own = nursing({}, { createdBy: ME });
    expect(plan(pause('nursing'), [own], 'Caregiver').outcome.code).toBe('timer_paused');
  });
});

describe('a pause or resume that would change a value someone set is refused', () => {
  it('another origin already in updated_via is never overwritten', () => {
    nothingWritten(
      plan(pause('sleep'), [sleep({ kind: 'nap', updated_via: 'alexa' })]),
      'pause_changes_entry',
    );
  });

  it('recorded paused time never decreases (a stored total above the bound)', () => {
    const odd = sleep({ kind: 'nap', paused_at: ago(1), paused_seconds: 90_000 });
    nothingWritten(plan(resume('sleep'), [odd]), 'pause_changes_entry');
  });
});

describe('pausesOnly: only the running state changes', () => {
  const night = sleep({ kind: 'night', sleep_place: 'crib' }, { notes: 'swaddled' });
  const paused = { ...night, payload: { ...night.payload, paused_at: NOW.toISOString() } };
  const timedBottle = bottle({}, { startedAt: ago(12) });
  const bottlePaused = {
    ...timedBottle,
    payload: pausedPayload(timedBottle, FEEDING_TYPE, NOW.getTime()),
  };

  it('accepts the tap own pause and resume', () => {
    expect(pausesOnly('pause', night, paused, NOW)).toBe(true);
    expect(pausesOnly('pause', timedBottle, bottlePaused, NOW)).toBe(true);
    const resumed = { ...paused, payload: resumedPayload(paused, NOW.getTime() + 5 * MIN) };
    expect(pausesOnly('resume', paused, resumed, NOW)).toBe(true);
    expect(
      pausesOnly(
        'pause',
        night,
        { ...paused, payload: { ...paused.payload, updated_via: 'handsfree' } },
        NOW,
      ),
    ).toBe(true);
  });

  it('refuses any other change', () => {
    const with_ = (payload: EventPayload, extra: Partial<BabyEvent> = {}) => ({
      ...paused,
      ...extra,
      payload,
    });
    // The wrong direction: pausing a paused timer, resuming a running one.
    expect(pausesOnly('pause', paused, paused, NOW)).toBe(false);
    expect(pausesOnly('resume', night, night, NOW)).toBe(false);
    // Ending it, a new start, type or note.
    expect(
      pausesOnly('pause', night, with_(paused.payload, { endedAt: NOW.toISOString() }), NOW),
    ).toBe(false);
    expect(pausesOnly('pause', night, with_(paused.payload, { startedAt: ago(31) }), NOW)).toBe(
      false,
    );
    expect(
      pausesOnly('pause', night, with_(paused.payload, { typeId: FEEDING_TYPE.id }), NOW),
    ).toBe(false);
    expect(pausesOnly('pause', night, with_(paused.payload, { notes: 'other' }), NOW)).toBe(false);
    // A value someone set, a value that was empty, another origin.
    expect(pausesOnly('pause', night, with_({ ...paused.payload, sleep_place: 'arms' }), NOW)).toBe(
      false,
    );
    expect(pausesOnly('pause', night, with_({ ...paused.payload, kind: 'nap' }), NOW)).toBe(false);
    expect(
      pausesOnly('pause', night, with_({ ...paused.payload, fell_asleep_how: 'rocked' }), NOW),
    ).toBe(false);
    expect(pausesOnly('pause', night, with_({ ...paused.payload, via: 'handsfree' }), NOW)).toBe(
      false,
    );
    expect(
      pausesOnly('pause', night, with_({ ...paused.payload, updated_via: 'alexa' }), NOW),
    ).toBe(false);
    // A pause in the future, or before the start.
    const late = new Date(NOW.getTime() + 6 * MIN).toISOString();
    expect(pausesOnly('pause', night, with_({ ...night.payload, paused_at: late }), NOW)).toBe(
      false,
    );
    expect(pausesOnly('pause', night, with_({ ...night.payload, paused_at: ago(31) }), NOW)).toBe(
      false,
    );
    // A pause that also changes the totals.
    expect(pausesOnly('pause', night, with_({ ...paused.payload, paused_seconds: 30 }), NOW)).toBe(
      false,
    );
  });

  it('resume: paused time and the count never decrease; the side clock only moves forward', () => {
    const p = sleep({ kind: 'nap', paused_at: ago(5), paused_seconds: 120, pause_count: 2 });
    const next = (payload: EventPayload) => ({ ...p, payload });
    expect(
      pausesOnly('resume', p, next({ kind: 'nap', paused_seconds: 420, pause_count: 3 }), NOW),
    ).toBe(true);
    expect(
      pausesOnly('resume', p, next({ kind: 'nap', paused_seconds: 100, pause_count: 3 }), NOW),
    ).toBe(false);
    expect(
      pausesOnly('resume', p, next({ kind: 'nap', paused_seconds: 420, pause_count: 1 }), NOW),
    ).toBe(false);
    expect(pausesOnly('resume', p, next({ kind: 'nap', paused_seconds: 420 }), NOW)).toBe(false);
    expect(pausesOnly('resume', p, next({ ...p.payload }), NOW)).toBe(false);
    const n = nursing({ paused_at: ago(5) });
    const moved = (since: string) => ({
      ...n,
      payload: {
        method: 'breast',
        side: 'left',
        side_since: since,
        paused_seconds: 300,
        pause_count: 1,
      },
    });
    expect(pausesOnly('resume', n, moved(ago(25)), NOW)).toBe(true);
    expect(pausesOnly('resume', n, moved(ago(35)), NOW)).toBe(false);
  });

  it('a bottle history only grows, and a non-bottle never gets one', () => {
    const withHistory = bottle({
      segments: formatSegments([
        { startMl: 120, leftMl: 80, seconds: 300 },
        { startMl: 80, leftMl: 60, seconds: 200 },
      ]),
    });
    const tapped = {
      ...withHistory,
      payload: pausedPayload(withHistory, FEEDING_TYPE, NOW.getTime()),
    };
    expect(pausesOnly('pause', withHistory, tapped, NOW)).toBe(true);
    const withoutHistory = withoutOwn(tapped.payload, 'segments');
    expect(pausesOnly('pause', withHistory, { ...tapped, payload: withoutHistory }, NOW)).toBe(
      false,
    );
    const rewritten = {
      ...tapped,
      payload: {
        ...tapped.payload,
        segments: formatSegments([{ startMl: 120, leftMl: 80, seconds: 100 }]),
      },
    };
    expect(pausesOnly('pause', withHistory, rewritten, NOW)).toBe(false);
    const changedFirst = {
      ...tapped,
      payload: {
        ...tapped.payload,
        segments: formatSegments([
          { startMl: 120, leftMl: 80, seconds: 250 },
          { startMl: 80, leftMl: 60, seconds: 200 },
          { startMl: 60, leftMl: null, seconds: 10 },
        ]),
      },
    };
    expect(pausesOnly('pause', withHistory, changedFirst, NOW)).toBe(false);
    // A sleep never gets a bottle history.
    const segments = formatSegments([{ startMl: 120, leftMl: null, seconds: 10 }]);
    expect(
      pausesOnly('pause', night, { ...paused, payload: { ...paused.payload, segments } }, NOW),
    ).toBe(false);
  });

  it('never applies to an ended or deleted entry', () => {
    const ended = { ...night, endedAt: ago(1) };
    expect(pausesOnly('pause', ended, { ...paused, endedAt: null }, NOW)).toBe(false);
    const deleted = { ...night, deletedAt: ago(1) };
    expect(pausesOnly('pause', deleted, paused, NOW)).toBe(false);
  });
});

describe('undo after a pause or a resume, and stop on a paused timer', () => {
  it('undo refuses after a pause or a resume, even of an entry hands-free created', () => {
    const own = bottle({ via: 'handsfree' }, { createdBy: ME });
    for (const kind of ['paused', 'resumed'] as const) {
      const result = planHandsFree(
        { kind: 'undo' },
        {
          ...context([own]),
          last: { kind, account: 'account', babyId: BABY, at: NOW.toISOString() },
          lastStored: null,
        },
      );
      nothingWritten(result, 'undo_pause');
    }
  });

  it('"stop nursing" still stops a paused breastfeed, the pause folded', () => {
    const session = nursing({ ...pausedAgo(10) }, { createdBy: ME });
    const result = plan({ kind: 'nursing_stop' }, [session]);
    expect(result.outcome.code).toBe('nursing_stopped');
    expect(result.writes).toMatchObject([{ op: 'stop', id: session.id }]);
  });

  it('"woke up" still stops a paused sleep', () => {
    expect(
      plan({ kind: 'sleep_end' }, [sleep({ kind: 'nap', ...pausedAgo(5) })]).outcome.code,
    ).toBe('sleep_ended');
  });
});

describe('understanding pause and resume', () => {
  const heard = (text: string, confidence = 0.9) => ({
    alternatives: [text],
    confidences: [confidence],
  });
  const ctx = { locale: 'pt-BR' as const, units: 'metric' as const, events: [], types: TYPES };

  it('takes a clear phrase and refuses one the phone was not sure of', () => {
    expect(understand(heard('pausar a mamada'), ctx)).toMatchObject({
      ok: true,
      command: { kind: 'pause', target: 'nursing' },
    });
    expect(understand(heard('retomar', 0.2), ctx)).toMatchObject({
      ok: false,
      outcome: { code: 'low_confidence' },
    });
  });

  it('never reads a bare "parou" as a pause or a stop; "fim da mamada" stops', () => {
    const running = { ...ctx, events: [nursing()] };
    expect(understand(heard('parou'), running)).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'bare_stop' },
    });
    expect(understand(heard('fim da mamada'), running)).toMatchObject({
      ok: true,
      command: { kind: 'nursing_stop' },
    });
    // "parou de mamar" could be a question asked without its mark (design 49b section 3c).
    expect(understand(heard('parou de mamar'), running)).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'may_be_question' },
    });
  });
});
