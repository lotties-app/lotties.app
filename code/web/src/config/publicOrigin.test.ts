import { describe, expect, it } from 'vitest';
import { publicAppOrigin } from './publicOrigin';

const page = window.location.origin;

describe('publicAppOrigin', () => {
  it('is the page origin in a browser build without a configured address', () => {
    expect(publicAppOrigin({}, false)).toBe(page);
    // The API address is not a web page address on the web: a same-site page keeps its own.
    expect(publicAppOrigin({ VITE_API_BASE_URL: 'https://api.example' }, false)).toBe(page);
  });

  it('prefers the configured public address, reduced to its origin', () => {
    const env = { VITE_PUBLIC_APP_URL: ' https://lotties.example/some/path/ ' };
    expect(publicAppOrigin(env, false)).toBe('https://lotties.example');
    expect(publicAppOrigin(env, true)).toBe('https://lotties.example');
  });

  it('in the phone app falls back to the API origin, never capacitor:// or https://localhost', () => {
    expect(publicAppOrigin({ VITE_API_BASE_URL: 'https://lotties.example/' }, true)).toBe(
      'https://lotties.example',
    );
  });

  it('ignores an address that is not http(s)', () => {
    const env = { VITE_PUBLIC_APP_URL: 'capacitor://localhost', VITE_API_BASE_URL: 'ftp://x' };
    expect(publicAppOrigin(env, false)).toBe(page);
    expect(publicAppOrigin({ VITE_PUBLIC_APP_URL: 'not a url' }, true)).toBe(page);
  });
});
