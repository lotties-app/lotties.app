import { COMMAND_GRAMMAR_VERSIONS } from '../handsFree/commandGrammar';
import { WAKE_MODELS } from '../handsFree/wakeConfig';
import {
  WAKE_ERROR_CODES,
  WakeError,
  type IosWakeWordPlatform,
  type WakeErrorCode,
  type WakeHandlers,
  type WakeLastStop,
  type WakeModelStatus,
  type WakePermissions,
  type WakeQueueChange,
  type WakeStartOptions,
  type WakeStatus,
} from './wakeWordTypes';

/*
 * The wake word mode on iOS (docs/design/51-wake-word.md section 17, T10; contract 17.3.1, bridge 17.3.2): the app's
 * own WebKit handler `lotties` (code/mobile/ios/App/App/LottiesBridgeViewController.swift, the wake methods answered by
 * the `LottiesWake` package of the wake build only; a build without it answers every `wake*` method with
 * `unavailable: ...`). Native hears, decides (the TypeScript core in JavaScriptCore), answers and queues parsed
 * commands; the page never claims or answers (both are false), receives no utterance or confirmation, writes the
 * snapshot native plans on and drains the queue (wakeWord/iosQueueHost.ts). Every reply is checked by the same
 * readers as Android's (injected by platform/wakeWord.ts, which owns them); an error reply is a string that starts with
 * a `WakeErrorCode` and ": ". Events arrive as `window` `CustomEvent('lotties:wake', {detail})`: a status (`state`,
 * filtered by account as Android's subscription is) or a queue change (`queue`). No reply or event holds recognised
 * text or a sentence, except `wakeCycles` (the wake test build's cycle log, read only for the wake report).
 */

/** The readers platform/wakeWord.ts owns (passed in, so the two files do not import each other). */
export interface WakeReaders {
  readStatus(raw: unknown): WakeStatus;
  readModelStatus(raw: unknown): WakeModelStatus;
  readPermissions(raw: unknown): WakePermissions;
  readLastStop(raw: unknown): WakeLastStop | null;
  /** The status of a build or device without the service. */
  off: WakeStatus;
}

/** The WebKit handler with a reply (`WKScriptMessageHandlerWithReply`). */
interface ReplyHandler {
  postMessage(message: object): Promise<unknown>;
}

/** The DOM event native dispatches. */
export const WAKE_EVENT = 'lotties:wake';

const CALL_TIMEOUT_MS = 8000;
/** The microphone dialog waits for the person. */
const DIALOG_TIMEOUT_MS = 30 * 60_000;

function handler(): ReplyHandler | undefined {
  const scope = globalThis as {
    webkit?: { messageHandlers?: Record<string, ReplyHandler | undefined> };
  };
  return scope.webkit?.messageHandlers?.lotties;
}

const KNOWN: ReadonlySet<string> = new Set<string>(WAKE_ERROR_CODES);

/** A rejected reply as a wake error: the code before ": " (or the whole text), anything else `error`. */
export function iosWakeErrorCode(error: unknown): WakeErrorCode {
  if (error instanceof WakeError) return error.code;
  const text =
    typeof error === 'string' ? error : error instanceof Error ? error.message : String(error);
  const code = /^([a-z_]+)(?::|$)/.exec(text.trim())?.[1];
  return code && KNOWN.has(code) ? (code as WakeErrorCode) : 'error';
}

async function post(
  method: string,
  body: object = {},
  timeoutMs = CALL_TIMEOUT_MS,
): Promise<unknown> {
  const lotties = handler();
  if (!lotties) throw new WakeError('unavailable');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new WakeError('timeout')), timeoutMs);
  });
  try {
    return await Promise.race([lotties.postMessage({ method, ...body }), timeout]);
  } catch (error) {
    throw new WakeError(iosWakeErrorCode(error));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The page's start options as native takes them on iOS (17.3.1): Vosk only, the core's grammar. Its voice phrases
 * (`extra`, docs/design/53-voice-synonym-catalog.md section 5.3) must name the version of the snapshot this page last
 * wrote for the account (`snapshotPhrases`, undefined when it wrote none): native builds the extra grammar from that
 * snapshot through the core's `wakeData`, so a grammar of another version would not be the one heard.
 */
export function checkStart(
  options: WakeStartOptions,
  snapshotPhrases: number | null | undefined = undefined,
): void {
  if (options.commandEngine === 'system') throw new WakeError('invalid');
  const grammar = options.commandGrammar;
  if (
    grammar !== null &&
    (grammar.language !== options.language ||
      grammar.version !== COMMAND_GRAMMAR_VERSIONS[options.language] ||
      grammar.model !== WAKE_MODELS[options.language].name)
  ) {
    throw new WakeError('invalid');
  }
  const extra = grammar?.extra;
  if (
    extra !== undefined &&
    (!Number.isSafeInteger(extra.phrasesVersion) ||
      extra.phrasesVersion <= 0 ||
      !Array.isArray(extra.phrases) ||
      extra.phrases.length === 0 ||
      extra.phrasesVersion !== snapshotPhrases)
  ) {
    throw new WakeError('invalid');
  }
}

type Loose = Record<string, unknown>;
const loose = (value: unknown): Loose =>
  typeof value === 'object' && value !== null ? (value as Loose) : {};

/** A `queue` event, or null when it is not one. */
export function readQueueChange(detail: unknown): WakeQueueChange | null {
  const d = loose(detail);
  if (d.type !== 'queue' || typeof d.accountKey !== 'string' || d.accountKey === '') return null;
  const count =
    typeof d.count === 'number' && Number.isFinite(d.count) && d.count >= 0
      ? Math.floor(d.count)
      : 0;
  return { accountKey: d.accountKey, count };
}

function listen(listener: (detail: unknown) => void): () => void {
  const onEvent = (event: Event) => listener((event as CustomEvent<unknown>).detail);
  window.addEventListener(WAKE_EVENT, onEvent);
  return () => window.removeEventListener(WAKE_EVENT, onEvent);
}

/** The iOS platform over the WebKit handler (platform/wakeWord.ts `wakeWordPlatform()` returns it in the iOS app). */
export function iosWakeWord(readers: WakeReaders): IosWakeWordPlatform {
  const { readStatus, readModelStatus, readPermissions, readLastStop, off } = readers;
  const status = async (method: string, body: object = {}) => readStatus(await post(method, body));
  /** Per account, the voice phrases version of the snapshot this page last wrote (null: none), for `checkStart`. */
  const snapshotPhrases = new Map<string, number | null>();
  return {
    kind: 'ios',
    async status() {
      try {
        return await status('wakeStatus');
      } catch (error) {
        if (iosWakeErrorCode(error) === 'unavailable') return off;
        throw error;
      }
    },
    async permissions() {
      const read = readPermissions(await post('wakePermissions'));
      // iOS shows no notification while listening: never asked, never in the way.
      return { microphone: read.microphone, notifications: 'granted' };
    },
    async requestPermissions() {
      const read = readPermissions(await post('wakeRequestPermissions', {}, DIALOG_TIMEOUT_MS));
      return { microphone: read.microphone, notifications: 'granted' };
    },
    async prepareModel(_origin, language) {
      // The models are part of the wake build: nothing is downloaded (`ready` with `source: 'bundled'`, or `absent`).
      return readModelStatus(await post('wakePrepareModel', { language }));
    },
    async deleteModel(language) {
      // Stops a session (`opted_out`) and clears the last state; the bundled models stay in the app.
      await post('wakeDeleteModel', language ? { language } : {});
    },
    async start(options) {
      checkStart(options, snapshotPhrases.get(options.accountKey));
      return status('wakeStart', { options });
    },
    pause: () => status('wakePause'),
    resume: () => status('wakeResume'),
    stop: (reason) => status('wakeStop', { reason }),
    // Native decides and answers on iOS (design 51 D1): the page never claims nor answers.
    claim: async () => false,
    answer: async () => false,
    async lastStop() {
      return readLastStop(await post('wakeLastStop'));
    },
    async clearLastStop() {
      await post('wakeClearLastStop');
    },
    async subscribe(handlers: WakeHandlers, accountKey: string) {
      const { state } = handlers;
      // Utterances, confirmations and download progress never come on iOS; only statuses do.
      const remove = state
        ? listen((detail) => {
            const d = loose(detail);
            if (d.type !== 'state') return;
            const read = readStatus(d.status);
            // Another account's session never reaches the page; one of no session (null) does.
            if (
              accountKey.length > 0 &&
              (read.accountKey === null || read.accountKey === accountKey)
            ) {
              state(read);
            }
          })
        : () => undefined;
      return async () => remove();
    },
    async writeSnapshot(accountKey, snapshot) {
      await post('wakeWriteSnapshot', { accountKey, json: JSON.stringify(snapshot) });
      snapshotPhrases.set(accountKey, snapshot.phrases?.version ?? null);
    },
    readQueue: (accountKey) => post('wakeReadQueue', { accountKey }),
    async ackQueue(accountKey, ids, written = []) {
      const left = await post('wakeAckQueue', { accountKey, ids, written });
      return typeof left === 'number' && Number.isFinite(left) && left >= 0 ? Math.floor(left) : 0;
    },
    async clearAccount(accountKey) {
      snapshotPhrases.delete(accountKey);
      await post('wakeClearAccount', { accountKey });
    },
    async clearOthers(accountKey) {
      await post('wakeClearOthers', { accountKey });
    },
    // The wake test build's cycle log (design 51 17.11): text the recognisers heard, read only for the report.
    readCycles: (accountKey) => post('wakeCycles', { accountKey }),
    async clearCycles() {
      await post('wakeClearCycles');
    },
    onQueue(listener) {
      return listen((detail) => {
        const change = readQueueChange(detail);
        if (change) listener(change);
      });
    },
  };
}
