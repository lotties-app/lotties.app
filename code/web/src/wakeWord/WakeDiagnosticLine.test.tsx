import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WakeDiagnostic, WakeStatus } from '../platform/wakeWordTypes';
import { OFF } from '../platform/wakeWord';
import { renderUi } from '../test/renderUi';
import { useTestLocale } from '../test/locale';
import { WakeDiagnosticLine } from './WakeDiagnosticLine';
import type { WakeController } from './wakeController';

/*
 * The iPhone recogniser's diagnostic line (docs/design/51-wake-word.md 17.10, N1): the counters in seconds, the audio
 * mode, the stall warning, a fresher read every 2 s while the session runs, nothing without counters, en and pt-BR.
 */

const DIAGNOSTIC: WakeDiagnostic = {
  spotterFedMs: 12_340,
  lastSpotFeedAtMs: 15_000,
  spotArms: 3,
  audioFedMs: 20_000,
  stalled: false,
  audioMode: 'default',
};

function status(patch: Partial<WakeStatus> = {}): WakeStatus {
  return {
    ...OFF,
    available: true,
    sessionId: 's1',
    phase: 'listening',
    diagnostic: DIAGNOSTIC,
    ...patch,
  };
}

function controller(read: () => Promise<WakeDiagnostic | null>, running = true) {
  return { running: () => running, readDiagnostic: vi.fn(read) } as unknown as WakeController & {
    readDiagnostic: ReturnType<typeof vi.fn>;
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('the wake diagnostic line', () => {
  it('shows what reached the recogniser, how often it was armed, the last feed and the audio mode', () => {
    renderUi(<WakeDiagnosticLine controller={controller(async () => null)} status={status()} />);
    expect(screen.getByTestId('wake-diagnostic').textContent).toBe(
      'Recogniser: fed 12.3 s of 20 s of audio; armed 3x; last feed 15 s into the session; audio mode default.',
    );
    expect(screen.queryByTestId('wake-diagnostic-stalled')).toBeNull();
  });

  it('says none yet before the first feed and names the measurement mode', () => {
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({
          diagnostic: { ...DIAGNOSTIC, lastSpotFeedAtMs: null, audioMode: 'measurement' },
        })}
      />,
    );
    const text = screen.getByTestId('wake-diagnostic').textContent ?? '';
    expect(text).toContain('last feed none yet');
    expect(text).toContain('audio mode measurement');
  });

  it('warns when the session is stalled', () => {
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: { ...DIAGNOSTIC, stalled: true } })}
      />,
    );
    expect(screen.getByTestId('wake-diagnostic-stalled').textContent).toContain(
      'recogniser was fed nothing for 5 s',
    );
  });

  it('shows nothing when native sends no counters (Android, an older build, no session)', () => {
    const { container } = renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: undefined })}
      />,
    );
    expect(container.textContent).toBe('');
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: null })}
      />,
    );
    expect(screen.queryByTestId('wake-diagnostic')).toBeNull();
  });

  it('reads the counters again every 2 s while the session runs, and uses the newer ones', async () => {
    const read = vi.fn(async () => ({ ...DIAGNOSTIC, spotterFedMs: 30_000, audioFedMs: 31_000 }));
    const c = controller(read);
    renderUi(<WakeDiagnosticLine controller={c} status={status()} />);
    expect(c.readDiagnostic).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(2000);
    });
    expect(c.readDiagnostic).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('wake-diagnostic').textContent).toContain('fed 30 s of 31 s');
  });

  it('does not read while no session runs', async () => {
    const stopped = controller(async () => DIAGNOSTIC, false);
    renderUi(<WakeDiagnosticLine controller={stopped} status={status({ phase: 'stopped' })} />);
    await act(async () => {
      vi.advanceTimersByTime(6000);
    });
    expect(stopped.readDiagnostic).not.toHaveBeenCalled();
  });

  it('is in the app language (pt-BR)', async () => {
    await useTestLocale('pt-BR');
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: { ...DIAGNOSTIC, stalled: true, audioMode: 'measurement' } })}
      />,
    );
    expect(screen.getByTestId('wake-diagnostic').textContent).toBe(
      'Reconhecedor: recebeu 12,3 s de 20 s de áudio; armado 3x; última entrada 15 s após o início da sessão; modo de áudio medição.',
    );
    expect(screen.getByTestId('wake-diagnostic-stalled').textContent).toContain('Travado');
    await useTestLocale('en');
  });
});
