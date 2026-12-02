import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { BabyEvent } from '../db/models';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb } from '../test/renderApp';
import { DIAPER, EVENT_TYPES, seedBaby } from '../test/seed';
import { clearLedger, readLedger, registerWrite } from '../voiceCheck/voiceCheckLedger';
import { DeletedEventSnackbar } from './DeletedEventSnackbar';
import { dismissDeletedNotice } from './deletedEvents';
import { EventSheet } from './EventSheet';
import { valuesChanged } from './valueChange';

/*
 * The automatic signals of the voice check (design 51 section 17.10): a person's delete or a changed value of a voice
 * entry; opening and saving it unchanged records nothing.
 */

let db: BabyRoutineDb;

beforeEach(async () => {
  db = testDatabase();
  await seedBaby(db, { medications: true });
  clearLedger();
});

afterEach(async () => {
  dismissDeletedNotice();
  clearLedger();
  await db.delete();
});

async function voiceEntry(): Promise<BabyEvent> {
  const at = new Date(Date.now() - 10 * 60_000).toISOString();
  const event = await createEvent(db, {
    babyId: BABY_ID,
    typeId: DIAPER,
    startedAt: at,
    endedAt: at,
    payload: { content: 'WET', via: 'handsfree' },
  });
  registerWrite({
    eventId: event.id,
    account: db.name,
    source: 'tap',
    platform: 'web',
    language: 'en',
    entry: 'diaper',
    asked: 'none',
    spokenAt: at,
  });
  return event;
}

const verdict = (event: BabyEvent) =>
  readLedger().rows.find((r) => r.eventId === event.id)?.verdict;

function open(event: BabyEvent) {
  renderWithDb(
    db,
    <>
      <EventSheet babyId={BABY_ID} types={EVENT_TYPES} event={event} onDone={() => {}} />
      <DeletedEventSnackbar />
    </>,
  );
}

describe('automatic signals from the sheet', () => {
  it('records deleted when the person deletes the entry', async () => {
    const event = await voiceEntry();
    open(event);
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await waitFor(() => expect(verdict(event)).toBe('deleted'));
  });

  it('records edited when a value changed', async () => {
    const event = await voiceEntry();
    open(event);
    fireEvent.click(await screen.findByRole('radio', { name: 'Dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(verdict(event)).toBe('edited'));
  });

  it('records nothing when saved unchanged', async () => {
    const event = await voiceEntry();
    open(event);
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(async () =>
      expect((await db.events.get(event.id))?.updatedAt).not.toBe(event.updatedAt),
    );
    expect(verdict(event)).toBe('unchecked');
  });
});

describe('valuesChanged', () => {
  const base = {
    typeId: 't',
    startedAt: '2026-12-01T10:00:00.000Z',
    endedAt: null,
    payload: { a: 1, via: 'handsfree' },
  };
  it('ignores origin members, key order and the same instant spelled differently', () => {
    expect(
      valuesChanged(base, {
        ...base,
        startedAt: '2026-12-01T10:00:00Z',
        payload: { updated_via: 'handsfree', a: 1 },
      }),
    ).toBe(false);
  });
  it('sees a changed type, time or value', () => {
    expect(valuesChanged(base, { ...base, typeId: 'u' })).toBe(true);
    expect(valuesChanged(base, { ...base, endedAt: '2026-12-01T10:05:00.000Z' })).toBe(true);
    expect(valuesChanged(base, { ...base, payload: { a: 2 } })).toBe(true);
  });
});
