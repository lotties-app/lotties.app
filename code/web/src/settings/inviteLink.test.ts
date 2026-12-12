import { afterEach, describe, expect, it, vi } from 'vitest';
import { pretendNativeApp } from '../platform/nativeTestKit';
import { inviteLink } from './inviteLink';

let undo: (() => void) | undefined;

afterEach(() => {
  undo?.();
  undo = undefined;
  vi.unstubAllEnvs();
});

describe('inviteLink', () => {
  it('puts the token in the URL fragment, never in the path', () => {
    const link = inviteLink('abc_DEF-123');
    expect(link).toBe(`${window.location.origin}/invite#abc_DEF-123`);
    expect(new URL(link).pathname).toBe('/invite');
  });

  it('uses the public web address inside the phone app, never its local origin', () => {
    undo = pretendNativeApp('ios');
    vi.stubEnv('VITE_PUBLIC_APP_URL', 'https://lotties.example');
    expect(inviteLink('abc_DEF-123')).toBe('https://lotties.example/invite#abc_DEF-123');
  });
});
