import type { WakeCommandGrammar } from '../../handsFree/commandGrammar';
import type { WakeQueueEntry } from '../../handsFree/wakeQueue';
import type { TierReason, WakePlan } from '../../handsFree/wakeRules';
import type { HandsFreeCommand } from '../../voice/commandParser';
import type { ActivityText } from '../liveActivityText';

/*
 * The contract of the wake word core that runs in JavaScriptCore on the iPhone (docs/design/51-wake-word.md section
 * 17.3.3). Native calls `globalThis.LottiesWakeCore.call(name, inputJson)` and gets JSON text back: strings in and out,
 * no objects shared, no state kept between calls. `call` never throws: `{"ok":true,"value":...}` or
 * `{"ok":false,"error":"bad_input"|"unknown_entry"|"exception"}` with no message text. Nothing the person said is kept,
 * logged or returned: the recognised text comes in, the parsed command and sentences go out.
 */

export type Lang = 'pt-BR' | 'en';

/** The versions of what the core reads and writes. */
export const CORE_VERSION = 1;
export const SNAPSHOT_FORMAT_VERSION = 1;
export const QUEUE_FORMAT_VERSION = 1;

export type CoreError = 'bad_input' | 'unknown_entry' | 'exception';

export type CoreResult<T> = { ok: true; value: T } | { ok: false; error: CoreError };

/** `call('version', '{}')`. `bundle` names the build (its commit), never a secret. */
export interface CoreVersion {
  core: typeof CORE_VERSION;
  snapshotFormat: typeof SNAPSHOT_FORMAT_VERSION;
  queueFormat: typeof QUEUE_FORMAT_VERSION;
  bundle: string;
}

/** `call('selfCheck', '{}')`: fixed cases in both languages; `problems` are codes only. */
export interface CoreSelfCheck {
  ok: boolean;
  problems: string[];
}

/** `call('wakeData', '{"language":"pt-BR"}')`: everything native needs of a language, from the committed data. */
export interface CoreWakeData {
  language: Lang;
  /** The default voice tag: "pt-BR", "en-US". */
  locale: string;
  wake: { phrases: string[]; distractors: string[]; unk: '[unk]'; confidenceMin: number };
  confirm: { yes: string[]; no: string[]; listenMs: number };
  /** Spellings and words native must never say (its SelfWake check). */
  selfWake: string[];
  timings: {
    commandStartWindowMs: number;
    toneAfterSilenceMs: number;
    afterToneWindowMs: number;
    commandMaxMs: number;
    pauseMinutes: number;
  };
  session: {
    limitChoicesHours: number[];
    allowUntilStopped: boolean;
    stopBelowBatteryPercent: number;
  };
  /**
   * The committed command grammar of the language (handsFree/commandGrammar*.json). With the snapshot's voice phrases
   * as input (`CoreWakeDataInput.phrases`), their grammar phrases in `extra` (design 53 section 5.3); native checks the
   * committed words fail closed and drops each extra phrase with a word its model lacks (`WakeStatus.extraDropped`).
   */
  commandGrammar: WakeCommandGrammar;
  /** Native compares it with the bundled model. */
  modelPin: { name: string; sha256: string | null; bytes: number };
  /**
   * Native's own sentences, from the catalog (wakeCore.speech). `notLoggedNight`: the night mode's notification when a
   * question could not be asked (design 51 section 18; shown, never spoken).
   */
  sentences: { notConfirmed: string; openApp: string; checkInApp: string; notLoggedNight: string };
  /**
   * The Live Activity's fixed texts in the session language (design 51 T11; catalog wakeCore.activity, liveActivityText.ts):
   * shown on the lock screen, never spoken. Native shows no activity without them (an older core).
   */
  activity: Record<ActivityText, string>;
}

/** `call('wakeData', CoreWakeDataInput)`. */
export interface CoreWakeDataInput {
  language: Lang;
  /**
   * The snapshot's `phrases` member as native read it at session start (design 53 section 5.3), or absent. Used only
   * when it is one, of this core's build; anything else is ignored (never `bad_input`).
   */
  phrases?: unknown;
}

/** `call('decide', CoreDecideInput)`. */
export interface CoreDecideInput {
  language: Lang;
  /** Native's clock, epoch ms. */
  nowMs: number;
  accountKey: string;
  utterance: {
    /** A UUID made at the wake: the queue entry id and the event id. */
    id: string;
    /** Epoch ms, the end of the wake word: the entry's clock. */
    spokenAt: number;
    alternatives: string[];
    confidences: (number | null)[];
  };
  /**
   * The snapshot file as parsed JSON, or null. Its voice phrases (`phrases`, design 53 section 5.3) are read only when
   * they are of this core's build; a broken member is ignored, never a bad snapshot.
   */
  snapshot: unknown;
  /** The queue file as parsed JSON, or null (an empty queue). */
  queue: unknown;
  /**
   * The entry ids the last `wakeReadQueue` handed to the page and that are not acknowledged yet (the drain may be
   * writing them). An undo never removes one of them: it is undone as a written entry. Absent: none.
   */
  inFlight?: string[];
}

/** What native does with the queue after a `write`: append the entry the core made, or remove a queued one. */
export type CoreApply = { op: 'append'; entry: WakeQueueEntry } | { op: 'remove'; id: string };

/**
 * The core's answer. `code` is the outcome or refusal code (native counters only, never shown or said as words); a
 * parser refusal gives its reason (`not_understood` reasons such as `question`, `negation`). `label`: the command in a
 * few words for the Live Activity (design 51 T11, liveActivityText.ts `activityLabel`: "Mamadeira 120 ml"), absent when
 * none fits; never a name, free text or what was heard, never a medicine's name, amount, unit or interval.
 */
export type CoreDecision =
  | { kind: 'ignored' }
  | { kind: 'info'; code: string; speech: string }
  | { kind: 'refused'; code: string; speech: string }
  | { kind: 'control'; control: 'pause' | 'stop'; speech: string }
  | { kind: 'write'; code: string; apply: CoreApply; speech: string; label?: string }
  | { kind: 'ask'; code: string; speech: string; pending: CorePending; label?: string };

/** A question waiting for its "sim": opaque to native, kept in memory only, handed back to `confirm`. */
export interface CorePending {
  v: 1;
  id: string;
  language: Lang;
  spokenAt: number;
  babyId: string;
  command: HandsFreeCommand;
  plan: WakePlan;
  asked: TierReason[];
  /** The queued entry an undo removes instead of writing, else null. */
  undoQueued: string | null;
}

/** `call('confirmation', CoreConfirmationInput)`: the yes/no stage's result (`parseConfirmation`). */
export interface CoreConfirmationInput {
  language: Lang;
  alternatives: string[];
  /** Native passes the lowest word confidence of the result as the first. */
  confidences: (number | null)[];
}

export interface CoreConfirmation {
  answer: 'yes' | 'no' | 'none';
}

/** `call('confirm', CoreConfirmInput)`, only after a yes: `write` or `refused`. */
export interface CoreConfirmInput {
  language: Lang;
  nowMs: number;
  accountKey: string;
  pending: CorePending;
  snapshot: unknown;
  queue: unknown;
  /** As in `decide`: a queued entry in flight is never removed (the answer is `refused`, `checkInApp`). */
  inFlight?: string[];
}

/** The entry points of `call`. */
export const CORE_ENTRIES = [
  'version',
  'selfCheck',
  'wakeData',
  'decide',
  'confirmation',
  'confirm',
] as const;
export type CoreEntry = (typeof CORE_ENTRIES)[number];

/** What `entry.ts` puts on `globalThis`. */
export interface LottiesWakeCoreGlobal {
  version: typeof CORE_VERSION;
  call(name: string, input: string): string;
}
