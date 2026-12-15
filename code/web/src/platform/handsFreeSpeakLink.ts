import type { NativeShell } from './nativeShell';

/**
 * The link the iPhone lock screen widget "Commands" opens the app with when Speak is tapped (docs/design/51-wake-word.md
 * section 18.11, T13; the widget's source is code/mobile/ios/Wake/Widget/LottiesCommandsWidget.swift and the link's text
 * is LottiesWakeCore `LockScreenCommands.speakLink`, which a Swift test compares with this one). A widget cannot use the
 * microphone: the app opens (iOS asks to unlock first) on the hands-free page, which listens for one command.
 */
export const HANDS_FREE_SPEAK_LINK = 'app.lotties.app://handsfree/speak';

/**
 * Where the link goes: the hands-free page, which listens once and drops the parameter (voiceLab/useWidgetListen.ts).
 * With hands-free off (or outside a build that has it) that page sends the person to Settings > Experimental, with a
 * line saying what the widget's Speak needs.
 */
export const HANDS_FREE_SPEAK_PATH = '/lab/voice?listen=widget';

/** This web view already followed the link it was started with (a reload must not listen again). */
const LAUNCH_KEY = 'lotties.handsfree-speak.launched';
/** A cold start delivers one tap twice (the launch link and the open event): within this time it is one tap. */
export const SAME_TAP_MS = 3_000;

const isSpeakLink = (url: string | undefined): boolean =>
  url !== undefined && url.split(/[?#]/, 1)[0] === HANDS_FREE_SPEAK_LINK;

/** Client-side navigation the BrowserRouter follows (it listens to popstate). */
function goTo(path: string): void {
  window.history.pushState(null, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

function sessionStore(): Pick<Storage, 'getItem' | 'setItem'> | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export interface SpeakLinkOptions {
  navigate?: (path: string) => void;
  now?: () => number;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Whether this build has the hands-free page (the phone builds' VITE_VOICE_LAB); off, the link is ignored. */
  enabled?: boolean;
}

/**
 * Follows the widget's Speak link while the app runs and when it started the app. The link that started the app
 * stays the launch URL of this web view, so it is followed once per web view (sessionStorage); a cold start that
 * also delivers it as an open event counts once. Returns the stop function.
 */
export function followHandsFreeSpeakLink(
  shell: Pick<NativeShell, 'onAppUrlOpen' | 'launchUrl'>,
  options: SpeakLinkOptions = {},
): () => void {
  const {
    navigate = goTo,
    now = () => Date.now(),
    storage = sessionStore(),
    enabled = import.meta.env.VITE_VOICE_LAB === 'true',
  } = options;
  if (!enabled) return () => undefined;
  let stopped = false;
  let remove: (() => void) | undefined;
  let lastTap = Number.NEGATIVE_INFINITY;
  // No storage: a reload may follow the launch link once more (the page listens once more; nothing is written unless
  // a command is said).
  const launched = () => {
    try {
      return storage?.getItem(LAUNCH_KEY) === '1';
    } catch {
      return false;
    }
  };
  const markLaunched = () => {
    try {
      storage?.setItem(LAUNCH_KEY, '1');
    } catch {
      // See above.
    }
  };
  const follow = () => {
    const at = now();
    if (at - lastTap < SAME_TAP_MS) return;
    lastTap = at;
    navigate(HANDS_FREE_SPEAK_PATH);
  };
  void shell
    .onAppUrlOpen((url) => {
      if (stopped || !isSpeakLink(url)) return;
      // iOS keeps the last opened link as the launch URL: a reload must not follow it again.
      markLaunched();
      follow();
    })
    .then((stop) => {
      if (stopped) stop();
      else remove = stop;
    })
    .catch(() => {});
  void shell
    .launchUrl()
    .then((url) => {
      if (stopped || !isSpeakLink(url)) return;
      if (launched()) return;
      markLaunched();
      follow();
    })
    .catch(() => {});
  return () => {
    stopped = true;
    remove?.();
  };
}
