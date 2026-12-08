import type { BabyRoutineDb } from '../db/database';
import type { Baby } from '../db/models';
import { canLog } from '../baby/permissions';
import {
  planWakeHeard,
  writeWake,
  type WakeDecision,
  type WakeRunContext,
} from '../handsFree/handsFreeRunner';
import { WAKE_CONFIGS, type WakeLanguage } from '../handsFree/wakeConfig';
import { loadLocale } from '../i18n/i18n';
import type { WakePlan } from '../handsFree/wakeRules';
import type { HandsFreeCommand } from '../voice/commandParser';
import { sha256Hex } from '../session/sha256';
import type { UnitSystem } from '../units/system';
import { usablePhrases } from '../voice/phrases/phraseCache';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import {
  WakeError,
  type WakeAnswerBody,
  type WakeConfirmation,
  type WakeLastStop,
  type WakeModelProgress,
  type WakeRef,
  type WakeStartOptions,
  type WakeStatus,
  type WakeStopReason,
  type WakeUtterance,
  type WakeWordPlatform,
} from '../platform/wakeWordTypes';
import { answerListenOnly } from './listenOnly';
import { pageSpeechText } from './pageSpeechText';
import { phaseHoldsMicrophone, publishWakeActivity } from './wakeActivity';
import { wakePhrases } from './wakePhrases';
import { readWakeSettings } from './wakeSettings';
import {
  askSpeech,
  controlSpeech,
  endsWithConfirmWord,
  infoSpeech,
  loggedSpeech,
  namesWakeWord,
  refusedSpeech,
  safeRefusal,
  twinAskSpeech,
  type HostRefusal,
  type SpeechContext,
} from './wakeSpeech';

/*
 * The web host of the wake word mode on Android (docs/design/51-wake-word.md section 3.6, "What the web host calls
 * (T4), in order"): it listens to the native service for this account, decides every utterance on the local store
 * with the wake rules (handsFree/handsFreeRunner.ts `planWakeHeard`: wakeParser + wakeRules, nothing weaker), and
 * answers before the deadline. It writes only through the runner's `writeWake`, which asks native for the claim first
 * and plans again before it writes; a tier B command is asked ("Diga sim para ...") and written only after a "sim",
 * on a new plan equal to the one asked about. Every message is checked for this account and the running session;
 * a listen-only session goes to listenOnly.ts, which can reach no writer. Nothing heard is kept or logged: the
 * alternatives are parsed here and dropped.
 */

/** What the app says about writing at the moment of an utterance (the shell supplies it). */
export interface WakeAppState {
  /** The selected baby, null when none. */
  baby: Pick<Baby, 'id' | 'role' | 'userId'> | null;
  /** A current core consent (design 38); without it nothing is written and the session stops. */
  consentOk: boolean;
  units: UnitSystem;
}

export interface WakeHostOptions {
  platform: WakeWordPlatform;
  db: BabyRoutineDb;
  accountKey: string;
  app: () => WakeAppState;
  /** The session's state for the screens (statuses of this account and of no session only). */
  onStatus?: (status: WakeStatus) => void;
  onModelProgress?: (progress: WakeModelProgress) => void;
  /** How listening ended while the app was closed (read once at start, then cleared on the phone). */
  onLastStop?: (lastStop: WakeLastStop) => void;
  /**
   * An utterance of a listen-only session, for the guided wake test and the soak counters (wakeMeasure.ts), called
   * from the listen-only branch only, before its `ignored` answer: that branch can reach no writer, whatever this does.
   */
  onListenOnly?: (utterance: WakeUtterance) => void;
  /**
   * The policy "ask before every write" (design 51 section 17, D6), read per utterance. Default: this account's
   * `WakeSettings.confirmEveryWrite` on this phone (on unless the person turned it off), also when this returns
   * undefined.
   */
  confirmEveryWrite?: () => boolean | undefined;
  /**
   * The voice phrases this phone kept for a language (docs/design/53-voice-synonym-catalog.md section 5.2), read for a
   * session this page did not start (`setSessionPhrases` gives the ones a start captured). Absent: the built-in parser
   * only. A failure reads as none.
   */
  phrases?: (language: WakeLanguage) => Promise<AppliedPhrases | null>;
  /** Tests: the clock, the token source and "Time bottle feedings". */
  now?: () => number;
  newToken?: () => string;
  timeBottles?: boolean;
}

/** A tier B question waiting for its "sim". */
interface Pending {
  ref: WakeRef;
  language: WakeLanguage;
  spokenAt: number;
  noisy: boolean;
  babyId: string;
  command: HandsFreeCommand;
  plan: WakePlan;
}

/** The voice phrases a session reads with: the ones captured when it started, kept for the whole session. */
interface SessionPhrases {
  sessionId: string;
  language: WakeLanguage;
  phrases: AppliedPhrases | null;
}

/** The page's words in a language (i18next and Intl: Android's sentences as they always were). */
const words = (language: WakeLanguage) => ({ language, text: pageSpeechText });

/** The opaque account key the service echoes (design 51 section 3.6): never an e-mail or a name. */
export function wakeAccountKey(accountDatabaseName: string): string {
  return `a${sha256Hex(`lotties-wake:${accountDatabaseName}`).slice(0, 40)}`;
}

/** How many utterance ids the page remembers to refuse a replay (the runner also refuses an id that exists). */
const SEEN_KEPT = 200;

const ACTIVE_STATUS = (status: WakeStatus) =>
  status.sessionId !== null && phaseHoldsMicrophone(status.phase);

export class WakeHost {
  private readonly o: WakeHostOptions;
  private alive = false;
  private unsubscribe: (() => Promise<void>) | null = null;
  private session: WakeStatus | null = null;
  private readonly pending = new Map<string, Pending>();
  private queue: Promise<void> = Promise.resolve();
  private readonly statusWaiters = new Set<(status: WakeStatus) => void>();
  private readonly seen = new Set<string>();
  private sessionPhrases: SessionPhrases | null = null;

  constructor(options: WakeHostOptions) {
    this.o = options;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  /** Step 1 of the contract: subscribe, read the status (stop another account's session), read the last stop. */
  async mount(): Promise<void> {
    if (this.alive) return;
    this.alive = true;
    const { platform, accountKey } = this.o;
    const unsubscribe = await platform.subscribe(
      {
        state: (status) => this.onState(status),
        utterance: (utterance) => this.enqueue(() => this.onUtterance(utterance)),
        confirmation: (confirmation) => this.enqueue(() => this.onConfirmation(confirmation)),
        modelProgress: (progress) => this.o.onModelProgress?.(progress),
      },
      accountKey,
    );
    if (!this.alive) {
      await unsubscribe();
      return;
    }
    this.unsubscribe = unsubscribe;
    const status = await platform.status();
    if (!this.alive) return;
    if (status.accountKey !== null && status.accountKey !== accountKey) {
      // Another account's session or start on this phone: it stops (account switch), and its status is not ours.
      if (phaseHoldsMicrophone(status.phase)) await platform.stop('account_switch');
    } else {
      this.onState(status);
    }
    const lastStop = await platform.lastStop().catch(() => null);
    if (lastStop && this.alive) {
      this.o.onLastStop?.(lastStop);
      await platform.clearLastStop().catch(() => undefined);
    }
  }

  /** Unmount, sign-out, account switch: nothing more is received, claimed or written. */
  async dispose(): Promise<void> {
    this.alive = false;
    this.pending.clear();
    this.session = null;
    this.sessionPhrases = null;
    publishWakeActivity({ active: false, language: null, word: null });
    const unsubscribe = this.unsubscribe;
    this.unsubscribe = null;
    await unsubscribe?.().catch(() => undefined);
  }

  /** Settles when every message received so far has been handled (tests, the dev preview). */
  idle(): Promise<void> {
    return this.queue;
  }

  /**
   * The voice phrases a session started from this page parses with (the list its grammar was built from, design 53
   * section 5.2): the same version for the whole session, whatever the cache gets meanwhile.
   */
  setSessionPhrases(
    sessionId: string,
    language: WakeLanguage,
    phrases: AppliedPhrases | null,
  ): void {
    this.sessionPhrases = { sessionId, language, phrases };
  }

  /** The phrases the session's utterances read with (read once for a session this page did not start). */
  private async phrasesOf(u: WakeUtterance): Promise<AppliedPhrases | null> {
    const known = this.sessionPhrases;
    if (known && known.sessionId === u.sessionId && known.language === u.language) {
      return usablePhrases(known.phrases);
    }
    const read = this.o.phrases ? await this.o.phrases(u.language).catch(() => null) : null;
    this.setSessionPhrases(u.sessionId, u.language, read);
    return usablePhrases(read);
  }

  /** The voice phrases of the running (or last) session, kept and dropped, for the report (null: none read). */
  sessionPhraseList(): AppliedPhrases | null {
    const known = this.sessionPhrases;
    const session = this.session;
    return known && session && known.sessionId === session.sessionId ? known.phrases : null;
  }

  /** The running (or last) session of this account, as last reported. */
  current(): WakeStatus | null {
    return this.session;
  }

  /**
   * Step 3: starts a session from a tap. A `busy` right after a stop waits for the next stopped (or off) status, or
   * about a second, and tries once more.
   */
  async start(options: Omit<WakeStartOptions, 'accountKey'>): Promise<WakeStatus> {
    const full: WakeStartOptions = { ...options, accountKey: this.o.accountKey };
    try {
      return await this.o.platform.start(full);
    } catch (error) {
      if (!(error instanceof WakeError) || error.code !== 'busy') throw error;
      await this.nextStopped(1000);
      return this.o.platform.start(full);
    }
  }

  /** Step 7: every stop the page asks for (the person's Stop, consent lost, a role that cannot log...). */
  async stop(reason: WakeStopReason): Promise<void> {
    this.pending.clear();
    await this.o.platform.stop(reason);
  }

  private nextStopped(timeoutMs: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.statusWaiters.delete(waiter);
        resolve();
      };
      const waiter = (status: WakeStatus) => {
        if (status.phase === 'stopped' || status.phase === 'off') done();
      };
      const timer = setTimeout(done, timeoutMs);
      this.statusWaiters.add(waiter);
    });
  }

  private onState(status: WakeStatus): void {
    if (!this.alive) return;
    for (const waiter of [...this.statusWaiters]) waiter(status);
    if (status.accountKey !== null && status.accountKey !== this.o.accountKey) return;
    const previous = this.session;
    this.session = status;
    if (!ACTIVE_STATUS(status) || (previous && previous.sessionId !== status.sessionId)) {
      // A question of an ended (or other) session can never be confirmed.
      this.pending.clear();
    }
    const active = ACTIVE_STATUS(status) && status.language !== null;
    publishWakeActivity({
      active,
      language: active ? status.language : null,
      word: active && status.language ? wakePhrases(status.language).word : null,
    });
    this.o.onStatus?.(status);
  }

  private enqueue(work: () => Promise<void>): void {
    // One message at a time, in order; a failure answers nothing (native times out, nothing was written).
    this.queue = this.queue.then(work).catch(() => undefined);
  }

  /** The message belongs to the running session of this account, in its language. */
  private ours(ref: WakeRef & { language: WakeLanguage }): boolean {
    const session = this.session;
    return (
      this.alive &&
      ref.accountKey === this.o.accountKey &&
      session !== null &&
      ACTIVE_STATUS(session) &&
      ref.sessionId === session.sessionId &&
      ref.language === session.language
    );
  }

  private async answer(
    ref: WakeRef,
    answerBy: number,
    body: WakeAnswerBody,
    language: WakeLanguage,
  ): Promise<boolean> {
    if (!this.alive || this.now() >= answerBy) return false;
    const config = WAKE_CONFIGS[language];
    let safe = body;
    if ('speech' in body) {
      const breaks =
        namesWakeWord(body.speech, config) ||
        (body.kind === 'ask' && endsWithConfirmWord(body.speech, config));
      if (breaks) safe = { id: body.id, kind: 'refused', speech: safeRefusal(words(language)) };
    }
    return this.o.platform.answer({
      ...safe,
      sessionId: ref.sessionId,
      accountKey: ref.accountKey,
    });
  }

  /**
   * The claim `writeWake` asks for, after its last read-only plan: the app is checked again right before it (a consent
   * lost, a role changed or another baby selected since the plan writes nothing; `blocked` says why).
   */
  private claimer(
    ref: WakeRef,
    answerBy: number,
    babyId: string,
    granted: { value: boolean },
    blocked: { value: ReturnType<WakeHost['notReady']> },
  ) {
    return async () => {
      if (!this.alive || this.now() >= answerBy) return false;
      const app = this.o.app();
      const block =
        this.notReady(app) ??
        (app.baby?.id === babyId ? null : { refusal: 'changed' as const, stop: null });
      if (block) {
        blocked.value = block;
        return false;
      }
      const ok = await this.o.platform.claim({
        id: ref.id,
        sessionId: ref.sessionId,
        accountKey: ref.accountKey,
      });
      granted.value = ok && this.alive;
      return granted.value;
    };
  }

  /** The person's policy now (any problem reading it asks: the safe side). */
  private confirmEveryWrite(): boolean {
    try {
      return this.o.confirmEveryWrite?.() ?? readWakeSettings(this.o.accountKey).confirmEveryWrite;
    } catch {
      return true;
    }
  }

  private context(
    baby: NonNullable<WakeAppState['baby']>,
    units: UnitSystem,
    item: {
      id: string;
      language: WakeLanguage;
      spokenAt: number;
      noisy: boolean;
      /** After a spoken "sim" (voice check ledger, design 51 section 17.10). */
      asked?: 'yes';
    },
    phrases: AppliedPhrases | null = null,
  ): WakeRunContext {
    return {
      baby,
      locale: item.language,
      units,
      ...(phrases === null ? {} : { phrases }),
      eventId: item.id,
      spokenAt: item.spokenAt,
      noisy: item.noisy,
      ...(item.asked === undefined ? {} : { asked: item.asked }),
      confirmEveryWrite: this.confirmEveryWrite(),
      plannedAt: () => this.now(),
      ...(this.o.timeBottles === undefined ? {} : { timeBottles: this.o.timeBottles }),
    };
  }

  /** Why the app cannot take a command now (and the stop it calls for), or null when it can. */
  private notReady(
    app: WakeAppState,
  ): { refusal: HostRefusal; stop: WakeStopReason | null } | null {
    if (!app.consentOk) return { refusal: 'consent_required', stop: 'consent_required' };
    if (!app.baby) return { refusal: 'noBaby', stop: null };
    if (!canLog(app.baby)) return { refusal: 'notReady', stop: 'role_cannot_log' };
    return null;
  }

  /** Step 5. */
  private async onUtterance(u: WakeUtterance): Promise<void> {
    if (!this.ours(u) || this.now() >= u.answerBy) return;
    // An utterance id is handled once on this page (a replay is never planned, claimed or written again).
    if (this.seen.has(u.id)) return;
    this.seen.add(u.id);
    if (this.seen.size > SEEN_KEPT) this.seen.delete(this.seen.values().next().value as string);
    if (u.listenOnly || this.session?.listenOnly) {
      try {
        this.o.onListenOnly?.(u);
      } catch {
        // A measurement problem never delays or changes the answer.
      }
      await answerListenOnly(this.o.platform, u);
      return;
    }
    // The sentences are in the session's language, whatever the app's is.
    await loadLocale(u.language).catch(() => undefined);
    const app = this.o.app();
    const speech: SpeechContext = {
      language: u.language,
      text: pageSpeechText,
      units: app.units,
      now: new Date(this.now()),
    };
    const blocked = this.notReady(app);
    if (blocked || !app.baby) {
      const refusal = blocked?.refusal ?? 'noBaby';
      await this.answer(
        u,
        u.answerBy,
        {
          id: u.id,
          kind: 'refused',
          speech: refusedSpeech({ code: refusal }, speech),
        },
        u.language,
      );
      if (blocked?.stop) await this.stop(blocked.stop);
      return;
    }
    const phrases = await this.phrasesOf(u);
    if (!this.ours(u)) return;
    const context = this.context(app.baby, app.units, u, phrases);
    const decision = await planWakeHeard(
      this.o.db,
      { alternatives: u.alternatives, confidences: u.confidences },
      context,
    );
    if (!this.ours(u)) return;
    await this.act(u, decision, context, speech, app.baby.id);
  }

  private async act(
    u: WakeUtterance,
    decision: WakeDecision,
    context: WakeRunContext,
    speech: SpeechContext,
    babyId: string,
  ): Promise<void> {
    if (decision.kind === 'session') {
      const minutes = WAKE_CONFIGS[u.language].session.pauseMinutes;
      await this.answer(
        u,
        u.answerBy,
        {
          id: u.id,
          kind: 'control',
          control: decision.control,
          speech: controlSpeech(decision.control, minutes, words(u.language)),
        },
        u.language,
      );
      return;
    }
    if (decision.kind === 'refused') {
      await this.answer(
        u,
        u.answerBy,
        {
          id: u.id,
          kind: 'refused',
          speech: refusedSpeech(decision.outcome, speech),
        },
        u.language,
      );
      return;
    }
    const { plan, tier, command } = decision;
    if (tier.tier === 'none' || plan.writes.length === 0) {
      const info = infoSpeech(plan.outcome, speech);
      await this.answer(
        u,
        u.answerBy,
        info
          ? { id: u.id, kind: 'info', speech: info }
          : { id: u.id, kind: 'refused', speech: refusedSpeech(plan.outcome, speech) },
        u.language,
      );
      return;
    }
    if (tier.tier === 'B') {
      const question = tier.reasons.includes('duplicate')
        ? twinAskSpeech(plan.outcome, speech)
        : askSpeech(plan.outcome, speech);
      if (!question) {
        await this.answer(
          u,
          u.answerBy,
          {
            id: u.id,
            kind: 'refused',
            speech: safeRefusal(words(u.language)),
          },
          u.language,
        );
        return;
      }
      const token = this.o.newToken?.() ?? crypto.randomUUID();
      const accepted = await this.answer(
        u,
        u.answerBy,
        {
          id: u.id,
          kind: 'ask',
          speech: question,
          token,
        },
        u.language,
      );
      if (accepted && this.alive) {
        this.pending.set(token, {
          ref: { id: u.id, sessionId: u.sessionId, accountKey: u.accountKey },
          language: u.language,
          spokenAt: u.spokenAt,
          noisy: u.noisy,
          babyId,
          command,
          plan,
        });
      }
      return;
    }
    await this.write(u, u.answerBy, command, context, plan, speech);
  }

  /** Claims, writes through the runner and answers `logged`, or `refused` when the log moved. */
  private async write(
    ref: WakeRef,
    answerBy: number,
    command: HandsFreeCommand,
    context: WakeRunContext,
    expected: WakePlan,
    speech: SpeechContext,
  ): Promise<void> {
    const granted = { value: false };
    const blocked: { value: ReturnType<WakeHost['notReady']> } = { value: null };
    let result;
    try {
      result = await writeWake(
        this.o.db,
        command,
        context,
        expected,
        this.claimer(ref, answerBy, context.baby.id, granted, blocked),
      );
    } catch {
      // The transaction rolled back: nothing was written. Say so only if native waits for this claim.
      if (granted.value) {
        await this.answer(
          ref,
          Number.POSITIVE_INFINITY,
          {
            id: ref.id,
            kind: 'refused',
            speech: refusedSpeech({ code: 'notReady' }, speech),
          },
          speech.language,
        );
      }
      return;
    }
    if (result.status === 'replayed') return;
    if (result.status === 'not_claimed') {
      const block = blocked.value;
      if (!block) return;
      await this.answer(
        ref,
        answerBy,
        { id: ref.id, kind: 'refused', speech: refusedSpeech({ code: block.refusal }, speech) },
        speech.language,
      );
      if (block.stop) await this.stop(block.stop);
      return;
    }
    // After a granted claim native waits up to WRITE_MS for the answer, past `answerBy`.
    const deadline = granted.value ? Number.POSITIVE_INFINITY : answerBy;
    if (result.status === 'changed') {
      await this.answer(
        ref,
        deadline,
        {
          id: ref.id,
          kind: 'refused',
          speech: refusedSpeech({ code: 'changed' }, speech),
        },
        speech.language,
      );
      return;
    }
    const said = loggedSpeech(result.outcome, speech);
    await this.answer(
      ref,
      deadline,
      {
        id: ref.id,
        kind: 'logged',
        speech: said ?? safeRefusal(speech),
      },
      speech.language,
    );
  }

  /** Step 6: only a "sim" before its deadline, for a question of this session, writes; "não" and silence never do. */
  private async onConfirmation(c: WakeConfirmation): Promise<void> {
    const pending = this.pending.get(c.token);
    if (!pending) return;
    this.pending.delete(c.token);
    if (!this.ours(c)) return;
    if (pending.ref.id !== c.id || pending.ref.sessionId !== c.sessionId) return;
    if (pending.language !== c.language) return;
    if (c.answer !== 'yes' || c.answerBy === null || this.now() >= c.answerBy) return;
    await loadLocale(c.language).catch(() => undefined);
    const app = this.o.app();
    const speech: SpeechContext = {
      language: c.language,
      text: pageSpeechText,
      units: app.units,
      now: new Date(this.now()),
    };
    const blocked = this.notReady(app);
    if (blocked || !app.baby || app.baby.id !== pending.babyId) {
      await this.answer(
        c,
        c.answerBy,
        {
          id: c.id,
          kind: 'refused',
          speech: refusedSpeech({ code: blocked?.refusal ?? 'changed' }, speech),
        },
        c.language,
      );
      if (blocked?.stop) await this.stop(blocked.stop);
      return;
    }
    const context = this.context(app.baby, app.units, {
      id: pending.ref.id,
      language: pending.language,
      spokenAt: pending.spokenAt,
      noisy: pending.noisy,
      asked: 'yes',
    });
    await this.write(c, c.answerBy, pending.command, context, pending.plan, speech);
  }
}
