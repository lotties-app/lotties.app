import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { I18nProvider } from '../i18n/I18nProvider';
import { clearLedger, readLedger } from '../voiceCheck/voiceCheckLedger';
import { WakeStatusLine } from './WakeStatusLine';
import type { WakeController, WakeView } from './wakeController';
import type { WakeStatus } from '../platform/wakeWordTypes';

/* "I spoke and nothing happened" sits in the running wake status line (design 51 17.10), never in the stop notice. */

const controller = {
  running: () => true,
  settings: () => ({ confirmEveryWrite: false }),
  pause: async () => undefined,
  resume: async () => undefined,
  stop: async () => undefined,
  dismissNotices: () => undefined,
} as unknown as WakeController;

const view = (phase: string): WakeView =>
  ({
    available: true,
    status: {
      phase,
      language: 'pt-BR',
      night: false,
      noisy: false,
      speech: 'ok',
      sessionEndsAt: null,
      since: null,
    } as unknown as WakeStatus,
    models: {},
    lastStop: null,
    stopNotice: null,
  }) as unknown as WakeView;

beforeEach(() => clearLedger());
afterEach(() => clearLedger());

describe('the wake status line, missed attempts', () => {
  it('adds a missed row with one tap and says Noted', () => {
    render(
      <I18nProvider>
        <WakeStatusLine controller={controller} view={view('listening')} />
      </I18nProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'I spoke and nothing happened' }));
    expect(readLedger().missed).toHaveLength(1);
    expect(readLedger().missed[0]).toMatchObject({ locked: false, language: 'en' });
    expect(screen.getByRole('button', { name: 'Noted' })).toBeTruthy();
  });

  it('shows no missed button in the stop notice', () => {
    render(
      <I18nProvider>
        <WakeStatusLine
          controller={{ ...controller, running: () => false } as unknown as WakeController}
          view={
            {
              ...view('stopped'),
              lastStop: { stoppedAt: 1, reason: 'user' },
            } as unknown as WakeView
          }
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole('button', { name: 'I spoke and nothing happened' })).toBeNull();
  });
});
