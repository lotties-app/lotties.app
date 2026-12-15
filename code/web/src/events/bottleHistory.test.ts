import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../db/models';
import vectors from './bottleSegmentsVectors.json';
import {
  addPause,
  canReshape,
  historyOnlyExtends,
  historyRows,
  historyTotals,
  addResume,
  bottleState,
  canAddResume,
  canRemoveResume,
  endHistory,
  rebaseHistory,
  removePause,
  removeResume,
  reopenHistory,
  retimeHistory,
  setRowLevel,
  setRowTime,
  setRunningState,
  withHistoryTotals,
  type HistoryEdit,
} from './bottleHistory';
import { parseSegments, segmentsProblem } from './bottleSegments';
import { pauseProblems } from '../timers/pauseMath';

const S = Date.parse('2026-11-02T12:25:00.000Z');
const iso = (seconds: number) => new Date(S + seconds * 1000).toISOString();
const ms = (seconds: number) => S + seconds * 1000;

const ended = (payload: EventPayload, seconds: number) => ({
  startedAt: iso(0),
  endedAt: iso(seconds),
  payload,
});
const running = (payload: EventPayload) => ({ startedAt: iso(0), endedAt: null, payload });

/** Owner's example: 120 ml at 12:25, pause 12:31 left 80, resume 12:34, pause 12:47 left 15, asleep 12:53 while paused. */
const owner = () =>
  ended(
    {
      method: 'bottle',
      amount_ml: 120,
      amount_drunk_ml: 105,
      pause_count: 2,
      paused_seconds: 540,
      segments: '120>80@360+0;80>15@780+540',
    },
    1680,
  );

const payloadOf = (edit: HistoryEdit): EventPayload => {
  if ('problem' in edit) throw new Error(`refused: ${edit.problem}`);
  return edit.payload;
};

type Bottle = { startedAt: string; endedAt: string | null; payload: EventPayload };

/** What the API checks on the upsert (`BottleSegments.EnsureValid`, `EventPauseRules`): nothing to refuse. */
function expectApiAccepts(bottle: Bottle) {
  const length =
    bottle.endedAt === null
      ? null
      : Math.floor((Date.parse(bottle.endedAt) - Date.parse(bottle.startedAt)) / 1000);
  expect(segmentsProblem(bottle.payload, bottle.endedAt !== null, length)).toBe(false);
  expect(pauseProblems(bottle.payload, bottle.startedAt, bottle.endedAt)).toEqual([]);
}

describe('the shared vectors (same as the API BottleHistory)', () => {
  it.each(vectors.totals.map((v) => [v.note, v] as const))('totals: %s', (_, vector) => {
    const segments = parseSegments(vector.segments)!;
    expect(
      historyTotals(segments, vector.lengthSeconds, vector.paused, vector.pausedSeconds),
    ).toEqual(vector.totals);
  });

  it.each(vectors.extends.map((v) => [v.note, v] as const))('extends: %s', (_, vector) => {
    expect(historyOnlyExtends(vector.before, vector.after)).toBe(vector.allowed);
  });
});

describe('the history rows', () => {
  it('shows start, each pause with what was left and drunk, each resume and the end', () => {
    const rows = historyRows(owner());
    expect(rows.map((r) => r.kind)).toEqual(['start', 'pause', 'resume', 'pause', 'end']);
    expect(rows.map((r) => r.atMs)).toEqual([ms(0), ms(360), ms(540), ms(1320), ms(1680)]);
    expect(rows.map((r) => r.levelMl)).toEqual([120, 80, 80, 15, 15]);
    expect(rows.map((r) => r.drunkMl)).toEqual([null, 40, null, 65, null]);
  });

  it('a running bottle drinking now ends with its last resume, from the pause totals', () => {
    const rows = historyRows(
      running({
        method: 'bottle',
        amount_ml: 120,
        pause_count: 1,
        paused_seconds: 180,
        segments: '120>80@360+0',
      }),
    );
    expect(rows.map((r) => [r.kind, r.atMs, r.open ?? false])).toEqual([
      ['start', ms(0), false],
      ['pause', ms(360), false],
      ['resume', ms(540), true],
    ]);
  });

  it('an old bottle without times shows its rows with the time unknown', () => {
    const rows = historyRows(
      ended({ method: 'bottle', amount_ml: 120, segments: '120>80@300;80>0@600' }, 1200),
    );
    expect(rows.map((r) => [r.kind, r.atMs])).toEqual([
      ['start', ms(0)],
      ['pause', null],
      ['resume', null],
      ['end', ms(1200)],
    ]);
  });
});

describe('editing a row', () => {
  it('moves a pause and recomputes the totals', () => {
    const bottle = owner();
    const pause = historyRows(bottle)[1];
    const payload = payloadOf(setRowTime(bottle, pause, ms(420)));
    expect(payload).toMatchObject({
      segments: '120>80@420+0;80>15@780+540',
      pause_count: 2,
      paused_seconds: 480,
    });
  });

  it('refuses a resume before its pause', () => {
    const bottle = owner();
    const resume = historyRows(bottle)[2];
    expect(setRowTime(bottle, resume, ms(300))).toEqual({ problem: 'order' });
  });

  it('changes a level and the next stretch starts there; never above the next level', () => {
    const bottle = owner();
    const pause = historyRows(bottle)[1];
    expect(payloadOf(setRowLevel(bottle, pause, 90)).segments).toBe('120>90@360+0;90>15@780+540');
    expect(setRowLevel(bottle, pause, 10)).toEqual({ problem: 'level' });
  });

  it('gives an old stretch a time, keeping its drinking time', () => {
    const bottle = ended(
      {
        method: 'bottle',
        amount_ml: 120,
        pause_count: 1,
        paused_seconds: 300,
        segments: '120>80@300;80>0@600',
      },
      1200,
    );
    expect(canReshape(bottle)).toBe(false);
    const payload = payloadOf(setRowTime(bottle, historyRows(bottle)[2], ms(600)));
    // The first stretch still has no time: the totals stay as the timer wrote them.
    expect(payload).toMatchObject({
      segments: '120>80@300;80>0@600+600',
      pause_count: 1,
      paused_seconds: 300,
    });
  });
});

describe('adding and removing a pause', () => {
  it('adds a missed pause to a running bottle, and removes it again', () => {
    const bottle = running({ method: 'bottle', amount_ml: 120 });
    const added = payloadOf(addPause(bottle, ms(300), ms(420), 80));
    expect(added).toMatchObject({ segments: '120>80@300+0', pause_count: 1, paused_seconds: 120 });
    const removed = payloadOf(removePause({ ...bottle, payload: added }, 0));
    expect(removed).not.toHaveProperty('segments');
    expect(removed).toMatchObject({ pause_count: 0, paused_seconds: 0 });
  });

  it('adds a pause to a finished bottle never paused', () => {
    const bottle = ended({ method: 'bottle', amount_ml: 120, amount_drunk_ml: 100 }, 1200);
    expect(payloadOf(addPause(bottle, ms(600), ms(660), 60))).toMatchObject({
      segments: '120>60@600+0;60>20@540+660',
      pause_count: 1,
      paused_seconds: 60,
    });
  });

  it('splits a stretch, and a removed pause merges the stretches around it', () => {
    const bottle = owner();
    const split = payloadOf(addPause(bottle, ms(1000), ms(1100), 40));
    expect(split).toMatchObject({
      segments: '120>80@360+0;80>40@460+540;40>15@220+1100',
      pause_count: 3,
      paused_seconds: 640,
    });
    expect(payloadOf(removePause(bottle, 0))).toMatchObject({
      segments: '120>15@1320+0',
      pause_count: 1,
      paused_seconds: 360,
    });
  });

  it('refuses a pause outside the drinking', () => {
    expect(addPause(owner(), ms(400), ms(500), 70)).toEqual({ problem: 'order' });
  });
});

describe('the totals follow the history on every save', () => {
  it('a running paused bottle counts the pauses between its stretches', () => {
    const payload = withHistoryTotals(
      {
        method: 'bottle',
        amount_ml: 120,
        paused_at: iso(600),
        segments: '120>80@360+0;80>?@60+540',
      },
      { startedAt: iso(0), endedAt: null },
    );
    expect(payload).toMatchObject({ pause_count: 1, paused_seconds: 180 });
  });

  it('keeps every pause at its clock time when the sheet moves the start and the end', () => {
    const payload = rebaseHistory(
      { method: 'bottle', segments: '120>80@300+0;80>0@240+360' },
      { startedAt: iso(30), endedAt: iso(630) },
      { startedAt: iso(0), endedAt: iso(600) },
    );
    expect(payload.segments).toBe('120>80@330+0;80>0@210+390');
  });
});

/*
 * Full control of the bottle's state from the history (owner decision 2026-12-15, design 44
 * section 9): reopen a stopped bottle, add or remove the resume after the last pause, end a running
 * bottle at a chosen time, switch a running bottle between paused and drinking now.
 */

/** Stopped while drinking: 12:25 start, pause 12:31 (80 left), resume 12:34, stopped 12:47 (15 left). */
const stoppedDrinking = () =>
  ended(
    {
      method: 'bottle',
      amount_ml: 120,
      amount_drunk_ml: 105,
      pause_count: 1,
      paused_seconds: 180,
      segments: '120>80@360+0;80>15@780+540',
    },
    1320,
  );

/** Running, drinking since 12:34 after one pause (12:31, 80 left). */
const runningDrinking = (extra: EventPayload = {}) =>
  running({
    method: 'bottle',
    amount_ml: 120,
    pause_count: 1,
    paused_seconds: 180,
    segments: '120>80@360+0',
    ...extra,
  });

/** Running, paused since 12:35 (level not answered) after drinking 12:34 to 12:35. */
const runningPaused = () =>
  running({
    method: 'bottle',
    amount_ml: 120,
    pause_count: 1,
    paused_seconds: 180,
    paused_at: iso(600),
    segments: '120>80@360+0;80>?@60+540',
  });

const reopened = (payload: EventPayload) => running(payload);
const endedAt = (payload: EventPayload, seconds: number) => ended(payload, seconds);

describe('reopening a stopped bottle', () => {
  it('stopped while paused: still paused since its last pause, the history kept', () => {
    const payload = payloadOf(reopenHistory(owner()));
    expect(payload).toMatchObject({
      segments: '120>80@360+0;80>15@780+540',
      paused_at: iso(1320),
      pause_count: 1,
      paused_seconds: 180,
      amount_drunk_ml: 105,
    });
    const bottle = reopened(payload);
    expect(bottleState(bottle)).toBe('paused');
    expect(historyRows(bottle).map((r) => [r.kind, r.atMs])).toEqual([
      ['start', ms(0)],
      ['pause', ms(360)],
      ['resume', ms(540)],
      ['pause', ms(1320)],
    ]);
    expectApiAccepts(bottle);
  });

  it('stopped while paused, reopened drinking: she drinks again from the old end', () => {
    const payload = payloadOf(reopenHistory(owner(), 'drinking'));
    expect(payload).not.toHaveProperty('paused_at');
    expect(payload).toMatchObject({ pause_count: 2, paused_seconds: 540 });
    const bottle = reopened(payload);
    expect(bottleState(bottle)).toBe('drinking');
    expect(historyRows(bottle).at(-1)).toMatchObject({
      kind: 'resume',
      atMs: ms(1680),
      open: true,
    });
    expectApiAccepts(bottle);
  });

  it('stopped while drinking: the last stretch is the drinking now again', () => {
    const payload = payloadOf(reopenHistory(stoppedDrinking()));
    expect(payload).not.toHaveProperty('paused_at');
    expect(payload).toMatchObject({
      segments: '120>80@360+0',
      pause_count: 1,
      paused_seconds: 180,
    });
    const bottle = reopened(payload);
    expect(historyRows(bottle).map((r) => [r.kind, r.atMs, r.open ?? false])).toEqual([
      ['start', ms(0), false],
      ['pause', ms(360), false],
      ['resume', ms(540), true],
    ]);
    expectApiAccepts(bottle);
  });

  it('stopped while drinking, reopened paused: paused since the old end', () => {
    const payload = payloadOf(reopenHistory(stoppedDrinking(), 'paused'));
    expect(payload).toMatchObject({
      segments: '120>80@360+0;80>15@780+540',
      paused_at: iso(1320),
      pause_count: 1,
      paused_seconds: 180,
    });
    expectApiAccepts(reopened(payload));
  });

  it('a bottle never paused: drinking changes nothing, paused closes one stretch at the old end', () => {
    const bottle = ended({ method: 'bottle', amount_ml: 120, amount_drunk_ml: 100 }, 1200);
    expect(payloadOf(reopenHistory(bottle))).toEqual(bottle.payload);
    const paused = payloadOf(reopenHistory(bottle, 'paused'));
    expect(paused).toMatchObject({ segments: '120>20@1200+0', paused_at: iso(1200) });
    expectApiAccepts(reopened(paused));
  });

  it('forgets that a sleep stopped it', () => {
    const bottle = ended({ ...stoppedDrinking().payload, ended_by: 'sleep' }, 1320);
    expect(payloadOf(reopenHistory(bottle))).not.toHaveProperty('ended_by');
  });

  it('refuses an old history without times (its stored totals are kept)', () => {
    const bottle = ended(
      { method: 'bottle', amount_ml: 120, segments: '120>80@300;80>0@600' },
      1200,
    );
    expect(reopenHistory(bottle)).toEqual({ problem: 'order' });
  });
});

describe('adding and removing the resume after the last pause', () => {
  it('an ended bottle that stopped while paused gets a resume, drinking to the end', () => {
    const bottle = owner();
    const rows = historyRows(bottle);
    expect(canAddResume(bottle, rows[3])).toBe(true);
    expect(canAddResume(bottle, rows[1])).toBe(false);
    const payload = payloadOf(addResume(bottle, ms(1500)));
    expect(payload).toMatchObject({
      segments: '120>80@360+0;80>15@780+540;15>?@180+1500',
      pause_count: 2,
      paused_seconds: 360,
    });
    const resumed = endedAt(payload, 1680);
    expect(historyRows(resumed).map((r) => [r.kind, r.atMs, r.levelMl])).toEqual([
      ['start', ms(0), 120],
      ['pause', ms(360), 80],
      ['resume', ms(540), 80],
      ['pause', ms(1320), 15],
      ['resume', ms(1500), 15],
      ['end', ms(1680), null],
    ]);
    expectApiAccepts(resumed);
  });

  it('refuses a resume before the pause or after the end', () => {
    expect(addResume(owner(), ms(1300))).toEqual({ problem: 'order' });
    expect(addResume(owner(), ms(1700))).toEqual({ problem: 'afterEnd' });
    expect(addResume(stoppedDrinking(), ms(1300))).toEqual({ problem: 'order' });
  });

  it('removing the last resume of an ended bottle: it stopped while paused again', () => {
    const resumed = endedAt(payloadOf(addResume(owner(), ms(1500))), 1680);
    const rows = historyRows(resumed);
    expect(canRemoveResume(resumed, rows[4])).toBe(true);
    expect(canRemoveResume(resumed, rows[2])).toBe(false);
    expect(payloadOf(removeResume(resumed))).toMatchObject({
      segments: '120>80@360+0;80>15@780+540',
      pause_count: 2,
      paused_seconds: 540,
    });
  });

  it('a running paused bottle resumes (drinking now), and the open resume can go again', () => {
    const payload = payloadOf(addResume(runningPaused(), ms(700)));
    expect(payload).not.toHaveProperty('paused_at');
    expect(payload).toMatchObject({ pause_count: 2, paused_seconds: 280 });
    const drinking = running(payload);
    expect(bottleState(drinking)).toBe('drinking');
    expectApiAccepts(drinking);
    const open = historyRows(drinking).at(-1)!;
    expect(canRemoveResume(drinking, open)).toBe(true);
    expect(payloadOf(removeResume(drinking))).toMatchObject({
      paused_at: iso(600),
      pause_count: 1,
      paused_seconds: 180,
    });
  });
});

describe('ending a running bottle at a chosen time', () => {
  it('drinking: the open stretch closes at the end with the level the totals give', () => {
    const payload = payloadOf(endHistory(runningDrinking(), ms(900)));
    expect(payload).toMatchObject({
      segments: '120>80@360+0;80>0@360+540',
      pause_count: 1,
      paused_seconds: 180,
    });
    expect(payload).not.toHaveProperty('paused_at');
    expectApiAccepts(endedAt(payload, 900));
  });

  it('paused: it ended while paused, the open pause runs to the end', () => {
    const payload = payloadOf(endHistory(runningPaused(), ms(900)));
    expect(payload).not.toHaveProperty('paused_at');
    expect(payload).toMatchObject({
      segments: '120>80@360+0;80>?@60+540',
      pause_count: 2,
      paused_seconds: 480,
    });
    expectApiAccepts(endedAt(payload, 900));
  });

  it('an end before the open resume: it ended while paused', () => {
    const payload = payloadOf(endHistory(runningDrinking({ amount_drunk_ml: 40 }), ms(500)));
    expect(payload).toMatchObject({
      segments: '120>80@360+0',
      pause_count: 1,
      paused_seconds: 140,
    });
    expectApiAccepts(endedAt(payload, 500));
  });

  it('refuses an end before the last pause', () => {
    expect(endHistory(runningPaused(), ms(590))).toEqual({ problem: 'afterEnd' });
    expect(endHistory(runningPaused(), ms(-60))).toEqual({ problem: 'order' });
  });
});

describe('paused now or drinking now', () => {
  it('drinking to paused closes the open stretch at that time, then drinking again resumes', () => {
    expect(bottleState(runningDrinking())).toBe('drinking');
    const paused = payloadOf(setRunningState(runningDrinking(), 'paused', ms(900)));
    expect(paused).toMatchObject({
      segments: '120>80@360+0;80>?@360+540',
      paused_at: iso(900),
      pause_count: 1,
      paused_seconds: 180,
    });
    expectApiAccepts(running(paused));
    const drinking = payloadOf(setRunningState(running(paused), 'drinking', ms(1000)));
    expect(drinking).not.toHaveProperty('paused_at');
    expect(drinking).toMatchObject({ pause_count: 2, paused_seconds: 280 });
    expectApiAccepts(running(drinking));
  });

  it('a bottle never paused can be paused now', () => {
    const bottle = running({ method: 'bottle', amount_ml: 120 });
    const paused = payloadOf(setRunningState(bottle, 'paused', ms(300)));
    expect(paused).toMatchObject({ segments: '120>?@300+0', paused_at: iso(300) });
    expectApiAccepts(running(paused));
  });

  it('refuses a pause before the drinking now began, and changes nothing for the same state', () => {
    expect(setRunningState(runningDrinking(), 'paused', ms(500))).toEqual({ problem: 'order' });
    expect(payloadOf(setRunningState(runningDrinking(), 'drinking', ms(900)))).toEqual(
      runningDrinking().payload,
    );
    expect(setRunningState(owner(), 'paused', ms(900))).toEqual({ problem: 'order' });
  });

  it('the open resume of a running bottle can be removed: paused since the last pause', () => {
    expect(payloadOf(removeResume(runningDrinking()))).toMatchObject({
      paused_at: iso(360),
      pause_count: 0,
      paused_seconds: 0,
    });
  });
});

describe('the sheet moves the start, the end and the running state', () => {
  it('ended to running reopens the history, running to ended ends it', () => {
    const toRunning = { startedAt: iso(0), endedAt: null };
    expect(retimeHistory(owner().payload, owner(), toRunning)).toEqual(
      payloadOf(reopenHistory(owner())),
    );
    const toEnded = { startedAt: iso(0), endedAt: iso(900) };
    expect(retimeHistory(runningDrinking().payload, runningDrinking(), toEnded)).toEqual(
      payloadOf(endHistory(runningDrinking(), ms(900))),
    );
  });

  it('keeps every pause at its clock time when the start moves with the reopen', () => {
    const payload = retimeHistory(owner().payload, owner(), { startedAt: iso(-60), endedAt: null });
    expect(payload).toMatchObject({
      segments: '120>80@420+0;80>15@780+600',
      paused_at: iso(1320),
      pause_count: 1,
      paused_seconds: 180,
    });
  });

  it('a later end: the stretch that closed at the end closes at the new one', () => {
    const payload = retimeHistory(stoppedDrinking().payload, stoppedDrinking(), {
      startedAt: iso(0),
      endedAt: iso(1400),
    });
    expect(payload.segments).toBe('120>80@360+0;80>15@860+540');
  });

  it('leaves anything without a timed history alone (nursing, never paused)', () => {
    const nursing = { method: 'breast', pause_count: 1, paused_seconds: 60 };
    expect(retimeHistory(nursing, { startedAt: iso(0), endedAt: iso(600) }, toTimes(null))).toEqual(
      nursing,
    );
  });
});

function toTimes(end: number | null) {
  return { startedAt: iso(0), endedAt: end === null ? null : iso(end) };
}
