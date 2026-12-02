import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { addMissed, clearLedger, readLedger, registerWrite } from '../voiceCheck/voiceCheckLedger';
import type { NewVoiceCheckRow } from '../voiceCheck/voiceCheckModel';
import * as shareModule from '../voiceCheck/voiceCheckShare';
import { VoiceCheckSection } from './VoiceCheckSection';
import { dayLinkFor } from './voiceCheckDayLink';

/* Settings > Experimental > Hands-free > Check voice entries (design 51 17.10). */

let db: BabyRoutineDb;

beforeEach(() => {
  db = testDatabase();
  clearLedger();
});

afterEach(async () => {
  clearLedger();
  await settleSync();
  await db.delete();
});

const write = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `evt-private-${n}`,
  account: db.name,
  source: 'wake',
  platform: 'android',
  language: 'en',
  entry: 'bottle',
  asked: 'yes',
  spokenAt: new Date(Date.now() - n * 60_000).toISOString(),
  ...extra,
});

describe('VoiceCheckSection', () => {
  it('says there is nothing to check and nothing to share yet', () => {
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.getByText('No voice entries to check from the last 7 days.')).toBeTruthy();
    expect(screen.getByText('No results yet.')).toBeTruthy();
    expect(screen.queryByTestId('voice-check-count')).toBeNull();
    const share = screen.getByRole('button', { name: 'Share results' }) as HTMLButtonElement;
    const clear = screen.getByRole('button', { name: 'Clear results' }) as HTMLButtonElement;
    expect(share.disabled).toBe(true);
    expect(clear.disabled).toBe(true);
  });

  it('lists the unchecked entries of this account with a count and a link to their day, without words', () => {
    registerWrite(write(1));
    registerWrite(write(2, { entry: 'diaper' }));
    registerWrite(write(3, { account: 'another-account' }));
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.getByTestId('voice-check-count').textContent).toBe('2');
    const list = within(screen.getByTestId('voice-check-list'));
    const items = list.getAllByRole('link');
    expect(items).toHaveLength(2);
    expect(items[0].getAttribute('href')).toMatch(/^\/day\?date=\d{4}-\d{2}-\d{2}$/);
    expect(list.getByText('Bottle')).toBeTruthy();
    expect(list.getByText('Diaper')).toBeTruthy();
    expect(document.body.textContent).not.toContain('evt-private');
  });

  it('shows the results in a few lines', () => {
    registerWrite(write(1));
    addMissed({ platform: 'android', language: 'en', at: new Date().toISOString(), locked: false });
    renderWithDb(db, <VoiceCheckSection />);
    const results = screen.getByTestId('voice-check-results').textContent;
    expect(results).toContain(
      '1 voice entry. Checked: 0 (0 right, 0 wrong). Not checked yet: 1. Changed or removed afterwards: 0.',
    );
    expect(results).toContain('1 time you spoke and nothing happened.');
  });

  it('shares the report text without ids or accounts', async () => {
    registerWrite(write(1));
    const share = vi.fn(async (text: string) => (text ? ('shared' as const) : ('failed' as const)));
    renderWithDb(db, <VoiceCheckSection share={share} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    const text = share.mock.calls[0][0];
    expect(text).toContain('Lotties voice entries check');
    expect(text).toContain('entry bottle');
    expect(text).not.toContain('evt-private');
    expect(text).not.toContain(db.name);
    expect((await screen.findByTestId('voice-check-message')).textContent).toBe(
      'The results were shared.',
    );
  });

  it('offers to copy the results when sharing fails', async () => {
    registerWrite(write(1));
    const copy = vi.fn(async () => 'copied' as const);
    renderWithDb(db, <VoiceCheckSection share={async () => 'failed'} copy={copy} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Copy results' }));
    await waitFor(() => expect(copy).toHaveBeenCalledTimes(1));
    expect((await screen.findByTestId('voice-check-message')).textContent).toBe(
      'The results were copied.',
    );
  });

  it('clears the results only after the person confirms', async () => {
    const removeFiles = vi.spyOn(shareModule, 'deleteCheckReportFiles').mockResolvedValue();
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLedger().rows).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const again = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(again).getByRole('button', { name: 'Clear results' }));
    });
    expect(readLedger().rows).toHaveLength(0);
    expect(removeFiles).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('The results were cleared.')).toBeTruthy();
    expect(screen.getByText('No results yet.')).toBeTruthy();
  });

  it('has no missed button in a build without the wake word mode', () => {
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.queryByRole('button', { name: 'I spoke and nothing happened' })).toBeNull();
  });
});

describe('VoiceCheckSection, reduced', () => {
  it('has the results, Share and Clear but no list and no intro', () => {
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection reduced />);
    expect(screen.getByTestId('voice-check-results')).toBeTruthy();
    expect(screen.queryByTestId('voice-check-list')).toBeNull();
    expect(screen.queryByText(/Entries Hands-free logged/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Share results' })).toBeTruthy();
  });
});

describe('dayLinkFor', () => {
  it('links to the local date of the entry', () => {
    const at = new Date(2026, 11, 1, 10, 0, 0);
    expect(dayLinkFor(at.toISOString())).toBe('/day?date=2026-12-01');
  });
});
