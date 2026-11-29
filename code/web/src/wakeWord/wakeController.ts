import type { BabyRoutineDb } from '../db/database';
import { wakeLanguageData } from '../handsFree/wakeLanguage';
import { wakeModelPathFor, type WakeLanguage } from '../handsFree/wakeConfig';
import {
  WakeError,
  type WakeLastStop,
  type WakeModelStatus,
  type WakePermissions,
  type WakeStatus,
  type WakeStopReason,
  type WakeWordPlatform,
} from '../platform/wakeWordTypes';
import { wakeErrorCode } from '../platform/wakeWord';
import { phaseHoldsMicrophone } from './wakeActivity';
import { WakeHost, wakeAccountKey, type WakeAppState } from './wakeHost';
import { WakeMeasure, type WakeMeasureOptions } from './wakeMeasure';
import { deleteWakeReportFiles } from './wakeReportShare';
import { readWakeSettings, writeWakeSettings, type WakeSettings } from './wakeSettings';

/*
 * What the screens of the wake word mode read and do (docs/design/51-wake-word.md section 9), around one WakeHost per
 * signed-in account: the service's status, permissions, each language's model download, the last start error and how
 * listening ended while the app was closed. One instance, made by HandsFreeWakeHost in the shell and read by Settings
 * and the status line through `useWakeController` (memory only).
 */

export type WakeStartProblem = WakeError['code'];

export interface WakeView {
  /** The plugin answered: this build and phone have the service. */
  available: boolean;
  status: WakeStatus | null;
  permissions: WakePermissions | null;
  /** The latest progress per language (from the status, then the download's events). */
  models: Partial<Record<WakeLanguage, WakeModelStatus>>;
  /** A download is being asked for (until it resolves). */
  downloading: WakeLanguage | null;
  /** The last download call failed with `busy`. */
  downloadBusy: boolean;
  startProblem: WakeStartProblem | null;
  starting: boolean;
  lastStop: WakeLastStop | null;
  /** A stop the person has not seen yet (shown in the status line until dismissed). */
  stopNotice: WakeStatus | null;
}

const EMPTY: WakeView = {
  available: false,
  status: null,
  permissions: null,
  models: {},
  downloading: null,
  downloadBusy: false,
  startProblem: null,
  starting: false,
  lastStop: null,
  stopNotice: null,
};

/** Stops the person caused herself, or that the page asked for: no notice needed. */
const QUIET_STOPS: ReadonlySet<string> = new Set<WakeStopReason>([
  'user',
  'opted_out',
  'signed_out',
  'account_switch',
]);

export interface WakeControllerOptions {
  platform: WakeWordPlatform;
  db: BabyRoutineDb;
  app: () => WakeAppState;
  /** The origin the model is downloaded from (the Lotties web origin, https). */
  modelOrigin: string;
  /** The wake language of the app's language right now (null: none). */
  appLanguage: () => WakeLanguage | null;
  /** Records the optional consent `wake_word` (design 51 section 7). */
  recordConsent: (granted: boolean) => void;
  /** Tests: the measurement's clock and timers. */
  measure?: Omit<WakeMeasureOptions, 'owner'>;
}

export class WakeController {
  readonly accountKey: string;
  /** The guided wake test and the soak counters of this account (design 51 sections 6.3 to 6.5). */
  readonly measure: WakeMeasure;
  private readonly o: WakeControllerOptions;
  private readonly host: WakeHost;
  private view: WakeView = EMPTY;
  private readonly listeners = new Set<() => void>();

  constructor(options: WakeControllerOptions) {
    this.o = options;
    this.accountKey = wakeAccountKey(options.db.name);
    this.measure = new WakeMeasure({ ...options.measure, owner: this.accountKey });
    this.host = new WakeHost({
      platform: options.platform,
      db: options.db,
      accountKey: this.accountKey,
      app: options.app,
      onStatus: (status) => {
        this.measure.status(status);
        this.onStatus(status);
      },
      onModelProgress: (progress) =>
        this.set({ models: { ...this.view.models, [progress.language]: progress } }),
      onLastStop: (lastStop) => {
        this.measure.lastStop(lastStop);
        this.set({ lastStop });
      },
      onListenOnly: (utterance) => this.measure.utterance(utterance, options.app().units),
    });
  }

  private set(patch: Partial<WakeView>): void {
    this.view = { ...this.view, ...patch };
    for (const listener of this.listeners) listener();
  }

  snapshot = (): WakeView => this.view;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  settings(): WakeSettings {
    return readWakeSettings(this.accountKey);
  }

  saveSettings(patch: Partial<WakeSettings>): void {
    writeWakeSettings(this.accountKey, { ...this.settings(), ...patch });
  }

  /** The language a session started now would run in. */
  sessionLanguage(): WakeLanguage | null {
    const choice = this.settings().language;
    return choice === 'app' ? this.o.appLanguage() : choice;
  }

  private onStatus(status: WakeStatus): void {
    const models = { ...this.view.models, ...status.models };
    const notice =
      status.phase === 'stopped' && status.reason !== null && !QUIET_STOPS.has(status.reason)
        ? status
        : this.view.stopNotice;
    this.set({ status, models, stopNotice: phaseHoldsMicrophone(status.phase) ? null : notice });
  }

  async mount(): Promise<void> {
    const status = await this.o.platform.status();
    if (!status.available) return;
    this.set({ available: true, models: { ...status.models } });
    // A report file a share left behind when the app ended (wakeReportShare.ts).
    void deleteWakeReportFiles();
    await this.host.mount();
    await this.refreshPermissions();
  }

  async dispose(): Promise<void> {
    await this.host.dispose();
    this.measure.dispose();
    this.listeners.clear();
  }

  async refreshPermissions(): Promise<void> {
    const permissions = await this.o.platform.permissions().catch(() => null);
    if (permissions) this.set({ permissions });
  }

  /** The explainer was accepted (both boxes ticked): record the consent, then ask for the permissions. */
  async optIn(): Promise<void> {
    this.saveSettings({ optedIn: true });
    this.o.recordConsent(true);
    await this.requestPermissions();
  }

  /** Stops listening and deletes every model on this phone; records the consent as off. */
  async optOut(): Promise<void> {
    const wasIn = this.settings().optedIn;
    this.saveSettings({ optedIn: false });
    if (wasIn) this.o.recordConsent(false);
    // Leaving the mode forgets its measurements on this phone (the guided runs and the soak counters).
    this.measure.forgetAll();
    await this.o.platform.deleteModel().catch(() => undefined);
  }

  async requestPermissions(): Promise<void> {
    const permissions = await this.o.platform.requestPermissions().catch(() => null);
    if (permissions) this.set({ permissions });
  }

  async prepareModel(language: WakeLanguage): Promise<void> {
    if (this.view.downloading) return;
    this.set({ downloading: language, downloadBusy: false });
    try {
      const status = await this.o.platform.prepareModel(this.o.modelOrigin, language);
      this.set({ models: { ...this.view.models, [language]: status } });
    } catch (error) {
      if (wakeErrorCode(error) === 'busy') this.set({ downloadBusy: true });
      const status = await this.o.platform.status().catch(() => null);
      if (status) this.set({ models: { ...this.view.models, ...status.models } });
    } finally {
      this.set({ downloading: null });
    }
  }

  async deleteModel(language: WakeLanguage): Promise<void> {
    await this.o.platform.deleteModel(language).catch(() => undefined);
    const status = await this.o.platform.status().catch(() => null);
    if (status) this.set({ models: { ...this.view.models, ...status.models } });
  }

  /**
   * Step 3 of the contract, from a tap: the language's data, the person's choices, `commandEngine: auto`. The guided
   * wake test starts it with `listenOnly: true` whatever the choice is: it never logs and never speaks.
   */
  async start(override: { listenOnly?: true } = {}): Promise<boolean> {
    const language = this.sessionLanguage();
    const settings = this.settings();
    const listenOnly = override.listenOnly ?? settings.listenOnly;
    if (!language || !settings.optedIn || wakeModelPathFor(language) === null) {
      this.set({ startProblem: 'invalid' });
      return false;
    }
    const data = wakeLanguageData(language);
    this.set({ starting: true, startProblem: null, stopNotice: null });
    try {
      await this.host.start({
        language: data.language,
        locale: data.recognizerTag,
        limitHours: settings.limitHours,
        night: settings.night,
        listenOnly,
        commandEngine: 'auto',
        commandGrammar: data.commandGrammar,
      });
      return true;
    } catch (error) {
      const code = wakeErrorCode(error);
      this.measure.startError(code, listenOnly);
      this.set({ startProblem: code });
      return false;
    } finally {
      this.set({ starting: false });
    }
  }

  async pause(): Promise<void> {
    await this.o.platform.pause().catch(() => undefined);
  }

  async resume(): Promise<void> {
    await this.o.platform.resume().catch(() => undefined);
  }

  /** The person's Stop, or a stop the app calls for (consent lost, a role that cannot log, the language changed). */
  async stop(reason: WakeStopReason = 'user'): Promise<void> {
    await this.host.stop(reason).catch(() => undefined);
  }

  /** Whether a session of this account holds the microphone now. */
  running(): boolean {
    const status = this.view.status;
    return (
      status !== null && status.accountKey === this.accountKey && phaseHoldsMicrophone(status.phase)
    );
  }

  dismissNotices(): void {
    this.set({ stopNotice: null, lastStop: null, startProblem: null });
  }
}

/* ---- The one controller of this signed-in account (memory only). ---- */

let current: WakeController | null = null;
const registry = new Set<() => void>();

export function registerWakeController(controller: WakeController | null): void {
  current = controller;
  for (const listener of registry) listener();
}

export function currentWakeController(): WakeController | null {
  return current;
}

export function subscribeWakeController(listener: () => void): () => void {
  registry.add(listener);
  return () => registry.delete(listener);
}

/** Whether a model path exists for every wake language (a pinned model), else none is offered. */
export function modelServed(language: WakeLanguage): boolean {
  return wakeModelPathFor(language) !== null;
}
