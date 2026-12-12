import { isNativeApp } from '../platform/nativeApp';

type Env = Record<string, string | undefined>;

/** The origin of `value` when it is an http(s) address, else `null`. */
function webOrigin(value: string | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The public web address of this Lotties site, for every link that leaves the device (an invite
 * link someone shares or copies). `VITE_PUBLIC_APP_URL` when the build sets it; otherwise, inside
 * the iOS/Android app, the API's origin (the site and its API share it, `VITE_API_BASE_URL`),
 * because the app's own origin (`capacitor://localhost`, `https://localhost`) opens nothing on
 * another device; otherwise, in a browser, the page's own origin.
 */
export function publicAppOrigin(
  env: Env = import.meta.env as Env,
  native: boolean = isNativeApp(),
): string {
  const configured = webOrigin(env.VITE_PUBLIC_APP_URL);
  if (configured) return configured;
  const apiOrigin = native ? webOrigin(env.VITE_API_BASE_URL) : null;
  return apiOrigin ?? window.location.origin;
}
