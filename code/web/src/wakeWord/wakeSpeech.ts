import type { HandsFreeOutcome } from '../handsFree/handsFreeRules';
import type { WakeConfig, WakeLanguage } from '../handsFree/wakeConfig';
import type { WakeReason } from '../handsFree/wakeParser';
import type { WakeRefusal } from '../handsFree/wakeRules';
import { mlToFlOz } from '../units/convert';
import type { UnitSystem } from '../units/system';

/*
 * What the phone says in the wake word mode (docs/design/51-wake-word.md sections 3.6 and 4.2; catalog
 * wakeWord.speech.*): short sentences in the session's language (never the app's), facts only, never advice, never a
 * baby's, formula's or person's name, never a medicine's name. A sentence never says the wake word, a wake phrase or a
 * spelling of it (the phone would wake on its own voice: `namesWakeWord`, the same rule as native SelfWake), and an
 * `ask` never ends with a confirm word (`endsWithConfirmWord`, native EchoGuard): the instruction comes first ("Diga sim
 * para anotar ..."). Native refuses a sentence that breaks either rule; the host never sends one (it falls back to
 * `safeRefusal`). Pure: no I/O. The words come from an injected text backend (`SpeechText`, design 51 section 17 D3):
 * the page passes pageSpeechText.ts (i18next and Intl, so Android's sentences stay as they were), the iOS core passes
 * core/coreSpeechText.ts (the same catalogs, no Intl), and a parity test keeps the two equal.
 */

/** A plan's outcome (wakeRules.ts `WakePlan`): a hands-free outcome, or nothing planned without a consent. */
export type PlannedOutcome = HandsFreeOutcome | { code: 'consent_required' };

/** Where the words come from: the catalog lookup and the three things a sentence formats. */
export interface SpeechText {
  /** The catalog's text of `key` in `lng`, with `{{x}}` filled in and `count` choosing `_one` / `_other`. */
  t(key: string, options: { lng: WakeLanguage } & Record<string, unknown>): string;
  /** "09:05": the local time of an instant (UTC ISO), 24-hour, two digits each. */
  time(iso: string, language: WakeLanguage): string;
  /** "10 minutes ago", "há 2 horas": `targetMs` relative to `nowMs` (minutes under an hour, hours under a day, days). */
  relative(targetMs: number, nowMs: number, language: WakeLanguage): string;
  /** A number with at most `digits` decimals, no grouping, in the language's decimal mark ("38,5", "38.5"). */
  number(value: number, language: WakeLanguage, digits: number): string;
}

/** The language and the text backend: all a sentence without amounts needs. */
export interface SpeechWords {
  language: WakeLanguage;
  text: SpeechText;
}

export interface SpeechContext extends SpeechWords {
  units: UnitSystem;
  /** The page's (or the core's input) clock, for "an hour ago" in the answers. */
  now: Date;
}

/** Words of a sentence as native splits them (lower case, NFC, letters, digits and inner apostrophes). */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFC')
    .replace(/’/g, "'")
    .split(/[^\p{L}\p{N}']+/u)
    .map((word) => word.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
}

/**
 * Whether `sentence` says the spoken wake word, a recognised spelling (also with "'s") or a wake phrase as consecutive
 * words: native's SelfWake.names (code/mobile/android/wake Guards.kt) on this language's config.
 */
export function namesWakeWord(
  sentence: string,
  config: Pick<WakeConfig, 'spokenWakeWord' | 'recognized' | 'wake'>,
): boolean {
  const heard = words(sentence);
  if (heard.length === 0) return false;
  const single = new Set(
    [...config.recognized.spellings, config.spokenWakeWord].flatMap((spelling) => words(spelling)),
  );
  if (heard.some((word) => single.has(word) || single.has(word.replace(/'s$/, '')))) return true;
  return config.wake.phrases
    .map(words)
    .filter((phrase) => phrase.length > 0)
    .some((phrase) =>
      heard.some((_, at) => phrase.every((word, offset) => heard[at + offset] === word)),
    );
}

/** Whether one of the last two words of `sentence` is a yes or no word of the config (native EchoGuard). */
export function endsWithConfirmWord(
  sentence: string,
  config: Pick<WakeConfig, 'confirm'>,
): boolean {
  const last = sentence
    .toLowerCase()
    .normalize('NFC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .slice(-2);
  const confirm = new Set(
    [...config.confirm.yes, ...config.confirm.no].flatMap((phrase) => phrase.split(' ')),
  );
  return last.some((word) => confirm.has(word));
}

/** A number as it should be spoken: pt-BR says the decimal comma ("38 vírgula 5"); no thousands separator. */
export function spokenNumber(value: number, words: SpeechWords, digits = 1): string {
  const text = words.text.number(value, words.language, digits);
  return words.language === 'pt-BR' ? text.replace(',', ' vírgula ') : text;
}

/** An amount of milk in words of the person's system ("120 mililitros", "4 ounces"; storage stays metric). */
export function spokenVolume(
  ml: number,
  context: Pick<SpeechContext, 'language' | 'units' | 'text'>,
): string {
  const lng = context.language;
  const { t } = context.text;
  if (context.units === 'us') {
    const ounces = Math.round(mlToFlOz(ml) * 10) / 10;
    return Number.isInteger(ounces)
      ? t('wakeWord.speech.ounces', { count: ounces, lng })
      : t('wakeWord.speech.ouncesDecimal', { value: spokenNumber(ounces, context), lng });
  }
  return t('wakeWord.speech.ml', { count: Math.round(ml), lng });
}

/** "12 minutos", "1 hour and 5 minutes". */
export function spokenDuration(totalMinutes: number, words: SpeechWords): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const lng = words.language;
  const { t } = words.text;
  const minuteText = t('wakeWord.speech.minutes', { count: rest, lng });
  if (hours === 0) return t('wakeWord.speech.minutes', { count: minutes, lng });
  const hourText = t('wakeWord.speech.hours', { count: hours, lng });
  return rest === 0
    ? hourText
    : t('wakeWord.speech.hoursMinutes', { hours: hourText, minutes: minuteText, lng });
}

/** "38 vírgula 5" / "38.5": the temperature confirmation's value (step 3 of design 51 section 5). */
export function temperatureAsk(celsius: number, words: SpeechWords): string {
  return words.text.t('wakeWord.speech.ask.temperature', {
    value: spokenNumber(celsius, words),
    lng: words.language,
  });
}

const bottleAmount = (
  outcome: Extract<HandsFreeOutcome, { code: 'bottle_logged' | 'bottle_started' }>,
  context: SpeechContext,
) => {
  const amount = spokenVolume(outcome.amountMl, context);
  const lng = context.language;
  const { t } = context.text;
  if (outcome.content === 'formula') return t('wakeWord.speech.bottleFormula', { amount, lng });
  if (outcome.content === 'breast_milk') {
    return t('wakeWord.speech.bottleBreastMilk', { amount, lng });
  }
  return amount;
};

/** The sentence of a written outcome ("Mamadeira de 120 mililitros anotada."). Null for a code that writes nothing. */
export function loggedSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const { t } = context.text;
  switch (outcome.code) {
    case 'bottle_logged':
      return t('wakeWord.speech.done.bottleLogged', {
        amount: bottleAmount(outcome, context),
        lng,
      });
    case 'bottle_started':
      return t('wakeWord.speech.done.bottleStarted', {
        amount: bottleAmount(outcome, context),
        lng,
      });
    case 'nursing_started':
      return t(`wakeWord.speech.done.nursingStarted.${outcome.side}`, { lng });
    case 'nursing_stopped':
      return t('wakeWord.speech.done.nursingStopped', {
        duration: spokenDuration((outcome.leftSeconds + outcome.rightSeconds) / 60, context),
        lng,
      });
    case 'sleep_started':
      return t(`wakeWord.speech.done.sleepStarted.${outcome.sleepKind}`, { lng });
    case 'sleep_ended':
      return t('wakeWord.speech.done.sleepEnded', {
        duration: spokenDuration(outcome.minutes, context),
        lng,
      });
    case 'diaper_logged':
      return t(`wakeWord.speech.done.diaper.${outcome.diaper}`, { lng });
    case 'undone':
      return t(`wakeWord.speech.done.undone.${outcome.entry}`, { lng });
    case 'timer_paused':
      return t(`wakeWord.speech.done.paused.${outcome.timer}`, { lng });
    case 'timer_resumed':
      return t(`wakeWord.speech.done.resumed.${outcome.timer}`, { lng });
    case 'medication_logged':
      return t('wakeWord.speech.done.medicationLogged', { lng });
    default:
      return null;
  }
}

/** The tier B question for a plan's outcome, instruction first ("Diga sim para anotar ..."). Null when none fits. */
export function askSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const { t } = context.text;
  switch (outcome.code) {
    case 'bottle_logged':
      return t('wakeWord.speech.ask.bottle', { amount: bottleAmount(outcome, context), lng });
    case 'bottle_started':
      return t('wakeWord.speech.ask.bottleStarted', {
        amount: bottleAmount(outcome, context),
        lng,
      });
    case 'nursing_started':
      return t(`wakeWord.speech.ask.nursingStarted.${outcome.side}`, { lng });
    case 'nursing_stopped':
      return t('wakeWord.speech.ask.nursingStopped', { lng });
    case 'sleep_started':
      return t(`wakeWord.speech.ask.sleepStarted.${outcome.sleepKind}`, { lng });
    case 'sleep_ended':
      return t('wakeWord.speech.ask.sleepEnded', { lng });
    case 'diaper_logged':
      return t(`wakeWord.speech.ask.diaper.${outcome.diaper}`, { lng });
    case 'undone':
      return t(`wakeWord.speech.ask.undone.${outcome.entry}`, { lng });
    case 'timer_paused':
      return t(`wakeWord.speech.ask.paused.${outcome.timer}`, { lng });
    case 'timer_resumed':
      return t(`wakeWord.speech.ask.resumed.${outcome.timer}`, { lng });
    // No amount, no unit, no name (design 51 section 18.7): only that the dose was given, after the warning.
    case 'medication_logged':
      return `${medicationWarning(context)} ${t('wakeWord.speech.ask.medication', { lng })}`;
    default:
      return null;
  }
}

/**
 * The question when an entry of the same kind, with no conflicting value, was just created for the baby by anyone (a
 * repeat, wakeRules.ts `recentTwin`): it says that there is one already, by kind only (true whoever logged it and
 * whatever details it holds), then asks ("Já existe uma mamadeira anotada agora há pouco. Diga sim para anotar de
 * novo.").
 */
export function twinAskSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const { t } = context.text;
  const kind = (() => {
    switch (outcome.code) {
      case 'bottle_logged':
      case 'bottle_started':
        return 'bottle' as const;
      case 'diaper_logged':
        return 'diaper' as const;
      case 'nursing_started':
        return 'nursing' as const;
      case 'sleep_started':
        return 'sleep' as const;
      case 'medication_logged':
        return 'medication' as const;
      default:
        return 'other' as const;
    }
  })();
  const ask = t('wakeWord.speech.ask.duplicate', {
    what: t(`wakeWord.speech.twin.${kind}`, { lng }),
    lng,
  });
  return kind === 'medication' ? `${medicationWarning(context)} ${ask}` : ask;
}

/**
 * The sentence every medicine dose question starts with (owner decision, design 51 section 18.7): the phone plans on its
 * own copy of the log, so a dose someone else gave may not be in it yet. Never dropped or shortened (it may pass the
 * length cap); it names no wake word and does not end with a confirm word.
 */
export function medicationWarning(words: SpeechWords): string {
  return words.text.t('wakeWord.speech.ask.medicationWarning', { lng: words.language });
}

/**
 * The answers of the last-diaper and last-sleep questions (design 51 section 18): when, and the kind of what was found;
 * facts only. A diaper asked by kind names its own kind when it differs (a mixed one answers "the last dirty diaper").
 */
function lastAnswer(
  outcome: Extract<
    PlannedOutcome,
    { code: 'last_diaper' | 'no_diapers' | 'last_sleep' | 'no_sleeps' }
  >,
  context: SpeechContext,
): string {
  const lng = context.language;
  const { t } = context.text;
  const when = (iso: string) => ({
    time: context.text.time(iso, lng),
    ago: context.text.relative(Date.parse(iso), context.now.getTime(), lng),
  });
  switch (outcome.code) {
    case 'no_diapers':
      return t(`wakeWord.speech.answer.noDiapers.${outcome.asked ?? 'any'}`, { lng });
    case 'no_sleeps':
      return t('wakeWord.speech.answer.noSleeps', { lng });
    case 'last_diaper': {
      const values = { ...when(outcome.at), lng };
      const asked = outcome.asked;
      if (asked === null) return t(`wakeWord.speech.answer.lastDiaper.${outcome.diaper}`, values);
      const said = t(`wakeWord.speech.answer.lastDiaperOf.${asked}`, values);
      return outcome.diaper === asked || outcome.diaper === 'other'
        ? said
        : `${said} ${t(`wakeWord.speech.answer.diaperWas.${outcome.diaper}`, { lng })}`;
    }
    case 'last_sleep': {
      if (outcome.endedAt === null) {
        return t(`wakeWord.speech.answer.sleepRunning.${outcome.sleepKind}`, {
          ...when(outcome.at),
          lng,
        });
      }
      return t(`wakeWord.speech.answer.lastSleep.${outcome.sleepKind}`, {
        start: context.text.time(outcome.at, lng),
        end: context.text.time(outcome.endedAt, lng),
        ago: when(outcome.endedAt).ago,
        lng,
      });
    }
  }
}

/**
 * The sentence every medicine reminder answer ends with (design 32 section 5.4, the Alexa adapter's `MedicationNotice`):
 * the family's own reminders, never a recommendation. The wake mode says "the app" / "o aplicativo" where Alexa says
 * "Lotties": a sentence never names the wake word (`namesWakeWord`).
 */
export function medicationNotice(words: SpeechWords): string {
  return words.text.t('wakeWord.speech.answer.medicationNotice', { lng: words.language });
}

/** The reminder answer (design 51 section 18.7): how many are due now and the next time within 12 hours. */
function reminderAnswer(
  outcome: Extract<PlannedOutcome, { code: 'medication_reminder' }>,
  context: SpeechContext,
): string {
  const lng = context.language;
  const { t } = context.text;
  if (outcome.due === 0 && outcome.nextAt === null) {
    return t('wakeWord.speech.answer.medicationNone', { lng });
  }
  const due =
    outcome.due === 0
      ? t('wakeWord.speech.answer.medicationNoneDue', { lng })
      : t('wakeWord.speech.answer.medicationDue', { count: outcome.due, lng });
  if (outcome.nextAt === null) return due;
  const next = t('wakeWord.speech.answer.medicationNext', {
    time: context.text.time(outcome.nextAt, lng),
    lng,
  });
  return `${due} ${next}`;
}

/**
 * The answer to one of the questions. Null for any other code. `asOf` (the iOS core's "as far as this phone knows") is
 * added at the end, except for a medicine reminder answer, which always ends with `medicationNotice`: it goes before it.
 */
export function infoSpeech(
  outcome: PlannedOutcome,
  context: SpeechContext,
  asOf: string | null = null,
): string | null {
  const said = answerSpeech(outcome, context);
  if (said === null) return null;
  const medicine = outcome.code === 'medication_reminder' || outcome.code === 'reminder_unknown';
  const parts = [said, asOf, medicine ? medicationNotice(context) : null];
  return parts.filter((part): part is string => part !== null && part !== '').join(' ');
}

function answerSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const { t } = context.text;
  switch (outcome.code) {
    case 'medication_reminder':
      return reminderAnswer(outcome, context);
    case 'reminder_unknown':
      return t('wakeWord.speech.refused.reminder_unknown', { lng });
    case 'last_feed': {
      const values = {
        time: context.text.time(outcome.at, lng),
        ago: context.text.relative(Date.parse(outcome.at), context.now.getTime(), lng),
        amount: outcome.amountMl === null ? '' : spokenVolume(outcome.amountMl, context),
        lng,
      };
      if (outcome.running) {
        return outcome.method === 'bottle'
          ? t('wakeWord.speech.answer.lastFeedRunningBottle', values)
          : t('wakeWord.speech.answer.lastFeedRunning', values);
      }
      if (outcome.method === 'bottle' && outcome.amountMl !== null) {
        return t('wakeWord.speech.answer.lastFeedBottle', values);
      }
      if (outcome.method === 'breast') {
        return t(`wakeWord.speech.answer.lastFeedBreast.${outcome.side ?? 'unknown'}`, values);
      }
      return t('wakeWord.speech.answer.lastFeedOther', values);
    }
    case 'no_feeds':
    case 'no_milk_today':
      return t(`wakeWord.speech.answer.${outcome.code}`, { lng });
    case 'last_diaper':
    case 'no_diapers':
    case 'last_sleep':
    case 'no_sleeps':
      return lastAnswer(outcome, context);
    case 'milk_today':
      return outcome.preparedMl > outcome.drunkMl
        ? t('wakeWord.speech.answer.milkTodayPrepared', {
            drunk: spokenVolume(outcome.drunkMl, context),
            prepared: spokenVolume(outcome.preparedMl, context),
            lng,
          })
        : t('wakeWord.speech.answer.milkToday', {
            drunk: spokenVolume(outcome.drunkMl, context),
            lng,
          });
    default:
      return null;
  }
}

/** Every reason the wake parser gives (a test keeps this list equal to the `WakeReason` union and the catalog). */
export const WAKE_REASONS = [
  'empty',
  'no_intent',
  'negation',
  'question',
  'report',
  'time',
  'conflict',
  'stray_number',
  'ambiguous_amount',
  'content_conflict',
  'invalid_number',
  'diaper_kind',
  'no_running',
  'medication',
  'delete',
  'undo_alone',
  'pause_alone',
  'unknown_word',
  'state',
  'bottle_word',
  'fragment',
  'bare_stop',
  'count',
  'cut_number',
  'side_alone',
  'alternatives_disagree',
  'cut_short',
  'formula_dose',
  'instruction',
] as const satisfies readonly WakeReason[];

// Compile-time completeness: a reason added to the parser without a sentence fails `tsc` here.
type MissingReason = Exclude<WakeReason, (typeof WAKE_REASONS)[number]>;
const _everyReason: MissingReason extends never ? true : never = true;
void _everyReason;

/** Refusals the host adds to the rules' own (the app is not ready, the log moved after a "sim", a broken clock). */
export type HostRefusal = 'changed' | 'noBaby' | 'notReady' | 'clock' | 'consent_required';

/** The sentence of a refusal: why nothing was written (or, for the questions' codes, the answer). */
export function refusedSpeech(
  outcome: WakeRefusal | { code: HostRefusal },
  context: SpeechContext,
): string {
  const lng = context.language;
  const { t } = context.text;
  switch (outcome.code) {
    case 'not_understood':
      return t(`wakeWord.speech.refused.reason.${outcome.reason}`, { lng });
    case 'out_of_range':
      return t('wakeWord.speech.refused.out_of_range', {
        amount: spokenVolume(outcome.amountMl, context),
        lng,
      });
    case 'changed':
    case 'noBaby':
    case 'notReady':
    case 'clock':
    case 'consent_required':
      return t(`wakeWord.speech.refused.${outcome.code}`, { lng });
    case 'last_feed':
    case 'no_feeds':
    case 'milk_today':
    case 'no_milk_today':
    case 'last_diaper':
    case 'no_diapers':
    case 'last_sleep':
    case 'no_sleeps':
    case 'medication_reminder':
    case 'reminder_unknown':
      return infoSpeech(outcome, context) ?? safeRefusal(context);
    case 'bottle_logged':
    case 'bottle_started':
    case 'nursing_started':
    case 'nursing_stopped':
    case 'sleep_started':
    case 'sleep_ended':
    case 'diaper_logged':
    case 'undone':
    case 'timer_paused':
    case 'timer_resumed':
    case 'medication_logged':
      // A written code never comes here; if it did, saying it was logged would be false.
      return safeRefusal(context);
    default:
      return t(`wakeWord.speech.refused.${outcome.code}`, { lng });
  }
}

/** The sentence said when a computed one breaks a rule: never the wake word, never a confirm word at its end. */
export function safeRefusal(words: SpeechWords): string {
  return words.text.t('wakeWord.speech.refused.notUnderstood', { lng: words.language });
}

/** The sentences of the two session controls. */
export function controlSpeech(
  control: 'pause' | 'stop',
  pauseMinutes: number,
  words: SpeechWords,
): string {
  const lng = words.language;
  return control === 'pause'
    ? words.text.t('wakeWord.speech.control.pause', { minutes: pauseMinutes, lng })
    : words.text.t('wakeWord.speech.control.stop', { lng });
}

/**
 * The sentences of the iOS phone itself (design 51 section 17, D7; catalog wakeCore.speech.*): `notConfirmed` after a
 * "não" or silence, `openApp` when it cannot log now, `checkInApp` when what an undo would remove was written
 * meanwhile, `asOfPhone` after an answer read from a snapshot older than 15 minutes, `pauseUntilOpened` for "pausa a
 * escuta" (on iOS listening comes back only when the app is opened after the pause), `notLoggedNight` the night mode's
 * notification when a question could not be asked (design 51 section 18: shown, never spoken).
 */
export type CoreSentence =
  'notConfirmed' | 'openApp' | 'checkInApp' | 'asOfPhone' | 'pauseUntilOpened' | 'notLoggedNight';

export const CORE_SENTENCES: readonly CoreSentence[] = [
  'notConfirmed',
  'openApp',
  'checkInApp',
  'asOfPhone',
  'pauseUntilOpened',
  'notLoggedNight',
];

export function coreSpeech(
  sentence: CoreSentence,
  words: SpeechWords,
  values: { minutes?: number } = {},
): string {
  return words.text.t(`wakeCore.speech.${sentence}`, { ...values, lng: words.language });
}
