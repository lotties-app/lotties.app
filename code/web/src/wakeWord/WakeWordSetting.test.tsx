import { useEffect, useState } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConsentContext, SIGNED_OUT_CONSENT, type ConsentApi } from '../consent/ConsentContext';
import type { BabyRoutineDb } from '../db/database';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import { testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { FakeWakePlatform } from './fakeWakePlatform';
import HandsFreeWakeHost from './HandsFreeWakeHost';
import { wakeAccountKey } from './wakeHost';
import { clearWakeSettings } from './wakeSettings';
import WakeWordSetting from './WakeWordSetting';

/*
 * The wake word screens with the flag's code loaded directly (the switch test proves the default build has none of
 * it) and a fake Android service (docs/design/51-wake-word.md sections 7 and 9): opt-in through the explainer's two
 * boxes and the optional consent, Start with the session language's data, the state line, Stop, a busy start retried
 * once, a lost consent stopping the session, opting out deleting the models.
 */

let fake: FakeWakePlatform;
vi.mock('../platform/wakeWord', async (original) => ({
  ...(await original<typeof import('../platform/wakeWord')>()),
  wakeWordPlatform: () => fake,
}));

let db: BabyRoutineDb;
let recordOptional: ReturnType<typeof vi.fn>;

const consent = (status: ConsentApi['status']): ConsentApi => ({
  ...SIGNED_OUT_CONSENT,
  status,
  recordOptional: recordOptional as unknown as ConsentApi['recordOptional'],
});

beforeEach(async () => {
  db = testDatabase();
  await seedBaby(db);
  fake = new FakeWakePlatform();
  recordOptional = vi.fn();
  clearWakeSettings();
  writeVoiceTestOptIn(true);
});

afterEach(async () => {
  writeVoiceTestOptIn(false);
  clearWakeSettings();
  await settleSync();
  await db.delete();
});

let setConsentStatus: (status: ConsentApi['status']) => void = () => undefined;

function Screens({ initial }: { initial: ConsentApi['status'] }) {
  const [status, setStatus] = useState(initial);
  useEffect(() => {
    setConsentStatus = setStatus;
  }, []);
  return (
    <ConsentContext value={consent(status)}>
      <HandsFreeWakeHost />
      <WakeWordSetting />
    </ConsentContext>
  );
}

function renderScreens(status: ConsentApi['status'] = 'accepted') {
  const view = renderWithDb(db, <Screens initial={status} />);
  return {
    ...view,
    setConsent: (next: ConsentApi['status']) => act(() => setConsentStatus(next)),
  };
}

async function optIn() {
  fireEvent.click(
    await screen.findByRole('switch', { name: /Listen for “Lotties” \(experimental\)/ }),
  );
  const turnOn = screen.getByRole('button', { name: 'Turn on' });
  expect(turnOn).toHaveProperty('disabled', true);
  expect(screen.getByText(/someone in your home is called Lottie/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox', { name: /listens all the time/ }));
  expect(turnOn).toHaveProperty('disabled', true);
  fireEvent.click(screen.getByRole('checkbox', { name: /tell the people at home/ }));
  fireEvent.click(turnOn);
  await screen.findByTestId('wake-word-settings');
}

describe('Listen for “Lotties”', () => {
  it('turns on only after both boxes, records the optional consent and asks for the permissions', async () => {
    renderScreens();
    await optIn();
    expect(recordOptional).toHaveBeenCalledWith('wake_word', true);
    expect(fake.calls).toContain('requestPermissions');
  });

  it('starts with the session language data and shows the running state, then stops', async () => {
    renderScreens();
    await optIn();
    fireEvent.click(screen.getByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    expect(fake.starts[0]).toMatchObject({
      language: 'en',
      locale: expect.stringMatching(/^en-[A-Z]{2}$/),
      accountKey: wakeAccountKey(db.name),
      limitHours: 12,
      night: false,
      listenOnly: false,
      commandEngine: 'auto',
      commandGrammar: expect.objectContaining({ language: 'en' }),
    });
    act(() => fake.emitState({ phase: 'listening' }));
    expect((await screen.findByTestId('wake-status')).textContent).toContain(
      'Listening for “Lotties”',
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Stop' })[0]);
    await waitFor(() => expect(fake.stops).toEqual(['user']));
    await waitFor(() => expect(screen.queryByTestId('wake-status')).toBeNull());
  });

  it('retries a busy start once', async () => {
    fake = new FakeWakePlatform({ startErrors: ['busy'] });
    renderScreens();
    await optIn();
    fireEvent.click(screen.getByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.calls.filter((call) => call === 'start')).toHaveLength(2), {
      timeout: 3000,
    });
    expect(fake.starts).toHaveLength(1);
  });

  it('stops the session when the consent is no longer current', async () => {
    const view = renderScreens();
    await optIn();
    fireEvent.click(screen.getByRole('button', { name: 'Start listening' }));
    await waitFor(() => expect(fake.starts).toHaveLength(1));
    act(() => fake.emitState({ phase: 'listening' }));
    view.setConsent('required');
    await waitFor(() => expect(fake.stops).toContain('consent_required'));
  });

  it('turns off: deletes the models and records the consent off', async () => {
    renderScreens();
    await optIn();
    fireEvent.click(screen.getByRole('button', { name: 'Turn listening off on this phone' }));
    await waitFor(() => expect(fake.deletes).toEqual([undefined]));
    expect(recordOptional).toHaveBeenCalledWith('wake_word', false);
    expect(screen.queryByTestId('wake-word-settings')).toBeNull();
  });

  it('shows nothing where the plugin reports no service', async () => {
    fake.state = { ...fake.state, available: false };
    renderScreens();
    await settleSync();
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('wake-word-setting')).toBeNull();
  });
});
