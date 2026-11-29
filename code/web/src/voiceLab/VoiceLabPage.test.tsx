import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import type { Baby, BabyRole } from '../db/models';
import { rememberLastWrite } from '../handsFree/lastWrite';
import { clearAppLog, getAppLogEntries } from '../logs/appLog';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { renderWithDb, settleSync } from '../test/renderApp';
import { fakeSpeech, type FakeReply, type FakeSpeechOptions } from './fakeSpeech';
import type { LabExport } from './labModel';
import VoiceLabPage from './VoiceLabPage';

/*
 * The hands-free page over scripted engines (docs/design/49b-hands-free-logging.md, 49a for the guided
 * test), on a local store with one baby: "Speak" logs through the hands-free runner, the guided test
 * never writes. Nothing it hears reaches the console or the app's log.
 */

let consoleSpies: MockInstance[] = [];
let db: BabyRoutineDb;

beforeEach(async () => {
  clearAppLog();
  rememberLastWrite(null);
  db = testDatabase();
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
  consoleSpies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method),
  );
});

afterEach(async () => {
  for (const spy of consoleSpies) {
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  }
  expect(getAppLogEntries()).toEqual([]);
  await settleSync();
  await db.delete();
  rememberLastWrite(null);
});

const babyAs = (role: BabyRole): Baby => ({
  id: BABY_ID,
  name: 'Lia',
  birthDate: '2026-08-01',
  role,
  userId: 'me',
});

function renderLab(
  options: Partial<FakeSpeechOptions> & { replies: readonly FakeReply[] },
  role: BabyRole = 'Owner',
) {
  const platform = fakeSpeech(options);
  const save = vi.fn<(file: Blob, name: string) => Promise<boolean>>(async () => true);
  const baby = babyAs(role);
  renderWithDb(db, <VoiceLabPage baby={baby} platform={platform} save={save} />);
  return { platform, save };
}

const liveEvents = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

const radio = (name: string) => fireEvent.click(screen.getByRole('radio', { name }));
/** The guided test in Portuguese (the page starts in "Speak", in the app's language). */
const guidedInPortuguese = () => {
  radio('Guided test');
  radio('Português');
};
const speak = () => fireEvent.click(screen.getByRole('button', { name: 'Speak' }));
const tapToSpeak = () => fireEvent.click(screen.getByRole('button', { name: 'Tap to speak' }));
const phraseCard = () => within(screen.getByTestId('voice-lab-phrase'));
const openTechnicalDetails = () =>
  fireEvent.click(screen.getByRole('button', { name: 'Technical details' }));

describe('VoiceLabPage', () => {
  it('opens on Speak, says what it logs and for whom, and keeps the technical details folded', async () => {
    renderLab({ replies: [] });
    expect(
      screen.getByRole('heading', { name: 'Hands-free (experimental)', level: 1 }),
    ).toBeTruthy();
    expect(
      screen.getByText('What you say is logged for Lia, marked “Added by Hands-free”.'),
    ).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Speak' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByRole('button', { name: 'Tap to speak' })).toBeTruthy();
    expect(screen.queryByTestId('voice-lab-guided')).toBeNull();
    // The app is in English: so is the language spoken, until changed.
    expect(screen.getByRole('radio', { name: 'English' }).getAttribute('aria-checked')).toBe(
      'true',
    );
    const technical = screen.getByRole('button', { name: 'Technical details' });
    expect(technical.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('voice-lab-capabilities')).toBeNull();
    expect(screen.queryByTestId('voice-lab-keys')).toBeNull();
    openTechnicalDetails();
    const box = within(screen.getByTestId('voice-lab-capabilities'));
    expect(await box.findByText('Installed')).toBeTruthy();
    expect(box.getByText('15 (API 35)')).toBeTruthy();
  });

  it('Speak logs at once, says what it did, and Undo removes it once', async () => {
    renderLab({ replies: [['mamadeira de 120 ml']] });
    radio('Português');
    tapToSpeak();
    const free = within(screen.getByTestId('voice-lab-free'));
    expect(await free.findByText(/^Logged a bottle of 120 ml at /)).toBeTruthy();
    expect(free.getByText('“mamadeira de 120 ml”')).toBeTruthy();
    const [bottle] = await liveEvents();
    expect(bottle.payload).toEqual({ method: 'bottle', amount_ml: 120, via: 'handsfree' });
    expect(await db.outbox.count()).toBe(1);

    fireEvent.click(free.getByRole('button', { name: 'Undo' }));
    expect(
      await free.findByText(/^Removed the bottle of .* that hands-free logged\.$/),
    ).toBeTruthy();
    expect(await liveEvents()).toEqual([]);
    expect(free.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('answers questions, refuses what it must not log, and undoes by voice', async () => {
    renderLab({
      replies: [
        ['fralda de xixi'],
        ['quando foi a última mamada'],
        ['não dormiu'],
        ['dei o remédio'],
        ['apagar o último registro'],
        ['desfazer'],
        ['desfazer'],
      ],
    });
    radio('Português');
    const free = within(screen.getByTestId('voice-lab-free'));
    const next = async (text: RegExp | string) => {
      tapToSpeak();
      expect(await free.findByText(text)).toBeTruthy();
      await screen.findByRole('button', { name: 'Tap to speak' });
    };
    await next(/^Logged a wet diaper at /);
    await next('No feed logged in the last 30 days.');
    await next('Nothing logged (a negation).');
    await next('Nothing logged (medicines are not logged by voice).');
    await next(/^Nothing logged \(hands-free does not delete/);
    expect(await liveEvents()).toHaveLength(1);
    await next(/^Removed the diaper of /);
    await next('Nothing to undo.');
    expect(await liveEvents()).toEqual([]);
  });

  it('writes nothing for a Viewer and says why', async () => {
    renderLab({ replies: [['fralda de xixi']] }, 'Viewer');
    radio('Português');
    tapToSpeak();
    expect(
      await screen.findByText(
        'Nothing logged: with your role for this baby you can only ask questions.',
      ),
    ).toBeTruthy();
    expect(await db.events.count()).toBe(0);
  });

  it('Speak shows a setup problem plainly and keeps no try', async () => {
    renderLab({ replies: [{ error: 'denied' }] });
    tapToSpeak();
    expect(await screen.findByText(/permission was refused/)).toBeTruthy();
    expect(screen.queryByTestId('voice-lab-attempt')).toBeNull();
  });

  it('shows the first phrase of the guided test and its expected command', () => {
    renderLab({ replies: [] });
    guidedInPortuguese();
    expect(phraseCard().getByText('mamadeira de 120 ml')).toBeTruthy();
    expect(phraseCard().getByText('Phrase 1 of 24 (test phrase #1)')).toBeTruthy();
    expect(phraseCard().getByText('Expected: Bottle 120 ml')).toBeTruthy();
  });

  it('listens with the hints, shows the n-best texts, the parse and a pass, then moves on', async () => {
    const { platform } = renderLab({ replies: [['mamadeira de 120 ml', 'mamadeira de 120']] });
    guidedInPortuguese();
    speak();
    expect(await phraseCard().findByText('Pass')).toBeTruthy();
    expect(phraseCard().getByText('Understood as: Bottle 120 ml')).toBeTruthy();
    expect(phraseCard().getByText('mamadeira de 120')).toBeTruthy();
    expect(phraseCard().getByText(/^Latency: 0[.,]4\d s$/)).toBeTruthy();
    expect(platform.calls).toEqual([expect.objectContaining({ locale: 'pt-BR' })]);
    expect(platform.calls[0].hints).toContain('mamadeira');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(phraseCard().getByText('mamadeira de 90')).toBeTruthy();
  });

  it('the guided test never writes, whatever it hears', async () => {
    renderLab({ replies: [['mamadeira de 120 ml'], ['dormiu'], ['desfazer']] });
    guidedInPortuguese();
    for (let i = 0; i < 3; i += 1) {
      speak();
      await phraseCard().findByText(/^(Pass|Fail)$/);
      fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    }
    expect(await db.events.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('keeps the first attempt for the measures when a failure is retried, and counts the retry', async () => {
    renderLab({ replies: [['mamadeira de 90 ml'], ['mamadeira de 120 ml']] });
    guidedInPortuguese();
    speak();
    expect(await phraseCard().findByText('Fail')).toBeTruthy();
    expect(phraseCard().getByText('Would log the wrong entry')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await phraseCard().findByText('Pass')).toBeTruthy();
    expect(phraseCard().getByText('1 retry (the first attempt counts)')).toBeTruthy();
    const summary = within(screen.getByTestId('voice-lab-summary'));
    expect(summary.getByText('0% (below target)')).toBeTruthy();
  });

  it('offers no engine choice: on-device recognition only, with no server or web option', () => {
    renderLab({ replies: [] });
    guidedInPortuguese();
    expect(screen.getByText(/Recognised on this phone only/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Server' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Web' })).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect((screen.getByRole('button', { name: 'Speak' }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  it('has nothing to listen with outside the phone app', async () => {
    renderLab({ replies: [['dormiu']], hasEngine: false });
    guidedInPortuguese();
    speak();
    expect(await screen.findByText(/only in the phone app/)).toBeTruthy();
    expect(screen.getByText('No attempts yet.')).toBeTruthy();
  });

  it('says plainly when the phone cannot recognise on the device, records nothing and never tries a server', async () => {
    const { platform } = renderLab({
      replies: [{ error: 'on_device_unavailable' }],
      capabilities: { onDeviceAvailable: false, onDeviceReason: 'api_below_31' },
    });
    expect(
      await screen.findByText(/cannot recognise this language on the device, so the voice test/),
    ).toBeTruthy();
    guidedInPortuguese();
    speak();
    expect(
      await screen.findByText(/On-device recognition is not available on this phone/),
    ).toBeTruthy();
    expect(platform.calls).toHaveLength(1);
    expect(screen.getByText('No attempts yet.')).toBeTruthy();
  });

  it('shows the listening state and releases the engine on Cancel and when the app is hidden', async () => {
    const { platform } = renderLab({ replies: ['hang'] });
    guidedInPortuguese();
    speak();
    expect(await screen.findByText('Listening. Speak now.')).toBeTruthy();
    // A second tap cannot start another listen: the button is gone while listening, and the mode
    // cannot change under it.
    expect(screen.queryByRole('button', { name: 'Speak' })).toBeNull();
    expect((screen.getByRole('radio', { name: 'Speak' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Cancelled.')).toBeTruthy();
    expect(platform.cancels).toBe(1);

    speak();
    await screen.findByText('Listening. Speak now.');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(
      await screen.findByText('Listening stopped because the app left the screen.'),
    ).toBeTruthy();
    visibility.mockRestore();
    expect(platform.cancels).toBe(2);
    expect(screen.getByText('No attempts yet.')).toBeTruthy();
  });

  it('exports the test phrases and the summary, never what was said in Speak', async () => {
    const { save } = renderLab({ replies: [['início do sono agora'], ['mamadeira de 120 ml']] });
    radio('Português');
    tapToSpeak();
    const free = within(screen.getByTestId('voice-lab-free'));
    expect(await free.findByText(/^(Nap|Night sleep) started at /)).toBeTruthy();
    radio('Guided test');
    speak();
    await phraseCard().findByText('Pass');
    fireEvent.click(screen.getByRole('button', { name: 'Export results' }));
    expect(await screen.findByText('Results exported.')).toBeTruthy();
    const [file, name] = save.mock.calls[0];
    expect(name).toMatch(/^lotties-voice-lab-\d{8}-\d{4}\.json$/);
    const exported = JSON.parse(await file.text()) as LabExport;
    expect(exported.format).toBe('lotties-voice-lab');
    expect(exported.attempts.map((a) => a.phrase)).toEqual(['mamadeira de 120 ml']);
    expect(JSON.stringify(exported)).not.toContain('início do sono agora');
    // What the privacy policy says the file holds besides the test phrases: the app version and
    // what the phone reported (platform, system version, languages, permissions), nothing else.
    expect(Object.keys(exported).sort()).toEqual(
      [
        'app',
        'attempts',
        'capabilities',
        'exportedAt',
        'format',
        'hints',
        'summary',
        'version',
      ].sort(),
    );
    expect(Object.keys(exported.app).sort()).toEqual([
      'commit',
      'osVersion',
      'platform',
      'version',
    ]);
  });

  it('keeps the results on screen when switching modes, and only the last five', async () => {
    renderLab({ replies: [['fralda de xixi']] });
    radio('Português');
    for (let i = 0; i < 6; i += 1) {
      tapToSpeak();
      await waitFor(() =>
        expect(screen.getAllByTestId('hands-free-outcome')).toHaveLength(Math.min(i + 1, 5)),
      );
      await screen.findByRole('button', { name: 'Tap to speak' });
    }
    expect(screen.getAllByTestId('voice-lab-attempt')).toHaveLength(5);
    // Undo is offered on the newest result only, the one an undo would remove.
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    radio('Guided test');
    radio('Speak');
    expect(screen.getAllByTestId('voice-lab-attempt')).toHaveLength(5);
    expect(await liveEvents()).toHaveLength(6);
  });

  it('logs the keys a Bluetooth button sends while the key logger is open', () => {
    renderLab({ replies: [] });
    openTechnicalDetails();
    fireEvent.click(screen.getByRole('button', { name: 'Key logger' }));
    fireEvent.keyDown(window, { key: 'PageDown', code: 'PageDown' });
    expect(screen.getByText(/key PageDown, code PageDown$/)).toBeTruthy();
  });
});
