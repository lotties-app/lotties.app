import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearPendingInvite,
  hasPendingInvite,
  PENDING_INVITE_KEY,
  PENDING_INVITE_TTL_MS,
  stashPendingInvite,
  takePendingInvite,
  tokenFromPastedText,
} from './inviteToken';

const NOW = Date.parse('2026-12-11T10:00:00Z');
const TOKEN = 'AbCdEfGhIjKlMnOpQrStUvWxYz012345-_abcdefgh';

afterEach(() => {
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

describe('pending invite', () => {
  it('survives in localStorage (shared by the tabs of the browser), not in sessionStorage', () => {
    stashPendingInvite(TOKEN, NOW);
    expect(window.sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
    const stored = JSON.parse(window.localStorage.getItem(PENDING_INVITE_KEY) ?? '{}');
    expect(stored).toEqual({ token: TOKEN, expiresAt: NOW + PENDING_INVITE_TTL_MS });
  });

  it('is used once: the first take returns it and removes it', () => {
    stashPendingInvite(TOKEN, NOW);
    expect(hasPendingInvite(NOW)).toBe(true);
    expect(takePendingInvite(NOW)).toBe(TOKEN);
    expect(takePendingInvite(NOW)).toBeNull();
    expect(hasPendingInvite(NOW)).toBe(false);
    expect(window.localStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });

  it('looking for it does not use it', () => {
    stashPendingInvite(TOKEN, NOW);
    expect(hasPendingInvite(NOW)).toBe(true);
    expect(hasPendingInvite(NOW)).toBe(true);
    expect(takePendingInvite(NOW)).toBe(TOKEN);
  });

  it('expires after a day and is then removed', () => {
    stashPendingInvite(TOKEN, NOW);
    expect(hasPendingInvite(NOW + PENDING_INVITE_TTL_MS - 1)).toBe(true);
    expect(hasPendingInvite(NOW + PENDING_INVITE_TTL_MS)).toBe(false);
    expect(window.localStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
    expect(takePendingInvite(NOW + PENDING_INVITE_TTL_MS)).toBeNull();
  });

  it('is cleared on demand (sign-out), both stores', () => {
    stashPendingInvite(TOKEN, NOW);
    window.sessionStorage.setItem(PENDING_INVITE_KEY, 'legacy-token');
    clearPendingInvite();
    expect(hasPendingInvite(NOW)).toBe(false);
    expect(window.sessionStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });

  it('still takes a token an earlier release parked in this tab, once', () => {
    window.sessionStorage.setItem(PENDING_INVITE_KEY, 'legacy-token');
    expect(takePendingInvite(NOW)).toBe('legacy-token');
    expect(takePendingInvite(NOW)).toBeNull();
  });

  it('ignores a broken entry and an empty token', () => {
    window.localStorage.setItem(PENDING_INVITE_KEY, '{not json');
    expect(takePendingInvite(NOW)).toBeNull();
    window.localStorage.setItem(PENDING_INVITE_KEY, JSON.stringify({ token: '', expiresAt: NOW }));
    expect(hasPendingInvite(NOW)).toBe(false);
    stashPendingInvite('', NOW);
    expect(window.localStorage.getItem(PENDING_INVITE_KEY)).toBeNull();
  });

  it('reports nothing waiting when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(() => stashPendingInvite(TOKEN, NOW)).not.toThrow();
    expect(hasPendingInvite(NOW)).toBe(false);
    expect(takePendingInvite(NOW)).toBeNull();
  });
});

describe('tokenFromPastedText', () => {
  it.each([
    [`https://lotties.example/invite#${TOKEN}`],
    [`  https://lotties.example/invite#${TOKEN}\n`],
    [`capacitor://localhost/invite#${TOKEN}`],
    [`https://lotties.example/invite/${TOKEN}`],
    [TOKEN],
  ])('reads the token of %j', (text) => {
    expect(tokenFromPastedText(text)).toBe(TOKEN);
  });

  it.each([[''], ['hello'], ['https://lotties.example/invite#'], ['my notes about the baby']])(
    'refuses %j, so it is never sent',
    (text) => {
      expect(tokenFromPastedText(text)).toBeNull();
    },
  );
});
