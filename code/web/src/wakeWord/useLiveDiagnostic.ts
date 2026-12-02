import { useEffect, useRef, useState } from 'react';
import type { WakeDiagnostic, WakeStatus } from '../platform/wakeWordTypes';
import type { WakeController } from './wakeController';

export const DIAGNOSTIC_POLL_MS = 2000;

interface Polled {
  sessionId: string | null;
  value: WakeDiagnostic;
  /** This read and the one before it both said stalled. */
  confirmed: boolean;
}

export interface LiveDiagnostic {
  diagnostic: WakeDiagnostic;
  /** Shown as a stall only when two reads in a row said so (one read may catch a moment between two states). */
  stalled: boolean;
}

/**
 * The newest counters of the running session: the status's, or a fresher read of the same session every 2 s. The
 * read runs a full native status, so it is made only while the page is visible and never overlaps the one before.
 */
export function useLiveDiagnostic(
  controller: WakeController,
  status: WakeStatus | null,
): LiveDiagnostic | null {
  const [polled, setPolled] = useState<Polled | null>(null);
  const lastStalled = useRef(false);
  const fromStatus = status?.diagnostic ?? null;
  const sessionId = status?.sessionId ?? null;
  const active = fromStatus !== null && controller.running();

  useEffect(() => {
    lastStalled.current = fromStatus?.stalled === true;
  }, [fromStatus]);

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    let pending = false;
    const timer = setInterval(() => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      void controller
        .readDiagnostic()
        .then((value) => {
          if (cancelled || !value) return;
          const confirmed = value.stalled && lastStalled.current;
          lastStalled.current = value.stalled;
          setPolled({ sessionId, value, confirmed });
        })
        .finally(() => {
          pending = false;
        });
    }, DIAGNOSTIC_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [controller, active, sessionId]);

  if (!fromStatus) return null;
  if (
    polled &&
    polled.sessionId === sessionId &&
    polled.value.audioFedMs >= fromStatus.audioFedMs
  ) {
    return { diagnostic: polled.value, stalled: polled.confirmed };
  }
  return { diagnostic: fromStatus, stalled: false };
}
