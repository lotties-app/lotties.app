import { act, waitFor } from '@testing-library/react';
import { StrictMode, useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberEndedSession, forgetEndedSession } from '../auth/endedSession';
import { ConsentContext, SIGNED_OUT_CONSENT, type ConsentStatus } from '../consent/ConsentContext';
import { publishConsentStatus } from '../consent/consentStatusStore';
import type { BabyRoutineDb } from '../db/database';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { FakeIosWakePlatform, FakeWakePlatform } from './fakeWakePlatform';
import HandsFreeWakeHost from './HandsFreeWakeHost';
import { resetDrainFailures } from './queueDrain';
import { wakeAccountKey } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * P3 fix round 1, G1 and M5 (docs/design/51-wake-word.md section 17, D4): the shell's wake host under a gate shaped
 * like ConsentGate (the provider publishes the status in a layout effect, the gate swaps the shell out without rendering
 * it again). Consent lost: listening stops (`consent_required`) on both platforms and the iOS snapshot becomes the
 * blocked one; the queued entries stay for when the consent is current again (D4). Session ended: listening stops,
 * the folder and the queue stay. Leaving the shell for another page, or a StrictMode remount, stops nothing.
 */

let fake: FakeWakePlatform;
vi.mock('../platform/wakeWord', async (original) => ({
  ...(await original<typeof import('../platform/wakeWord')>()),
  wakeWordPlatform: () => fake,
}));
vi.mock('../platform/nativeShell', async (original) => ({
  ...(await original<typeof import('../platform/nativeShell')>()),
  capacitorShell: {
    onResume: async () => () => undefined,
    onPause: async () => () => undefined,
  },
}));

let db: BabyRoutineDb;
let key: string;

/** ConsentProvider and ConsentGate in one: publishes the status, shows the shell only with a current consent. */
function Gate({ status, shell = true }: { status: ConsentStatus; shell?: boolean }) {
  useLayoutEffect(() => publishConsentStatus(status), [status]);
  return (
    <ConsentContext value={{ ...SIGNED_OUT_CONSENT, status }}>
      {status === 'accepted' && shell ? <HandsFreeWakeHost /> : <p>Consent screen</p>}
    </ConsentContext>
  );
}

const ios = () => fake as FakeIosWakePlatform;
const lastSnapshot = () => ios().snapshots[ios().snapshots.length - 1]?.snapshot;

beforeEach(async () => {
  vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios' });
  db = testDatabase();
  key = wakeAccountKey(db.name);
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  fake = new FakeIosWakePlatform();
  resetDrainFailures();
  clearWakeSettings();
  forgetEndedSession();
  writeVoiceTestOptIn(true);
  writeWakeSettings(key, { ...DEFAULT_WAKE_SETTINGS, optedIn: true });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  publishConsentStatus(null);
  forgetEndedSession();
  writeVoiceTestOptIn(false);
  clearWakeSettings();
  await settleSync();
  await db.delete();
});

const QUEUED = { id: '00000000-0000-4000-8000-000000000009', account: 'x' };

async function mounted(ui = <Gate status="accepted" />) {
  const view = renderWithDb(db, ui);
  await waitFor(() => expect(fake.calls).toContain('lastStop'));
  return view;
}

describe('G1: the consent stops being current', () => {
  it('iOS: listening stops, the snapshot on disk becomes the blocked one, queued entries wait (D4)', async () => {
    const view = await mounted();
    await waitFor(() => expect(lastSnapshot()?.slice).not.toBeNull());
    act(() => fake.running(key, 'en'));
    ios().appendQuietly(key, [QUEUED]);
    view.rerender(<Gate status="required" />);
    await waitFor(() => expect(fake.stops).toEqual(['consent_required']));
    await waitFor(() =>
      expect(lastSnapshot()).toMatchObject({ blocked: 'consent_required', slice: null }),
    );
    // Not read, not acknowledged, not deleted: drained once the consent is current and the shell mounts again.
    expect(ios().queues.get(key)).toEqual([QUEUED]);
    expect(ios().acks).toEqual([]);
    expect(ios().cleared).toEqual([]);
  });

  it('Android: listening stops too', async () => {
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'android' });
    fake = new FakeWakePlatform();
    const view = await mounted();
    act(() => fake.running(key, 'en'));
    view.rerender(<Gate status="required" />);
    await waitFor(() => expect(fake.stops).toEqual(['consent_required']));
  });
});

describe('M5: the session ended (a refused token)', () => {
  it('listening stops; the folder, the queue and the models stay for the next sign-in', async () => {
    const view = await mounted();
    act(() => fake.running(key, 'en'));
    ios().appendQuietly(key, [QUEUED]);
    rememberEndedSession(db.name);
    view.rerender(<Gate status="signed-out" />);
    await waitFor(() => expect(fake.stops).toEqual(['signed_out']));
    expect(ios().cleared).toEqual([]);
    expect(fake.deletes).toEqual([]);
    expect(ios().queues.get(key)).toEqual([QUEUED]);
  });
});

describe('what stops nothing', () => {
  it('leaving the shell for a page outside it, with a current consent', async () => {
    const view = await mounted();
    act(() => fake.running(key, 'en'));
    view.rerender(<Gate status="accepted" shell={false} />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.stops).toEqual([]);
  });

  it('a StrictMode remount: one live queue host, nothing stopped', async () => {
    act(() => fake.running(key, 'en'));
    await mounted(
      <StrictMode>
        <Gate status="accepted" />
      </StrictMode>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fake.stops).toEqual([]);
    await waitFor(() => expect(ios().queueListenerCount()).toBe(1));
  });
});
