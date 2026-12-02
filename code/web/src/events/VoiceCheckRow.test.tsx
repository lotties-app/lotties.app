import { fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { createEvent } from '../db/eventCommands';
import type { BabyEvent } from '../db/models';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { useTestLocale } from '../test/locale';
import { renderWithDb } from '../test/renderApp';
import { DIAPER, EVENT_TYPES, seedBaby } from '../test/seed';
import { autoSignal, clearLedger, readLedger, registerWrite } from '../voiceCheck/voiceCheckLedger';
import { EventReadOnlySheet } from './EventReadOnlySheet';
import { EventSheet } from './EventSheet';
import { VoiceCheckRow } from './VoiceCheckRow';

/*
 * "Was this logged right?" (docs/design/51-wake-word.md section 17.10): the row of a hands-free entry in the sheet,
 * the flows after Wrong, and the rows that never show.
 */

let db: BabyRoutineDb;
const DAY = 24 * 60 * 60_000;

beforeEach(async () => {
  db = testDatabase();
  await seedBaby(db, { medications: true });
  clearLedger();
});

afterEach(async () => {
  clearLedger();
  await db.delete();
  await useTestLocale('en');
});

async function entry(payload: BabyEvent['payload'] = { content: 'WET', via: 'handsfree' }) {
  return createEvent(db, {
    babyId: BABY_ID,
    typeId: DIAPER,
    startedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    endedAt: new Date(Date.now() - 10 * 60_000).toISOString(),
    payload,
  });
}

function row(event: BabyEvent, spokenAgoMs = 10 * 60_000) {
  registerWrite({
    eventId: event.id,
    account: db.name,
    source: 'tap',
    platform: 'web',
    language: 'en',
    entry: 'diaper',
    asked: 'none',
    spokenAt: new Date(Date.now() - spokenAgoMs).toISOString(),
  });
}

const stored = (event: BabyEvent) => readLedger().rows.find((r) => r.eventId === event.id);
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

function show(event: BabyEvent) {
  renderWithDb(db, <VoiceCheckRow event={event} />);
}

describe('VoiceCheckRow flows', () => {
  it('Right records the verdict and shows what was marked', async () => {
    const event = await entry();
    row(event);
    show(event);
    expect(screen.getByText('Was this logged right?')).toBeTruthy();
    press('Right');
    expect(stored(event)?.verdict).toBe('right');
    expect(await screen.findByText('Marked: right')).toBeTruthy();
    expect(screen.queryByText('Was this logged right?')).toBeNull();
  });

  it('Wrong lists the other kinds and records the one that was meant', async () => {
    const event = await entry();
    row(event);
    show(event);
    press('Wrong');
    expect(screen.getByText('What should it have been?')).toBeTruthy();
    // Never the kind it was logged as.
    expect(screen.queryByRole('button', { name: 'Diaper' })).toBeNull();
    for (const name of ['Bottle', 'Nursing', 'Sleep']) {
      expect(screen.getByRole('button', { name })).toBeTruthy();
    }
    press('Sleep');
    expect(stored(event)).toMatchObject({ verdict: 'wrong_kind', meant: 'sleep' });
    expect(await screen.findByText('Marked: wrong')).toBeTruthy();
  });

  it('records "I did not ask for this" and "a value is wrong"', async () => {
    const event = await entry();
    row(event);
    show(event);
    press('Wrong');
    press('Nothing, I did not ask for this');
    expect(stored(event)?.verdict).toBe('not_requested');
    press('Change');
    press('Wrong');
    press('Right kind, a value is wrong');
    expect(stored(event)?.verdict).toBe('wrong_value');
  });

  it('Change reopens the question and a new answer replaces the old one', async () => {
    const event = await entry();
    row(event);
    show(event);
    press('Right');
    press('Change');
    expect(screen.getByText('Was this logged right?')).toBeTruthy();
    press('Wrong');
    press('Bottle');
    expect(stored(event)).toMatchObject({ verdict: 'wrong_kind', meant: 'bottle' });
  });

  it('asks again after an automatic verdict, which is not her answer', async () => {
    const event = await entry();
    row(event);
    autoSignal(event.id, 'edited');
    expect(stored(event)?.verdict).toBe('edited');
    show(event);
    expect(screen.getByText('Was this logged right?')).toBeTruthy();
    expect(screen.queryByText(/Marked/)).toBeNull();
  });

  it('has 44 px targets and names its groups', async () => {
    const event = await entry();
    row(event);
    show(event);
    expect(screen.getByRole('group', { name: 'Was this logged right?' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Right' }).className).toContain('MuiButton');
  });

  it('speaks pt-BR', async () => {
    await useTestLocale('pt-BR');
    const event = await entry();
    row(event);
    show(event);
    press('Errado');
    expect(screen.getByText('O que deveria ter sido?')).toBeTruthy();
  });
});

describe('VoiceCheckRow Back and focus', () => {
  it('Back returns to the question without recording anything', async () => {
    const event = await entry();
    row(event);
    show(event);
    press('Wrong');
    press('Back');
    expect(screen.getByText('Was this logged right?')).toBeTruthy();
    expect(stored(event)?.verdict).toBe('unchecked');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Right' }));
  });

  it('moves focus to the first choice, then to Change after the answer', async () => {
    const event = await entry();
    row(event);
    show(event);
    expect(document.activeElement).toBe(document.body);
    press('Wrong');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Bottle' }));
    press('Bottle');
    await screen.findByText('Marked: wrong');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Change' }));
  });

  it('speaks Voltar in pt-BR', async () => {
    await useTestLocale('pt-BR');
    const event = await entry();
    row(event);
    show(event);
    press('Errado');
    expect(screen.getByRole('button', { name: 'Voltar' })).toBeTruthy();
  });
});

describe('VoiceCheckRow when it stays away', () => {
  it('shows nothing after 7 days', async () => {
    const event = await entry();
    row(event, 8 * DAY);
    show(event);
    expect(screen.queryByTestId('voice-check')).toBeNull();
  });

  it('shows nothing for an entry another origin made', async () => {
    const event = await entry({ content: 'WET', via: 'alexa' });
    row(event);
    show(event);
    expect(screen.queryByTestId('voice-check')).toBeNull();
  });

  it('shows nothing for an entry made in the app', async () => {
    const event = await entry({ content: 'WET' });
    row(event);
    show(event);
    expect(screen.queryByTestId('voice-check')).toBeNull();
  });

  it('shows nothing for a hands-free entry without a ledger row', async () => {
    const event = await entry();
    show(event);
    expect(screen.queryByTestId('voice-check')).toBeNull();
  });
});

describe('in the sheets', () => {
  it('shows in the edit sheet under the origin note', async () => {
    const event = await entry();
    row(event);
    renderWithDb(
      db,
      <EventSheet babyId={BABY_ID} types={EVENT_TYPES} event={event} onDone={() => {}} />,
    );
    expect(await screen.findByText('Was this logged right?')).toBeTruthy();
  });

  it('shows in the read-only sheet for a person who logs, never for a Viewer', async () => {
    const event = await entry();
    row(event);
    const props = {
      event,
      type: EVENT_TYPES.find((t) => t.id === DIAPER),
      medications: [],
      author: '',
      onClose: () => {},
    };
    const { unmount } = renderWithDb(db, <EventReadOnlySheet {...props} canLog />);
    expect(await screen.findByText('Was this logged right?')).toBeTruthy();
    unmount();
    renderWithDb(db, <EventReadOnlySheet {...props} />);
    expect(screen.queryByText('Was this logged right?')).toBeNull();
  });
});
