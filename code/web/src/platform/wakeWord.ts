import { isNativeApp, nativePlatform } from './nativeApp';
import { iosWakeWord } from './wakeWordIos';
import {
  WAKE_ERROR_CODES,
  WakeError,
  type WakeAnswer,
  type WakeCommandEngine,
  type WakeAudioMode,
  type WakeConfirmation,
  type WakeDiagnostic,
  type WakeErrorCode,
  type WakeHandlers,
  type WakeLastStop,
  type WakeLanguage,
  type WakeLastStopReason,
  type WakeLiveActivity,
  type WakeMeters,
  type WakeMoment,
  type WakeModelProblem,
  type WakeModelProgress,
  type WakeModelState,
  type WakeModelStatus,
  type WakeRef,
  type WakePermissionState,
  type WakePermissions,
  type WakePhase,
  type WakeQueueInfo,
  type WakeStartOptions,
  type WakeStatus,
  type WakeStopReason,
  type WakeUtterance,
  type WakeVoiceQuality,
  type WakeWordPlatform,
} from './wakeWordTypes';

export * from './wakeWordTypes';

/*
 * The wake word service of the Android app (docs/design/51-wake-word.md, "Contract (as built)"): local plugin
 * `LottiesWake` (code/mobile/android/wake), compiled into the app only by a build with the Gradle flag
 * LOTTIES_WAKE_WORD=true. Inside the iOS app the same contract runs over the WebKit handler (platform/wakeWordIos.ts,
 * design 51 section 17). Outside the apps this returns no platform at all; in an app built without the flag the
 * plugin is not registered and `status()` answers `available: false`. `@capacitor/core` loads on first use (dynamic
 * import), so the PWA never carries it. Its only caller is the web host (wakeWord/, design 51 section 3.8, behind VITE_WAKE_WORD). Everything the
 * native side sends is checked here before the page sees it; recognised text is passed on and kept nowhere. A
 * subscription delivers only its own account's utterances, confirmations and statuses (and statuses of no session).
 */

/* ---- The native plugin, as Capacitor exposes it (loose shapes: checked below). ---- */

interface ListenerHandle {
  remove(): Promise<void>;
}

type Loose = Record<string, unknown>;

export interface LottiesWakePlugin {
  status(): Promise<Loose>;
  checkPermissions(): Promise<Loose>;
  requestPermissions(): Promise<Loose>;
  prepareModel(options: { origin: string; language: WakeLanguage }): Promise<Loose>;
  deleteModel(options: { language?: WakeLanguage }): Promise<void>;
  start(options: WakeStartOptions): Promise<Loose>;
  pause(): Promise<Loose>;
  resume(): Promise<Loose>;
  stop(options: { reason: WakeStopReason }): Promise<Loose>;
  claim(options: WakeRef): Promise<Loose>;
  answer(options: WakeAnswer): Promise<Loose>;
  lastStop(): Promise<Loose>;
  clearLastStop(): Promise<void>;
  addListener(
    eventName: 'wakeState' | 'wakeUtterance' | 'wakeConfirmation' | 'wakeModelProgress',
    listener: (event: Loose) => void,
  ): Promise<ListenerHandle>;
}

/** In an object: a promise resolving with Capacitor's proxy would read its `then` (androidVoiceBridge.ts). */
interface Loaded {
  native: LottiesWakePlugin;
}

let plugin: Promise<Loaded> | undefined;

function loadPlugin(): Promise<Loaded> {
  plugin ??= import('@capacitor/core').then(({ registerPlugin }) => ({
    native: registerPlugin<LottiesWakePlugin>('LottiesWake'),
  }));
  return plugin;
}

/** Test seam: the next calls use `fake` (null goes back to the real plugin). */
export function setWakePluginForTests(fake: LottiesWakePlugin | null): void {
  plugin = fake ? Promise.resolve({ native: fake }) : undefined;
}

const CALL_TIMEOUT_MS = 8000;
/** The model is 31 MB: the call stays open for the whole download. */
const DOWNLOAD_TIMEOUT_MS = 30 * 60_000;

const ERROR_CODES: ReadonlySet<string> = new Set<WakeErrorCode>(WAKE_ERROR_CODES);

/** A plugin rejection as a wake error; Capacitor's UNIMPLEMENTED (plugin not in this build) is `unavailable`. */
export function wakeErrorCode(error: unknown): WakeErrorCode {
  if (error instanceof WakeError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'UNIMPLEMENTED' || code === 'UNAVAILABLE') return 'unavailable';
  return typeof code === 'string' && ERROR_CODES.has(code) ? (code as WakeErrorCode) : 'error';
}

async function call<T>(run: () => Promise<T>, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WakeError('timeout')), timeoutMs);
  });
  try {
    return await Promise.race([run(), timeout]);
  } catch (error) {
    throw new WakeError(wakeErrorCode(error));
  } finally {
    clearTimeout(timer);
  }
}

/* ---- Checking what native sends. ---- */

const oneOf =
  <T extends string>(values: readonly T[]) =>
  (value: unknown): T | null =>
    typeof value === 'string' && (values as readonly string[]).includes(value)
      ? (value as T)
      : null;

const PHASES = oneOf<WakePhase>([
  'off',
  'starting',
  'listening',
  'wake_heard',
  'command',
  'waiting_page',
  'writing',
  'answering',
  'confirming',
  'paused',
  'stopped',
]);
const STOP_REASONS: readonly WakeStopReason[] = [
  'user',
  'voice',
  'limit',
  'battery',
  'task_removed',
  'signed_out',
  'account_switch',
  'consent_required',
  'role_cannot_log',
  'opted_out',
  'model_problem',
  'command_engine_unavailable',
  'microphone_denied',
  'notifications_denied',
  'audio_error',
  'core_problem',
  'error',
];
const STOP_REASON = oneOf<WakeStopReason>(STOP_REASONS);
const LAST_STOP_REASON = oneOf<WakeLastStopReason>([...STOP_REASONS, 'reboot', 'killed']);
const PAUSE_REASON = oneOf(['user', 'call', 'mic_taken', 'interrupted'] as const);
const MODEL_SOURCE = oneOf(['download', 'bundled'] as const);
const MODEL_STATE = oneOf<WakeModelState>(['absent', 'downloading', 'ready', 'problem']);
const MODEL_PROBLEM = oneOf<WakeModelProblem>([
  'not_pinned',
  'network',
  'http',
  'size',
  'checksum',
  'unzip',
  'storage',
  'load',
]);
const ENGINE = oneOf<WakeCommandEngine>(['system', 'vosk']);
const VOICE_QUALITY = oneOf<WakeVoiceQuality>(['premium', 'enhanced', 'default']);
const LIVE_ACTIVITY = oneOf<WakeLiveActivity>([
  'showing',
  'unsupported',
  'disabled',
  'failed',
  'ended',
]);
/** The wake languages of the contract (handsFree/wakeConfig.ts `WAKE_LANGUAGES`; a test keeps them equal). */
export const WAKE_PLATFORM_LANGUAGES: readonly WakeLanguage[] = ['pt-BR', 'en'];
const LANGUAGE = oneOf<WakeLanguage>(WAKE_PLATFORM_LANGUAGES);
const PERMISSION = oneOf<WakePermissionState>(['granted', 'denied', 'prompt']);
const SPEECH = oneOf(['offline_voice', 'tones_only', 'unknown'] as const);
const AUDIO_PATH = oneOf(['ours', 'own_mic', 'unknown'] as const);
const CONFIRM_ANSWER = oneOf(['yes', 'no', 'none'] as const);

const time = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
const loose = (value: unknown): Loose =>
  typeof value === 'object' && value !== null ? (value as Loose) : {};

export function readModelStatus(raw: unknown): WakeModelStatus {
  const m = loose(raw);
  const state = MODEL_STATE(m.state) ?? 'absent';
  const source = MODEL_SOURCE(m.source);
  return {
    state,
    problem: state === 'problem' ? (MODEL_PROBLEM(m.problem) ?? 'storage') : null,
    receivedBytes: count(m.receivedBytes),
    totalBytes: count(m.totalBytes),
    // Only when native says (the iOS wake build: `bundled`).
    ...(source ? { source } : {}),
  };
}

/** The iOS queue summary of a status, or null when native sent none. */
export function readQueueInfo(raw: unknown): WakeQueueInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const q = loose(raw);
  return { count: count(q.count), oldestSpokenAt: time(q.oldestSpokenAt) };
}

/** A `wakeModelProgress` event, or null when it names no known language. */
export function readModelProgress(raw: unknown): WakeModelProgress | null {
  const language = LANGUAGE(loose(raw).language);
  return language ? { ...readModelStatus(raw), language } : null;
}

const ABSENT: WakeModelStatus = { state: 'absent', problem: null, receivedBytes: 0, totalBytes: 0 };

/** Every language's model; a language native did not report is `absent`. */
function readModels(raw: unknown): Record<WakeLanguage, WakeModelStatus> {
  const m = loose(raw);
  return Object.fromEntries(
    WAKE_PLATFORM_LANGUAGES.map((language) => [
      language,
      m[language] === undefined ? ABSENT : readModelStatus(m[language]),
    ]),
  ) as Record<WakeLanguage, WakeModelStatus>;
}

export const OFF: WakeStatus = {
  available: false,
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
  models: { 'pt-BR': ABSENT, en: ABSENT },
  speech: 'unknown',
  lastWake: null,
  meters: null,
};

const unit = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
const flag = (value: unknown): boolean | null => (typeof value === 'boolean' ? value : null);
const amount = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

/** The last wake of a status, or null when it is not one (spelling, confidence and time are required). */
export function readWakeMoment(raw: unknown): WakeMoment | null {
  const w = loose(raw);
  const phrase = text(w.phrase);
  const confidence = unit(w.confidence);
  const at = time(w.at);
  if (!phrase || confidence === null || at === null) return null;
  return {
    phrase,
    confidence,
    partial: w.partial === true,
    at,
    screenLocked: flag(w.screenLocked),
  };
}

/** The meters of a status, or null when native sent none. */
export function readMeters(raw: unknown): WakeMeters | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const m = loose(raw);
  const percent = amount(m.batteryPercent);
  const rejected = amount(m.rejectedWakes);
  return {
    cpuMs: amount(m.cpuMs),
    batteryPercent: percent !== null && percent <= 100 ? Math.round(percent) : null,
    charging: flag(m.charging),
    rejectedWakes: rejected === null ? null : Math.floor(rejected),
  };
}

const AUDIO_MODE = oneOf<WakeAudioMode>(['default', 'measurement']);

/** A level in whole dBFS: -90 (silence) to 0, else null. */
const level = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value)
    ? Math.round(Math.min(0, Math.max(-90, value)))
    : null;

/** The most counters a status may carry, and the shape of their codes (F1, design 51 17.11). */
const MAX_COUNTERS = 64;
const COUNTER_CODE = /^[a-z][a-z0-9_]{0,39}$/;

/** The stage 2, decision and answer counters of a diagnostic: codes and whole counts only, anything else dropped. */
export function readCycleCounters(raw: unknown): Record<string, number> | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const counters: Record<string, number> = {};
  for (const [code, value] of Object.entries(raw as Loose).slice(0, MAX_COUNTERS)) {
    if (COUNTER_CODE.test(code)) counters[code] = count(value);
  }
  return counters;
}

/** The iOS recogniser counters of a status (design 51 17.10), or null when native sent none (or not an object). */
export function readDiagnostic(raw: unknown): WakeDiagnostic | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const d = loose(raw);
  const last = amount(d.lastSpotFeedAtMs);
  const cycles = readCycleCounters(d.cycles);
  return {
    sessionMs: count(d.sessionMs),
    spotterFedMs: count(d.spotterFedMs),
    lastSpotFeedAtMs: last === null ? null : Math.floor(last),
    spotArms: count(d.spotArms),
    audioFedMs: count(d.audioFedMs),
    audioChunks: count(d.audioChunks),
    silentChunks: count(d.silentChunks),
    inputPeakDb: level(d.inputPeakDb),
    inputRmsDb: level(d.inputRmsDb),
    spotterPartials: count(d.spotterPartials),
    spotterFinals: count(d.spotterFinals),
    rejectedWakes: count(d.rejectedWakes),
    stalled: d.stalled === true,
    audioMode: AUDIO_MODE(d.audioMode),
    ...(cycles ? { cycles } : {}),
  };
}

export function readStatus(raw: unknown): WakeStatus {
  const s = loose(raw);
  if (s.available !== true) return OFF;
  const phase = PHASES(s.phase) ?? 'off';
  const reason =
    phase === 'paused'
      ? (PAUSE_REASON(s.reason) ?? 'user')
      : phase === 'stopped'
        ? (STOP_REASON(s.reason) ?? 'error')
        : null;
  return {
    available: true,
    sessionId: text(s.sessionId),
    accountKey: text(s.accountKey),
    language: LANGUAGE(s.language),
    phase,
    reason,
    since: time(s.since),
    sessionEndsAt: time(s.sessionEndsAt),
    pausedUntil: phase === 'paused' ? time(s.pausedUntil) : null,
    listenOnly: s.listenOnly === true,
    night: s.night === true,
    commandEngine: ENGINE(s.commandEngine),
    noisy: s.noisy === true,
    missingWords: strings(s.missingWords),
    models: readModels(s.models),
    speech: SPEECH(s.speech) ?? 'unknown',
    lastWake: readWakeMoment(s.lastWake),
    meters: readMeters(s.meters),
    // iOS only: Android sends no queue, and its statuses keep their shape.
    ...(s.queue !== undefined ? { queue: readQueueInfo(s.queue) } : {}),
    // iOS only (N1): the recogniser's counters; an older native build sends none.
    ...(s.diagnostic !== undefined ? { diagnostic: readDiagnostic(s.diagnostic) } : {}),
    // iOS only: the failed tries to resume after an interruption (Android keeps its statuses' shape).
    ...(s.resumeTries !== undefined ? { resumeTries: count(s.resumeTries) } : {}),
    // The extra voice phrases native dropped (design 53 section 5.2); an older native build sends none.
    ...(s.extraDropped !== undefined ? { extraDropped: count(s.extraDropped) } : {}),
    // iOS only (design 51 D7 and T11): the voice's quality, "Beep when listening" and the Live Activity of a session.
    ...optional('voiceQuality', VOICE_QUALITY(s.voiceQuality)),
    ...(typeof s.beepOnWake === 'boolean' ? { beepOnWake: s.beepOnWake } : {}),
    ...optional('liveActivity', LIVE_ACTIVITY(s.liveActivity)),
  };
}

/** `{ [key]: value }`, or nothing for a value native did not send (or not a known code). */
function optional<K extends string, V>(key: K, value: V | null): Partial<Record<K, V>> {
  return value === null ? {} : ({ [key]: value } as Record<K, V>);
}

/** A native utterance, or null when it is not one (then the page ignores it and native times out). */
export function readUtterance(raw: unknown): WakeUtterance | null {
  const u = loose(raw);
  const id = text(u.id);
  const sessionId = text(u.sessionId);
  const accountKey = text(u.accountKey);
  const language = LANGUAGE(u.language);
  const spokenAt = time(u.spokenAt);
  const answerBy = time(u.answerBy);
  const engine = ENGINE(u.engine);
  const wake = loose(u.wake);
  const phrase = text(wake.phrase);
  if (
    !id ||
    !sessionId ||
    !accountKey ||
    !language ||
    spokenAt === null ||
    answerBy === null ||
    !engine ||
    !phrase
  ) {
    return null;
  }
  const alternatives = strings(u.alternatives);
  const confidences = Array.isArray(u.confidences) ? u.confidences : [];
  return {
    id,
    sessionId,
    accountKey,
    language,
    spokenAt,
    answerBy,
    alternatives,
    confidences: alternatives.map((_, i) => {
      const value: unknown = confidences[i];
      return typeof value === 'number' && value >= 0 && value <= 1 ? value : null;
    }),
    engine,
    audioPath: AUDIO_PATH(u.audioPath) ?? 'unknown',
    wake: {
      phrase,
      confidence: typeof wake.confidence === 'number' ? wake.confidence : 0,
      partial: flag(wake.partial),
    },
    paused: u.paused === true,
    noisy: u.noisy === true,
    listenOnly: u.listenOnly === true,
  };
}

export function readConfirmation(raw: unknown): WakeConfirmation | null {
  const c = loose(raw);
  const id = text(c.id);
  const sessionId = text(c.sessionId);
  const accountKey = text(c.accountKey);
  const language = LANGUAGE(c.language);
  const token = typeof c.token === 'string' ? c.token : null;
  const answer = CONFIRM_ANSWER(c.answer);
  if (!id || !sessionId || !accountKey || !language || token === null || !answer) return null;
  return {
    id,
    sessionId,
    accountKey,
    language,
    token,
    answer,
    answerBy: answer === 'yes' ? time(c.answerBy) : null,
  };
}

export function readPermissions(raw: unknown): WakePermissions {
  const p = loose(raw);
  return {
    microphone: PERMISSION(p.microphone) ?? 'prompt',
    notifications: PERMISSION(p.notifications) ?? 'prompt',
  };
}

export function readLastStop(raw: unknown): WakeLastStop | null {
  const l = loose(raw);
  const stoppedAt = time(l.stoppedAt);
  const reason = LAST_STOP_REASON(l.reason);
  return stoppedAt !== null && reason ? { stoppedAt, reason } : null;
}

/* ---- The platform. ---- */

function androidWakeWord(): WakeWordPlatform {
  const native = async () => (await loadPlugin()).native;
  return {
    async status() {
      try {
        return readStatus(await call(async () => (await native()).status()));
      } catch (error) {
        if (wakeErrorCode(error) === 'unavailable') return OFF;
        throw error;
      }
    },
    async permissions() {
      return readPermissions(await call(async () => (await native()).checkPermissions()));
    },
    async requestPermissions() {
      // The system dialogs wait for the person: no short timeout.
      return readPermissions(
        await call(async () => (await native()).requestPermissions(), DOWNLOAD_TIMEOUT_MS),
      );
    },
    async prepareModel(origin, language) {
      return readModelStatus(
        await call(
          async () => (await native()).prepareModel({ origin, language }),
          DOWNLOAD_TIMEOUT_MS,
        ),
      );
    },
    async deleteModel(language) {
      await call(async () => (await native()).deleteModel(language ? { language } : {}));
    },
    async start(options) {
      return readStatus(await call(async () => (await native()).start(options)));
    },
    async pause() {
      return readStatus(await call(async () => (await native()).pause()));
    },
    async resume() {
      return readStatus(await call(async () => (await native()).resume()));
    },
    async stop(reason) {
      return readStatus(await call(async () => (await native()).stop({ reason })));
    },
    async claim(ref) {
      // Fail closed: a claim that times out or fails is no claim (the page writes nothing).
      try {
        const { id, sessionId, accountKey } = ref;
        const answer = await call(async () =>
          (await native()).claim({ id, sessionId, accountKey }),
        );
        return answer.granted === true;
      } catch {
        return false;
      }
    },
    async answer(answer) {
      try {
        const result = await call(async () => (await native()).answer(answer));
        return result.accepted === true;
      } catch {
        return false;
      }
    },
    async lastStop() {
      return readLastStop(await call(async () => (await native()).lastStop()));
    },
    async clearLastStop() {
      await call(async () => (await native()).clearLastStop());
    },
    async subscribe(handlers: WakeHandlers, accountKey: string) {
      const handles: ListenerHandle[] = [];
      const removeAll = async () => {
        const all = handles.splice(0);
        await Promise.all(all.map((handle) => handle.remove().catch(() => undefined)));
      };
      const listen = async (
        n: LottiesWakePlugin,
        eventName: 'wakeState' | 'wakeUtterance' | 'wakeConfirmation' | 'wakeModelProgress',
        listener: (event: Loose) => void,
      ) => {
        handles.push(await call(() => n.addListener(eventName, listener)));
      };
      // Another account's (or a malformed) message never reaches the handlers.
      const ours = (value: { accountKey: string } | null) =>
        value !== null && accountKey.length > 0 && value.accountKey === accountKey;
      // A status of another account's session or start never does either; one of no session (null) does.
      const ourStatus = (status: WakeStatus) =>
        accountKey.length > 0 && (status.accountKey === null || status.accountKey === accountKey);
      try {
        const n = await native();
        const { state, utterance, confirmation, modelProgress } = handlers;
        if (state) {
          await listen(n, 'wakeState', (event) => {
            const read = readStatus(event);
            if (ourStatus(read)) state(read);
          });
        }
        if (utterance) {
          await listen(n, 'wakeUtterance', (event) => {
            const read = readUtterance(event);
            if (read && ours(read)) utterance(read);
          });
        }
        if (confirmation) {
          await listen(n, 'wakeConfirmation', (event) => {
            const read = readConfirmation(event);
            if (read && ours(read)) confirmation(read);
          });
        }
        if (modelProgress) {
          await listen(n, 'wakeModelProgress', (event) => {
            const read = readModelProgress(event);
            if (read) modelProgress(read);
          });
        }
      } catch (error) {
        await removeAll();
        throw new WakeError(wakeErrorCode(error));
      }
      return removeAll;
    },
  };
}

/**
 * The wake word service of this device: the Android plugin inside the Android app, the WebKit handler inside the iOS
 * app (platform/wakeWordIos.ts, design 51 section 17); null everywhere else.
 */
export function wakeWordPlatform(): WakeWordPlatform | null {
  if (!isNativeApp()) return null;
  const platform = nativePlatform();
  if (platform === 'android') return androidWakeWord();
  if (platform === 'ios') {
    return iosWakeWord({ readStatus, readModelStatus, readPermissions, readLastStop, off: OFF });
  }
  return null;
}
