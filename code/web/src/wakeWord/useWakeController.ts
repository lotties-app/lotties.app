import { useSyncExternalStore } from 'react';
import {
  currentWakeController,
  subscribeWakeController,
  type WakeController,
  type WakeView,
} from './wakeController';
import { readWakeSettings, subscribeWakeSettings, type WakeSettings } from './wakeSettings';

const noop = () => () => undefined;
const nothing = () => null;

/** The wake controller of this account (null until the shell's host made it, or where the mode does not exist). */
export function useWakeController(): {
  controller: WakeController | null;
  view: WakeView | null;
  settings: WakeSettings | null;
} {
  const controller = useSyncExternalStore(subscribeWakeController, currentWakeController, nothing);
  const view = useSyncExternalStore(
    controller?.subscribe ?? noop,
    controller?.snapshot ?? nothing,
    nothing,
  );
  const settings = useSyncExternalStore(
    subscribeWakeSettings,
    () => (controller ? readWakeSettings(controller.accountKey) : null),
    nothing,
  );
  return { controller, view, settings };
}
