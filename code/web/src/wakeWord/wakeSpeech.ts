import { formatRelative, formatTime } from '../i18n/format';
import { t } from '../i18n/i18n';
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
 * `safeRefusal`). Pure: no I/O.
 */

/** A plan's outcome (wakeRules.ts `WakePlan`): a hands-free outcome, or nothing planned without a consent. */
export type PlannedOutcome = HandsFreeOutcome | { code: 'consent_required' };

export interface SpeechContext {
  language: WakeLanguage;
  units: UnitSystem;
  /** The page's clock, for "an hour ago" in the answers. */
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
export function spokenNumber(value: number, language: WakeLanguage, digits = 1): string {
  const text = new Intl.NumberFormat(language, {
    maximumFractionDigits: digits,
    useGrouping: false,
  }).format(value);
  return language === 'pt-BR' ? text.replace(',', ' vírgula ') : text;
}

/** An amount of milk in words of the person's system ("120 mililitros", "4 ounces"; storage stays metric). */
export function spokenVolume(
  ml: number,
  context: Pick<SpeechContext, 'language' | 'units'>,
): string {
  const lng = context.language;
  if (context.units === 'us') {
    const ounces = Math.round(mlToFlOz(ml) * 10) / 10;
    return Number.isInteger(ounces)
      ? t('wakeWord.speech.ounces', { count: ounces, lng })
      : t('wakeWord.speech.ouncesDecimal', { value: spokenNumber(ounces, lng), lng });
  }
  return t('wakeWord.speech.ml', { count: Math.round(ml), lng });
}

/** "12 minutos", "1 hour and 5 minutes". */
export function spokenDuration(totalMinutes: number, language: WakeLanguage): string {
  const minutes = Math.max(0, Math.round(totalMinutes));
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  const lng = language;
  const minuteText = t('wakeWord.speech.minutes', { count: rest, lng });
  if (hours === 0) return t('wakeWord.speech.minutes', { count: minutes, lng });
  const hourText = t('wakeWord.speech.hours', { count: hours, lng });
  return rest === 0
    ? hourText
    : t('wakeWord.speech.hoursMinutes', { hours: hourText, minutes: minuteText, lng });
}

/** "38 vírgula 5" / "38.5": the temperature confirmation's value (step 3 of design 51 section 5). */
export function temperatureAsk(celsius: number, language: WakeLanguage): string {
  return t('wakeWord.speech.ask.temperature', {
    value: spokenNumber(celsius, language),
    lng: language,
  });
}

const bottleAmount = (
  outcome: Extract<HandsFreeOutcome, { code: 'bottle_logged' | 'bottle_started' }>,
  context: SpeechContext,
) => {
  const amount = spokenVolume(outcome.amountMl, context);
  const lng = context.language;
  if (outcome.content === 'formula') return t('wakeWord.speech.bottleFormula', { amount, lng });
  if (outcome.content === 'breast_milk') {
    return t('wakeWord.speech.bottleBreastMilk', { amount, lng });
  }
  return amount;
};

/** The sentence of a written outcome ("Mamadeira de 120 mililitros anotada."). Null for a code that writes nothing. */
export function loggedSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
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
        duration: spokenDuration((outcome.leftSeconds + outcome.rightSeconds) / 60, lng),
        lng,
      });
    case 'sleep_started':
      return t(`wakeWord.speech.done.sleepStarted.${outcome.sleepKind}`, { lng });
    case 'sleep_ended':
      return t('wakeWord.speech.done.sleepEnded', {
        duration: spokenDuration(outcome.minutes, lng),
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
    default:
      return null;
  }
}

/** The tier B question for a plan's outcome, instruction first ("Diga sim para anotar ..."). Null when none fits. */
export function askSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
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
    default:
      return null;
  }
}

/**
 * The question when the same entry was just created by hands-free (a repeat, wakeRules.ts `recentTwin`): it says that
 * one was just logged, then asks ("Acabei de anotar uma mamadeira de 120 mililitros. Diga sim para anotar de novo.").
 */
export function twinAskSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  const what = (() => {
    switch (outcome.code) {
      case 'bottle_logged':
      case 'bottle_started':
        return t('wakeWord.speech.twin.bottle', { amount: bottleAmount(outcome, context), lng });
      case 'diaper_logged':
        return t(`wakeWord.speech.twin.diaper.${outcome.diaper}`, { lng });
      case 'nursing_started':
        return t(`wakeWord.speech.twin.nursing.${outcome.side}`, { lng });
      case 'sleep_started':
        return t(`wakeWord.speech.twin.sleep.${outcome.sleepKind}`, { lng });
      default:
        return null;
    }
  })();
  return what === null
    ? askSpeech(outcome, context)
    : t('wakeWord.speech.ask.duplicate', { what, lng });
}

/** The answer to one of the two questions. Null for any other code. */
export function infoSpeech(outcome: PlannedOutcome, context: SpeechContext): string | null {
  const lng = context.language;
  switch (outcome.code) {
    case 'last_feed': {
      const values = {
        time: formatTime(outcome.at, lng),
        ago: formatRelative(Date.parse(outcome.at), context.now.getTime(), lng),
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
      return infoSpeech(outcome, context) ?? safeRefusal(lng);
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
      // A written code never comes here; if it did, saying it was logged would be false.
      return safeRefusal(lng);
    default:
      return t(`wakeWord.speech.refused.${outcome.code}`, { lng });
  }
}

/** The sentence said when a computed one breaks a rule: never the wake word, never a confirm word at its end. */
export function safeRefusal(language: WakeLanguage): string {
  return t('wakeWord.speech.refused.notUnderstood', { lng: language });
}

/** The sentences of the two session controls. */
export function controlSpeech(
  control: 'pause' | 'stop',
  pauseMinutes: number,
  language: WakeLanguage,
): string {
  return control === 'pause'
    ? t('wakeWord.speech.control.pause', { minutes: pauseMinutes, lng: language })
    : t('wakeWord.speech.control.stop', { lng: language });
}
