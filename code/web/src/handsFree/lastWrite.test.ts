import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { clearAccountDeviceState } from '../session/deviceState';
import { writeVoiceTestOptIn } from '../settings/voiceTestOptIn';
import type { LastWrite } from './handsFreeRules';
import { parseLastWrite, readLastWrite, rememberLastWrite } from './lastWrite';

/*
 * The undo slot of hands-free (docs/design/49b-hands-free-logging.md section 4, rule 3): kept in this
 * device's storage so undo survives the app being closed within its 60 minutes, holding ids, times and
 * the edit stamp only; cleared with the account's device state and when hands-free is switched off;
 * anything it does not recognise reads as nothing to undo.
 */

const KEY = 'lotties.hands-free.last-write';

const CREATED: LastWrite = {
  kind: 'created',
  account: 'lotties-account',
  babyId: 'baby-1',
  eventId: 'e-1',
  entry: 'bottle',
  at: '2026-11-28T10:00:00.000Z',
  stamp: '2026-11-28T10:00:00.000Z',
};

beforeEach(() => rememberLastWrite(null));
afterEach(() => {
  rememberLastWrite(null);
  writeVoiceTestOptIn(false);
});

describe('the undo slot', () => {
  it('is stored on the device with its fields only, and read back after a restart', () => {
    rememberLastWrite(CREATED);
    const stored = JSON.parse(window.localStorage.getItem(KEY) ?? 'null') as Record<
      string,
      unknown
    >;
    expect(Object.keys(stored).sort()).toEqual(
      ['account', 'at', 'babyId', 'entry', 'eventId', 'kind', 'stamp'].sort(),
    );
    // A fresh read of the same text (what the app does after a restart) gives the same write.
    expect(parseLastWrite(window.localStorage.getItem(KEY))).toEqual(CREATED);
    expect(readLastWrite()).toEqual(CREATED);
    expect(readLastWrite()).toBe(readLastWrite());
  });

  it('never stores anything beyond the write, whatever the object carries', () => {
    rememberLastWrite({ ...CREATED, heard: 'mamadeira de 120' } as LastWrite);
    expect(window.localStorage.getItem(KEY)).not.toContain('mamadeira');
  });

  it.each(['stopped', 'paused', 'resumed'] as const)('keeps a %s write as it is', (kind) => {
    const write: LastWrite = { kind, account: 'a', babyId: 'b', at: CREATED.at };
    // Nothing beyond the write is kept (an event id belongs only to a creation).
    rememberLastWrite({ ...write, eventId: 'e-1' } as LastWrite);
    expect(readLastWrite()).toEqual(write);
  });

  it.each([
    'not json',
    '[]',
    'null',
    '{"kind":"created"}',
    JSON.stringify({ ...CREATED, entry: 'medication' }),
    JSON.stringify({ ...CREATED, at: 'yesterday' }),
    JSON.stringify({ ...CREATED, stamp: 42 }),
    JSON.stringify({ ...CREATED, account: '' }),
    JSON.stringify({ ...CREATED, kind: 'deleted' }),
  ])('reads corrupt or foreign data as nothing: %s', (text) => {
    window.localStorage.setItem(KEY, text);
    expect(readLastWrite()).toBeNull();
  });

  it('is cleared at sign-out or an account switch, and when hands-free is switched off', () => {
    rememberLastWrite(CREATED);
    clearAccountDeviceState();
    expect(readLastWrite()).toBeNull();

    writeVoiceTestOptIn(true);
    rememberLastWrite(CREATED);
    writeVoiceTestOptIn(true);
    expect(readLastWrite()).toEqual(CREATED);
    writeVoiceTestOptIn(false);
    expect(readLastWrite()).toBeNull();
  });
});
