import { fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { BabyEvent } from '../db/models';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb } from '../test/renderApp';
import { DIAPER, EVENT_TYPES, seedBaby } from '../test/seed';
import { clearLedger, registerWrite, subscribeLedger } from '../voiceCheck/voiceCheckLedger';
import { EventSheet } from './EventSheet';

/*
 * ATTACK: the sheet calls `autoSignal` after the edit is saved, outside any try/catch. If the ledger throws (here a
 * throwing subscriber, the only way the ledger code can throw), the already-saved edit is reported as a failed save.
 * `it.fails` states the expected behaviour (the sheet closes) and keeps the suite green until it is fixed.
 */

let db: BabyRoutineDb;

beforeEach(async () => {
  db = testDatabase();
  await seedBaby(db, { medications: true });
  clearLedger();
});
afterEach(async () => {
  clearLedger();
  vi.restoreAllMocks();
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

describe('control', () => {
  it('without a throwing subscriber the same edit saves and closes the sheet', async () => {
    const event = await voiceEntry();
    const onDone = vi.fn();
    renderWithDb(
      db,
      <EventSheet babyId={BABY_ID} types={EVENT_TYPES} event={event} onDone={onDone} />,
    );
    fireEvent.click(await screen.findByRole('radio', { name: 'Dirty' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(onDone).toHaveBeenCalled(), { timeout: 1500 });
  });
});

describe('DEFECTS: a throwing ledger breaks a normal edit (expected behaviour, fails today)', () => {
  it.fails(
    'an edit that was saved still closes the sheet when the ledger subscriber throws',
    async () => {
      const event = await voiceEntry();
      const stop = subscribeLedger(() => {
        throw new Error('subscriber boom');
      });
      const onDone = vi.fn();
      renderWithDb(
        db,
        <EventSheet babyId={BABY_ID} types={EVENT_TYPES} event={event} onDone={onDone} />,
      );
      fireEvent.click(await screen.findByRole('radio', { name: 'Dirty' }));
      fireEvent.click(screen.getByRole('button', { name: 'Save' }));
      // The edit reaches the local store either way ...
      await waitFor(async () =>
        expect(((await db.events.get(event.id))?.payload as { content?: string }).content).toBe(
          'DIRTY',
        ),
      );
      // ... but the sheet stays open with a save error (and the person may save again).
      await waitFor(() => expect(onDone).toHaveBeenCalled(), { timeout: 1500 });
      stop();
    },
  );
});
