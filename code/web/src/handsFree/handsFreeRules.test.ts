import { describe, expect, it } from 'vitest';
import type { BabyEvent, BabyRole, EventPayload, Formula } from '../db/models';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import type { HandsFreeCommand } from '../voice/commandParser';
import {
  planHandsFree,
  stopsOnly,
  understand,
  UNDO_WINDOW_MS,
  type HandsFreeContext,
  type HandsFreePlan,
  type LastWrite,
} from './handsFreeRules';

/*
 * The hands-free command layer (docs/design/49b-hands-free-logging.md section 4): every hard rule of the
 * owner, and each refusal, on plain data (no database).
 */

const BABY = 'baby-1';
const ME = 'user-me';
const OTHER = 'user-other';
const ACCOUNT = 'lotties-account';
const NOW = new Date('2026-11-28T14:00:00');
const MIN = 60_000;
const TYPES = [FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE];

let counter = 0;
function event(overrides: Partial<BabyEvent> & Pick<BabyEvent, 'typeId'>): BabyEvent {
  counter += 1;
  const startedAt = overrides.startedAt ?? new Date(NOW.getTime() - 30 * MIN).toISOString();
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

const sleep = (payload: EventPayload = { kind: 'nap' }, extra: Partial<BabyEvent> = {}) =>
  event({ typeId: SLEEP_TYPE.id, payload, ...extra });
const nursing = (payload: EventPayload, extra: Partial<BabyEvent> = {}) =>
  event({ typeId: FEEDING_TYPE.id, payload: { method: 'breast', ...payload }, ...extra });

function context(
  overrides: Partial<HandsFreeContext> = {},
  role: BabyRole = 'Owner',
): HandsFreeContext {
  return {
    baby: { id: BABY, role, userId: ME },
    types: TYPES,
    events: [],
    formulas: [],
    timeBottles: false,
    now: NOW,
    account: ACCOUNT,
    last: null,
    lastStored: null,
    ...overrides,
  };
}

const plan = (
  command: HandsFreeCommand,
  overrides: Partial<HandsFreeContext> = {},
  role?: BabyRole,
) => planHandsFree(command, context(overrides, role));

const BOTTLE: HandsFreeCommand = { kind: 'bottle', amountMl: 120, content: null };
const WRITING: HandsFreeCommand[] = [
  BOTTLE,
  { kind: 'nursing_start', side: null },
  { kind: 'nursing_stop' },
  { kind: 'sleep_start' },
  { kind: 'sleep_end' },
  { kind: 'diaper', diaper: 'wet' },
  { kind: 'undo' },
];

function nothingWritten(result: HandsFreePlan, code: string) {
  expect(result.outcome.code).toBe(code);
  expect(result.writes).toEqual([]);
  expect(result.remember).toBeNull();
}

describe('rule 1: every entry hands-free creates is marked handsfree', () => {
  it('logs a bottle at once, all drunk, as Alexa does with "Time bottle feedings" off', () => {
    const result = plan(BOTTLE);
    expect(result.outcome).toEqual({
      code: 'bottle_logged',
      at: NOW.toISOString(),
      amountMl: 120,
      content: null,
    });
    expect(result.writes).toEqual([
      {
        op: 'create',
        typeId: FEEDING_TYPE.id,
        startedAt: NOW.toISOString(),
        endedAt: NOW.toISOString(),
        payload: { method: 'bottle', amount_ml: 120, via: 'handsfree' },
        undoable: 'bottle',
      },
    ]);
    expect(result.remember).toBe('created');
  });

  it('starts a bottle timer with the prepared amount when "Time bottle feedings" is on', () => {
    const result = plan(
      { kind: 'bottle', amountMl: 90, content: 'breast_milk' },
      { timeBottles: true },
    );
    expect(result.outcome.code).toBe('bottle_started');
    expect(result.writes[0]).toMatchObject({
      endedAt: null,
      payload: {
        method: 'bottle',
        amount_ml: 90,
        bottle_feeding_type: 'breast_milk',
        via: 'handsfree',
      },
    });
  });

  it('names the current formula on a formula bottle (the Feed tray rule)', () => {
    const formula = {
      id: 'f-1',
      babyId: BABY,
      name: 'Stage 1',
      isCurrent: true,
    } as unknown as Formula;
    const result = plan(
      { kind: 'bottle', amountMl: 60, content: 'formula' },
      { formulas: [formula] },
    );
    expect(result.writes[0]).toMatchObject({
      payload: { bottle_feeding_type: 'formula', via: 'handsfree' },
    });
  });

  it('logs a diaper with the type own option, and starts sleep and nursing timers', () => {
    expect(plan({ kind: 'diaper', diaper: 'both' }).writes[0]).toMatchObject({
      typeId: DIAPER_TYPE.id,
      payload: { content: 'MIXED', via: 'handsfree' },
      undoable: 'diaper',
    });
    const sleepStart = plan({ kind: 'sleep_start' });
    expect(sleepStart.outcome).toMatchObject({ code: 'sleep_started', sleepKind: 'nap' });
    // No fell_asleep marker: one running timer, as Alexa writes it.
    expect(sleepStart.writes).toEqual([
      expect.objectContaining({ endedAt: null, payload: { kind: 'nap', via: 'handsfree' } }),
    ]);
    const night = planHandsFree(
      { kind: 'sleep_start' },
      context({ now: new Date('2026-11-28T21:00:00') }),
    );
    expect(night.outcome).toMatchObject({ sleepKind: 'night' });
    const nurse = plan({ kind: 'nursing_start', side: 'right' });
    expect(nurse.writes[0]).toMatchObject({
      endedAt: null,
      payload: { method: 'breast', side: 'right', side_since: NOW.toISOString(), via: 'handsfree' },
    });
  });

  it('a spoken sleep start writes only the sleep: a running bottle is neither paused nor stopped (unlike the app’s tap)', () => {
    const bottle = event({
      typeId: FEEDING_TYPE.id,
      payload: { method: 'bottle', amount_ml: 120 },
    });
    const result = plan({ kind: 'sleep_start' }, { events: [bottle] });
    expect(result.outcome.code).toBe('sleep_started');
    expect(result.writes).toEqual([
      expect.objectContaining({ op: 'create', typeId: SLEEP_TYPE.id }),
    ]);
  });

  it('starts nursing opposite to where the last feed ended when no side was said', () => {
    const last = nursing(
      { side: 'both', last_side: 'left', breast_left_seconds: 300 },
      { endedAt: new Date(NOW.getTime() - 20 * MIN).toISOString() },
    );
    expect(plan({ kind: 'nursing_start', side: null }, { events: [last] }).outcome).toMatchObject({
      code: 'nursing_started',
      side: 'right',
    });
  });

  it('marks updated_via on a stop of an entry another origin made, and nothing on its own', () => {
    const appSleep = sleep({ kind: 'nap' });
    const stop = plan({ kind: 'sleep_end' }, { events: [appSleep] });
    expect(stop.writes[0]).toEqual({
      op: 'stop',
      id: appSleep.id,
      endedAt: NOW.toISOString(),
      payload: { kind: 'nap', updated_via: 'handsfree' },
    });
    const alexaSleep = sleep({ kind: 'nap', via: 'alexa' });
    expect(plan({ kind: 'sleep_end' }, { events: [alexaSleep] }).writes[0]).toMatchObject({
      payload: { kind: 'nap', via: 'alexa', updated_via: 'handsfree' },
    });
    const ownSleep = sleep({ kind: 'nap', via: 'handsfree' });
    expect(plan({ kind: 'sleep_end' }, { events: [ownSleep] }).writes[0]).toMatchObject({
      payload: { kind: 'nap', via: 'handsfree' },
    });
    expect(
      (plan({ kind: 'sleep_end' }, { events: [ownSleep] }).writes[0] as { payload: EventPayload })
        .payload,
    ).not.toHaveProperty('updated_via');
  });
});

describe('the assistants behaviour: duplicates, nothing running, several running', () => {
  it('refuses a second sleep or nursing timer, and a stop with nothing running', () => {
    const running = sleep();
    nothingWritten(plan({ kind: 'sleep_start' }, { events: [running] }), 'sleep_already_running');
    const feed = nursing({ side: 'left', side_since: running.startedAt });
    nothingWritten(
      plan({ kind: 'nursing_start', side: 'left' }, { events: [feed] }),
      'nursing_already_running',
    );
    nothingWritten(plan({ kind: 'sleep_end' }), 'no_running_sleep');
    nothingWritten(plan({ kind: 'nursing_stop' }), 'no_running_nursing');
  });

  it('changes nothing when several sleeps or sessions run', () => {
    nothingWritten(
      plan({ kind: 'sleep_end' }, { events: [sleep(), sleep({ kind: 'night' })] }),
      'several_running_sleeps',
    );
    nothingWritten(
      plan(
        { kind: 'nursing_stop' },
        { events: [nursing({ side: 'left' }), nursing({ side: 'right' })] },
      ),
      'several_running_nursing',
    );
  });

  it('wakes up as Alexa: stops the sleep and the night wakings, then logs a woke_up marker', () => {
    const night = sleep({
      kind: 'night',
      paused_at: new Date(NOW.getTime() - 5 * MIN).toISOString(),
    });
    const waking = sleep(
      { kind: 'night_waking' },
      { startedAt: new Date(NOW.getTime() - 10 * MIN).toISOString() },
    );
    const result = plan({ kind: 'sleep_end' }, { events: [night, waking] });
    expect(result.outcome).toMatchObject({ code: 'sleep_ended', at: NOW.toISOString() });
    expect(result.writes.map((w) => w.op)).toEqual(['stop', 'stop', 'create']);
    expect(result.writes[2]).toMatchObject({
      startedAt: NOW.toISOString(),
      endedAt: NOW.toISOString(),
      payload: { kind: 'woke_up', via: 'handsfree' },
    });
    // The marker is not what an undo removes: the command was a stop.
    expect(result.writes[2]).not.toHaveProperty('undoable');
    expect(result.remember).toBe('stopped');
  });
});

describe('rule 2: on an entry it did not create, hands-free only stops it', () => {
  it('stops a nursing session that kept one side, filling only what was empty', () => {
    const since = new Date(NOW.getTime() - 12 * MIN).toISOString();
    const session = nursing({ side: 'left', side_since: since }, { startedAt: since });
    const result = plan({ kind: 'nursing_stop' }, { events: [session] });
    expect(result.outcome).toMatchObject({
      code: 'nursing_stopped',
      leftSeconds: 720,
      rightSeconds: 0,
    });
    expect(result.writes).toEqual([
      {
        op: 'stop',
        id: session.id,
        endedAt: NOW.toISOString(),
        payload: {
          method: 'breast',
          side: 'left',
          breast_left_seconds: 720,
          breast_right_seconds: 0,
          last_side: 'left',
          updated_via: 'handsfree',
        },
      },
    ]);
  });

  it('refuses a stop that would change a value a person set (sides switched)', () => {
    const since = new Date(NOW.getTime() - 5 * MIN).toISOString();
    const switched = nursing({
      side: 'right',
      side_since: since,
      breast_left_seconds: 600,
      breast_right_seconds: 0,
    });
    nothingWritten(plan({ kind: 'nursing_stop' }, { events: [switched] }), 'stop_changes_entry');
  });

  it('keeps the app lock for a Caregiver: someone else nursing stays locked, their sleep may stop', () => {
    const since = new Date(NOW.getTime() - 5 * MIN).toISOString();
    nothingWritten(
      plan(
        { kind: 'nursing_stop' },
        { events: [nursing({ side: 'left', side_since: since })] },
        'Caregiver',
      ),
      'locked',
    );
    const theirSleep = sleep({ kind: 'nap' });
    expect(
      plan({ kind: 'sleep_end' }, { events: [theirSleep] }, 'Caregiver').writes[0],
    ).toMatchObject({
      op: 'stop',
      id: theirSleep.id,
    });
  });

  it('stopsOnly: the end, the pause, the timer state and empty values only', () => {
    const stored = sleep({
      kind: 'nap',
      quality: 'good',
      paused_at: NOW.toISOString(),
      note_key: '',
    });
    const end = NOW.toISOString();
    const ok = {
      ...stored,
      endedAt: end,
      payload: { ...stored.payload, paused_seconds: 60, note_key: 'x', updated_via: 'handsfree' },
    };
    expect(stopsOnly(stored, ok, NOW)).toBe(true);
    expect(stopsOnly(stored, { ...ok, payload: { ...ok.payload, quality: 'bad' } }, NOW)).toBe(
      false,
    );
    const withoutQuality = Object.fromEntries(
      Object.entries(ok.payload).filter(([key]) => key !== 'quality'),
    );
    expect(stopsOnly(stored, { ...ok, payload: withoutQuality }, NOW)).toBe(false);
    expect(stopsOnly(stored, { ...ok, notes: 'edited' }, NOW)).toBe(false);
    expect(
      stopsOnly(
        stored,
        { ...ok, startedAt: new Date(NOW.getTime() - 99 * MIN).toISOString() },
        NOW,
      ),
    ).toBe(false);
    expect(stopsOnly(stored, { ...ok, endedAt: null }, NOW)).toBe(false);
    expect(stopsOnly({ ...stored, endedAt: end }, ok, NOW)).toBe(false);
    expect(stopsOnly(stored, { ...ok, typeId: FEEDING_TYPE.id }, NOW)).toBe(false);
  });

  it('never edits a finished entry: there is no stop without a running timer', () => {
    const done = sleep({ kind: 'nap' }, { endedAt: new Date(NOW.getTime() - MIN).toISOString() });
    nothingWritten(plan({ kind: 'sleep_end' }, { events: [done] }), 'no_running_sleep');
  });
});

describe('roles: Viewer and Doctor write nothing, questions still answer', () => {
  it.each(['Viewer', 'Doctor'] as const)('%s', (role) => {
    const events = [sleep(), nursing({ side: 'left' })];
    for (const command of WRITING) {
      nothingWritten(planHandsFree(command, context({ events }, role)), 'not_allowed');
    }
    expect(planHandsFree({ kind: 'ask_last_feed' }, context({ events }, role)).outcome.code).toBe(
      'last_feed',
    );
  });
});

describe('rule 3: undo removes only its own last entry, within 60 minutes, unedited, one level', () => {
  const created = (
    overrides: Partial<Extract<LastWrite, { kind: 'created' }>> = {},
  ): LastWrite => ({
    kind: 'created',
    account: ACCOUNT,
    babyId: BABY,
    eventId: 'own',
    entry: 'diaper',
    at: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    stamp: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    ...overrides,
  });
  const own = (overrides: Partial<BabyEvent> = {}) =>
    event({
      id: 'own',
      typeId: DIAPER_TYPE.id,
      payload: { content: 'WET', via: 'handsfree' },
      createdBy: null,
      startedAt: new Date(NOW.getTime() - 10 * MIN).toISOString(),
      endedAt: new Date(NOW.getTime() - 10 * MIN).toISOString(),
      clientUpdatedAt: new Date(NOW.getTime() - 10 * MIN).toISOString(),
      ...overrides,
    });
  const undo = (overrides: Partial<HandsFreeContext>, role?: BabyRole) =>
    plan({ kind: 'undo' }, overrides, role);

  it('soft-deletes the last entry it created and then remembers nothing', () => {
    const result = undo({ last: created(), lastStored: own() });
    expect(result.outcome).toMatchObject({ code: 'undone', entry: 'diaper' });
    expect(result.writes).toEqual([{ op: 'delete', id: 'own' }]);
    expect(result.remember).toBe('undone');
  });

  it('accepts the synced copy of its entry (createdBy is the person, same edit time)', () => {
    const synced = own({
      createdBy: ME,
      updatedAt: NOW.toISOString(),
      clientUpdatedAt: new Date(NOW.getTime() - 10 * MIN).toISOString(),
    });
    expect(undo({ last: created(), lastStored: synced }).outcome.code).toBe('undone');
  });

  it('works up to exactly 60 minutes and refuses after', () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    expect(
      undo({
        last: created({ at: at(UNDO_WINDOW_MS), stamp: at(UNDO_WINDOW_MS) }),
        lastStored: own({ clientUpdatedAt: at(UNDO_WINDOW_MS) }),
      }).outcome.code,
    ).toBe('undone');
    nothingWritten(
      undo({
        last: created({ at: at(UNDO_WINDOW_MS + 1000), stamp: at(UNDO_WINDOW_MS + 1000) }),
        lastStored: own({ clientUpdatedAt: at(UNDO_WINDOW_MS + 1000) }),
      }),
      'undo_expired',
    );
  });

  it('refuses when a person changed the entry since, or its mark is gone', () => {
    nothingWritten(
      undo({ last: created(), lastStored: own({ clientUpdatedAt: NOW.toISOString() }) }),
      'undo_edited',
    );
    nothingWritten(
      undo({ last: created(), lastStored: own({ payload: { content: 'WET' } }) }),
      'undo_edited',
    );
  });

  it('refuses an entry of another person, account or baby, and one already deleted', () => {
    nothingWritten(
      undo({ last: created(), lastStored: own({ createdBy: OTHER }) }),
      'undo_not_own',
    );
    nothingWritten(
      undo({ last: created({ account: 'someone-else' }), lastStored: own() }),
      'nothing_to_undo',
    );
    nothingWritten(
      undo({ last: created({ babyId: 'baby-2' }), lastStored: own() }),
      'nothing_to_undo',
    );
    nothingWritten(
      undo({ last: created(), lastStored: own({ deletedAt: NOW.toISOString() }) }),
      'nothing_to_undo',
    );
    nothingWritten(undo({ last: created(), lastStored: null }), 'nothing_to_undo');
  });

  it('has nothing to undo after an undo (one level) and never reverts a stop', () => {
    nothingWritten(undo({ last: null }), 'nothing_to_undo');
    nothingWritten(
      undo({ last: { kind: 'stopped', account: ACCOUNT, babyId: BABY, at: NOW.toISOString() } }),
      'undo_stop',
    );
  });

  it('is a write: a Viewer cannot undo', () => {
    nothingWritten(undo({ last: created(), lastStored: own() }, 'Viewer'), 'not_allowed');
  });
});

describe('the two questions read and never write', () => {
  it('answers the last feed and the milk of today from the local log', () => {
    const bottle = event({
      typeId: FEEDING_TYPE.id,
      startedAt: new Date(NOW.getTime() - 40 * MIN).toISOString(),
      endedAt: new Date(NOW.getTime() - 30 * MIN).toISOString(),
      payload: { method: 'bottle', amount_ml: 150, amount_drunk_ml: 120 },
    });
    const last = plan({ kind: 'ask_last_feed' }, { events: [bottle] });
    expect(last.outcome).toEqual({
      code: 'last_feed',
      at: bottle.startedAt,
      running: false,
      method: 'bottle',
      amountMl: 120,
      side: null,
    });
    expect(last.writes).toEqual([]);
    expect(plan({ kind: 'ask_milk_today' }, { events: [bottle] }).outcome).toEqual({
      code: 'milk_today',
      drunkMl: 120,
      preparedMl: 150,
    });
    nothingWritten(plan({ kind: 'ask_last_feed' }), 'no_feeds');
    nothingWritten(plan({ kind: 'ask_milk_today' }), 'no_milk_today');
    const running = nursing({ side: 'right' });
    expect(plan({ kind: 'ask_last_feed' }, { events: [running] }).outcome).toMatchObject({
      running: true,
      method: 'breast',
      side: 'right',
    });
  });
});

describe('understanding: ambiguous, incomplete, low-confidence or unsupported input writes nothing', () => {
  const base = {
    locale: 'pt-BR' as const,
    units: 'metric' as const,
    events: [] as BabyEvent[],
    types: TYPES,
  };
  const heard = (text: string, confidence: number | null = null) => ({
    alternatives: [text],
    confidences: [confidence],
  });

  it('takes a clear command, a confidence of 0 or none meaning "not reported"', () => {
    expect(understand(heard('fralda de xixi', 0.9), base)).toEqual({
      ok: true,
      command: { kind: 'diaper', diaper: 'wet' },
      index: 0,
      amountsAgree: true,
      statement: false,
    });
    expect(understand(heard('fralda de xixi', 0), base).ok).toBe(true);
    expect(understand(heard('fralda de xixi'), base).ok).toBe(true);
  });

  it('refuses what the phone was not sure of', () => {
    expect(understand(heard('fralda de xixi', 0.3), base)).toEqual({
      ok: false,
      outcome: { code: 'low_confidence' },
      index: 0,
    });
  });

  it('refuses a missing amount, a bare stop, medicines and delete requests', () => {
    expect(understand(heard('mamadeira'), base)).toMatchObject({
      ok: false,
      outcome: { code: 'needs_amount' },
    });
    // A bare "parou" never stops anything (the strict rules, design 49b section 3a): it says what to say instead.
    const both = [sleep(), nursing({ side: 'left' })];
    for (const events of [both, [both[1]], [both[0]]]) {
      expect(understand(heard('parou'), { ...base, events })).toMatchObject({
        ok: false,
        outcome: { code: 'not_understood', reason: 'bare_stop' },
      });
    }
    expect(understand(heard('parou'), base)).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'no_running' },
    });
    expect(understand(heard('fim da mamada'), { ...base, events: [both[1]] })).toMatchObject({
      ok: true,
      command: { kind: 'nursing_stop' },
    });
    // Worded as a statement it could be a question asked without its mark (design 49b section 3c).
    expect(understand(heard('parou de mamar'), { ...base, events: [both[1]] })).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'may_be_question' },
    });
    expect(understand(heard('dei o remédio'), base)).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'medication' },
    });
    expect(understand(heard('apagar o último registro'), base)).toMatchObject({
      ok: false,
      outcome: { code: 'not_understood', reason: 'delete' },
    });
    expect(understand(heard('desfazer'), base)).toMatchObject({
      ok: true,
      command: { kind: 'undo' },
    });
  });
});
