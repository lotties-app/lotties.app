import type { BabyEvent, EventPayload, EventType } from '../db/models';
import { closeSegment, isBuiltInBottle } from '../events/bottleSegments';
import { effectiveElapsedSeconds, withPause, withResume } from './pauseMath';

/*
 * The payload a Pause or Resume tap writes on a running timer, as pure functions: the app's own
 * commands (the Pause and Resume of db/eventCommands.ts) and the hands-free command layer
 * (handsFree/handsFreeRules.ts) use these, so a spoken pause writes exactly what the tap writes.
 */

/**
 * The payload of `event` paused at `at` (ms): `paused_at` = `at`; a bottle of the built-in feeding
 * type also closes its drinking stretch, its level unknown (`closeSegment`, docs/design/44). Already
 * paused: an equal copy.
 */
export function pausedPayload(
  event: Pick<BabyEvent, 'payload' | 'startedAt' | 'endedAt'>,
  type: Pick<EventType, 'key' | 'babyId'> | undefined,
  at: number,
): EventPayload {
  const payload = isBuiltInBottle(type, event.payload)
    ? closeSegment(event.payload, effectiveElapsedSeconds(event, at), null)
    : event.payload;
  return withPause(payload, at);
}

/**
 * The payload of `event` resumed at `at` (ms): the open pause folded into `paused_seconds`,
 * `pause_count` + 1, `paused_at` removed, an open nursing side clock moved forward by the pause
 * (`withResume`). Not paused: an equal copy.
 */
export function resumedPayload(event: Pick<BabyEvent, 'payload'>, at: number): EventPayload {
  return withResume(event.payload, at);
}
