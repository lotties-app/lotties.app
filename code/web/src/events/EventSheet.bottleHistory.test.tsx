import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { BabyEvent, EventPayload } from '../db/models';
import { pauseProblems } from '../timers/pauseMath';
import { FEEDING_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { segmentsProblem } from './bottleSegments';
import { EventSheet } from './EventSheet';

/*
 * Full control of a bottle's history in the event sheet (docs/design/44-bottle-history.md section
 * 9, owner decision 2026-12-15): reopen a stopped bottle, paused or drinking now, add a resume after
 * the last pause, end a running bottle, move the start and the end; refusals name the row and why.
 */

let db: BabyRoutineDb;

beforeEach(async () => {
  window.localStorage.clear();
  db = testDatabase();
  await seedBaby(db);
});

afterEach(async () => {
  await db.delete();
});

const MINUTE = 60_000;
/** A whole minute an hour ago: the bottle's start (no seconds, so the sheet's fields keep it). */
const START = Math.floor((Date.now() - 60 * MINUTE) / MINUTE) * MINUTE;
const at = (seconds: number) => new Date(START + seconds * 1000).toISOString();
const pad = (n: number) => String(n).padStart(2, '0');
const clock = (seconds: number) => {
  const d = new Date(START + seconds * 1000);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** Owner's example: pause +6 min (80 left), resume +9, pause +22 (15 left), stopped +28 while paused. */
function stoppedWhilePaused() {
  return createEvent(db, {
    babyId: BABY_ID,
    typeId: FEEDING_TYPE.id,
    startedAt: at(0),
    endedAt: at(1680),
    payload: {
      method: 'bottle',
      amount_ml: 120,
      amount_drunk_ml: 105,
      pause_count: 2,
      paused_seconds: 540,
      segments: '120>80@360+0;80>15@780+540',
    },
  });
}

/** Running, drinking since +9 min after one pause (+6, 80 left). */
function runningDrinking() {
  return createEvent(db, {
    babyId: BABY_ID,
    typeId: FEEDING_TYPE.id,
    startedAt: at(0),
    payload: {
      method: 'bottle',
      amount_ml: 120,
      pause_count: 1,
      paused_seconds: 180,
      segments: '120>80@360+0',
    },
  });
}

function renderSheet(event: BabyEvent) {
  const onDone = vi.fn();
  renderWithDb(
    db,
    <EventSheet babyId={BABY_ID} types={[FEEDING_TYPE]} event={event} onDone={onDone} />,
  );
  return onDone;
}

const history = () => within(screen.getByRole('heading', { name: 'History' }).parentElement!);
const rowKinds = () =>
  history()
    .getAllByRole('listitem')
    .map((li) => /(Started|Paused|Resumed|Stopped)/.exec(li.textContent ?? '')?.[1]);
const radio = (name: string | RegExp) => screen.getByRole('radio', { name });
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save' }));
const setTime = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function saved(id: string, onDone: ReturnType<typeof vi.fn>) {
  await waitFor(() => expect(onDone).toHaveBeenCalled());
  return (await db.events.get(id))!;
}

/** What the API would refuse with `400 validation_failed`: nothing. */
function expectApiAccepts(event: BabyEvent) {
  const length =
    event.endedAt === null
      ? null
      : Math.floor((Date.parse(event.endedAt) - Date.parse(event.startedAt)) / 1000);
  expect(segmentsProblem(event.payload, event.endedAt !== null, length)).toBe(false);
  expect(pauseProblems(event.payload as EventPayload, event.startedAt, event.endedAt)).toEqual([]);
}

describe('reopening a stopped bottle', () => {
  it('"Still running" keeps it paused since its last pause; "Drinking now" resumes it', async () => {
    const stored = await stoppedWhilePaused();
    const onDone = renderSheet(stored);
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused', 'Stopped']);
    expect(radio(/^Ended at /).getAttribute('aria-checked')).toBe('true');

    fireEvent.click(radio('Still running'));
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused']);
    expect(radio('Paused now').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(radio('Drinking now'));
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused', 'Resumed']);
    expect(history().getByText(/drinking now/)).toBeTruthy();
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBeNull();
    expect(event.payload).not.toHaveProperty('paused_at');
    expect(event.payload).toMatchObject({ segments: '120>80@360+0;80>15@780+540', pause_count: 2 });
    expectApiAccepts(event);
  });

  it('saved while paused: the open pause is the last pause', async () => {
    const stored = await stoppedWhilePaused();
    const onDone = renderSheet(stored);
    fireEvent.click(radio('Still running'));
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBeNull();
    expect(event.payload).toMatchObject({
      paused_at: at(1320),
      pause_count: 1,
      paused_seconds: 180,
    });
    expectApiAccepts(event);
  });
});

describe('a resume after the last pause of an ended bottle', () => {
  it('is added from the pause row and drinks to the end', async () => {
    const stored = await stoppedWhilePaused();
    const onDone = renderSheet(stored);
    fireEvent.click(history().getAllByRole('button', { name: /^Change: Paused/ })[1]);
    expect(screen.queryByRole('button', { name: 'Add resume' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add resume' }));
    setTime('Resumed at', clock(1500));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused', 'Resumed', 'Stopped']);
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBe(stored.endedAt);
    expect(event.payload.segments).toBe('120>80@360+0;80>15@780+540;15>?@180+1500');
    expect(event.payload).toMatchObject({ pause_count: 2, paused_seconds: 360 });
    expectApiAccepts(event);
  });

  it('is refused before its pause, with the row and the reason', async () => {
    const stored = await stoppedWhilePaused();
    renderSheet(stored);
    fireEvent.click(history().getAllByRole('button', { name: /^Change: Paused/ })[1]);
    fireEvent.click(screen.getByRole('button', { name: 'Add resume' }));
    setTime('Resumed at', clock(1200));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.getByRole('alert').textContent).toMatch(/^Paused .+: Times must be in order/);
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused', 'Stopped']);
  });
});

describe('a running bottle', () => {
  it('"Paused now" pauses it at the sheet time; the pause keeps its place on save', async () => {
    const stored = await runningDrinking();
    const onDone = renderSheet(stored);
    expect(radio('Drinking now').getAttribute('aria-checked')).toBe('true');
    fireEvent.click(radio('Paused now'));
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Paused']);
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBeNull();
    expect(event.payload.paused_at).toEqual(expect.any(String));
    expect(event.payload.segments).toMatch(/^120>80@360\+0;80>\?@\d+\+540$/);
    expectApiAccepts(event);
  });

  it('"Ended" ends it; its end time is then changed from the end row', async () => {
    const stored = await runningDrinking();
    const onDone = renderSheet(stored);
    fireEvent.click(radio('Ended'));
    expect(rowKinds()).toEqual(['Started', 'Paused', 'Resumed', 'Stopped']);
    fireEvent.click(history().getByRole('button', { name: /^Change: Stopped/ }));
    setTime('Time', clock(1200));
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBe(at(1200));
    expect(event.payload).not.toHaveProperty('paused_at');
    expect(event.payload).toMatchObject({
      segments: '120>80@360+0;80>0@660+540',
      pause_count: 1,
      paused_seconds: 180,
    });
    expectApiAccepts(event);
  });
});

describe('ending a paused bottle', () => {
  it('keeps the level of its last pause and sets the drunk total from it', async () => {
    const stored = await createEvent(db, {
      babyId: BABY_ID,
      typeId: FEEDING_TYPE.id,
      startedAt: at(0),
      payload: {
        method: 'bottle',
        amount_ml: 120,
        pause_count: 1,
        paused_seconds: 180,
        paused_at: at(600),
        segments: '120>80@360+0;80>40@60+540',
      },
    });
    const onDone = renderSheet(stored);
    fireEvent.click(radio('Ended'));
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).not.toBeNull();
    expect(event.payload).not.toHaveProperty('paused_at');
    expect(event.payload).toMatchObject({
      amount_drunk_ml: 80,
      segments: '120>80@360+0;80>40@60+540',
      pause_count: 2,
    });
    expectApiAccepts(event);
  });
});

describe('the start and the end from the history', () => {
  it('a new start keeps every pause at its clock time', async () => {
    const stored = await stoppedWhilePaused();
    const onDone = renderSheet(stored);
    fireEvent.click(history().getByRole('button', { name: /^Change: Started/ }));
    setTime('Time', clock(-300));
    save();

    const event = await saved(stored.id, onDone);
    expect(event.startedAt).toBe(at(-300));
    expect(event.payload).toMatchObject({ segments: '120>80@660+0;80>15@780+840' });
    expectApiAccepts(event);
  });

  it('an end before the last pause is refused with the row and the reason, and nothing moves', async () => {
    const stored = await stoppedWhilePaused();
    const onDone = renderSheet(stored);
    fireEvent.click(history().getByRole('button', { name: /^Change: Stopped/ }));
    setTime('Time', clock(900));
    expect(screen.getByRole('alert').textContent).toMatch(
      /^Stopped .+: A pause or a resume is after the end of the feeding\.$/,
    );
    save();

    const event = await saved(stored.id, onDone);
    expect(event.endedAt).toBe(stored.endedAt);
    expect(event.payload).toMatchObject({ segments: '120>80@360+0;80>15@780+540' });
  });
});
