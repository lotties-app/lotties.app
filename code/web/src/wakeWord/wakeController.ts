import type { BabyRoutineDb } from '../db/database';
import { wakeLanguageData } from '../handsFree/wakeLanguage';
import { WAKE_LANGUAGES, wakeModelPathFor, type WakeLanguage } from '../handsFree/wakeConfig';
import { snapshotPhrasesFrom, type WakeSnapshotPhrases } from '../handsFree/wakeSnapshot';
import type { NativeShell } from '../platform/nativeShell';
import {
  isWakeQueuePlatform,
  WakeError,
  type WakeDiagnostic,
  type WakeLastStop,
  type WakeModelStatus,
  type WakePermissions,
  type WakeStatus,
  type WakeStopReason,
  type WakeWordPlatform,
} from '../platform/wakeWordTypes';
import { wakeErrorCode } from '../platform/wakeWord';
import { phraseCountsOf, usablePhrases, type PhraseCounts } from '../voice/phrases/phraseCache';
import { withPhraseGrammar } from '../voice/phrases/phraseGrammar';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import {
  closeWakeAccount,
  IosQueueHost,
  reopenWakeAccount,
  writeConsentBlockedSnapshot,
} from './iosQueueHost';
import { coreBundleId } from './core/coreBundle';
import { phaseHoldsMicrophone } from './wakeActivity';
import { EMPTY_CYCLE_LOG, readCycleLog, type WakeCycleLog } from './wakeCycles';
import { WakeHost, wakeAccountKey, type WakeAppState } from './wakeHost';
import { WakeMeasure, type WakeMeasureOptions } from './wakeMeasure';
import { deleteWakeReportFiles } from './wakeReportShare';
import {
  clearWakeSettings,
  readWakeSettings,
  writeWakeSettings,
  type WakeSettings,
} from './wakeSettings';

/*
 * What the screens of the wake word mode read and do (docs/design/51-wake-word.md section 9), around one WakeHost per
 * signed-in account: the service's status, permissions, each language's model download, the last start error and how
 * listening ended while the app was closed. One instance, made by HandsFreeWakeHost in the shell and read by Settings
 * and the status line through `useWakeController` (memory only). On iOS (design 51 section 17) it also owns the queue
 * host (iosQueueHost.ts: the snapshot native plans on and the drain of native's queue) and counts the commands a drain
 * listed as not written, for the notice.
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
  /** iOS: commands the drains listed (not written) since the person last saw the notice; 0 when none. */
  lockedNotice: number;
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
  lockedNotice: 0,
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
  /**
   * The voice phrases this phone kept for a language (docs/design/53-voice-synonym-catalog.md sections 5.2 and 5.3);
   * `refresh`: ask the server first (the start of a session). Android: the page parses with them. iOS: the snapshot
   * carries them to the core. Absent: none, so the grammar and the parser are the ones without the feature.
   */
  phrases?: (language: WakeLanguage, refresh: boolean) => Promise<AppliedPhrases | null>;
  /** Tests: the measurement's clock and timers. */
  measure?: Omit<WakeMeasureOptions, 'owner'>;
  /** iOS: the app's resume and pause (the queue host drains and writes the snapshot on them). */
  shell?: Pick<NativeShell, 'onResume' | 'onPause'>;
  /** Tests: the iOS queue host's clock, debounce and visibility. */
  queue?: { now?: () => number; debounceMs?: number; visible?: () => boolean };
}

export class WakeController {
  readonly accountKey: string;
  /** The guided wake test and the soak counters of this account (design 51 sections 6.3 to 6.5). */
  readonly measure: WakeMeasure;
  /** The iOS platform (queue, snapshot, bundled models, no notification): the screens differ a little. */
  readonly ios: boolean;
  private readonly o: WakeControllerOptions;
  private readonly host: WakeHost;
  /** iOS only (design 51 section 17): the snapshot and the drain of native's queue. */
  private readonly queue: IosQueueHost | null;
  private view: WakeView = EMPTY;
  private readonly listeners = new Set<() => void>();
  /** Disposed: never mounted or armed again (a mount still running stops where it is). */
  private disposed = false;
  /** Turning the mode off: the rows a last drain lists are deleted with it, so no notice for them. */
  private leaving = false;

  constructor(options: WakeControllerOptions) {
    this.o = options;
    this.accountKey = wakeAccountKey(options.db.name);
    const { platform } = options;
    this.ios = isWakeQueuePlatform(platform);
    this.queue = isWakeQueuePlatform(platform)
      ? new IosQueueHost({
          platform,
          db: options.db,
          accountKey: this.accountKey,
          app: options.app,
          shell: options.shell,
          ...options.queue,
          onDrained: ({ listed }) => {
            if (listed > 0 && !this.leaving) {
              this.set({ lockedNotice: this.view.lockedNotice + listed });
            }
          },
          onResume: () => void this.resumeIfPauseOver(),
          stopSession: (reason) => this.stopRunning(reason),
          phrases: async () => (await this.snapshotPhrases()).member,
        })
      : null;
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
      // The page parses utterances on Android only; on iOS the core reads the phrases from the snapshot.
      ...(!this.ios && this.phraseSource()
        ? { phrases: (language) => this.readPhrases(language, false) }
        : {}),
    });
  }

  /** Where the voice phrases come from (both platforms: Android parses with them, iOS writes them into the snapshot). */
  private phraseSource(): WakeControllerOptions['phrases'] | null {
    return this.o.phrases ?? null;
  }

  /**
   * iOS (design 53 section 5.3): the snapshot's voice phrases, the entries kept in each wake language (one version,
   * named with this page's core bundle), and the lists they come from. Never rejects.
   */
  private async snapshotPhrases(): Promise<{
    member: WakeSnapshotPhrases | null;
    lists: Partial<Record<WakeLanguage, AppliedPhrases | null>>;
  }> {
    const lists: Partial<Record<WakeLanguage, AppliedPhrases | null>> = {};
    if (!this.phraseSource()) return { member: null, lists };
    for (const language of WAKE_LANGUAGES)
      lists[language] = await this.readPhrases(language, false);
    return { member: snapshotPhrasesFrom(Object.values(lists), coreBundleId()), lists };
  }

  /** The voice phrases of `language` (null without a source, a copy or on a failure). Never rejects. */
  private async readPhrases(
    language: WakeLanguage,
    refresh: boolean,
  ): Promise<AppliedPhrases | null> {
    const source = this.phraseSource();
    return source ? source(language, refresh).catch(() => null) : null;
  }

  /** The voice phrases of the running (or last) session, as counts for the wake report; null when none were read. */
  phraseCounts(): PhraseCounts | null {
    const list = this.host.sessionPhraseList();
    return list ? phraseCountsOf(list) : null;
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
    if (this.disposed) return;
    const status = await this.o.platform.status();
    if (!status.available || this.disposed) return;
    this.set({ available: true, models: { ...status.models } });
    // A report file a share left behind when the app ended (wakeReportShare.ts).
    void deleteWakeReportFiles();
    await this.host.mount();
    if (this.disposed) return;
    await this.refreshPermissions();
    if (this.disposed) return;
    // iOS (D4): other accounts' folders go, then the queue is drained and the snapshot written.
    await this.queue?.mount();
  }

  /**
   * Stops this account's session if native says one holds the microphone (a fresh status, not the last event: the
   * page may not have heard of a session started before it mounted). Never rejects.
   */
  private async stopRunning(reason: WakeStopReason): Promise<void> {
    const status = await this.o.platform.status().catch(() => null);
    if (!status || status.accountKey !== this.accountKey) return;
    if (!phaseHoldsMicrophone(status.phase)) return;
    await this.o.platform.stop(reason).catch(() => undefined);
  }

  /**
   * The shell went away for good and the session must not go on (design 51 G1 and M5), called after `dispose`:
   * - `consent_required`: listening stops and, on iOS, the snapshot on disk becomes the blocked one; queued entries
   *   stay and wait until the consent is current and the shell mounts again (D4);
   * - `signed_out` (the session ended, a token was refused): listening stops; the folder, the queue and the models stay
   *   for the next sign-in of the same account.
   * Never rejects.
   */
  async leave(reason: 'consent_required' | 'signed_out'): Promise<void> {
    await this.stopRunning(reason);
    if (reason === 'consent_required' && isWakeQueuePlatform(this.o.platform)) {
      await writeConsentBlockedSnapshot(this.o.platform, this.o.db, this.accountKey);
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.queue?.dispose();
    await this.host.dispose();
    this.measure.dispose();
    this.listeners.clear();
  }

  /** The selected baby, the consent, the role or the units changed (iOS: the snapshot follows). */
  appChanged(): void {
    this.queue?.changed();
  }

  /**
   * A fresh read of the wake recogniser's counters (iOS, design 51 17.10), for the diagnostic line: null when the
   * service sends none, the call fails or the status is of another account. Never rejects.
   */
  async readDiagnostic(): Promise<WakeDiagnostic | null> {
    const status = await this.o.platform.status().catch(() => null);
    if (!status || status.accountKey !== this.accountKey) return null;
    return status.diagnostic ?? null;
  }

  /**
   * The iPhone wake test build's cycle log of this account (design 51 17.11), for the wake report only: null where
   * the platform has none (Android), empty when native kept none or the call failed. Never rejects.
   */
  async readCycles(): Promise<WakeCycleLog | null> {
    const platform = this.o.platform;
    if (!isWakeQueuePlatform(platform)) return null;
    try {
      return readCycleLog(await platform.readCycles(this.accountKey), this.accountKey);
    } catch {
      return EMPTY_CYCLE_LOG;
    }
  }

  /**
   * Ends the guided wake test (its End, its last prompt done, or the lab left: F3) and stops the listen-only session it
   * started itself, so normal listening is never left silently listen-only. Never rejects.
   */
  async endGuided(): Promise<void> {
    const owned = this.measure.endGuided();
    if (owned && this.running()) await this.stop('user');
  }

  async refreshPermissions(): Promise<void> {
    const permissions = await this.o.platform.permissions().catch(() => null);
    if (permissions) this.set({ permissions });
  }

  /** The explainer was accepted (both boxes ticked): record the consent, then ask for the permissions. */
  async optIn(): Promise<void> {
    this.saveSettings({ optedIn: true });
    reopenWakeAccount(this.accountKey);
    this.o.recordConsent(true);
    await this.requestPermissions();
    // iOS: the snapshot exists before the first start.
    await this.queue?.writeSnapshotNow();
  }

  /**
   * Stops listening and deletes every model on this phone; records the consent as off. iOS (D4): the session stops
   * first (`opted_out`: nothing can be queued after), then the queue is drained (with a current consent), then no
   * snapshot can be written any more, this account's folder goes and the choices on this phone with it. The rows that
   * drain lists go too, so they raise no notice.
   */
  async optOut(): Promise<void> {
    const wasIn = this.settings().optedIn;
    this.leaving = true;
    try {
      await this.queue?.settle('opted_out');
      this.saveSettings({ optedIn: false });
      if (wasIn) this.o.recordConsent(false);
      // Leaving the mode forgets its measurements on this phone (the guided runs and the soak counters).
      this.measure.forgetAll();
      await this.o.platform.deleteModel().catch(() => undefined);
      if (isWakeQueuePlatform(this.o.platform)) {
        await closeWakeAccount(this.accountKey);
        await this.o.platform.clearAccount(this.accountKey).catch(() => undefined);
        clearWakeSettings();
        this.set({ lockedNotice: 0 });
      }
    } finally {
      this.leaving = false;
    }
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
   * wake test starts it with `listenOnly: true` whatever the choice is: it never logs and never speaks. iOS: the
   * snapshot is written first (native plans every command on it); the models are part of the app.
   */
  async start(override: { listenOnly?: true } = {}): Promise<boolean> {
    const language = this.sessionLanguage();
    const settings = this.settings();
    const listenOnly = override.listenOnly ?? (this.ios ? false : settings.listenOnly);
    if (!language || !settings.optedIn || (!this.ios && wakeModelPathFor(language) === null)) {
      this.set({ startProblem: 'invalid' });
      return false;
    }
    const data = wakeLanguageData(language);
    this.set({ starting: true, startProblem: null, stopNotice: null });
    try {
      // One list for the whole session: the grammar is built from it and the page parses with it (design 53 5.2).
      let phrases = await this.readPhrases(data.language, true);
      if (this.queue) {
        // iOS (5.3): the snapshot carries the same list the grammar is built from, so native's `wakeData` (the core's
        // grammar) and the page's `extra` name one version; the core parses with the snapshot's.
        const read = await this.snapshotPhrases();
        phrases = read.member === null ? null : (read.lists[data.language] ?? null);
        if (phrases !== null && phrases.version !== read.member?.version) phrases = null;
        await this.queue.writeSnapshotNow(read.member);
      }
      const status = await this.host.start({
        language: data.language,
        locale: data.recognizerTag,
        limitHours: settings.limitHours,
        night: settings.night,
        listenOnly,
        commandEngine: 'auto',
        commandGrammar: withPhraseGrammar(data.commandGrammar, usablePhrases(phrases)),
        // iOS only (design 51 T11): Android's service has no Live Activity and never gets the option.
        ...(this.ios ? { beepOnWake: settings.beepOnWake } : {}),
      });
      if (status.sessionId !== null)
        this.host.setSessionPhrases(status.sessionId, data.language, phrases);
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

  /** The person's pause; native's answer, null when the call failed (never rejects). */
  async pause(): Promise<WakeStatus | null> {
    return this.o.platform.pause().catch(() => null);
  }

  /** The end of the person's pause; native's answer, null when the call failed (never rejects). */
  async resume(): Promise<WakeStatus | null> {
    return this.o.platform.resume().catch(() => null);
  }

  /** Native's status now, asked rather than the last event (the widget's Speak, wakeLoan.ts); null on a failure. */
  async readStatus(): Promise<WakeStatus | null> {
    return this.o.platform.status().catch(() => null);
  }

  /** iOS (D8): the app opened after a `user` pause ended: listening comes back (native does it too; idempotent). */
  private async resumeIfPauseOver(): Promise<void> {
    const status = this.view.status;
    if (!status || status.accountKey !== this.accountKey) return;
    if (status.phase !== 'paused' || status.reason !== 'user') return;
    if (status.pausedUntil !== null && status.pausedUntil <= Date.now()) await this.resume();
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

  /** The person saw (or closed) the "not logged" notice. */
  dismissLockedNotice(): void {
    if (this.view.lockedNotice !== 0) this.set({ lockedNotice: 0 });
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
