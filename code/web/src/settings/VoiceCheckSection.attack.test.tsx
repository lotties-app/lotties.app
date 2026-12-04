import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { I18nProvider } from '../i18n/I18nProvider';
import { DayPage } from '../pages/DayPage';
import { testDatabase } from '../test/fakeApi';
import { useTestLocale } from '../test/locale';
import { renderWithDb, settleSync } from '../test/renderApp';
import { seedBaby } from '../test/seed';
import { VoiceTestSection } from '../voiceLab/VoiceTestSetting';
import { MissedAttemptButton } from '../voiceCheck/MissedAttemptButton';
import {
  addMissed,
  autoSignal,
  clearLedger,
  readLedger,
  registerWrite,
  setVerdict,
} from '../voiceCheck/voiceCheckLedger';
import type { NewVoiceCheckRow } from '../voiceCheck/voiceCheckModel';
import { WakeStatusLine } from '../wakeWord/WakeStatusLine';
import type { WakeController, WakeView } from '../wakeWord/wakeController';
import { writeVoiceTestOptIn } from './voiceTestOptIn';
import { VoiceCheckSection } from './VoiceCheckSection';

/*
 * TESTER attack file for Settings > Hands-free > Check voice entries, the missed button and the ?date= link (design 51
 * 17.10). `it.fails` marks a DEFECT: the assertion states the expected behaviour and passes today because it fails.
 */

let db: BabyRoutineDb;
const DAY = 24 * 60 * 60_000;

beforeEach(() => {
  window.localStorage.clear();
  db = testDatabase();
  clearLedger();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearLedger();
  await settleSync();
  await db.delete();
  await useTestLocale('en');
});

const write = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `evt-${n}`,
  account: db.name,
  source: 'wake',
  platform: 'android',
  language: 'en',
  entry: 'bottle',
  asked: 'yes',
  spokenAt: new Date(Date.now() - n * 60_000).toISOString(),
  ...extra,
});

describe('the list', () => {
  it('500 rows: all unchecked ones of the last 7 days render, with a count; stale and other-account rows do not', () => {
    for (let n = 1; n <= 480; n += 1) registerWrite(write(n));
    for (let n = 1; n <= 10; n += 1)
      registerWrite(
        write(1000 + n, { spokenAt: new Date(Date.now() - 9 * DAY - n).toISOString() }),
      );
    for (let n = 1; n <= 10; n += 1) registerWrite(write(2000 + n, { account: 'other' }));
    expect(readLedger().rows).toHaveLength(500);
    const start = performance.now();
    renderWithDb(db, <VoiceCheckSection />);
    const took = performance.now() - start;
    expect(screen.getByTestId('voice-check-count').textContent).toBe('480');
    expect(within(screen.getByTestId('voice-check-list')).getAllByRole('link')).toHaveLength(480);
    // Informational: the list is uncapped and unvirtualised; 480 rows in jsdom must stay usable.
    expect(took).toBeLessThan(15_000);
  });

  it('the 7 day edge: 6d23h50m is listed, 7d00m10s is not', () => {
    registerWrite(
      write(1, { spokenAt: new Date(Date.now() - 7 * DAY + 10 * 60_000).toISOString() }),
    );
    registerWrite(write(2, { spokenAt: new Date(Date.now() - 7 * DAY - 10_000).toISOString() }));
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.getByTestId('voice-check-count').textContent).toBe('1');
  });

  it('an entry checked in the sheet leaves the list live (same tab), and an automatic verdict also leaves it', () => {
    registerWrite(write(1));
    registerWrite(write(2));
    registerWrite(write(3));
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.getByTestId('voice-check-count').textContent).toBe('3');
    act(() => {
      setVerdict('evt-1', 'right');
      autoSignal('evt-2', 'deleted');
    });
    expect(screen.getByTestId('voice-check-count').textContent).toBe('1');
  });

  // DEFECT (minor, copy): not pluralised. "1 voice entries", "1 times you spoke and nothing happened".
  it('says "1 voice entry" and "1 time" with a single row', () => {
    registerWrite(write(1));
    addMissed({ platform: 'android', language: 'en', at: new Date().toISOString() });
    renderWithDb(db, <VoiceCheckSection />);
    const text = screen.getByTestId('voice-check-results').textContent ?? '';
    expect(text).not.toContain('1 voice entries');
    expect(text).not.toContain('1 times');
  });

  // DEFECT (minor): the one-line result leaves undone, deleted and edited rows out, so the numbers do not add up
  // (4 voice entries: 1 checked, 1 right, 0 wrong, 1 not checked yet: where are the other two?).
  it('the result line accounts for undone / deleted / edited entries', () => {
    registerWrite(write(1));
    registerWrite(write(2));
    registerWrite(write(3));
    registerWrite(write(4));
    setVerdict('evt-1', 'right');
    autoSignal('evt-2', 'deleted');
    autoSignal('evt-3', 'undone');
    renderWithDb(db, <VoiceCheckSection />);
    const text = screen.getByTestId('voice-check-results').textContent ?? '';
    expect(text).toMatch(/deleted|undone|removed/i);
  });

  it('the link goes to the day of spokenAt, which is not always the day the entry sits on (documented limit)', () => {
    // "Fell asleep at 22:30" said at 00:10 is written at the spoken moment, so it is on the right day; but an entry the
    // person later moved to another day is not found: the list opens the DAY, not the sheet (design says "opens the sheet").
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    const link = within(screen.getByTestId('voice-check-list')).getByRole('link');
    expect(link.getAttribute('href')).toMatch(/^\/day\?date=\d{4}-\d{2}-\d{2}$/);
  });
});

/** Sets members of the real navigator (a spread copy would lose `languages`), restored after each test. */
const restore: Array<() => void> = [];
function setNavigator(members: Record<string, unknown>) {
  for (const [key, value] of Object.entries(members)) {
    const had = Object.getOwnPropertyDescriptor(navigator, key);
    Object.defineProperty(navigator, key, { value, configurable: true, writable: true });
    restore.push(() => {
      if (had) Object.defineProperty(navigator, key, had);
      else delete (navigator as unknown as Record<string, unknown>)[key];
    });
  }
}
afterEach(() => {
  while (restore.length) restore.pop()?.();
});

describe('Share results', () => {
  it('the web share sheet is used when there is one', async () => {
    const share = vi.fn(async () => undefined);
    setNavigator({ share });
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    expect((await screen.findByTestId('voice-check-message')).textContent).toBe(
      'The results were shared.',
    );
    expect(share).toHaveBeenCalledTimes(1);
  });

  // Closing the share sheet without choosing (AbortError) says nothing: not "shared", not a failure.
  it('a cancelled share sheet says nothing (not that the results were shared)', async () => {
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    const shareSheet = vi.fn(async () => Promise.reject(abort));
    setNavigator({ share: shareSheet });
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    await waitFor(() => expect(shareSheet).toHaveBeenCalledTimes(1));
    // Let the rejected share settle, then there is still no message.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(screen.queryByTestId('voice-check-message')).toBeNull();
  });

  it('a failing share shows the warning and Copy results; Copy works, and a second failure stays a warning', async () => {
    setNavigator({
      share: vi.fn(async () => Promise.reject(new Error('boom'))),
      clipboard: { writeText: vi.fn(async () => undefined) },
    });
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    expect((await screen.findByTestId('voice-check-message')).textContent).toContain(
      'could not be shared',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy results' }));
    await waitFor(() =>
      expect(screen.getByTestId('voice-check-message').textContent).toBe(
        'The results were copied.',
      ),
    );
  });

  it('no share sheet and no clipboard: failed (warning), no throw', async () => {
    setNavigator({ share: undefined, clipboard: undefined });
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    expect((await screen.findByTestId('voice-check-message')).textContent).toContain(
      'could not be shared',
    );
  });

  it('no share sheet but a clipboard: copied', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    setNavigator({ share: undefined, clipboard: { writeText } });
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    expect((await screen.findByTestId('voice-check-message')).textContent).toBe(
      'The results were copied.',
    );
    const text = writeText.mock.calls[0]?.[0] ?? '';
    expect(text).toContain('Lotties voice entries check');
    expect(text).not.toContain('evt-1');
  });

  // DEFECT (minor): no in-flight guard; a second tap while the sheet is open calls the share twice (a real
  // navigator.share rejects the second with InvalidStateError, which then shows the failure warning over a good share).
  it('a double tap on Share results opens one share sheet', async () => {
    let release: () => void = () => undefined;
    const share = vi.fn(
      () =>
        new Promise<'shared'>((resolve) => {
          release = () => resolve('shared');
        }),
    );
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection share={share} />);
    const button = screen.getByRole('button', { name: 'Share results' });
    fireEvent.click(button);
    fireEvent.click(button);
    release();
    expect(share).toHaveBeenCalledTimes(1);
  });

  it('the report of a ledger with only missed rows still shares (Share is enabled)', async () => {
    addMissed({ platform: 'ios', language: 'pt-BR', at: new Date().toISOString() });
    const share = vi.fn<(text: string) => Promise<'shared'>>(async () => 'shared');
    renderWithDb(db, <VoiceCheckSection share={share} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(share.mock.calls[0]?.[0]).toContain('I spoke and nothing happened: 1');
  });
});

describe('Clear results', () => {
  it('Escape and the backdrop cancel; only the dialog button clears; then Share and Clear disable', async () => {
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(readLedger().rows).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const again = await screen.findByRole('dialog');
    expect(within(again).getByText('Clear the results?')).toBeTruthy();
    expect(within(again).getByText(/Your entries stay as they are/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(again).getByRole('button', { name: 'Clear results' }));
    });
    expect(readLedger()).toEqual({ rows: [], missed: [] });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(
      (screen.getByRole('button', { name: 'Share results' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Clear results' }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it('the ledger emptied by another tab while the dialog is open: confirming is harmless', async () => {
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const dialog = await screen.findByRole('dialog');
    act(() => clearLedger());
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Clear results' }));
    });
    expect(readLedger().rows).toHaveLength(0);
  });

  it('the cleared message stays; it never claims a share', async () => {
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection share={async () => 'shared'} />);
    fireEvent.click(screen.getByRole('button', { name: 'Share results' }));
    await screen.findByText('The results were shared.');
    fireEvent.click(screen.getByRole('button', { name: 'Clear results' }));
    const dialog = await screen.findByRole('dialog');
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Clear results' }));
    });
    expect(await screen.findByText('The results were cleared.')).toBeTruthy();
    expect(screen.queryByText('The results were shared.')).toBeNull();
  });
});

describe('opting out of Hands-free', () => {
  // DEFECT (major): design 17.10 "Storage ... not at opt-out (the person may still want to share)". The section is
  // mounted only while the switch is on, so after turning Hands-free off the results stay on the phone with no way
  // to share or clear them (until sign-out).
  it('after Hands-free is switched off the results can still be shared or cleared', async () => {
    registerWrite(write(1));
    writeVoiceTestOptIn(true);
    const view = renderWithDb(db, <VoiceTestSection expanded />);
    expect(await screen.findByRole('button', { name: 'Share results' })).toBeTruthy();
    act(() => writeVoiceTestOptIn(false));
    expect(readLedger().rows).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Share results' })).not.toBeNull();
    view.unmount();
  });

  it('while Hands-free is on, the section is under the switch', async () => {
    writeVoiceTestOptIn(true);
    renderWithDb(db, <VoiceTestSection expanded />);
    expect(await screen.findByTestId('voice-check-section')).toBeTruthy();
  });
});

describe('the missed button', () => {
  function Wake({ language }: { language: 'pt-BR' | 'en' }) {
    const controller = {
      running: () => true,
      settings: () => ({ confirmEveryWrite: false }),
      pause: async () => undefined,
      resume: async () => undefined,
      stop: async () => undefined,
      dismissNotices: () => undefined,
    } as unknown as WakeController;
    const view = {
      available: true,
      status: {
        phase: 'listening',
        language,
        night: false,
        noisy: false,
        speech: 'ok',
        sessionEndsAt: null,
        since: null,
      },
      models: {},
      lastStop: null,
      stopNotice: null,
    } as unknown as WakeView;
    return <WakeStatusLine controller={controller} view={view} />;
  }

  it('a double tap adds one row (the button disables while it says Noted)', () => {
    render(
      <I18nProvider>
        <MissedAttemptButton />
      </I18nProvider>,
    );
    const button = screen.getByRole('button', { name: 'I spoke and nothing happened' });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(readLedger().missed).toHaveLength(1);
    expect((screen.getByRole('button', { name: 'Noted' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it('after 2.5 s it comes back; a second miss inside that window is silently not recorded (documented)', () => {
    vi.useFakeTimers();
    render(
      <I18nProvider>
        <MissedAttemptButton />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    act(() => {
      vi.advanceTimersByTime(2400);
    });
    expect((screen.getByRole('button', { name: 'Noted' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    act(() => {
      vi.advanceTimersByTime(200);
    });
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    expect(readLedger().missed).toHaveLength(2);
  });

  it('unmounting while it says Noted leaves no timer or error', () => {
    vi.useFakeTimers();
    const view = render(
      <I18nProvider>
        <MissedAttemptButton />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    view.unmount();
    expect(() => vi.runAllTimers()).not.toThrow();
  });

  it('pt-BR label and noted text', async () => {
    await useTestLocale('pt-BR');
    render(
      <I18nProvider>
        <MissedAttemptButton />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Falei e nada aconteceu' }));
    expect(screen.getByRole('button', { name: 'Anotado' })).toBeTruthy();
  });

  it('has a 44 px target', () => {
    render(
      <I18nProvider>
        <MissedAttemptButton />
      </I18nProvider>,
    );
    expect(getComputedStyle(screen.getByRole('button')).minHeight).toBe('44px');
  });

  // DEFECT (minor/major for the data): the row's language is the APP language, not the language the wake word listens
  // in (status.language). A pt-BR wake session on an English-UI phone records "en", so the report mixes up which
  // language missed. (WakeStatusLine.missed.test.tsx asserts the same pt-BR view gives `language: 'en'`.)
  it('records the wake language of the running session, not the UI language', () => {
    render(
      <I18nProvider>
        <Wake language="pt-BR" />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    expect(readLedger().missed[0]?.language).toBe('pt-BR');
  });

  it('is absent in the Settings section without the wake word build, and shown with it inside the phone app', () => {
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.queryByRole('button', { name: 'I spoke and nothing happened' })).toBeNull();
  });

  it('Settings shows it with the wake build in the phone app, even if the person never switched the wake word on', () => {
    vi.stubEnv('VITE_WAKE_WORD', 'true');
    vi.stubGlobal('Capacitor', { isNativePlatform: () => true, getPlatform: () => 'ios' });
    renderWithDb(db, <VoiceCheckSection />);
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    expect(readLedger().missed[0]).toMatchObject({ platform: 'ios' });
    expect(readLedger().missed[0]).not.toHaveProperty('locked');
    // Suggestion: the section does not know whether the wake word mode is on, so it always offers this.
  });
});

describe('pt-BR copy of the section', () => {
  it('uses the exact owner labels', async () => {
    await useTestLocale('pt-BR');
    registerWrite(write(1));
    renderWithDb(db, <VoiceCheckSection />);
    expect(screen.getByRole('button', { name: 'Compartilhar resultados' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Limpar resultados' })).toBeTruthy();
    expect(screen.getByText('Conferir registros por voz')).toBeTruthy();
  });
});

describe('?date= on the Day tab', () => {
  const label = async () =>
    (await screen.findByRole('button', { name: /Choose a date/ })).getAttribute('aria-label') ?? '';

  async function dayAt(query: string) {
    await seedBaby(db);
    const view = renderWithDb(db, <DayPage />, { route: `/day${query}` });
    const text = await label();
    view.unmount();
    return text;
  }

  it('today is shown for no date, junk, a script, a long value, wrong digit counts and trailing text', async () => {
    // The first ?date= wins, so the repeated-key case uses today's date (the test must not depend on the day it runs).
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    for (const value of [
      '',
      'abc',
      '%3Cscript%3Ealert(1)%3C%2Fscript%3E',
      '2026-1-1',
      '2026-12-01x',
      '2026-12-01%0A',
      '99999-01-01',
      `${'9'.repeat(5000)}`,
      `${today}&date=1999-01-01`,
    ]) {
      expect(await dayAt(`?date=${value}`), value).toContain('Showing Today');
    }
  });

  it('a valid past date is shown', async () => {
    expect(await dayAt('?date=2026-11-20')).toContain('Nov 20');
  });

  // DEFECT (minor): the pattern accepts any digits and `new Date` rolls impossible dates over, so 2026-13-45 opens
  // 2027-02-14 and 2026-02-30 opens 2026-03-02 instead of being ignored like other malformed values.
  it('an impossible date is ignored (today), not rolled over', async () => {
    expect(await dayAt('?date=2026-13-45')).toContain('Showing Today');
    expect(await dayAt('?date=2026-02-30')).toContain('Showing Today');
  });

  // DEFECT (minor): a FUTURE date is opened (Next week/day navigation is otherwise blocked at today).
  it('a future date opens today, not an empty future day', async () => {
    expect(await dayAt('?date=2027-02-14')).toContain('Showing Today');
  });

  it('year 0000 does not crash (JS maps 0-99 to 1900+)', async () => {
    const text = await dayAt('?date=0000-01-01');
    expect(text).toBeTruthy();
  });
});
