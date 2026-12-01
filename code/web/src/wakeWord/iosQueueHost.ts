import { liveQuery } from 'dexie';
import type { BabyRoutineDb } from '../db/database';
import { subscribeLastWrite } from '../handsFree/lastWrite';
import { buildWakeSnapshot } from '../handsFree/wakeSnapshot';
import type { NativeShell } from '../platform/nativeShell';
import type { WakeQueuePlatform } from '../platform/wakeWordTypes';
import { drainWakeQueue, type DrainResult } from './queueDrain';
import type { WakeAppState } from './wakeHost';
import { readWakeSettings, subscribeWakeSettings } from './wakeSettings';

/*
 * The page side of the iOS queue (docs/design/51-wake-word.md section 17, D4 and D5), one per signed-in account while
 * the shell is mounted (WakeController makes it when the platform is the iOS one):
 * - the snapshot file native plans on (handsFree/wakeSnapshot.ts, read-only): written at mount, before a start, when the
 *   page is hidden (at once), and 300 ms after the selected baby's events, types or formulas, the baby, the units, the
 *   consent, the role, the undo slot or the policy change; only while the mode is on for this account;
 * - the drain (queueDrain.ts, the runner's only iOS caller): at mount, on a queue event while the page is visible, when
 *   the page becomes visible, on `pageshow` and when the app resumes; only with a current core consent; each drain is
 *   followed by a snapshot (the log changed);
 * - at mount, every other account's folder goes (`clearOthers`: an account switch);
 * - `settleWakeQueue()` for sign-out: drains first (with a current consent), else waits for a drain in flight, so the
 *   unsynced count includes what the drain wrote.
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
  /** Tests: the clock, the debounce and the page's visibility. */
  now?: () => number;
  debounceMs?: number;
  visible?: () => boolean;
}

/** The mounted host's settle (one account at a time), and whose options it belongs to. */
interface ActiveHost {
  owner: IosQueueHostOptions;
  settle: () => Promise<void>;
}

let active: ActiveHost | null = null;
let lastSettle: Promise<unknown> = Promise.resolve();

/**
 * Sign-out (session/useSignOut.ts) and an ended session (auth/useEndedSessionUnsynced.ts) call this before counting
 * the unsynced changes: the mounted host drains now (only with a current consent), else a drain in flight is awaited.
 * Never rejects.
 */
export async function settleWakeQueue(): Promise<void> {
  try {
    await (active ? active.settle() : lastSettle);
  } catch {
    // Nothing is lost: the entries stay queued for the next drain.
  }
}

export class IosQueueHost {
  private readonly o: IosQueueHostOptions;
  private alive = false;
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

  /** Mount (D4): other accounts' folders go, then drain and write the snapshot; the triggers start. */
  async mount(): Promise<void> {
    if (this.alive) return;
    this.alive = true;
    active = { owner: this.o, settle: () => this.settle() };
    const { platform, accountKey, db } = this.o;
    await platform.clearOthers(accountKey).catch(() => undefined);
    this.listen(db);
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
      ]),
    ).subscribe({ next: () => this.changed(), error: () => undefined });
    this.stops.push(() => subscription.unsubscribe());
    this.stops.push(subscribeLastWrite(() => this.changed()));
    this.stops.push(subscribeWakeSettings(() => this.changed()));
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

  dispose(): void {
    this.alive = false;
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

  /** Writes this account's snapshot now (only while the mode is on); writes never overlap. Never rejects. */
  writeSnapshotNow(): Promise<void> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    const next = this.writing.then(async () => {
      if (!this.alive || !this.optedIn()) return;
      const { db, platform, accountKey } = this.o;
      const app = this.o.app();
      const snapshot = await buildWakeSnapshot(db, {
        accountKey,
        baby: app.baby,
        consentOk: app.consentOk,
        units: app.units,
        confirmEveryWrite: readWakeSettings(accountKey).confirmEveryWrite,
        nowMs: this.now(),
      });
      // Signed out or unmounted meanwhile: the folder is (being) deleted, never write it back.
      if (!this.alive) return;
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

  /** Sign-out: drain now (with a current consent), else wait for a drain in flight. */
  async settle(): Promise<void> {
    if (this.o.app().consentOk) await this.drain();
    else await (this.draining ?? Promise.resolve());
  }
}
