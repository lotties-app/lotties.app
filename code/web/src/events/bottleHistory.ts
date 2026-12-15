import type { BabyEvent, EventPayload } from '../db/models';
import {
  PAUSE_COUNT_KEY,
  PAUSED_AT_KEY,
  PAUSED_SECONDS_KEY,
  MAX_PAUSE_COUNT,
  MAX_PAUSED_SECONDS,
  readPause,
} from '../timers/pauseMath';
import { getOwn, setOwn, withoutOwn } from '../util/ownProperty';
import { DRUNK_KEY, ENDED_BY_KEY, PREPARED_KEY } from './bottleAmounts';
import {
  MAX_LEVEL_ML,
  MAX_SEGMENTS,
  MAX_SEGMENT_SECONDS,
  SEGMENTS_KEY,
  formatSegments,
  historyTimeProblem,
  parseSegments,
  readSegments,
  segmentDrunkMl,
  segmentEnd,
  type BottleSegment,
} from './bottleSegments';

/*
 * The history of a timed bottle (docs/design/44-bottle-history.md): start, each pause with the
 * level left, each resume, the end, built from `segments` with times (`bottleSegments.ts`). The
 * history is the source of the pause totals: `historyTotals` derives `pause_count` and
 * `paused_seconds` from it (same as the API's `BottleHistory.Totals`, both read
 * `bottleSegmentsVectors.json`) and `withHistoryTotals` writes them on every save. The row edits
 * (time, level, add and remove a pause) return a new payload; the drunk total follows the last
 * level through the sheet's drunk field. Pure.
 */

type Times = Pick<BabyEvent, 'startedAt' | 'endedAt'>;
type Bottle = Times & Pick<BabyEvent, 'payload'>;

const MS = 1000;

/** Whole seconds from `startedAt` to `endedAt` (never negative). */
export function lengthSeconds(startedAt: string, endedAt: string): number {
  return Math.max(0, Math.floor((Date.parse(endedAt) - Date.parse(startedAt)) / MS));
}

const lengthOf = (times: Times) =>
  times.endedAt === null ? null : lengthSeconds(times.startedAt, times.endedAt);

export interface HistoryTotals {
  pauseCount: number;
  pausedSeconds: number;
}

const allTimed = (segments: readonly BottleSegment[]) =>
  segments.every((segment) => segment.begin !== undefined);

/** Seconds of the pauses between the stretches (a timed history). */
function pausesBetween(segments: readonly BottleSegment[]): number {
  let sum = 0;
  for (let i = 1; i < segments.length; i += 1) {
    sum += (segments[i].begin ?? 0) - (segmentEnd(segments[i - 1]) ?? 0);
  }
  return sum;
}

/**
 * The pause totals of a history where every stretch has a time and the times keep the rules, else
 * `null`. Ended (`lengthSeconds`): the pauses between stretches, plus one from the last stretch's
 * end to the end when it stopped while paused. Running and `paused`: the pauses between stretches.
 * Running and drinking: every stretch was followed by a pause; the last one's resume is not in the
 * history, so its length is what `pausedSeconds` says beyond the others (never below 0).
 */
export function historyTotals(
  segments: readonly BottleSegment[],
  length: number | null,
  paused: boolean,
  pausedSeconds: number,
): HistoryTotals | null {
  if (segments.length === 0 || !allTimed(segments)) return null;
  if (historyTimeProblem(segments, length) !== null) return null;
  const between = pausesBetween(segments);
  const n = segments.length;
  const lastEnd = segmentEnd(segments[n - 1]) ?? 0;
  let count: number;
  let seconds: number;
  if (length !== null && length > lastEnd) [count, seconds] = [n, between + (length - lastEnd)];
  else if (length !== null || paused) [count, seconds] = [n - 1, between];
  else [count, seconds] = [n, Math.max(between, pausedSeconds)];
  return {
    pauseCount: Math.min(count, MAX_PAUSE_COUNT),
    pausedSeconds: Math.min(seconds, MAX_PAUSED_SECONDS),
  };
}

/** `payload` with `pause_count` and `paused_seconds` recomputed from its history (unchanged without one). */
export function withHistoryTotals(payload: EventPayload, times: Times): EventPayload {
  const segments = parseSegments(getOwn(payload, SEGMENTS_KEY));
  if (segments === null) return payload;
  const pause = readPause(payload);
  const paused = times.endedAt === null && pause.pausedAt !== null;
  const totals = historyTotals(segments, lengthOf(times), paused, pause.pausedSeconds);
  if (
    totals === null ||
    (totals.pauseCount === pause.count && totals.pausedSeconds === pause.pausedSeconds)
  ) {
    return payload;
  }
  const next: EventPayload = { ...payload };
  setOwn<unknown>(next, PAUSE_COUNT_KEY, totals.pauseCount);
  setOwn<unknown>(next, PAUSED_SECONDS_KEY, totals.pausedSeconds);
  return next;
}

/**
 * Whether `after` only adds to the history `before` (API `BottleHistory.OnlyExtends`): what a
 * pause, a level answer or the stop write on someone else's running bottle. Every stretch but the
 * last keeps its drinking time and begin, none is removed; levels may change. Unreadable or absent
 * before, or absent after: allowed.
 */
export function historyOnlyExtends(before: unknown, after: unknown): boolean {
  const old = parseSegments(before);
  if (old === null || typeof after !== 'string') return true;
  const next = parseSegments(after);
  if (next === null || next.length < old.length) return false;
  return old
    .slice(0, -1)
    .every((s, i) => s.seconds === next[i].seconds && s.begin === next[i].begin);
}

export type HistoryRowKind = 'start' | 'pause' | 'resume' | 'end';

export interface HistoryRow {
  kind: HistoryRowKind;
  /** Stretch index: a start or resume begins stretch `index`, a pause or the end closes it. */
  index: number;
  /** Clock time (ms since epoch), `null` when unknown (bottles written before times). */
  atMs: number | null;
  /** Level in the bottle at that moment (ml), `null` when unknown. */
  levelMl: number | null;
  /** What she drank since the previous level (pause and end rows), when both levels are known. */
  drunkMl: number | null;
  /** The resume of a running bottle drinking now (its stretch is not stored yet). */
  open?: boolean;
}

/** Whether the bottle runs and is paused now (`paused_at`). */
const isPausedNow = (bottle: Bottle) =>
  bottle.endedAt === null && readPause(bottle.payload).pausedAt !== null;

const preparedLevel = (payload: Readonly<EventPayload>): number | null => {
  const value = getOwn(payload, PREPARED_KEY);
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(Math.min(value, MAX_LEVEL_ML))
    : null;
};

/** The level at the end from the totals: prepared minus drunk (absent drunk: all, so 0). */
function endLevelFromTotals(payload: Readonly<EventPayload>): number | null {
  const prepared = preparedLevel(payload);
  if (prepared === null) return null;
  const drunk = getOwn(payload, DRUNK_KEY);
  const drank = typeof drunk === 'number' && Number.isFinite(drunk) ? drunk : prepared;
  return Math.max(0, prepared - Math.min(prepared, Math.max(0, drank)));
}

/** Whether the last stored stretch closes at the end (stopped while drinking), not at a pause. */
function lastClosesAtEnd(bottle: Bottle, segments: readonly BottleSegment[]): boolean {
  const length = lengthOf(bottle);
  const last = segments[segments.length - 1];
  if (length === null || !last) return false;
  const end = segmentEnd(last);
  return end === null || end >= length;
}

/** When the open stretch of a running bottle drinking now began (seconds), when known. */
function openBegin(bottle: Bottle, segments: readonly BottleSegment[]): number | null {
  if (segments.length === 0) return 0;
  if (!allTimed(segments)) return null;
  const last = segmentEnd(segments[segments.length - 1]) ?? 0;
  const lastPause = Math.max(0, readPause(bottle.payload).pausedSeconds - pausesBetween(segments));
  return last + lastPause;
}

/**
 * The rows of the history, oldest first: start (the prepared level), each pause with the level
 * left and what she drank since, each resume (the level it started at), and the end. A running
 * bottle drinking now ends with its last resume (`open`), a paused one with its pause.
 */
export function historyRows(bottle: Bottle): HistoryRow[] {
  const segments = readSegments(bottle.payload);
  const start = Date.parse(bottle.startedAt);
  const at = (offset: number | null | undefined) =>
    offset === null || offset === undefined ? null : start + offset * MS;
  const n = segments.length;
  const closesAtEnd = lastClosesAtEnd(bottle, segments);
  const rows: HistoryRow[] = [
    {
      kind: 'start',
      index: 0,
      atMs: start,
      levelMl: n > 0 ? segments[0].startMl : preparedLevel(bottle.payload),
      drunkMl: null,
    },
  ];
  segments.forEach((segment, i) => {
    if (!(closesAtEnd && i === n - 1)) {
      rows.push({
        kind: 'pause',
        index: i,
        atMs: at(segmentEnd(segment)),
        levelMl: segment.leftMl,
        drunkMl: segmentDrunkMl(segment),
      });
    }
    const next = segments[i + 1];
    if (next) {
      rows.push({
        kind: 'resume',
        index: i + 1,
        atMs: at(next.begin),
        levelMl: next.startMl,
        drunkMl: null,
      });
    }
  });
  if (bottle.endedAt === null && n > 0 && !isPausedNow(bottle)) {
    rows.push({
      kind: 'resume',
      index: n,
      atMs: at(openBegin(bottle, segments)),
      levelMl: segments[n - 1].leftMl,
      drunkMl: null,
      open: true,
    });
  }
  if (bottle.endedAt !== null) {
    const last = segments[n - 1];
    rows.push({
      kind: 'end',
      index: Math.max(0, n - 1),
      atMs: Date.parse(bottle.endedAt),
      levelMl: last ? last.leftMl : endLevelFromTotals(bottle.payload),
      drunkMl: last && closesAtEnd ? segmentDrunkMl(last) : null,
    });
  }
  return rows;
}

export type HistoryEditProblem = 'order' | 'afterEnd' | 'firstBegin' | 'level' | 'full';

export type HistoryEdit = { payload: EventPayload } | { problem: HistoryEditProblem };

const offsetOf = (bottle: Bottle, atMs: number) =>
  Math.floor((atMs - Date.parse(bottle.startedAt)) / MS);

function withHistory(
  payload: Readonly<EventPayload>,
  segments: readonly BottleSegment[],
): EventPayload {
  if (segments.length === 0) return withoutOwn<unknown>(payload, SEGMENTS_KEY);
  const next: EventPayload = { ...payload };
  setOwn<unknown>(next, SEGMENTS_KEY, formatSegments(segments));
  return next;
}

/**
 * The edited stretches checked as the API will (times and levels), then written on `payload` with
 * its totals recomputed.
 */
function checked(
  times: Times,
  payload: EventPayload,
  segments: readonly BottleSegment[],
): HistoryEdit {
  if (segments.some((s) => s.seconds < 0 || (s.begin ?? 0) < 0)) return { problem: 'order' };
  if (
    segments.some((s) => s.seconds > MAX_SEGMENT_SECONDS || (s.begin ?? 0) > MAX_SEGMENT_SECONDS)
  ) {
    return { problem: 'afterEnd' };
  }
  const time = historyTimeProblem(segments, lengthOf(times));
  if (time !== null) return { problem: time };
  const prepared = preparedLevel(payload);
  for (let i = 0; i < segments.length; i += 1) {
    const s = segments[i];
    const drunk = segmentDrunkMl(s);
    if (drunk !== null && drunk < 0) return { problem: 'level' };
    if (prepared !== null && [s.startMl, s.leftMl].some((l) => l !== null && l > prepared)) {
      return { problem: 'level' };
    }
  }
  return { payload: withHistoryTotals(withHistory(payload, segments), times) };
}

/**
 * The history with the row's time set to `atMs` (whole seconds from the start). A pause moves
 * the end of its stretch; a resume moves the begin of its stretch (its end stays); a stretch
 * without a time takes one, keeping its drinking time. The open pause of a running bottle moves
 * `paused_at` too; the open resume of one drinking now sets the last pause's length.
 */
export function setRowTime(bottle: Bottle, row: HistoryRow, atMs: number): HistoryEdit {
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const offset = offsetOf(bottle, atMs);
  const payload: EventPayload = { ...bottle.payload };
  if (row.kind === 'pause') {
    const s = segments[row.index];
    if (!s) return { problem: 'order' };
    if (s.begin !== undefined || row.index === 0) {
      s.begin = s.begin ?? 0;
      s.seconds = offset - s.begin;
    } else {
      s.begin = offset - s.seconds;
    }
    if (isPausedNow(bottle) && row.index === segments.length - 1) {
      setOwn<unknown>(payload, PAUSED_AT_KEY, new Date(atMs).toISOString());
    }
  } else if (row.kind === 'resume' && row.open) {
    const last = segments[segments.length - 1];
    const lastEnd = last ? segmentEnd(last) : null;
    if (!last || lastEnd === null || !allTimed(segments)) return { problem: 'order' };
    if (offset < lastEnd) return { problem: 'order' };
    setOwn<unknown>(payload, PAUSED_SECONDS_KEY, pausesBetween(segments) + (offset - lastEnd));
  } else if (row.kind === 'resume') {
    const s = segments[row.index];
    if (!s) return { problem: 'order' };
    const end = segmentEnd(s);
    if (end !== null) s.seconds = end - offset;
    s.begin = offset;
  } else {
    return { payload };
  }
  return checked(bottle, payload, segments);
}

/**
 * The history with the level at a pause (or at the end) set to `levelMl` (whole ml): the stretch
 * before it ends there and the next one starts there.
 */
export function setRowLevel(bottle: Bottle, row: HistoryRow, levelMl: number): HistoryEdit {
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const level = Math.max(0, Math.round(levelMl));
  const index = row.kind === 'resume' ? row.index - 1 : row.index;
  const s = segments[index];
  if (!s || row.kind === 'start') return { problem: 'level' };
  s.leftMl = level;
  const next = segments[index + 1];
  if (next) next.startMl = level;
  return checked(bottle, bottle.payload, segments);
}

/** Whether pauses can be added and removed: every stretch has a time (or none was stored yet). */
export function canReshape(bottle: Bottle): boolean {
  const segments = readSegments(bottle.payload);
  if (segments.length > 0) return allTimed(segments);
  const pause = readPause(bottle.payload);
  return pause.count === 0 && pause.pausedSeconds === 0 && pause.pausedAt === null;
}

/**
 * The history with a pause added from `pauseAtMs` to `resumeAtMs`, `levelMl` left (or unknown):
 * the stretch drinking at that moment is split in two. On a running bottle drinking now the open
 * stretch is split: a stretch closes at the pause and the drinking goes on from the resume.
 */
export function addPause(
  bottle: Bottle,
  pauseAtMs: number,
  resumeAtMs: number,
  levelMl: number | null,
): HistoryEdit {
  if (!canReshape(bottle)) return { problem: 'order' };
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  if (segments.length >= MAX_SEGMENTS) return { problem: 'full' };
  const p = offsetOf(bottle, pauseAtMs);
  const r = offsetOf(bottle, resumeAtMs);
  if (r < p) return { problem: 'order' };
  const level = levelMl === null ? null : Math.max(0, Math.round(levelMl));
  const payload: EventPayload = { ...bottle.payload };
  const length = lengthOf(bottle);
  const index = segments.findIndex((s) => (s.begin ?? 0) <= p && r <= (segmentEnd(s) ?? 0));
  if (index >= 0) {
    const s = segments[index];
    const end = segmentEnd(s) ?? 0;
    const before: BottleSegment = {
      startMl: s.startMl,
      leftMl: level,
      seconds: p - (s.begin ?? 0),
      begin: s.begin ?? 0,
    };
    const after: BottleSegment = { startMl: level, leftMl: s.leftMl, seconds: end - r, begin: r };
    segments.splice(index, 1, before, after);
    return checked(bottle, payload, segments);
  }
  if (segments.length === 0 && length !== null) {
    if (r > length) return { problem: 'afterEnd' };
    const prepared = preparedLevel(payload);
    segments.push(
      { startMl: prepared, leftMl: level, seconds: p, begin: 0 },
      { startMl: level, leftMl: endLevelFromTotals(payload), seconds: length - r, begin: r },
    );
    return checked(bottle, payload, segments);
  }
  const open = bottle.endedAt === null && !isPausedNow(bottle) ? openBegin(bottle, segments) : null;
  if (open === null || p < open) return { problem: 'order' };
  const startMl =
    segments.length > 0 ? segments[segments.length - 1].leftMl : preparedLevel(payload);
  segments.push({ startMl, leftMl: level, seconds: p - open, begin: open });
  setOwn<unknown>(payload, PAUSED_SECONDS_KEY, pausesBetween(segments) + (r - p));
  return checked(bottle, payload, segments);
}

/**
 * The history without the pause after stretch `index`: the stretches around it become one (the
 * later level stays). The last pause of a running bottle (open or followed by the drinking now)
 * goes too: the bottle is drinking from where the stretch before it began. The pause of a bottle
 * that ended while paused runs to the end instead.
 */
export function removePause(bottle: Bottle, index: number): HistoryEdit {
  if (!canReshape(bottle)) return { problem: 'order' };
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const s = segments[index];
  if (!s) return { problem: 'order' };
  let payload: EventPayload = { ...bottle.payload };
  const next = segments[index + 1];
  if (next) {
    const end = segmentEnd(next) ?? 0;
    segments.splice(index, 2, { ...s, leftMl: next.leftMl, seconds: end - (s.begin ?? 0) });
    return checked(bottle, payload, segments);
  }
  const length = lengthOf(bottle);
  if (length !== null) {
    segments[index] = { ...s, seconds: length - (s.begin ?? 0) };
    return checked(bottle, payload, segments);
  }
  // Running: the stretch goes, the drinking now began where it began.
  segments.splice(index, 1);
  payload = withoutOwn<unknown>(payload, PAUSED_AT_KEY);
  const prev = segments[segments.length - 1];
  const lastPause = prev ? (s.begin ?? 0) - (segmentEnd(prev) ?? 0) : 0;
  setOwn<unknown>(payload, PAUSED_SECONDS_KEY, pausesBetween(segments) + lastPause);
  setOwn<unknown>(payload, PAUSE_COUNT_KEY, segments.length);
  return checked(bottle, payload, segments);
}

/*
 * The bottle's state from the history (owner decision 2026-12-15, design 44 section 9): reopen a
 * stopped bottle, add or remove the resume after the last pause, end a running bottle at a chosen
 * time, switch a running bottle between paused and drinking now. Each returns the payload for the
 * new state (the caller sets `endedAt`), checked as the API will, totals recomputed. Only on a
 * history with times on every stretch (or none yet): an old untimed history keeps its totals.
 */

export type BottleState = 'ended' | 'paused' | 'drinking';
export type RunningState = Exclude<BottleState, 'ended'>;

/** What the bottle is doing: ended, or running and paused (`paused_at`) or drinking now. */
export function bottleState(bottle: Bottle): BottleState {
  if (bottle.endedAt !== null) return 'ended';
  return isPausedNow(bottle) ? 'paused' : 'drinking';
}

const instantAt = (times: Times, offset: number) =>
  new Date(Date.parse(times.startedAt) + offset * MS).toISOString();

/** The open stretch of a running bottle drinking now is never stored: its begin is in `paused_seconds`. */
function withOpenBegin(
  payload: EventPayload,
  segments: readonly BottleSegment[],
  begin: number,
): EventPayload {
  const prev = segments[segments.length - 1];
  const lastPause = prev ? begin - (segmentEnd(prev) ?? 0) : 0;
  const next = withoutOwn<unknown>(payload, PAUSED_AT_KEY);
  setOwn<unknown>(next, PAUSED_SECONDS_KEY, pausesBetween(segments) + lastPause);
  if (segments.length === 0) setOwn<unknown>(next, PAUSE_COUNT_KEY, 0);
  return next;
}

/** Whether the last pause has no resume after it: running paused, or ended while paused. */
function endsPaused(bottle: Bottle, segments: readonly BottleSegment[]): boolean {
  if (bottle.endedAt === null) return isPausedNow(bottle);
  return segments.length > 0 && !lastClosesAtEnd(bottle, segments);
}

/**
 * The payload of the stopped bottle reopened (`endedAt` back to `null`), `state` now: by default
 * as it stopped (paused when it stopped while paused, else drinking). Paused: the open pause began
 * at the last pause, or at the old end when it stopped while drinking. Drinking: a bottle that
 * stopped while paused drinks again from the old end; one that stopped while drinking has its last
 * stretch drinking again (that stretch is no longer stored, its begin is in `paused_seconds`). A
 * sleep no longer ended it (`ended_by` goes).
 */
export function reopenHistory(bottle: Bottle, state?: RunningState): HistoryEdit {
  const length = lengthOf(bottle);
  if (length === null || !canReshape(bottle)) return { problem: 'order' };
  const times: Times = { startedAt: bottle.startedAt, endedAt: null };
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const closesAtEnd = segments.length === 0 || lastClosesAtEnd(bottle, segments);
  const target = state ?? (closesAtEnd ? 'drinking' : 'paused');
  const payload = withoutOwn<unknown>(
    withoutOwn<unknown>(bottle.payload, PAUSED_AT_KEY),
    ENDED_BY_KEY,
  );
  if (target === 'paused') {
    if (segments.length === 0) {
      const startMl = preparedLevel(payload);
      segments.push({ startMl, leftMl: endLevelFromTotals(payload), seconds: length, begin: 0 });
    }
    const pausedAt = closesAtEnd ? length : (segmentEnd(segments[segments.length - 1]) ?? 0);
    setOwn<unknown>(payload, PAUSED_AT_KEY, instantAt(times, pausedAt));
    return checked(times, payload, segments);
  }
  if (segments.length === 0) return checked(times, payload, segments);
  const last = closesAtEnd ? segments.pop() : undefined;
  const begin = last ? (last.begin ?? 0) : length;
  return checked(times, withOpenBegin(payload, segments, begin), segments);
}

/**
 * The payload of the running bottle ended at `endedAtMs`. Paused: it ended while paused, the open
 * pause runs to the end. Drinking: the open stretch closes at the end with the level the totals
 * give (as the stop does); an end at or before the open resume means it ended while paused.
 */
export function endHistory(bottle: Bottle, endedAtMs: number): HistoryEdit {
  if (bottle.endedAt !== null || !canReshape(bottle)) return { problem: 'order' };
  if (endedAtMs < Date.parse(bottle.startedAt)) return { problem: 'order' };
  const times: Times = { startedAt: bottle.startedAt, endedAt: new Date(endedAtMs).toISOString() };
  const length = lengthOf(times) ?? 0;
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const payload = withoutOwn<unknown>(bottle.payload, PAUSED_AT_KEY);
  const open = isPausedNow(bottle) || segments.length === 0 ? null : openBegin(bottle, segments);
  if (open !== null && length - open >= 1) {
    if (segments.length >= MAX_SEGMENTS) return { problem: 'full' };
    const startMl = segments[segments.length - 1].leftMl;
    const leftMl = endLevelFromTotals(payload);
    segments.push({ startMl, leftMl, seconds: length - open, begin: open });
  }
  return checked(times, payload, segments);
}

/**
 * The payload of a running bottle paused or drinking now from `atMs`: drinking to paused closes the
 * open stretch there (level unknown, as a pause does); paused to drinking resumes there.
 */
export function setRunningState(bottle: Bottle, state: RunningState, atMs: number): HistoryEdit {
  if (bottle.endedAt !== null || !canReshape(bottle)) return { problem: 'order' };
  if (bottleState(bottle) === state) return { payload: bottle.payload };
  if (state === 'drinking') return addResume(bottle, atMs);
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  if (segments.length >= MAX_SEGMENTS) return { problem: 'full' };
  const open = openBegin(bottle, segments);
  const p = offsetOf(bottle, atMs);
  if (open === null || p < open) return { problem: 'order' };
  const startMl =
    segments.length > 0 ? segments[segments.length - 1].leftMl : preparedLevel(bottle.payload);
  segments.push({ startMl, leftMl: null, seconds: p - open, begin: open });
  const payload: EventPayload = { ...bottle.payload };
  setOwn<unknown>(payload, PAUSED_AT_KEY, new Date(atMs).toISOString());
  return checked(bottle, payload, segments);
}

/** Whether a resume can be added after `row`: the last pause, with no resume after it. */
export function canAddResume(bottle: Bottle, row: HistoryRow): boolean {
  if (row.kind !== 'pause' || !canReshape(bottle)) return false;
  const segments = readSegments(bottle.payload);
  return row.index === segments.length - 1 && endsPaused(bottle, segments);
}

/**
 * The payload with a resume at `atMs` after the last pause: an ended bottle drinks from there to the
 * end (a new last stretch, level unknown); a running paused one is drinking now from there.
 */
export function addResume(bottle: Bottle, atMs: number): HistoryEdit {
  if (!canReshape(bottle)) return { problem: 'order' };
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const last = segments[segments.length - 1];
  if (!last || !endsPaused(bottle, segments)) return { problem: 'order' };
  const r = offsetOf(bottle, atMs);
  if (r < (segmentEnd(last) ?? 0)) return { problem: 'order' };
  const length = lengthOf(bottle);
  if (length === null) return checked(bottle, withOpenBegin(bottle.payload, segments, r), segments);
  if (r > length) return { problem: 'afterEnd' };
  if (segments.length >= MAX_SEGMENTS) return { problem: 'full' };
  segments.push({ startMl: last.leftMl, leftMl: null, seconds: length - r, begin: r });
  return checked(bottle, { ...bottle.payload }, segments);
}

/** Whether `row` is the last resume, which can be removed (the open one, or the one before the end). */
export function canRemoveResume(bottle: Bottle, row: HistoryRow): boolean {
  if (row.kind !== 'resume' || !canReshape(bottle)) return false;
  if (row.open === true) return true;
  const segments = readSegments(bottle.payload);
  return (
    bottle.endedAt !== null &&
    segments.length >= 2 &&
    row.index === segments.length - 1 &&
    lastClosesAtEnd(bottle, segments)
  );
}

/**
 * The payload without the last resume: an ended bottle stopped while paused at its last pause (the
 * stretch after the resume goes); a running one drinking now is paused since its last pause.
 */
export function removeResume(bottle: Bottle): HistoryEdit {
  if (!canReshape(bottle)) return { problem: 'order' };
  const segments = readSegments(bottle.payload).map((s) => ({ ...s }));
  const last = segments[segments.length - 1];
  if (!last) return { problem: 'order' };
  if (bottle.endedAt === null) {
    if (isPausedNow(bottle)) return { problem: 'order' };
    const payload: EventPayload = { ...bottle.payload };
    setOwn<unknown>(payload, PAUSED_AT_KEY, instantAt(bottle, segmentEnd(last) ?? 0));
    return checked(bottle, payload, segments);
  }
  if (segments.length < 2 || !lastClosesAtEnd(bottle, segments)) return { problem: 'order' };
  segments.pop();
  return checked(bottle, { ...bottle.payload }, segments);
}

/**
 * The history moved to new start and end times keeping every pause at its clock time (the sheet's
 * time fields): the first stretch still begins at the start; a last stretch that closed at the old
 * end closes at the new one. Offsets that would fall before the start become 0 (the times check
 * then shows the problem).
 */
export function rebaseHistory(payload: EventPayload, from: Times, to: Times): EventPayload {
  const segments = parseSegments(getOwn(payload, SEGMENTS_KEY));
  if (segments === null || (from.startedAt === to.startedAt && from.endedAt === to.endedAt)) {
    return payload;
  }
  const shift = (Date.parse(from.startedAt) - Date.parse(to.startedAt)) / MS;
  const move = (offset: number) => Math.max(0, Math.floor(offset + shift));
  const oldLength = lengthOf(from);
  const newLength = lengthOf(to);
  const moved = segments.map((s, i) => {
    const end = segmentEnd(s);
    if (s.begin === undefined || end === null) return s;
    const begin = i === 0 ? 0 : move(s.begin);
    const closesAtEnd =
      i === segments.length - 1 && oldLength !== null && newLength !== null && end >= oldLength;
    const newEnd = closesAtEnd ? (newLength ?? 0) : move(end);
    return { ...s, begin, seconds: Math.max(0, newEnd - begin) };
  });
  return withHistory(payload, moved);
}

/**
 * Why moving the bottle to the times `to` (a new start or end from the History list) breaks the
 * rules, or `null`: the end before the start, the start after a pause, the end before a pause or a
 * resume.
 */
export function retimeProblem(bottle: Bottle, to: Times): HistoryEditProblem | null {
  const start = Date.parse(to.startedAt);
  if (to.endedAt !== null && Date.parse(to.endedAt) < start) return 'order';
  const from = Date.parse(bottle.startedAt);
  const old = readSegments(bottle.payload);
  if (old.some((s) => segmentEnd(s) !== null && from + (segmentEnd(s) ?? 0) * MS < start)) {
    return 'order';
  }
  const segments = readSegments(retimeHistory(bottle.payload, bottle, to));
  return historyTimeProblem(segments, lengthOf(to));
}

/**
 * The history of a bottle moved from the times `from` to `to` (the sheet's Start, End and "Still
 * running"): every pause keeps its clock time (`rebaseHistory`), and when the bottle stops or runs
 * again the history follows: reopened as it stopped (`reopenHistory`) or ended at the new end
 * (`endHistory`). Anything but a bottle with a timed history (or none yet) is only rebased.
 */
export function retimeHistory(payload: EventPayload, from: Times, to: Times): EventPayload {
  const running = { from: from.endedAt === null, to: to.endedAt === null };
  if (running.from === running.to || getOwn(payload, 'method') !== 'bottle') {
    return rebaseHistory(payload, from, to);
  }
  const moved: Times = { startedAt: to.startedAt, endedAt: from.endedAt };
  const bottle = { ...moved, payload: rebaseHistory(payload, from, moved) };
  const edit =
    to.endedAt === null ? reopenHistory(bottle) : endHistory(bottle, Date.parse(to.endedAt));
  return 'problem' in edit ? rebaseHistory(payload, from, to) : edit.payload;
}
