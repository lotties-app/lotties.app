import type {
  BottleContent,
  BreastSide,
  CommandKind,
  DiaperKind,
  HandsFreeCommand,
  PauseTarget,
} from '../commandParser';

/*
 * The intents a voice phrase may name (docs/design/53-voice-synonym-catalog.md section 2.3): existing commands of the
 * hands-free parser with fixed values, resolved by text key through one registry (section 2.6), never by number. Not
 * here on purpose: `undo` (never delete, owner rule), `log_medication` and `ask_medication_reminder` (medicine by voice
 * stays in code, handsFree/wakeMedication.ts), and the session controls (part of the wake form). An entry whose intent
 * is not a key of `PHRASE_INTENTS`, or whose slots are not exactly the intent's, is dropped. Pure.
 */

export type PhraseIntent =
  | 'bottle'
  | 'nursing_start'
  | 'nursing_stop'
  | 'sleep_start'
  | 'sleep_end'
  | 'diaper'
  | 'pause'
  | 'resume'
  | 'ask_milk_today'
  | 'ask_last_feed'
  | 'ask_last_sleep'
  | 'ask_last_diaper';

/** The commands no phrase may ever give (a compile error below if one joins `PhraseIntent`). */
export type LockedIntent = 'undo' | 'log_medication' | 'ask_medication_reminder';
type NoLockedIntent = Extract<PhraseIntent, LockedIntent> extends never ? true : false;
const NO_LOCKED_INTENT: NoLockedIntent = true;
void NO_LOCKED_INTENT;

export type SlotValue = string | null;

export interface IntentSpec {
  /** Writes to the log (a new entry, a stop, a pause or resume); false: a question, read only. */
  writes: boolean;
  /** The phrase holds exactly one `{amount}` slot (bottle only, required there). */
  amount: boolean;
  /** Each fixed slot and its choices; an entry names every slot, no other key. */
  slots: Readonly<Record<string, readonly SlotValue[]>>;
}

const CONTENTS: readonly (BottleContent | null)[] = [null, 'formula', 'breast_milk'];
const SIDES: readonly (BreastSide | null)[] = [null, 'left', 'right'];
const DIAPERS: readonly DiaperKind[] = ['wet', 'dirty', 'both'];
const TARGETS: readonly (PauseTarget | null)[] = [null, 'nursing', 'bottle', 'sleep'];

const write = (slots: IntentSpec['slots'] = {}, amount = false): IntentSpec => ({
  writes: true,
  amount,
  slots,
});
const read = (slots: IntentSpec['slots'] = {}): IntentSpec => ({
  writes: false,
  amount: false,
  slots,
});

/** The registry of v1 (design 53 section 2.3). */
export const PHRASE_INTENTS: Readonly<Record<PhraseIntent, IntentSpec>> = {
  bottle: write({ content: CONTENTS }, true),
  nursing_start: write({ side: SIDES }),
  nursing_stop: write(),
  sleep_start: write(),
  sleep_end: write(),
  diaper: write({ diaper: DIAPERS }),
  pause: write({ target: TARGETS }),
  resume: write({ target: TARGETS }),
  ask_milk_today: read(),
  ask_last_feed: read(),
  ask_last_sleep: read(),
  ask_last_diaper: read({ diaper: [null, ...DIAPERS] }),
} satisfies Readonly<Record<PhraseIntent & CommandKind, IntentSpec>>;

/** The intent a stored text key names, or null (never an inherited member such as "constructor"). */
export function phraseIntentOf(key: string): PhraseIntent | null {
  return Object.hasOwn(PHRASE_INTENTS, key) ? (key as PhraseIntent) : null;
}

/** Exactly the intent's slots, each with one of its choices (S1). */
export function slotsValid(
  intent: PhraseIntent,
  slots: Readonly<Record<string, unknown>>,
): boolean {
  const schema = PHRASE_INTENTS[intent].slots;
  const keys = Object.keys(slots);
  const expected = Object.keys(schema);
  if (keys.length !== expected.length) return false;
  return expected.every(
    (key) => Object.hasOwn(slots, key) && schema[key].some((choice) => choice === slots[key]),
  );
}

/** Slots already checked by `slotsValid`. */
export type PhraseSlots = Readonly<Record<string, SlotValue>>;

const slot = <T extends string>(slots: PhraseSlots, key: string) =>
  (slots[key] ?? null) as T | null;

/** The command an entry gives (`amountMl` for a bottle, read from its slot). */
export function phraseCommand(
  intent: PhraseIntent,
  slots: PhraseSlots,
  amountMl = 0,
): HandsFreeCommand {
  switch (intent) {
    case 'bottle':
      return { kind: 'bottle', amountMl, content: slot<BottleContent>(slots, 'content') };
    case 'nursing_start':
      return { kind: 'nursing_start', side: slot<BreastSide>(slots, 'side') };
    case 'diaper':
      return { kind: 'diaper', diaper: slot<DiaperKind>(slots, 'diaper') ?? 'both' };
    case 'pause':
      return { kind: 'pause', target: slot<PauseTarget>(slots, 'target') };
    case 'resume':
      return { kind: 'resume', target: slot<PauseTarget>(slots, 'target') };
    case 'ask_last_diaper':
      return { kind: 'ask_last_diaper', diaper: slot<DiaperKind>(slots, 'diaper') };
    case 'nursing_stop':
    case 'sleep_start':
    case 'sleep_end':
    case 'ask_milk_today':
    case 'ask_last_feed':
    case 'ask_last_sleep':
      return { kind: intent };
  }
}
