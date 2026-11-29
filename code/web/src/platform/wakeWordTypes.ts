/*
 * The contract between the web layer and the native wake word service of the Android app (local Capacitor plugin
 * `LottiesWake`, code/mobile/android/wake; docs/design/51-wake-word.md section 3.4 and "Contract (as built)").
 *
 * Native listens (stage 1 Vosk spotter, stage 2 command recogniser), hands what it heard to the live page as a
 * `WakeUtterance`, and speaks what the page answers. Native never writes events: the page's hands-free runner stays the
 * only writer (design 51 section 3.5). The page must `claim` an utterance before it writes; native grants a claim only
 * before `answerBy` (the 3 s of design 3.4), so a write can never follow the "I could not log that now" sentence.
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
  | 'mic_taken';

export type WakeStopReason =
  /** Stop in the app or in the notification. */
  | 'user'
  /** The page answered `control: 'stop'` ("lótis, pare de ouvir"). */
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
  /** The pinned size (wakeModel.json `bytes`). */
  totalBytes: number;
}

/** Stage 2 engine: the phone's on-device recogniser fed our audio (Android 13+), or Vosk with the command grammar. */
export type WakeCommandEngine = 'system' | 'vosk';

export interface WakeStatus {
  /** The service exists in this build (the `LOTTIES_WAKE_WORD` Gradle flag); false everywhere else. */
  available: boolean;
  /** The running (or last) session, null when none started yet. */
  sessionId: string | null;
  /** The account key that session was started with. */
  accountKey: string | null;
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
  model: WakeModelStatus;
  /** Spoken answers: an offline voice of the locale exists (`offline_voice`), or tones only. */
  speech: 'offline_voice' | 'tones_only' | 'unknown';
}

export type WakePermissionState = 'granted' | 'denied' | 'prompt';

export interface WakePermissions {
  microphone: WakePermissionState;
  /** Android 13+ POST_NOTIFICATIONS; always `granted` below 13 when notifications are on. */
  notifications: WakePermissionState;
}

/**
 * The stage 2 grammar of the Vosk fallback, produced by task T1's generator from the parser lexicon (it does not exist
 * yet). Phrases follow wakeConfig.json's rule: lower-case words separated by single spaces, NFC, plus `[unk]`. Native
 * checks every word against the model's vocabulary and refuses to listen on a miss (`model_problem`).
 */
export interface WakeCommandGrammar {
  version: number;
  /** Must equal wakeModel.json `name`. */
  model: string;
  language: 'pt-BR';
  phrases: string[];
}

export interface WakeStartOptions {
  /** wakeConfig.json `language`; pt-BR only (design 51 Q17). */
  locale: 'pt-BR';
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
  /** Required whenever stage 2 can be Vosk; null fails closed with `command_engine_unavailable`. */
  commandGrammar: WakeCommandGrammar | null;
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
  wake: { phrase: string; confidence: number };
  /** The person paused after the wake word (the wake tone played). */
  paused: boolean;
  /** Heard while the threshold was raised: tier B (design 51 section 4.3). */
  noisy: boolean;
  /** Listen-only soak: plan, never write, answer `ignored`. */
  listenOnly: boolean;
}

/** Native to page: what was heard after an `ask` answer. `none`: silence or anything else within `confirm.listenMs`. */
export interface WakeConfirmation extends WakeRef {
  /** The page's own `token` from the `ask` answer, echoed. */
  token: string;
  answer: 'yes' | 'no' | 'none';
  /** For `yes`: claim and answer before this (native says "could not log that now" after it). Null otherwise. */
  answerBy: number | null;
}

/**
 * Page to native, for an utterance or a `yes` confirmation, with its `sessionId` and `accountKey` (`WakeAnswer`).
 * An `ask` sentence must not end with a confirm word (its last two words are checked against `confirm.yes` and
 * `confirm.no`): its own echo would be the sound the yes/no stage waits for. Put the instruction first ("Diga sim
 * para anotar a temperatura de 38 vírgula 5 graus."); native refuses "... Confirma? Diga sim." (`answer` is false).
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
  /** Already running (start), or a download is running. */
  | 'busy'
  /** Start needs the app on screen (a tap): Android refuses a microphone service started from the background. */
  | 'not_visible'
  | 'microphone_denied'
  | 'notifications_denied'
  | 'model_absent'
  | 'model_problem'
  | 'command_engine_unavailable'
  | 'battery'
  /** The options are not acceptable (limit not offered, bad grammar, bad origin). */
  | 'invalid'
  | 'timeout'
  | 'error';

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
  state?: (status: WakeStatus) => void;
  utterance?: (utterance: WakeUtterance) => void;
  confirmation?: (confirmation: WakeConfirmation) => void;
  modelProgress?: (progress: WakeModelStatus) => void;
}

export interface WakeWordPlatform {
  status(): Promise<WakeStatus>;
  permissions(): Promise<WakePermissions>;
  /** Asks for the microphone and (Android 13+) notifications; call from a tap. */
  requestPermissions(): Promise<WakePermissions>;
  /** Downloads the pinned model from `origin` (the Lotties web origin, https), checks it, installs it. Resumable. */
  prepareModel(origin: string): Promise<WakeModelStatus>;
  /** Stops listening and deletes the model, a partial download and the last-state file (opt-out, sign-out). */
  deleteModel(): Promise<void>;
  /** Call from a tap while the app is on screen. */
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
   * Listens to the service. Utterances and confirmations reach the handlers only when they carry `accountKey`; state
   * and progress always do. The returned function removes the listeners. Rejects with a WakeError (after removing any
   * listener it had added) when the plugin cannot be listened to.
   */
  subscribe(handlers: WakeHandlers, accountKey: string): Promise<() => Promise<void>>;
}
