/*
 * Invite token hand-off. The token arrives in the URL fragment (`/invite#<token>`), is moved out of
 * the address bar at once, and is parked on the device while the sign-in (or sign-up) round trip
 * runs: the login redirect state must not carry it, and it never goes into a URL query.
 *
 * It is parked in localStorage, not sessionStorage, with an expiry of a day: a sign-up often
 * continues in another tab of the same browser (the e-mail verification link, an in-app browser
 * handing over to the system one), and sessionStorage belongs to one tab. It is removed once used
 * (whatever the answer), when it expires and at sign-out. Storage can be unavailable (private
 * mode, blocked site data): every access is guarded and the invite page then explains how to go on.
 */

export const PENDING_INVITE_KEY = 'baby-routine.pending-invite';

/** How long a parked invite token waits for the sign-in to finish. */
export const PENDING_INVITE_TTL_MS = 24 * 60 * 60 * 1000;

/** The invite route path, without any token. */
export const INVITE_PATH = '/invite';

interface ParkedInvite {
  token: string;
  expiresAt: number;
}

/** Token from a fragment such as `#abc` (or `''` when absent). */
export function tokenFromHash(hash: string): string {
  return hash.startsWith('#') ? hash.slice(1) : hash;
}

function isParkedInvite(value: unknown): value is ParkedInvite {
  if (typeof value !== 'object' || value === null) return false;
  const { token, expiresAt } = value as Partial<ParkedInvite>;
  return typeof token === 'string' && token !== '' && typeof expiresAt === 'number';
}

function readParked(raw: string | null): ParkedInvite | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isParkedInvite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The parked token while it is still valid, else `null`; an expired or broken entry is removed. */
function readPendingInvite(now: number): string | null {
  try {
    const parked = readParked(window.localStorage.getItem(PENDING_INVITE_KEY));
    if (parked && parked.expiresAt > now) return parked.token;
    window.localStorage.removeItem(PENDING_INVITE_KEY);
    // A tab that parked the token before it moved to localStorage (a release in between).
    return window.sessionStorage.getItem(PENDING_INVITE_KEY) || null;
  } catch {
    return null;
  }
}

export function stashPendingInvite(token: string, now: number = Date.now()): void {
  if (!token) return;
  const parked: ParkedInvite = { token, expiresAt: now + PENDING_INVITE_TTL_MS };
  try {
    window.localStorage.setItem(PENDING_INVITE_KEY, JSON.stringify(parked));
  } catch {
    // Storage unavailable: the user can open the link again after signing in.
  }
}

/** Whether a valid token is parked, without using it (the Home redirect to the invite page). */
export function hasPendingInvite(now: number = Date.now()): boolean {
  return readPendingInvite(now) !== null;
}

/** Removes the parked token (sign-out, or once it was used). */
export function clearPendingInvite(): void {
  try {
    window.localStorage.removeItem(PENDING_INVITE_KEY);
    window.sessionStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // Storage unavailable: nothing was parked.
  }
}

/** Returns the parked token and deletes it, so it is used once. */
export function takePendingInvite(now: number = Date.now()): string | null {
  const token = readPendingInvite(now);
  clearPendingInvite();
  return token;
}

/** Replaces the current history entry with `/invite` (no token in the address bar). */
export function scrubInviteUrl(): void {
  try {
    window.history.replaceState(window.history.state, '', INVITE_PATH);
  } catch {
    // History API unavailable: nothing else to do.
  }
}

/** The characters and length the server accepts for a token (`Domain/Babies/InviteToken.cs`). */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;

/**
 * The token of a pasted invite link (`https://<host>/invite#<token>`, the old `/invite/<token>`,
 * any host, the app's own `capacitor://localhost/...` links included) or of a bare token; `null`
 * when the text is neither, so nothing else a person pastes is ever sent to the server.
 */
export function tokenFromPastedText(text: string): string | null {
  const trimmed = text.trim();
  const candidate = trimmed.includes('#')
    ? trimmed.slice(trimmed.lastIndexOf('#') + 1)
    : (/\/invite\/([^/?#\s]+)\/?$/.exec(trimmed)?.[1] ?? trimmed);
  return TOKEN_PATTERN.test(candidate) ? candidate : null;
}
