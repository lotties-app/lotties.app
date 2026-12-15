import { afterEach, describe, expect, it } from 'vitest';
import {
  addLockedResults,
  readDrainedIds,
  readLockedResults,
  rememberDrained,
} from './lockedResults';
import {
  clearWakeSettings,
  DEFAULT_WAKE_SETTINGS,
  readWakeSettings,
  writeWakeSettings,
} from './wakeSettings';

/*
 * The wake choices on this phone (docs/design/51-wake-word.md sections 7, 9 and 17 D6): the policy "ask before every
 * write" is on by default, also for choices stored before it existed; clearing the choices also clears what the iOS
 * drain kept (the written ids and the "Said while the phone was locked" rows).
 */

const KEY = 'lotties.wake-word.settings';
const OWNER = 'a0123456789abcdef0123456789abcdef01234567';

afterEach(() => {
  clearWakeSettings();
});

describe('confirmEveryWrite (design 51 D6)', () => {
  it('is on by default', () => {
    expect(DEFAULT_WAKE_SETTINGS.confirmEveryWrite).toBe(true);
    expect(readWakeSettings(OWNER).confirmEveryWrite).toBe(true);
  });

  it('reads on from a stored object that lacks it (choices saved before T10)', () => {
    window.localStorage.setItem(
      KEY,
      JSON.stringify({
        owner: OWNER,
        optedIn: true,
        language: 'pt-BR',
        limitHours: 4,
        night: true,
        listenOnly: false,
      }),
    );
    expect(readWakeSettings(OWNER)).toEqual({
      optedIn: true,
      language: 'pt-BR',
      limitHours: 4,
      night: true,
      listenOnly: false,
      confirmEveryWrite: true,
      beepOnWake: false,
    });
  });

  it('is off only when the person turned it off; anything else reads on', () => {
    writeWakeSettings(OWNER, { ...DEFAULT_WAKE_SETTINGS, confirmEveryWrite: false });
    expect(readWakeSettings(OWNER).confirmEveryWrite).toBe(false);
    for (const stored of ['false', 0, null, 'off']) {
      window.localStorage.setItem(KEY, JSON.stringify({ owner: OWNER, confirmEveryWrite: stored }));
      expect(readWakeSettings(OWNER).confirmEveryWrite, String(stored)).toBe(true);
    }
  });

  it("is another account's choice only for that account", () => {
    writeWakeSettings(OWNER, { ...DEFAULT_WAKE_SETTINGS, confirmEveryWrite: false });
    expect(readWakeSettings('a-different-account-key').confirmEveryWrite).toBe(true);
  });
});

describe('beepOnWake (design 51 T11)', () => {
  it('is off by default and on only when stored true', () => {
    expect(DEFAULT_WAKE_SETTINGS.beepOnWake).toBe(false);
    expect(readWakeSettings(OWNER).beepOnWake).toBe(false);
    writeWakeSettings(OWNER, { ...DEFAULT_WAKE_SETTINGS, beepOnWake: true });
    expect(readWakeSettings(OWNER).beepOnWake).toBe(true);
    for (const stored of ['true', 1, null]) {
      window.localStorage.setItem(KEY, JSON.stringify({ owner: OWNER, beepOnWake: stored }));
      expect(readWakeSettings(OWNER).beepOnWake, String(stored)).toBe(false);
    }
  });
});

describe('clearWakeSettings', () => {
  it("also clears the drain's ids and the locked rows of this phone", () => {
    rememberDrained(OWNER, '00000000-0000-4000-8000-000000000001');
    addLockedResults(OWNER, [
      {
        id: '00000000-0000-4000-8000-000000000002',
        spokenAt: Date.UTC(2026, 10, 29),
        command: { kind: 'sleep_end' },
        verdict: 'changed',
      },
    ]);
    expect(readDrainedIds(OWNER)).toHaveLength(1);
    expect(readLockedResults(OWNER)).toHaveLength(1);
    clearWakeSettings();
    expect(readDrainedIds(OWNER)).toEqual([]);
    expect(readLockedResults(OWNER)).toEqual([]);
  });

  it("keeps the lists per account: another account's rows are not read", () => {
    addLockedResults(OWNER, [
      {
        id: '00000000-0000-4000-8000-000000000002',
        spokenAt: Date.UTC(2026, 10, 29),
        command: { kind: 'diaper', diaper: 'wet' },
        verdict: 'expired',
      },
    ]);
    expect(readLockedResults('a-different-account-key')).toEqual([]);
  });

  it('keeps every storage key under the lotties.wake-word. prefix (the release guard greps for it)', () => {
    rememberDrained(OWNER, 'x');
    addLockedResults(OWNER, [
      {
        id: 'y',
        spokenAt: Date.UTC(2026, 10, 29),
        command: { kind: 'undo' },
        verdict: 'failed',
      },
    ]);
    writeWakeSettings(OWNER, DEFAULT_WAKE_SETTINGS);
    const keys = Object.keys(window.localStorage);
    expect(
      keys.filter((k) => k.includes('wake')).every((k) => k.startsWith('lotties.wake-word.')),
    ).toBe(true);
  });
});
