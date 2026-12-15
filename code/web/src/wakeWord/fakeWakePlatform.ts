import type {
  WakeAnswer,
  WakeConfirmation,
  WakeHandlers,
  WakeLanguage,
  WakeLastStop,
  WakeModelStatus,
  WakePermissions,
  WakeQueueChange,
  WakeQueuePlatform,
  WakeRef,
  WakeSnapshotFile,
  WakeStartOptions,
  WakeStatus,
  WakeStopReason,
  WakeUtterance,
  WakeWordPlatform,
} from '../platform/wakeWordTypes';
import { checkStart } from '../platform/wakeWordIos';
import { WakeError } from '../platform/wakeWordTypes';
import { WAKE_FILE_VERSION, WAKE_QUEUE_FORMAT } from '../handsFree/wakeQueue';

/*
 * A wake word service in memory, for tests and the dev preview (docs/design/51-wake-word.md section 3.6): it keeps the
 * contract's rules that matter to the page (claims only before `answerBy` and only for this session and account, an
 * answer only for an id it waits for, listen-only refuses every claim, a `logged` answer only after a granted claim,
 * a refused sentence naming the wake word is left to the host's own check), and records every call. Nothing real
 * listens.
 */

const READY: WakeModelStatus = { state: 'ready', problem: null, receivedBytes: 1, totalBytes: 1 };

export interface FakeWakeOptions {
  now?: () => number;
  /** Claims answer this (after the contract's own checks); default true. */
  grantClaims?: boolean;
  /** `start` rejects with these codes first, in order (then succeeds). */
  startErrors?: WakeError['code'][];
}

export class FakeWakePlatform implements WakeWordPlatform {
  readonly calls: string[] = [];
  readonly answers: WakeAnswer[] = [];
  readonly claims: WakeRef[] = [];
  readonly stops: WakeStopReason[] = [];
  readonly starts: WakeStartOptions[] = [];
  readonly deletes: (WakeLanguage | undefined)[] = [];
  grantClaims: boolean;
  lastStopValue: WakeLastStop | null = null;
  permissionsValue: WakePermissions = { microphone: 'granted', notifications: 'granted' };
  private readonly now: () => number;
  private readonly startErrors: WakeError['code'][];
  private handlers: { handlers: WakeHandlers; accountKey: string }[] = [];
  private granted = new Set<string>();
  private waiting = new Map<string, number>();
  private serial = 0;
  state: WakeStatus = {
    available: true,
    sessionId: null,
    accountKey: null,
    language: null,
    phase: 'off',
    reason: null,
    since: null,
    sessionEndsAt: null,
    pausedUntil: null,
    listenOnly: false,
    night: false,
    commandEngine: null,
    noisy: false,
    missingWords: [],
    models: { 'pt-BR': READY, en: READY },
    speech: 'offline_voice',
    lastWake: null,
    meters: null,
  };

  constructor(options: FakeWakeOptions = {}) {
    this.now = options.now ?? (() => Date.now());
    this.grantClaims = options.grantClaims ?? true;
    this.startErrors = [...(options.startErrors ?? [])];
  }

  /** Sets the status and sends it to the listeners (filtered by account, as the plugin does). */
  emitState(patch: Partial<WakeStatus>): void {
    this.state = { ...this.state, ...patch };
    for (const { handlers, accountKey } of this.handlers) {
      if (this.state.accountKey === null || this.state.accountKey === accountKey) {
        handlers.state?.(this.state);
      }
    }
  }

  /** Starts a session directly (as if the person had tapped Start in an earlier run). */
  running(accountKey: string, language: WakeLanguage, patch: Partial<WakeStatus> = {}): string {
    this.serial += 1;
    const sessionId = `session-${this.serial}`;
    this.emitState({ sessionId, accountKey, language, phase: 'listening', reason: null, ...patch });
    return sessionId;
  }

  /**
   * A wake of the running session as native reports it: the status with a new `lastWake` (phase `command` when the
   * person goes on talking, else `wake_heard`), as the service publishes it.
   */
  wake(
    phrase: string,
    confidence: number,
    options: {
      at?: number;
      partial?: boolean;
      phase?: 'wake_heard' | 'command';
      screenLocked?: boolean | null;
    } = {},
  ): void {
    const at = options.at ?? this.now();
    this.emitState({
      phase: options.phase ?? 'command',
      since: at,
      lastWake: {
        phrase,
        confidence,
        partial: options.partial ?? false,
        at,
        screenLocked: options.screenLocked ?? null,
      },
    });
  }

  /** Sends an utterance (only to the account it names) and waits for it to be answered or to time out. */
  utter(utterance: WakeUtterance): void {
    this.waiting.set(utterance.id, utterance.answerBy);
    for (const { handlers, accountKey } of this.handlers) {
      if (utterance.accountKey === accountKey) handlers.utterance?.(utterance);
    }
  }

  confirm(confirmation: WakeConfirmation): void {
    if (confirmation.answer === 'yes' && confirmation.answerBy !== null) {
      this.waiting.set(confirmation.id, confirmation.answerBy);
    }
    for (const { handlers, accountKey } of this.handlers) {
      if (confirmation.accountKey === accountKey) handlers.confirmation?.(confirmation);
    }
  }

  async status() {
    this.calls.push('status');
    return this.state;
  }

  async permissions() {
    this.calls.push('permissions');
    return this.permissionsValue;
  }

  async requestPermissions() {
    this.calls.push('requestPermissions');
    return this.permissionsValue;
  }

  async prepareModel(origin: string, language: WakeLanguage) {
    this.calls.push(`prepareModel ${origin} ${language}`);
    return READY;
  }

  async deleteModel(language?: WakeLanguage) {
    this.calls.push('deleteModel');
    this.deletes.push(language);
    if (this.state.phase !== 'off' && this.state.phase !== 'stopped') {
      this.emitState({ phase: 'stopped', reason: 'opted_out' });
    }
  }

  async start(options: WakeStartOptions) {
    this.calls.push('start');
    const error = this.startErrors.shift();
    if (error) throw new WakeError(error);
    this.starts.push(options);
    this.serial += 1;
    this.emitState({
      sessionId: `session-${this.serial}`,
      accountKey: options.accountKey,
      language: options.language,
      listenOnly: options.listenOnly,
      night: options.night,
      phase: 'starting',
      reason: null,
    });
    return this.state;
  }

  async pause() {
    this.calls.push('pause');
    this.emitState({ phase: 'paused', reason: 'user', pausedUntil: this.now() + 30 * 60_000 });
    return this.state;
  }

  async resume() {
    this.calls.push('resume');
    this.emitState({ phase: 'listening', reason: null, pausedUntil: null });
    return this.state;
  }

  async stop(reason: WakeStopReason) {
    this.calls.push(`stop ${reason}`);
    this.stops.push(reason);
    this.emitState({ phase: 'stopped', reason });
    return this.state;
  }

  private sameSession(ref: WakeRef): boolean {
    return ref.sessionId === this.state.sessionId && ref.accountKey === this.state.accountKey;
  }

  /** Runs while a claim is in flight (a sign-out or another phone's write in the meantime). */
  duringClaim: (() => Promise<void> | void) | null = null;

  async claim(ref: WakeRef) {
    this.calls.push(`claim ${ref.id}`);
    this.claims.push(ref);
    await this.duringClaim?.();
    const by = this.waiting.get(ref.id);
    const ok =
      this.grantClaims &&
      !this.state.listenOnly &&
      this.sameSession(ref) &&
      by !== undefined &&
      this.now() < by;
    if (ok) this.granted.add(ref.id);
    return ok;
  }

  async answer(answer: WakeAnswer) {
    this.calls.push(`answer ${answer.kind}`);
    if (!this.sameSession(answer) || !this.waiting.has(answer.id)) return false;
    if (answer.kind === 'logged' && !this.granted.has(answer.id)) return false;
    this.waiting.delete(answer.id);
    this.granted.delete(answer.id);
    this.answers.push(answer);
    return true;
  }

  async lastStop() {
    this.calls.push('lastStop');
    return this.lastStopValue;
  }

  async clearLastStop() {
    this.calls.push('clearLastStop');
    this.lastStopValue = null;
  }

  async subscribe(handlers: WakeHandlers, accountKey: string) {
    this.calls.push('subscribe');
    const entry = { handlers, accountKey };
    this.handlers.push(entry);
    return async () => {
      this.handlers = this.handlers.filter((item) => item !== entry);
    };
  }

  /** Listeners still subscribed. */
  listeners(): number {
    return this.handlers.length;
  }
}

/**
 * The iOS service in memory (design 51 section 17): native decides itself, so claims and answers are refused; the
 * snapshot files, the queue files (as native writes them), acknowledgements and folder deletions are recorded.
 */
export class FakeIosWakePlatform extends FakeWakePlatform implements WakeQueuePlatform {
  readonly kind = 'ios' as const;
  /** Every snapshot written, in order. */
  readonly snapshots: { accountKey: string; snapshot: WakeSnapshotFile }[] = [];
  /** Entries per account (native's queue files). */
  readonly queues = new Map<string, unknown[]>();
  readonly acks: { accountKey: string; ids: string[]; written: string[] }[] = [];
  readonly cleared: string[] = [];
  readonly clearedOthers: string[] = [];
  /** Native's cycle log files per account (their text), and how often all of them were deleted. */
  readonly cycleFiles = new Map<string, string>();
  cyclesCleared = 0;
  reads = 0;
  private readonly queueListeners = new Set<(change: WakeQueueChange) => void>();

  override async claim(ref: WakeRef) {
    this.calls.push(`claim ${ref.id}`);
    return false;
  }

  override async answer(answer: WakeAnswer) {
    this.calls.push(`answer ${answer.kind}`);
    return false;
  }

  async writeSnapshot(accountKey: string, snapshot: WakeSnapshotFile) {
    this.calls.push('writeSnapshot');
    this.snapshots.push({ accountKey, snapshot });
  }

  /** The real platform's check first (platform/wakeWordIos.ts `checkStart`, the voice phrases' version included). */
  override async start(options: WakeStartOptions) {
    const last = this.snapshots.filter((s) => s.accountKey === options.accountKey).at(-1);
    checkStart(options, last ? (last.snapshot.phrases?.version ?? null) : undefined);
    return super.start(options);
  }

  async readQueue(accountKey: string) {
    this.reads += 1;
    return JSON.stringify({
      format: WAKE_QUEUE_FORMAT,
      version: WAKE_FILE_VERSION,
      accountKey,
      entries: this.queues.get(accountKey) ?? [],
    });
  }

  async ackQueue(accountKey: string, ids: string[], written: string[] = []) {
    this.acks.push({ accountKey, ids, written });
    const left = (this.queues.get(accountKey) ?? []).filter(
      (entry) => !ids.includes((entry as { id?: string }).id ?? ''),
    );
    this.queues.set(accountKey, left);
    return left.length;
  }

  async clearAccount(accountKey: string) {
    this.calls.push(`clearAccount ${accountKey}`);
    this.cleared.push(accountKey);
    this.queues.delete(accountKey);
    this.cycleFiles.delete(accountKey);
  }

  async clearOthers(accountKey: string) {
    this.calls.push(`clearOthers ${accountKey}`);
    this.clearedOthers.push(accountKey);
    for (const key of [...this.queues.keys()]) if (key !== accountKey) this.queues.delete(key);
    for (const key of [...this.cycleFiles.keys()])
      if (key !== accountKey) this.cycleFiles.delete(key);
  }

  async readCycles(accountKey: string) {
    this.calls.push('readCycles');
    return (
      this.cycleFiles.get(accountKey) ??
      JSON.stringify({ format: 'lotties-wake-cycles', version: 1, accountKey, cycles: [] })
    );
  }

  async clearCycles() {
    this.calls.push('clearCycles');
    this.cyclesCleared += 1;
    this.cycleFiles.clear();
  }

  onQueue(listener: (change: WakeQueueChange) => void) {
    this.queueListeners.add(listener);
    return () => {
      this.queueListeners.delete(listener);
    };
  }

  /** Queue listeners still registered. */
  queueListenerCount(): number {
    return this.queueListeners.size;
  }

  /** Native appended entries to an account's queue without an event (the page was hidden, or it was lost). */
  appendQuietly(accountKey: string, entries: unknown[]): void {
    this.queues.set(accountKey, [...(this.queues.get(accountKey) ?? []), ...entries]);
  }

  /** Native appended entries to an account's queue and sent the `queue` event. */
  enqueue(accountKey: string, entries: unknown[]): void {
    const all = [...(this.queues.get(accountKey) ?? []), ...entries];
    this.queues.set(accountKey, all);
    for (const listener of [...this.queueListeners]) listener({ accountKey, count: all.length });
  }
}
