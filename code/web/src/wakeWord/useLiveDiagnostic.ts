import { useEffect, useState } from 'react';
import type { WakeDiagnostic, WakeStatus } from '../platform/wakeWordTypes';
import type { WakeController } from './wakeController';

export const DIAGNOSTIC_POLL_MS = 2000;

interface Polled {
  sessionId: string | null;
  value: WakeDiagnostic;
}

/** The newest counters of the running session: the status's, or a fresher read of the same session. */
export function useLiveDiagnostic(
  controller: WakeController,
  status: WakeStatus | null,
): WakeDiagnostic | null {
  const [polled, setPolled] = useState<Polled | null>(null);
  const fromStatus = status?.diagnostic ?? null;
  const sessionId = status?.sessionId ?? null;
  const active = fromStatus !== null && controller.running();

  useEffect(() => {
    if (!active) return undefined;
    let cancelled = false;
    const timer = setInterval(() => {
      void controller.readDiagnostic().then((value) => {
        if (!cancelled && value) setPolled({ sessionId, value });
      });
    }, DIAGNOSTIC_POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [controller, active, sessionId]);

  if (!fromStatus) return null;
  if (polled && polled.sessionId === sessionId && polled.value.audioFedMs > fromStatus.audioFedMs) {
    return polled.value;
  }
  return fromStatus;
}
