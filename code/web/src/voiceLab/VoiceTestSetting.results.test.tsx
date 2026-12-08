import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { clearVoiceTestOptIn, writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { clearLedger, registerWrite } from '../voiceCheck/voiceCheckLedger';
import { VoiceTestSection } from './VoiceTestSetting';

/* After hands-free is switched off the results stay, and so do Share and Clear (design 51 17.10, "Storage"). */

let db: BabyRoutineDb;

beforeEach(() => {
  db = testDatabase();
  clearLedger();
  clearVoiceTestOptIn();
});

afterEach(async () => {
  clearLedger();
  clearVoiceTestOptIn();
  await settleSync();
  await db.delete();
});

const seed = () =>
  registerWrite({
    eventId: 'evt-1',
    account: db.name,
    source: 'tap',
    platform: 'web',
    language: 'en',
    entry: 'diaper',
    asked: 'none',
    spokenAt: new Date(Date.now() - 60_000).toISOString(),
  });

describe('the hands-free setting and the voice check results', () => {
  it('shows nothing of the check when it is off and there are no results', () => {
    renderWithDb(db, <VoiceTestSection expanded />);
    expect(screen.queryByTestId('voice-check-section')).toBeNull();
  });

  it('keeps a reduced section (results, Share, Clear) after opt-out when results exist', () => {
    seed();
    renderWithDb(db, <VoiceTestSection expanded />);
    expect(screen.getByTestId('voice-check-section')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Share results' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Clear results' })).toBeTruthy();
    expect(screen.getByTestId('voice-check-results')).toBeTruthy();
    expect(screen.queryByTestId('voice-check-list')).toBeNull();
    expect(screen.queryByRole('button', { name: 'I spoke and nothing happened' })).toBeNull();
  });

  it('shows the full section, with the list, while it is on', () => {
    seed();
    writeVoiceTestOptIn(true);
    renderWithDb(db, <VoiceTestSection expanded />);
    expect(screen.getAllByTestId('voice-check-section')).toHaveLength(1);
    expect(screen.getByTestId('voice-check-list')).toBeTruthy();
  });
});
