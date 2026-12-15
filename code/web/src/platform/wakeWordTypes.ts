import type { WakeLanguage } from '../handsFree/wakeConfig';
import type { WakeSnapshotFile } from '../handsFree/wakeQueue';

export type { WakeLanguage, WakeSnapshotFile };

/*
 * The contract between the web layer and the native wake word service of the Android app (local Capacitor plugin
 * `LottiesWake`, code/mobile/android/wake; docs/design/51-wake-word.md section 3.4 and "Contract (as built)", section
 * 3.6, which also lists what the web host calls, in which order, and which events it handles).
 *
 * Two wake languages, pt-BR ("lótis") and English ("Lotties"), one per session: the page starts a session with one
 * language's data (handsFree/wakeLanguage.ts `wakeLanguageData`), and everything the session sends carries that
 * `language`, which the page parses with. Each language has its own model on the phone; both may be installed.
 *
 * Native listens (stage 1 Vosk spotter, stage 2 command recogniser), hands what it heard to the live page as a
 * `WakeUtterance`, and speaks what the page answers. Native never writes events: the page's hands-free runner stays the
 * only writer (design 51 section 3.5). The page must `claim` an utterance before it writes; native grants a claim only
 * before `answerBy` (the 3 s of design 3.4), so a write can never follow the "I could not log that now" sentence.
 *
 * On iOS (design 51 section 17, T10) the same `WakeWordPlatform` runs over the app's WebKit handler
 * (platform/wakeWordIos.ts): native decides every command itself and queues it, so `claim` and `answer` are always
 * false and no utterance or confirmation ever reaches the page; `WakeQueuePlatform` adds the snapshot and the queue.
 *
 * Audio never crosses this contract. The recognised alternatives and the sentences to speak exist only in memory on
 * both sides: never logged, stored or sent.
 *
 * Every utterance and confirmation carries the session id (made by native at start) and the opaque `accountKey` the
 * page gave at start; claims and answers must carry both back, and native refuses any other pair. So a page after a
 * sign-out or an account switch can neither receive (`subscribe` filters by account key) nor claim an old session's
 * utterance.
 */

/** Where the service is. `off`: not running (never started, or stopped and gone). */
export type WakePhase =
  | 'off'
  | 'starting'
  /** Stage 1: the spotter listens for the wake word. */
  | 'listening'
  /** A wake word was heard; waiting up to 1 s for the command to start, then a soft tone and 5 s more. */
  | 'wake_heard'
  /** Stage 2: the command recogniser has the audio from the end of the wake word. */
  | 'command'
  /** A `wakeUtterance` was sent; waiting for the page's claim or answer until `answerBy`. */
  | 'waiting_page'
  /** The page claimed the utterance (it may write); waiting for its answer. */
  | 'writing'
  /** Speaking or playing a tone; the spotter is muted. */
  | 'answering'
  /** After an `ask` answer: listening for "sim" (the confirm grammar) for `confirm.listenMs`. */
  | 'confirming'
  | 'paused'
  /** Stopped for `reason`; the service is gone right after this state. */
  | 'stopped';

export type WakePauseReason =
  /** Pause 30 min (app, notification) or `control: 'pause'` by voice; resumes at `pausedUntil`. */
  | 'user'
  /** A phone call: the system silences other capturers; resumes when the call ends. */
  | 'call'
  /** Another app took the microphone (the one started last wins); resumes when it gives it back. */
  | 'mic_taken'
  /**
   * iOS (design 51 section 17, D8): a call, Siri, an alarm or another app's audio interrupted the audio session. Native
   * tries again when the interruption ends, on a route change and when the app becomes active; it may stay paused until
   * Lotties is opened.
   */
  | 'interrupted';

export type WakeStopReason =
  /** Stop in the app or in the notification. */
  | 'user'
  /** The page answered `control: 'stop'` ("lótis, pare de ouvir", "Lotties, stop listening"). */
  | 'voice'
  /** The session limit was reached. */
  | 'limit'
  /** Battery under `session.stopBelowBatteryPercent` and not charging. */
  | 'battery'
  /** The app was swiped away from the recent apps. */
  | 'task_removed'
  /** Reasons the page gives to `stop` (sign-out, account switch, consent lost, a role that cannot log, opt-out). */
  | 'signed_out'
  | 'account_switch'
  | 'consent_required'
  | 'role_cannot_log'
  | 'opted_out'
  /** The model is missing or damaged, or a grammar word is not in its vocabulary (`missingWords`). Fail closed. */
  | 'model_problem'
  /** No on-device system recogniser that takes our audio, and no Vosk command grammar to fall back on. */
  | 'command_engine_unavailable'
  | 'microphone_denied'
  | 'notifications_denied'
  /** The microphone could not be opened, or it failed while listening. */
  | 'audio_error'
  /** iOS: the command core (JavaScriptCore) did not load, failed its self-check, threw or hung. Fail closed. */
  | 'core_problem'
  | 'error';

/** How a session ended while the app was not running, read from the native last-state file (times only). */
export type WakeLastStopReason = WakeStopReason | 'reboot' | 'killed';

export type WakeModelState = 'absent' | 'downloading' | 'ready' | 'problem';

export type WakeModelProblem =
  /** wakeModel.json has no SHA-256 pin: nothing is downloaded. */
  | 'not_pinned'
  | 'network'
  /** The server answered something else than the file (404, 5xx, a wrong Content-Range). */
  | 'http'
  /** The file is not the pinned size. */
  | 'size'
  /** The file is not the pinned SHA-256. */
  | 'checksum'
  /** The archive is damaged, has an unsafe path or is larger than allowed. */
  | 'unzip'
  | 'storage'
  /** The installed model could not be loaded by Vosk. */
  | 'load';

export interface WakeModelStatus {
  state: WakeModelState;
  problem: WakeModelProblem | null;
  receivedBytes: number;
  /** The pinned size (that language's wakeModel*.json `bytes`). */
  totalBytes: number;
  /** Where the model comes from: downloaded (Android) or part of the app (the iOS wake build); absent when unknown. */
  source?: 'download' | 'bundled';
}

/** A `wakeModelProgress` event: one language's model download. */
export interface WakeModelProgress extends WakeModelStatus {
  language: WakeLanguage;
}

/** Stage 2 engine: the phone's on-device recogniser fed our audio (Android 13+), or Vosk with the command grammar. */
export type WakeCommandEngine = 'system' | 'vosk';

/**
 * The session's last wake (`WakeStatus.lastWake`), for the guided wake test and the listen-only soak (design 51
 * sections 6.3 and 6.4): kept after the command ends, so a wake with no command is seen too. Engine spellings and
 * numbers only, never speech.
 */
export interface WakeMoment {
  /** The engine spelling that woke it (from the wake list), never shown as a word. */
  phrase: string;
  confidence: number;
  /** Confirmed by two partial results in a row rather than a final one. */
  partial: boolean;
  /** Epoch ms of the end of the wake word (as `WakeUtterance.spokenAt`): a new value is a new wake. */
  at: number;
  /** The keyguard showed at the wake; null when native could not tell. */
  screenLocked: boolean | null;
}

/** `WakeStatus.meters` (design 51 section 6.5): what native can measure for the soak; null fields are unknown. */
export interface WakeMeters {
  /** CPU time of the whole app process since it started (ms), not of the audio thread alone. */
  cpuMs: number | null;
  /** Battery level 0-100 as the service reads it for its low-battery stop. */
  batteryPercent: number | null;
  charging: boolean | null;
  /** Final spotter results of this session that held a wake phrase below the threshold (no wake). */
  rejectedWakes: number | null;
}

export interface WakeStatus {
  /** The service exists in this build (the `LOTTIES_WAKE_WORD` Gradle flag); false everywhere else. */
  available: boolean;
  /** The running (or last) session, null when none started yet (also for a start stopped before it began). */
  sessionId: string | null;
  /**
   * The account key that session (or start) was started with; null when none. A host compares it with its own
   * before acting on a status it got from `status()` (`subscribe` already drops other accounts' statuses).
   */
  accountKey: string | null;
  /** That session's (or start's) wake language; null when none. */
  language: WakeLanguage | null;
  phase: WakePhase;
  /** For `paused` a pause reason, for `stopped` a stop reason, else null. */
  reason: WakePauseReason | WakeStopReason | null;
  /** Epoch ms when the phase began (device clock). */
  since: number | null;
  /** Epoch ms of the session limit; null: until stopped (or not running). */
  sessionEndsAt: number | null;
  /** Epoch ms when a `user` pause ends. */
  pausedUntil: number | null;
  listenOnly: boolean;
  night: boolean;
  commandEngine: WakeCommandEngine | null;
  /** The adaptive threshold is raised (the gate was open most of the last minute: TV, crying). */
  noisy: boolean;
  /** With `model_problem`: the grammar words the model does not know (configuration words, never speech). */
  missingWords: string[];
  /**
   * The running (or last) session's extra grammar phrases (`WakeCommandGrammar.extra`) native dropped because the model
   * lacks one of their words (design 53 section 5.2); a count, never the words. Absent from builds that do not send it.
   */
  extraDropped?: number;
  /** Every wake language's model on this phone (both may be installed). */
  models: Record<WakeLanguage, WakeModelStatus>;
  /**
   * Spoken answers: an offline voice of the session's language exists (`offline_voice`; its locale, else for English
   * another English region), or tones only (`tones_only`: then no tier B question can be asked, see `ask`).
   */
  speech: 'offline_voice' | 'tones_only' | 'unknown';
  /** The running (or last) session's last wake; null before its first wake, with no session, or an older service. */
  lastWake: WakeMoment | null;
  /** Null with no running session, or from an older service that does not report them. */
  meters: WakeMeters | null;
  /**
   * iOS only (design 51 section 17.3.2): this account's queue of commands waiting for the page (count, and the oldest
   * spoken moment). Absent on Android.
   */
  queue?: WakeQueueInfo | null;
  /**
   * iOS only (design 51 section 17.10, package N1): what reached the wake recogniser in this session. Absent on Android
   * and from an older native build; null with no running session.
   */
  diagnostic?: WakeDiagnostic | null;
  /**
   * iOS only (design 51 section 17.7): in a pause caused by an interruption (`reason: 'interrupted'`), how many tries to
   * resume failed so far (another app holds the audio); 0 otherwise. Absent on Android.
   */
  resumeTries?: number;
  /**
   * iOS only (design 51 D7, 2026-12-09): the quality of the session's voice (`default` is the basic one every iPhone
   * has), never its name. Absent on Android, with tones only, with no session and from an older native build.
   */
  voiceQuality?: WakeVoiceQuality;
  /** iOS only (design 51 T11): the session's "Beep when listening". Absent elsewhere. */
  beepOnWake?: boolean;
  /** iOS only (design 51 T11): the session's Live Activity on the lock screen. Absent elsewhere. */
  liveActivity?: WakeLiveActivity;
}

export type WakeVoiceQuality = 'premium' | 'enhanced' | 'default';

/**
 * Where the iOS session's Live Activity stands (design 51 T11): `showing` (the wake tone plays only with "Beep when
 * listening"), `unsupported` (iOS before 16.2), `disabled` (turned off for Lotties in the phone's settings), `failed`
 * (the request failed), `ended` (ended, dismissed, or Apple's 8 hours). In every state but `showing` the tone plays.
 */
export type WakeLiveActivity = 'showing' | 'unsupported' | 'disabled' | 'failed' | 'ended';

/** Which mode the iOS audio session runs in (a build-time test option; `default` is the normal behaviour). */
export type WakeAudioMode = 'default' | 'measurement';

/**
 * The wake recogniser's counters (iOS, design 51 17.10). Numbers and codes only: never a word, a sound or a text. All
 * times are ms since the session started (a monotonic clock), not epoch times.
 */
export interface WakeDiagnostic {
  /** The session's age when native read the counters, ms: shows how old `lastSpotFeedAtMs` is. */
  sessionMs: number;
  /** Audio fed to the wake recogniser, ms (only while the stage was spotting). */
  spotterFedMs: number;
  /** When the last chunk went to the recogniser; null before the first. */
  lastSpotFeedAtMs: number | null;
  /** How many times the stage was set to spotting (after any echo guard). */
  spotArms: number;
  /** All audio that reached the stages, ms, in any mode: compare with `spotterFedMs`. */
  audioFedMs: number;
  /** Chunks of audio that reached the stages, and how many of them were silent (peak under about -60 dBFS). */
  audioChunks: number;
  silentChunks: number;
  /** Input level of the last 5 s in whole dBFS (-90 floor, 0 full scale); null when no audio arrived in them. */
  inputPeakDb: number | null;
  inputRmsDb: number | null;
  /** Non-empty partial and final results of the wake recogniser (counts only, never the words) and rejected wakes. */
  spotterPartials: number;
  spotterFinals: number;
  rejectedWakes: number;
  /** Listening, audio arriving, yet nothing fed to the recogniser for 5 s. */
  stalled: boolean;
  /** The audio session's mode of this build; null when native did not say. */
  audioMode: WakeAudioMode | null;
  /**
   * Stage 2, the core's decisions and the yes/no stage of this session, counted (iOS wake test build, design 51
   * 17.11, F1): `wakes`, `stage2_began`, `speech_words`, `partial_unk_only`, `decide_ask`, `answer_yes`... Codes and
   * counts only. Absent from builds that do not send them.
   */
  cycles?: Record<string, number> | null;
}

export interface WakeQueueInfo {
  count: number;
  /** Epoch ms of the oldest entry's spoken moment; null when the queue is empty. */
  oldestSpokenAt: number | null;
}

export type WakePermissionState = 'granted' | 'denied' | 'prompt';

export interface WakePermissions {
  microphone: WakePermissionState;
  /** Android 13+ POST_NOTIFICATIONS; always `granted` below 13 when notifications are on. */
  notifications: WakePermissionState;
}

/**
 * The stage 2 grammar of the Vosk fallback (handsFree/commandGrammar.ts `commandGrammar(language)`, the committed
 * commandGrammar.json / commandGrammar.en.json). Phrases follow that language's phrase rule: lower-case words
 * separated by single spaces, NFC, plus `[unk]`. Native checks every word against the model's vocabulary and refuses
 * to listen on a miss (`model_problem`).
 */
export interface WakeCommandGrammar {
  version: number;
  /** Must equal the `name` of the session language's pin (wakeModel.json, wakeModel.en.json). */
  model: string;
  /** Must be the session's `language` (else `invalid`). */
  language: WakeLanguage;
  phrases: string[];
  /**
   * The voice phrases this phone kept (docs/design/53-voice-synonym-catalog.md section 5.2), absent when none: the
   * expanded extra phrases and the document version they come from. Same phrase rule as `phrases`, none of them in
   * `phrases`, no `[unk]`, no duplicate, `phrases` plus these at most 20,000. Native checks `phrases` as before (fail
   * closed) but drops each extra phrase with a word its model lacks, counts the drops in `WakeStatus.extraDropped`, and
   * compiles `phrases` plus the kept extras. An older native build ignores the member.
   */
  extra?: { phrasesVersion: number; phrases: string[] };
}

export interface WakeStartOptions {
  /**
   * The session's wake language (`wakeLanguageData(language).language`): its wake phrases, yes/no words, model,
   * native strings and voice. Fixed for the session; to change it, stop and start again.
   */
  language: WakeLanguage;
  /**
   * The tag of the phone's own recogniser and voice (`wakeLanguageData(language).recognizerTag`): `pt-BR` for pt-BR,
   * an English tag with a region (`en-US`, `en-GB`...) for English; bare `en` or another language's tag is `invalid`.
   * Native falls back within English only (another installed English region), never to another language.
   */
  locale: string;
  /**
   * Opaque key of the signed-in account on this device (8-128 of `A-Z a-z 0-9 . _ : -`, never an e-mail or a name,
   * for example a hash of the local database name), echoed on everything the session sends.
   */
  accountKey: string;
  /** One of `session.limitChoicesHours`, or null for "until I stop" (`session.allowUntilStopped`). */
  limitHours: number | null;
  /** Tones only, no spoken sentences (Q4). */
  night: boolean;
  /** The listen-only soak (design 51 section 6.4): utterances carry `listenOnly`, nothing is spoken, claims are refused. */
  listenOnly: boolean;
  /** `auto`: the system recogniser when the phone has it (Android 13+, language installed), else Vosk (Q11). */
  commandEngine: 'auto' | WakeCommandEngine;
  /**
   * Required whenever stage 2 can be Vosk (`wakeLanguageData(language).commandGrammar`); null fails closed with
   * `command_engine_unavailable` when Vosk would be needed.
   */
  commandGrammar: WakeCommandGrammar | null;
  /**
   * iOS only (design 51 T11): the wake tone plays even while the Live Activity shows "Go ahead". Absent: off. Never
   * sent to Android.
   */
  beepOnWake?: boolean;
}

/** Which utterance of which session and account a claim or an answer is about. */
export interface WakeRef {
  id: string;
  sessionId: string;
  accountKey: string;
}

/** Native to page: a command heard after a wake word. */
export interface WakeUtterance extends WakeRef {
  /** UUID, made by native at the wake; becomes the event id of what the page writes (idempotent). */
  id: string;
  /** The session's wake language: parse `alternatives` with it (`understandWake(..., { locale: language })`). */
  language: WakeLanguage;
  /** Epoch ms of the end of the wake word: the entry's clock (design 51 section 3.5). */
  spokenAt: number;
  /** Epoch ms: claim or answer before this, else native says "could not log that now" and refuses the claim. */
  answerBy: number;
  /** Best first; memory only. */
  alternatives: string[];
  /** One per alternative, 0-1, null when the engine gives none (Vosk n-best gives none). */
  confidences: (number | null)[];
  engine: WakeCommandEngine;
  /** `own_mic`: the system recogniser ignored our audio and opened the microphone itself (our capture went silent). */
  audioPath: 'ours' | 'own_mic' | 'unknown';
  /** The engine spelling that woke it and its confidence: diagnostics for the guided test, never shown as a word. */
  wake: {
    phrase: string;
    confidence: number;
    /** Confirmed by two partial results rather than a final one; null when an older service did not say. */
    partial: boolean | null;
  };
  /** The person paused after the wake word (the wake tone played). */
  paused: boolean;
  /** Heard while the threshold was raised: tier B (design 51 section 4.3). */
  noisy: boolean;
  /** Listen-only soak: plan, never write, answer `ignored`. */
  listenOnly: boolean;
}

/** Native to page: what was heard after an `ask` answer. `none`: silence or anything else within `confirm.listenMs`. */
export interface WakeConfirmation extends WakeRef {
  /** The session's wake language. */
  language: WakeLanguage;
  /** The page's own `token` from the `ask` answer, echoed. */
  token: string;
  answer: 'yes' | 'no' | 'none';
  /** For `yes`: claim and answer before this (native says "could not log that now" after it). Null otherwise. */
  answerBy: number | null;
}

/**
 * Page to native, for an utterance or a `yes` confirmation, with its `sessionId` and `accountKey` (`WakeAnswer`).
 * Every `speech` is in the session's language and must never say the wake word, a wake phrase or a spelling of it
 * (that language's `wake.phrases`, `recognized.spellings`, `spokenWakeWord`: "Lotties", "lótis", "lotes", "lottie"...):
 * the phone would hear itself; native refuses such an answer (`answer` is false). Say "the app" / "o aplicativo".
 * An `ask` sentence must not end with a confirm word (its last two words are checked against `confirm.yes` and
 * `confirm.no`): its own echo would be the sound the yes/no stage waits for. Put the instruction first ("Diga sim
 * para anotar a temperatura de 38 vírgula 5 graus.", "Say yes to log a temperature of 38.5 degrees."); native refuses
 * "... Confirma? Diga sim." (`answer` is false). An `ask` that cannot be spoken (no offline voice, `speech:
 * tones_only`, or night) never opens the yes/no window: native plays the refusal tone and sends `wakeConfirmation`
 * `none`; nothing is written.
 */
export type WakeAnswerBody =
  /** Written (after a granted claim): speak, then the success tone. */
  | { id: string; kind: 'logged'; speech: string }
  /** A question's answer (no write): speak. */
  | { id: string; kind: 'info'; speech: string }
  /** Not written, with the reason: refusal tone, then speak. */
  | { id: string; kind: 'refused'; speech: string }
  /** Nothing to do (no command, listen-only): silence. */
  | { id: string; kind: 'ignored' }
  /** Tier B: speak the question, then listen for "sim"; `token` comes back in `wakeConfirmation`. */
  | { id: string; kind: 'ask'; speech: string; token: string }
  /** Session control by voice: speak, then pause (`pause.minutes` of wakeConfig) or stop. */
  | { id: string; kind: 'control'; control: 'pause' | 'stop'; speech: string };

export type WakeAnswer = WakeAnswerBody & { sessionId: string; accountKey: string };

export type WakeErrorCode =
  /** No native service in this build or outside the Android app. */
  | 'unavailable'
  /**
   * A session or a start is running or still starting, or the last session's service is still shutting down (start:
   * retry after the next `wakeState` with phase `stopped` or `off`, or after about a second); or a download is running.
   */
  | 'busy'
  /** Start needs the app on screen (a tap): Android refuses a microphone service started from the background. */
  | 'not_visible'
  | 'microphone_denied'
  | 'notifications_denied'
  | 'model_absent'
  | 'model_problem'
  | 'command_engine_unavailable'
  | 'battery'
  /** The options are not acceptable (limit not offered, bad grammar, bad origin, unknown language, bad locale). */
  | 'invalid'
  | 'timeout'
  /** iOS: the command core did not load or failed its self-check (fail closed). */
  | 'core_problem'
  | 'error';

/** Every `WakeErrorCode` (the readers map anything else to `error`). */
export const WAKE_ERROR_CODES: readonly WakeErrorCode[] = [
  'unavailable',
  'busy',
  'not_visible',
  'microphone_denied',
  'notifications_denied',
  'model_absent',
  'model_problem',
  'command_engine_unavailable',
  'battery',
  'invalid',
  'timeout',
  'core_problem',
  'error',
];

export class WakeError extends Error {
  readonly code: WakeErrorCode;

  constructor(code: WakeErrorCode, message: string = code) {
    super(message);
    this.name = 'WakeError';
    this.code = code;
  }
}

export interface WakeLastStop {
  /** Epoch ms; for `reboot` and `killed` the last time the service was known alive (within a minute). */
  stoppedAt: number;
  reason: WakeLastStopReason;
}

export interface WakeHandlers {
  /** Statuses of this account's sessions and starts, and of no session (`accountKey` null); never another account's. */
  state?: (status: WakeStatus) => void;
  utterance?: (utterance: WakeUtterance) => void;
  confirmation?: (confirmation: WakeConfirmation) => void;
  modelProgress?: (progress: WakeModelProgress) => void;
}

export interface WakeWordPlatform {
  status(): Promise<WakeStatus>;
  permissions(): Promise<WakePermissions>;
  /** Asks for the microphone and (Android 13+) notifications; call from a tap. */
  requestPermissions(): Promise<WakePermissions>;
  /**
   * Downloads `language`'s pinned model from `origin` (the Lotties web origin, https), checks it, installs it next to
   * the other language's. Resumable. One download at a time (`busy`).
   */
  prepareModel(origin: string, language: WakeLanguage): Promise<WakeModelStatus>;
  /**
   * With a language: stops a session or start in it (`opted_out`) and deletes that language's model and partial
   * download. Without: stops any session or start and deletes every model, partial downloads and the last-state file
   * (opt-out, sign-out, account switch).
   */
  deleteModel(language?: WakeLanguage): Promise<void>;
  /**
   * Call from a tap while the app is on screen. Resolves with `starting`; the session's own statuses follow as
   * `wakeState` events. A `stop` or `deleteModel` right after it always wins (the service then opens nothing).
   */
  start(options: WakeStartOptions): Promise<WakeStatus>;
  pause(): Promise<WakeStatus>;
  resume(): Promise<WakeStatus>;
  stop(reason: WakeStopReason): Promise<WakeStatus>;
  /**
   * Before writing for an utterance or a `yes`: true means write now and answer; false (also on any error or
   * timeout of the call: fail closed) means write nothing.
   */
  claim(ref: WakeRef): Promise<boolean>;
  /**
   * False when native no longer waits for this id (late, unknown, another session or account, a `logged` answer
   * without a granted claim, an `ask` ending with a confirm word) or the call failed.
   */
  answer(answer: WakeAnswer): Promise<boolean>;
  lastStop(): Promise<WakeLastStop | null>;
  clearLastStop(): Promise<void>;
  /**
   * Listens to the service. Utterances and confirmations reach the handlers only when they carry `accountKey`;
   * statuses only when they carry `accountKey` or no account (null); progress always does. The returned function
   * removes the listeners. Rejects with a WakeError (after removing any listener it had added) when the plugin cannot
   * be listened to.
   */
  subscribe(handlers: WakeHandlers, accountKey: string): Promise<() => Promise<void>>;
}

/** A change of an account's iOS queue (the `lotties:wake` event `{type: 'queue'}`). */
export interface WakeQueueChange {
  accountKey: string;
  count: number;
}

/**
 * The iOS side of the wake mode (design 51 section 17, D1 and 17.3): native decides and queues parsed commands, the
 * page writes the snapshot native plans on and drains the queue through the runner. Native never writes events.
 */
export interface WakeQueuePlatform {
  readonly kind: 'ios';
  /** Replaces this account's snapshot file (17.3.4). */
  writeSnapshot(accountKey: string, snapshot: WakeSnapshotFile): Promise<void>;
  /** The queue file's text (an empty envelope when none); the page reads it strictly (wakeWord/queueDrain.ts). */
  readQueue(accountKey: string): Promise<unknown>;
  /**
   * Removes these entry ids; resolves with the count left. `written` (design 51 T11): those of `ids` that are in the log
   * (written now or before), so the Live Activity may say "logged" instead of "queued"; the others were listed as not
   * logged or dropped.
   */
  ackQueue(accountKey: string, ids: string[], written?: string[]): Promise<number>;
  /** Stops that account's session and deletes its folder (sign-out, opt-out). */
  clearAccount(accountKey: string): Promise<void>;
  /** Stops another account's session and deletes every other account's folder (a new account's mount). */
  clearOthers(accountKey: string): Promise<void>;
  /** Queue changes of every account (the listener filters by its own key); returns the removal. */
  onQueue(listener: (change: WakeQueueChange) => void): () => void;
  /**
   * The wake test build's cycle log of this account (design 51 17.11): the file's text, an empty one when none; the
   * page reads it strictly (wakeWord/wakeCycles.ts). It holds text the recognisers heard: read only for the report.
   */
  readCycles(accountKey: string): Promise<unknown>;
  /** Deletes every account's cycle log on this phone (the clean-up of a former account's data). */
  clearCycles(): Promise<void>;
}

export type IosWakeWordPlatform = WakeWordPlatform & WakeQueuePlatform;

/** Whether this platform is the iOS one (queue, snapshot). */
export function isWakeQueuePlatform(
  platform: WakeWordPlatform | null,
): platform is IosWakeWordPlatform {
  return platform !== null && (platform as Partial<WakeQueuePlatform>).kind === 'ios';
}
