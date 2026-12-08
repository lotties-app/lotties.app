import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { isEntryVisible, type HubContext } from '../hub/hubEntries';
import { HubPage } from '../pages/HubPage';
import { MEMBERS, seedFamily } from '../proposals/proposalKit';
import { fakeApi, testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { fakeVoicePhrasesServer, type AccessMode } from './voicePhrasesTestKit';

/*
 * The Hub's "Voice phrases" entry (docs/design/53-voice-synonym-catalog.md section 6): shown only when
 * GET /voice-phrases/admin/me answers 200 (the feature on and the voice admin role), asked in the background, never in
 * the native app.
 */

let db: BabyRoutineDb;

beforeEach(() => {
  db = testDatabase();
});

afterEach(async () => {
  delete (globalThis as { Capacitor?: unknown }).Capacitor;
  await settleSync();
  await db.delete();
});

async function renderHub(access: AccessMode) {
  await seedFamily(db, 'Owner');
  const server = fakeVoicePhrasesServer({ access });
  const fake = fakeApi((call) => {
    if (call.path.endsWith('/members')) return MEMBERS;
    return server.handler(call);
  });
  renderWithDb(db, <HubPage />, { api: fake.api, route: '/hub' });
  await screen.findByRole('heading', { name: 'Hub', level: 1 });
  return fake;
}

const meCalls = (fake: ReturnType<typeof fakeApi>) =>
  fake.calls.filter((call) => call.path === '/api/v1/voice-phrases/admin/me');

describe('the Voice phrases entry', () => {
  it('appears for a voice admin, linking to /admin/voice-phrases', async () => {
    const fake = await renderHub('admin');
    const row = await screen.findByTestId('hub-row-voicePhrases');
    expect(row.getAttribute('href')).toBe('/admin/voice-phrases');
    expect(row.textContent).toContain('Voice phrases');
    expect(meCalls(fake)).toHaveLength(1);
    expect(meCalls(fake)[0].skipUnauthorizedHandler).toBe(true);
  });

  it.each([
    ['without the role (403)', 'forbidden'],
    ['while the feature is off (404)', 'disabled'],
  ] as const)('stays hidden %s', async (_, access) => {
    const fake = await renderHub(access);
    await waitFor(() => expect(meCalls(fake)).toHaveLength(1));
    await screen.findByTestId('hub-row-about');
    expect(screen.queryByTestId('hub-row-voicePhrases')).toBeNull();
  });

  it('is not in the native app, which does not even ask', async () => {
    (globalThis as { Capacitor?: unknown }).Capacitor = { isNativePlatform: () => true };
    const fake = await renderHub('admin');
    await screen.findByTestId('hub-row-about');
    expect(screen.queryByTestId('hub-row-voicePhrases')).toBeNull();
    expect(meCalls(fake)).toHaveLength(0);
  });

  it('follows the visibility rule', () => {
    const base: HubContext = {
      baby: undefined,
      hasPatients: false,
      hasDoctorContent: false,
      native: false,
      installed: false,
      cryMonitorSupported: false,
    };
    expect(isEntryVisible('voicePhrases', base)).toBe(false);
    expect(isEntryVisible('voicePhrases', { ...base, voicePhrases: true })).toBe(true);
    expect(isEntryVisible('voicePhrases', { ...base, voicePhrases: true, native: true })).toBe(
      false,
    );
    expect(isEntryVisible('voicePhrases', { ...base, voicePhrases: true, hasPatients: true })).toBe(
      false,
    );
  });
});
