import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsentContext, SIGNED_OUT_CONSENT, type ConsentApi } from '../consent/ConsentContext';
import type { BabyRoutineDb } from '../db/database';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { FakeWakePlatform } from './fakeWakePlatform';
import HandsFreeWakeHost from './HandsFreeWakeHost';
import WakeLab from './WakeLab';
import { wakeAccountKey } from './wakeHost';
import { clearWakeSettings, DEFAULT_WAKE_SETTINGS, writeWakeSettings } from './wakeSettings';

/*
 * The wake word part of /lab/voice with the flag's code loaded directly and a fake Android service (docs/design/51-
 * wake-word.md sections 6.3 to 6.6): the guided test starts listen-only and shows one prompt at a time with what woke,
 * the recognised-text switch shows its notice, the report is previewed before it is shared or copied, and a session that
 * logs must be stopped first.
 */

let fake: FakeWakePlatform;
vi.mock('../platform/wakeWord', async (original) => ({
  ...(await original<typeof import('../platform/wakeWord')>()),
  wakeWordPlatform: () => fake,
}));

let db: BabyRoutineDb;

const consent: ConsentApi = { ...SIGNED_OUT_CONSENT, status: 'accepted', recordOptional: vi.fn() };

beforeEach(async () => {
  db = testDatabase();
  await seedBaby(db);
  fake = new FakeWakePlatform();
  clearWakeSettings();
  writeVoiceTestOptIn(true);
  writeWakeSettings(wakeAccountKey(db.name), { ...DEFAULT_WAKE_SETTINGS, optedIn: true });
});

afterEach(async () => {
  writeVoiceTestOptIn(false);
  clearWakeSettings();
  await settleSync();
  await db.delete();
});

function renderLab(props: Parameters<typeof WakeLab>[0] = {}) {
  return renderWithDb(
    db,
    <ConsentContext value={consent}>
      <HandsFreeWakeHost />
      <WakeLab {...props} />
    </ConsentContext>,
  );
}

describe('the wake word lab', () => {
  it('runs the guided test in a listen-only session, one prompt at a time', async () => {
    renderLab();
    fireEvent.click(await screen.findByRole('button', { name: 'Start the guided test' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    expect(fake.starts[0]).toMatchObject({ listenOnly: true, language: 'en' });
    expect(await screen.findByText('Waiting for listening to start…')).toBeTruthy();
    act(() => fake.emitState({ phase: 'listening', since: Date.now() }));
    expect((await screen.findByTestId('wake-lab-prompt')).textContent).toBe('Lotties');
    expect(screen.getByText('Step 1 of 22')).toBeTruthy();
    expect(screen.getByText('Say only the wake word:')).toBeTruthy();
    act(() => fake.wake('lottie', 0.9, { phase: 'wake_heard' }));
    expect(await screen.findByText('Woke: lottie (0.9)')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('Step 2 of 22')).toBeTruthy();
    expect(screen.getByText('Step w1: woke')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'End test' }));
    await waitFor(() => expect(fake.stops).toEqual(['user']));
    expect(screen.getByTestId('wake-lab-summary').textContent).toMatch(/Woke on 1 of 2 steps/);
    expect(fake.claims).toEqual([]);
    expect(await db.events.count()).toBe(0);
  });

  // F3 (design 51 17.11): normal listening is never left silently listen-only by a guided test.
  it('stops the listen-only session of the guided test when the lab is left', async () => {
    function LeavableLab() {
      const [shown, setShown] = useState(true);
      return (
        <>
          {shown && <WakeLab />}
          <button onClick={() => setShown(false)}>Leave the lab</button>
        </>
      );
    }
    renderWithDb(
      db,
      <ConsentContext value={consent}>
        <HandsFreeWakeHost />
        <LeavableLab />
      </ConsentContext>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Start the guided test' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    act(() => fake.emitState({ phase: 'listening', since: Date.now() }));
    await screen.findByTestId('wake-lab-prompt');
    fireEvent.click(screen.getByRole('button', { name: 'Leave the lab' }));
    await waitFor(() => expect(fake.stops).toEqual(['user']));
  });

  it('stops the listen-only session once the last prompt is done', async () => {
    renderLab();
    fireEvent.click(await screen.findByRole('button', { name: 'Start the guided test' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    act(() => fake.emitState({ phase: 'listening', since: Date.now() }));
    await screen.findByTestId('wake-lab-prompt');
    for (let i = 0; i < 40 && screen.queryByRole('button', { name: 'Skip' }); i += 1) {
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }));
    }
    await waitFor(() => expect(fake.stops).toEqual(['user']));
    expect(await screen.findByTestId('wake-lab-summary')).toBeTruthy();
  });

  it('shows the notice of the recognised-text switch', async () => {
    renderLab();
    expect(
      await screen.findByText(
        "Only for the test's steps. People speaking nearby may be written down too.",
      ),
    ).toBeTruthy();
    fireEvent.click(
      screen.getByRole('switch', { name: /Put what the phone understood in the report/ }),
    );
    expect(screen.getByText(/goes only into a report you share/)).toBeTruthy();
  });

  it('asks to stop a session that logs before the test', async () => {
    renderLab();
    await screen.findByRole('button', { name: 'Start the guided test' });
    act(() => {
      fake.running(wakeAccountKey(db.name), 'en', { listenOnly: false });
    });
    expect(
      await screen.findByText(/Stop it first: the test listens in listen-only mode/),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Start the guided test' })).toHaveProperty(
      'disabled',
      true,
    );
  });

  it('previews the report before it is shared or copied', async () => {
    const share = vi.fn(async () => 'shared' as const);
    const copy = vi.fn(async () => 'copied' as const);
    renderLab({ share, copy });
    fireEvent.click(await screen.findByRole('button', { name: 'Preview the report' }));
    const dialog = await screen.findByRole('dialog');
    const text = within(dialog).getByTestId('wake-report-preview').textContent ?? '';
    expect(text).toMatch(/^Lotties wake word report \(Android\)/);
    expect(text).toContain('"format": "lotties-wake-guided"');
    expect(text).not.toContain(wakeAccountKey(db.name));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith(text));
    expect(await within(dialog).findByText('Copied.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Share' }));
    await waitFor(() => expect(share).toHaveBeenCalledWith(text));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('asks to turn the mode on first', async () => {
    writeWakeSettings(wakeAccountKey(db.name), { ...DEFAULT_WAKE_SETTINGS, optedIn: false });
    renderLab();
    expect(await screen.findByText(/First turn on Listen for “Lotties”/)).toBeTruthy();
  });
});
