import { describe, expect, it, vi } from 'vitest';
import { followHandsFreeSpeakLink, HANDS_FREE_SPEAK_LINK, SAME_TAP_MS } from './handsFreeSpeakLink';
import { fakeNativeShell } from './nativeTestKit';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function setup(launch: string | undefined = undefined) {
  const shell = fakeNativeShell();
  shell.launch = launch;
  const navigate = vi.fn();
  let clock = 1_000_000;
  const storage = memoryStorage();
  const start = () =>
    followHandsFreeSpeakLink(shell, { navigate, now: () => clock, storage, enabled: true });
  return {
    shell,
    navigate,
    storage,
    start,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("the lock screen widget's Speak link (design 51 T13)", () => {
  it('opens the hands-free page, listening once, while the app runs', async () => {
    const context = setup();
    context.start();
    await settle();
    context.shell.openAppUrl(HANDS_FREE_SPEAK_LINK);
    expect(context.navigate).toHaveBeenCalledWith('/lab/voice?listen=widget');
  });

  it('also when the link started the app, and counts the open event of that start once', async () => {
    const context = setup(HANDS_FREE_SPEAK_LINK);
    context.start();
    context.shell.openAppUrl(HANDS_FREE_SPEAK_LINK);
    await settle();
    expect(context.navigate).toHaveBeenCalledTimes(1);
  });

  it('does not follow the launch link again after a reload of the web view', async () => {
    const context = setup(HANDS_FREE_SPEAK_LINK);
    const stop = context.start();
    await settle();
    expect(context.navigate).toHaveBeenCalledTimes(1);
    stop();
    // The same web view loads again: launchUrl still answers the widget's link.
    context.tick(60_000);
    context.start();
    await settle();
    expect(context.navigate).toHaveBeenCalledTimes(1);
  });

  it('does not follow a launch link iOS kept from an earlier open event either', async () => {
    const context = setup();
    const stop = context.start();
    await settle();
    context.shell.openAppUrl(HANDS_FREE_SPEAK_LINK);
    stop();
    context.shell.launch = HANDS_FREE_SPEAK_LINK;
    context.tick(60_000);
    context.start();
    await settle();
    expect(context.navigate).toHaveBeenCalledTimes(1);
  });

  it('follows each later tap', async () => {
    const context = setup();
    context.start();
    await settle();
    context.shell.openAppUrl(HANDS_FREE_SPEAK_LINK);
    context.tick(SAME_TAP_MS);
    context.shell.openAppUrl(`${HANDS_FREE_SPEAK_LINK}?from=widget`);
    expect(context.navigate).toHaveBeenCalledTimes(2);
  });

  it('ignores other links, and stops listening when stopped', async () => {
    const context = setup();
    const stop = context.start();
    await settle();
    context.shell.openAppUrl('app.lotties.app://siri/settings');
    context.shell.openAppUrl('app.lotties.app://auth/callback?code=1&state=2');
    context.shell.openAppUrl('app.lotties.app://handsfree/speakx');
    expect(context.navigate).not.toHaveBeenCalled();
    stop();
    expect(context.shell.listenerCount()).toBe(0);
  });

  it('does nothing in a build without the hands-free page', async () => {
    const shell = fakeNativeShell();
    shell.launch = HANDS_FREE_SPEAK_LINK;
    const navigate = vi.fn();
    followHandsFreeSpeakLink(shell, { navigate });
    await settle();
    shell.openAppUrl(HANDS_FREE_SPEAK_LINK);
    expect(navigate).not.toHaveBeenCalled();
    expect(shell.listenerCount()).toBe(0);
  });
});
