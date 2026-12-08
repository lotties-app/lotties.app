import { act, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WakeDiagnostic, WakeStatus } from '../platform/wakeWordTypes';
import { OFF } from '../platform/wakeWord';
import { renderUi } from '../test/renderUi';
import { useTestLocale } from '../test/locale';
import { WakeDiagnosticLine } from './WakeDiagnosticLine';
import type { WakeController } from './wakeController';

/*
 * The iPhone recogniser's diagnostic line (docs/design/51-wake-word.md 17.10, N1): the counters in seconds, the input
 * level and the recogniser's results, the audio mode, the stall warning (only after two reads in a row), a fresher read
 * every 2 s while the session runs and the page is visible (never two at once), nothing without counters, en and pt-BR.
 */

const DIAGNOSTIC: WakeDiagnostic = {
  sessionMs: 20_000,
  spotterFedMs: 12_340,
  lastSpotFeedAtMs: 15_000,
  spotArms: 3,
  audioFedMs: 20_000,
  audioChunks: 200,
  silentChunks: 4,
  inputPeakDb: -23,
  inputRmsDb: -38,
  spotterPartials: 17,
  spotterFinals: 3,
  rejectedWakes: 1,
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

let visibility: DocumentVisibilityState = 'visible';

beforeEach(() => {
  visibility = 'visible';
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'visibilityState');
});

const tick = (ms = 2000) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

describe('the wake diagnostic line', () => {
  it('shows what reached the recogniser, how often it was armed, the last feed, the session age and the audio mode', () => {
    renderUi(<WakeDiagnosticLine controller={controller(async () => null)} status={status()} />);
    expect(screen.getByTestId('wake-diagnostic').textContent).toBe(
      'Recogniser: fed 12.3 s of 20 s of audio; armed 3x; last feed 15 s into the session; audio mode default; session 20 s.',
    );
    expect(screen.queryByTestId('wake-diagnostic-stalled')).toBeNull();
  });

  it('shows the input level, the silent chunks and the recogniser results', () => {
    renderUi(<WakeDiagnosticLine controller={controller(async () => null)} status={status()} />);
    expect(screen.getByTestId('wake-diagnostic-levels').textContent).toBe(
      'Input, last 5 s: peak -23 dBFS, level -38 dBFS; silent chunks 4 of 200. Recogniser results: 17 partial, 3 final, 1 rejected wakes.',
    );
  });

  it('says no audio when there was none in the last 5 s', () => {
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: { ...DIAGNOSTIC, inputPeakDb: null, inputRmsDb: null } })}
      />,
    );
    expect(screen.getByTestId('wake-diagnostic-levels').textContent).toContain(
      'peak no audio, level no audio',
    );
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
    await tick();
    expect(c.readDiagnostic).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('wake-diagnostic').textContent).toContain('fed 30 s of 31 s');
  });

  it('does not read while no session runs', async () => {
    const stopped = controller(async () => DIAGNOSTIC, false);
    renderUi(<WakeDiagnosticLine controller={stopped} status={status({ phase: 'stopped' })} />);
    await tick(6000);
    expect(stopped.readDiagnostic).not.toHaveBeenCalled();
  });

  it('reads only while the page is visible', async () => {
    const c = controller(async () => ({ ...DIAGNOSTIC, audioFedMs: 25_000 }));
    renderUi(<WakeDiagnosticLine controller={c} status={status()} />);
    visibility = 'hidden';
    await tick(6000);
    expect(c.readDiagnostic).not.toHaveBeenCalled();
    visibility = 'visible';
    await tick();
    expect(c.readDiagnostic).toHaveBeenCalledTimes(1);
  });

  it('never starts a read while the one before is still pending', async () => {
    let finish: (value: WakeDiagnostic | null) => void = () => undefined;
    const c = controller(
      () =>
        new Promise<WakeDiagnostic | null>((resolve) => {
          finish = resolve;
        }),
    );
    renderUi(<WakeDiagnosticLine controller={c} status={status()} />);
    await tick(6000);
    expect(c.readDiagnostic).toHaveBeenCalledTimes(1);
    await act(async () => finish({ ...DIAGNOSTIC, audioFedMs: 26_000 }));
    await tick();
    expect(c.readDiagnostic).toHaveBeenCalledTimes(2);
  });

  it('calls a stall only when two reads in a row say so', async () => {
    const stalled = { ...DIAGNOSTIC, stalled: true };
    const reads = [
      { ...stalled, audioFedMs: 21_000 },
      { ...stalled, audioFedMs: 22_000 },
      { ...DIAGNOSTIC, audioFedMs: 23_000 },
    ];
    const c = controller(async () => reads.shift() ?? null);
    renderUi(<WakeDiagnosticLine controller={c} status={status({ diagnostic: stalled })} />);
    // The status said stalled and so does the first read: two in a row.
    await tick();
    expect(screen.getByTestId('wake-diagnostic-stalled').textContent).toContain(
      'recogniser was fed nothing for 5 s',
    );
    await tick();
    expect(screen.getByTestId('wake-diagnostic-stalled')).toBeTruthy();
    await tick();
    expect(screen.queryByTestId('wake-diagnostic-stalled')).toBeNull();
  });

  it('does not call one stalled read a stall', async () => {
    const reads = [{ ...DIAGNOSTIC, stalled: true, audioFedMs: 21_000 }];
    const c = controller(async () => reads.shift() ?? null);
    renderUi(<WakeDiagnosticLine controller={c} status={status()} />);
    await tick();
    expect(screen.getByTestId('wake-diagnostic')).toBeTruthy();
    expect(screen.queryByTestId('wake-diagnostic-stalled')).toBeNull();
  });

  it('is in the app language (pt-BR)', async () => {
    await useTestLocale('pt-BR');
    renderUi(
      <WakeDiagnosticLine
        controller={controller(async () => null)}
        status={status({ diagnostic: { ...DIAGNOSTIC, audioMode: 'measurement' } })}
      />,
    );
    expect(screen.getByTestId('wake-diagnostic').textContent).toBe(
      'Reconhecedor: recebeu 12,3 s de 20 s de áudio; armado 3x; última entrada 15 s após o início da sessão; modo de áudio medição; sessão 20 s.',
    );
    expect(screen.getByTestId('wake-diagnostic-levels').textContent).toBe(
      'Entrada, últimos 5 s: pico -23 dBFS, nível -38 dBFS; trechos silenciosos 4 de 200. Resultados do reconhecedor: 17 parciais, 3 finais, 1 ativações rejeitadas.',
    );
    await useTestLocale('en');
  });
});
