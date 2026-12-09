import { useEffect, useLayoutEffect, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';

/** The parameter the lock screen widget's Speak link adds (platform/handsFreeSpeakLink.ts `HANDS_FREE_SPEAK_PATH`). */
export const WIDGET_LISTEN_PARAM = 'listen';
export const WIDGET_LISTEN_VALUE = 'widget';
/** How long the page waits to be in front: iOS may hand the link over before the web view is visible. */
export const WIDGET_VISIBLE_WAIT_MS = 5_000;

/** Whether these search parameters ask for the widget's one command. */
export function widgetListenAsked(params: URLSearchParams): boolean {
  return params.get(WIDGET_LISTEN_PARAM) === WIDGET_LISTEN_VALUE;
}

/**
 * The route state with which /lab/voice sends a person with hands-free off to Settings > Experimental when the widget's
 * Speak opened it: the section then says what the widget's Speak needs (VoiceTestSetting.tsx).
 */
export interface FromSpeakWidget {
  fromSpeakWidget: true;
}

export function cameFromSpeakWidget(state: unknown): boolean {
  return (
    typeof state === 'object' &&
    state !== null &&
    (state as Partial<FromSpeakWidget>).fromSpeakWidget === true
  );
}

/**
 * The lock screen widget's Speak (docs/design/51-wake-word.md section 18.11, T13) opens the hands-free page with
 * `?listen=widget`: the parameter goes at once (Back or a reload does not listen again) and `listen` runs one time, as
 * soon as the page is in front (a listen in the background would be cancelled). Not in front within
 * `WIDGET_VISIBLE_WAIT_MS`: the parameter goes and nothing listens.
 */
export function useWidgetListen(listen: () => void): void {
  const [params, setParams] = useSearchParams();
  const asked = widgetListenAsked(params);
  const latest = useRef(listen);
  useLayoutEffect(() => {
    latest.current = listen;
  });

  useEffect(() => {
    if (!asked) return;
    let done = false;
    const finish = (listenNow: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.delete(WIDGET_LISTEN_PARAM);
          return next;
        },
        { replace: true },
      );
      if (listenNow) latest.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') finish(true);
    };
    const timer = setTimeout(() => finish(false), WIDGET_VISIBLE_WAIT_MS);
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    return () => {
      done = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [asked, setParams]);
}
