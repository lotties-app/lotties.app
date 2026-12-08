import { liveQuery } from 'dexie';
import type { BabyRoutineDb } from '../db/database';
import { subscribeLastWrite } from '../handsFree/lastWrite';
import { buildWakeSnapshot, type WakeSnapshotPhrases } from '../handsFree/wakeSnapshot';
import type { NativeShell } from '../platform/nativeShell';
import type { WakeQueuePlatform, WakeStopReason } from '../platform/wakeWordTypes';
import { subscribeTimeBottles } from '../presets/timeBottlesStorage';
import { drainWakeQueue, type DrainResult } from './queueDrain';
import type { WakeAppState } from './wakeHost';
import { readWakeSettings, subscribeWakeSettings } from './wakeSettings';

/*
 * The page side of the iOS queue (docs/design/51-wake-word.md section 17, D4 and D5), one per signed-in account while
 * the shell is mounted (WakeController makes it when the platform is the iOS one):
 * - the snapshot file native plans on (handsFree/wakeSnapshot.ts, read-only): written at mount, before a start, when the
 *   page is hidden (at once), and 300 ms after the selected baby's events, types or formulas, the baby, the units, the
 *   consent, the role, the undo slot, "Time bottle feedings" or the policy change; it carries the voice phrases this
 *   phone kept (docs/design/53-voice-synonym-catalog.md section 5.3, the `phrases` option); only while the mode is on for this
 *   account, and never once the account's folder is being deleted (`closeWakeAccount`): a write is checked again after
 *   it is built, so none can follow `wakeClearAccount`;
 * - the drain (queueDrain.ts, the runner's only iOS caller): at mount, on a queue event while the page is visible, when
 *   the page becomes visible, on `pageshow` and when the app resumes; only with a current core consent; each drain is
 *   followed by a snapshot (the log changed);
 * - at mount, every other account's folder goes (`clearOthers`: an account switch);
 * - `settleWakeQueue()` for sign-out (and `settle()` for opt-out): nothing may be queued after the last drain, so the
 *   session of this account stops first, then a drain in flight is awaited, then a fresh drain runs (with a current
 *   consent); only then are the unsynced changes counted or the folder deleted.
 * A disposed host never comes back: a mount still running when it is disposed stops where it is.
 * Nothing heard reaches the page: the queue holds parsed commands only.
 */

/** A burst of changes (a sync pull, a drain, quick edits) makes one snapshot write. */
export const WAKE_SNAPSHOT_DEBOUNCE_MS = 300;

export interface IosQueueHostOptions {
  platform: WakeQueuePlatform;
  db: BabyRoutineDb;
  accountKey: string;
  app: () => WakeAppState;
  /** The app's resume and pause (Capacitor appStateChange); absent in tests that do not need them. */
  shell?: Pick<NativeShell, 'onResume' | 'onPause'>;
  /** After each drain that read the queue (counts of written and listed entries). */
  onDrained?: (result: DrainResult) => void;
  /** The app came back to the foreground (the controller resumes a `user` pause that is over). */
  onResume?: () => void;
  /** Stops this account's running session (settle: nothing is queued after the last drain). */
  stopSession?: (reason: WakeStopReason) => Promise<void>;
  /**
   * The voice phrases the snapshot carries (docs/design/53-voice-synonym-catalog.md section 5.3), read at every write;
   * absent, null or a failure: the snapshot without them.
   */
  phrases?: () => Promise<WakeSnapshotPhrases | null>;
  /** Tests: the clock, the debounce and the page's visibility. */
  now?: () => number;
  debounceMs?: number;
  visible?: () => boolean;
}

/** The mounted host's settle (one account at a time), and whose options it belongs to. */
interface ActiveHost {
  owner: IosQueueHostOptions;
  accountKey: string;
  settle: (reason: WakeStopReason) => Promise<void>;
  writes: () => Promise<void>;
}

let active: ActiveHost | null = null;
let lastSettle: Promise<unknown> = Promise.resolve();
/** Accounts whose folder is being (or was) deleted: no snapshot is written for them until they open again. */
const closed = new Set<string>();

/**
 * Sign-out (session/useSignOut.ts) and an ended session (auth/useEndedSessionUnsynced.ts) call this before counting
 * the unsynced changes: the mounted host stops its account's session (`reason`, default `user`: the person's own tap
 * stopped it, a quiet stop with no notice), waits for a drain in flight and drains again (only with a current consent);
 * without a mounted host a drain in flight is awaited. Never rejects.
 */
export async function settleWakeQueue(reason: WakeStopReason = 'user'): Promise<void> {
  try {
    await (active ? active.settle(reason) : lastSettle);
  } catch {
    // Nothing is lost: the entries stay queued for the next drain.
  }
}

/**
 * Before `wakeClearAccount(accountKey)` (opt-out, sign-out): no snapshot of that account is written any more, and a
 * write already under way finishes (or gives up) first. Never rejects.
 */
export async function closeWakeAccount(accountKey: string): Promise<void> {
  closed.add(accountKey);
  if (active?.accountKey === accountKey) await active.writes().catch(() => undefined);
}

/**
 * The core consent is no longer current (design 51 D4, G1): the snapshot on disk becomes the blocked one
 * (`consent_required`, no slice), so nothing of the baby stays there for the core. Only while the mode is on and the
 * folder is not being deleted. Never rejects.
 */
export async function writeConsentBlockedSnapshot(
  platform: WakeQueuePlatform,
  db: BabyRoutineDb,
  accountKey: string,
  nowMs: number = Date.now(),
): Promise<void> {
  const settings = readWakeSettings(accountKey);
  if (!settings.optedIn || closed.has(accountKey)) return;
  try {
    const snapshot = await buildWakeSnapshot(db, {
      accountKey,
      baby: null,
      consentOk: false,
      units: 'metric',
      confirmEveryWrite: settings.confirmEveryWrite,
      nowMs,
    });
    if (closed.has(accountKey)) return;
    await platform.writeSnapshot(accountKey, snapshot);
  } catch {
    // Best effort: the session is stopped anyway.
  }
}

/** The account opted in again, or mounted again after a sign-in: its snapshot may be written again. */
export function reopenWakeAccount(accountKey: string): void {
  closed.delete(accountKey);
}

export class IosQueueHost {
  private readonly o: IosQueueHostOptions;
  private alive = false;
  private disposed = false;
  private readonly stops: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private draining: Promise<DrainResult | null> | null = null;
  /** A drain was asked for while the consent was not current: run it once it is. */
  private deferred = false;
  private writing: Promise<void> = Promise.resolve();

  constructor(options: IosQueueHostOptions) {
    this.o = options;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  private visible(): boolean {
    return this.o.visible?.() ?? document.visibilityState === 'visible';
  }

  private optedIn(): boolean {
    return readWakeSettings(this.o.accountKey).optedIn;
  }

  /** Mount (D4): other accounts' folders go, then drain and write the snapshot; the triggers start. Once only. */
  async mount(): Promise<void> {
    if (this.alive || this.disposed) return;
    this.alive = true;
    const { platform, accountKey, db } = this.o;
    reopenWakeAccount(accountKey);
    await platform.clearOthers(accountKey).catch(() => undefined);
    // Disposed meanwhile (StrictMode, the shell left): nothing is armed.
    if (!this.alive) return;
    this.listen(db);
    active = {
      owner: this.o,
      accountKey,
      settle: (reason) => this.settle(reason),
      writes: () => this.writing,
    };
    await this.drain();
    await this.writeSnapshotNow();
  }

  private listen(db: BabyRoutineDb): void {
    const { platform, accountKey, shell } = this.o;
    this.stops.push(
      platform.onQueue((change) => {
        if (change.accountKey === accountKey && this.visible()) void this.drain();
      }),
    );
    // The live query only says "something changed"; the snapshot is built outside of it.
    const subscription = liveQuery(() =>
      Promise.all([
        db.events.count(),
        db.eventTypes.count(),
        db.formulas.count(),
        db.babies.count(),
        // A prescription or a medicine changes the medicine list and its revisions (design 51 section 18.7).
        db.prescriptions.count(),
        db.medications.count(),
      ]),
    ).subscribe({ next: () => this.changed(), error: () => undefined });
    this.stops.push(() => subscription.unsubscribe());
    this.stops.push(subscribeLastWrite(() => this.changed()));
    this.stops.push(subscribeWakeSettings(() => this.changed()));
    this.stops.push(subscribeTimeBottles(() => this.changed()));
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void this.drain();
      else void this.writeSnapshotNow();
    };
    const onShow = () => void this.drain();
    const onHide = () => void this.writeSnapshotNow();
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pageshow', onShow);
    window.addEventListener('pagehide', onHide);
    this.stops.push(() => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pageshow', onShow);
      window.removeEventListener('pagehide', onHide);
    });
    if (shell) {
      // A shell whose plugin cannot be listened to gives no trigger; visibility and pageshow still work.
      const none = () => () => undefined;
      const resume = shell
        .onResume(() => {
          this.o.onResume?.();
          void this.drain();
        })
        .catch(none);
      const pause = shell.onPause(() => void this.writeSnapshotNow()).catch(none);
      this.stops.push(() => void resume.then((stop) => stop()));
      this.stops.push(() => void pause.then((stop) => stop()));
    }
  }

  /** For good: a disposed host is never mounted or armed again. */
  dispose(): void {
    this.alive = false;
    this.disposed = true;
    if (active?.owner === this.o) active = null;
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    for (const stop of this.stops.splice(0)) stop();
  }

  /** Something the snapshot holds changed: rewrite it after the debounce (and run a drain waiting for the consent). */
  changed(): void {
    if (!this.alive) return;
    if (this.deferred && this.o.app().consentOk) void this.drain();
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.writeSnapshotNow();
    }, this.o.debounceMs ?? WAKE_SNAPSHOT_DEBOUNCE_MS);
  }

  /** Whether a snapshot of this account may be written now. */
  private mayWrite(): boolean {
    return this.alive && this.optedIn() && !closed.has(this.o.accountKey);
  }

  /**
   * Writes this account's snapshot now (only while the mode is on); writes never overlap. Never rejects. `phrases`: the
   * voice phrases to carry (a start passes the list its grammar is built from); absent: read them (`phrases` option).
   */
  writeSnapshotNow(phrases?: WakeSnapshotPhrases | null): Promise<void> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const next = this.writing.then(async () => {
      if (!this.mayWrite()) return;
      const { db, platform, accountKey } = this.o;
      const app = this.o.app();
      const carried =
        phrases !== undefined
          ? phrases
          : await (this.o.phrases?.() ?? Promise.resolve(null)).catch(() => null);
      const snapshot = await buildWakeSnapshot(db, {
        accountKey,
        baby: app.baby,
        consentOk: app.consentOk,
        units: app.units,
        confirmEveryWrite: readWakeSettings(accountKey).confirmEveryWrite,
        nowMs: this.now(),
        phrases: carried,
      });
      // Checked again after the build: signed out, turned off, unmounted or the folder being deleted meanwhile.
      if (!this.mayWrite()) return;
      await platform.writeSnapshot(accountKey, snapshot);
    });
    this.writing = next.catch(() => undefined);
    return this.writing;
  }

  /**
   * Drains this account's queue (only with a current core consent), then rewrites the snapshot. One at a time: a
   * call during a drain returns that drain. Resolves with the counts, or null when nothing was drained.
   */
  drain(): Promise<DrainResult | null> {
    if (!this.alive) return Promise.resolve(null);
    if (!this.o.app().consentOk) {
      this.deferred = true;
      return Promise.resolve(null);
    }
    if (this.draining) return this.draining;
    this.deferred = false;
    const { db, platform, accountKey } = this.o;
    const run = (async () => {
      try {
        const result = await drainWakeQueue(db, platform, accountKey, this.o.app().units, {
          now: () => this.now(),
        });
        this.o.onDrained?.(result);
        if (result.written > 0 || result.listed > 0) await this.writeSnapshotNow();
        return result;
      } catch {
        // Reading or acknowledging through the bridge failed: the entries stay queued.
        return null;
      } finally {
        this.draining = null;
      }
    })();
    this.draining = run;
    lastSettle = run;
    return run;
  }

  /**
   * Sign-out and opt-out (design 51 D4): the session stops first (nothing can be queued after this), a drain in flight
   * finishes, then a fresh drain reads the whole queue (only with a current consent).
   */
  async settle(reason: WakeStopReason = 'user'): Promise<void> {
    await this.o.stopSession?.(reason).catch(() => undefined);
    await (this.draining ?? Promise.resolve());
    if (this.o.app().consentOk) await this.drain();
  }

  /** The snapshot writes under way have finished. */
  writes(): Promise<void> {
    return this.writing;
  }
}
