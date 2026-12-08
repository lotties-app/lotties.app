import { t } from '../i18n/i18n';
import type { Locale } from '../i18n/config';
import { formatDuration, formatRelative, formatTime } from '../i18n/format';
import { formatVolume } from '../units/format';
import type { UnitSystem } from '../units/system';
import { BOTTLE_ASK_ABOVE_ML, BOTTLE_ASK_UP_TO_ML } from '../voice/strictParser';
import type { HandsFreeOutcome } from './handsFreeRules';

/*
 * What hands-free shows after a command (catalog voiceLab.handsFree.*): what it did, or why it did
 * nothing. Facts only, never advice, no baby name, no free text; amounts in the person's unit system,
 * times with the Intl helpers. Shown on screen only (the voice test speaks nothing).
 */

const CONTENT = { formula: 'Formula', breast_milk: 'BreastMilk' } as const;

export function outcomeText(
  outcome: HandsFreeOutcome,
  locale: Locale,
  units: UnitSystem,
  now: Date,
): string {
  const lng = locale;
  const time = (iso: string) => formatTime(iso, locale);
  const amount = (ml: number) => formatVolume(ml, units, locale);
  const ago = (iso: string) => formatRelative(Date.parse(iso), now.getTime(), locale);
  switch (outcome.code) {
    case 'bottle_logged':
    case 'bottle_started': {
      const base = outcome.code === 'bottle_logged' ? 'bottleLogged' : 'bottleStarted';
      const content = outcome.content ? CONTENT[outcome.content] : '';
      return t(`voiceLab.handsFree.done.${base}${content}`, {
        amount: amount(outcome.amountMl),
        time: time(outcome.at),
        lng,
      });
    }
    case 'nursing_started':
      return t(`voiceLab.handsFree.done.nursingStarted.${outcome.side}`, {
        time: time(outcome.at),
        lng,
      });
    case 'nursing_stopped':
      return t('voiceLab.handsFree.done.nursingStopped', {
        duration: formatDuration((outcome.leftSeconds + outcome.rightSeconds) * 1000, locale),
        time: time(outcome.at),
        lng,
      });
    case 'sleep_started':
      return t(`voiceLab.handsFree.done.sleepStarted.${outcome.sleepKind}`, {
        time: time(outcome.at),
        lng,
      });
    case 'sleep_ended':
      return t('voiceLab.handsFree.done.sleepEnded', {
        time: time(outcome.at),
        duration: formatDuration(outcome.minutes * 60_000, locale),
        lng,
      });
    case 'diaper_logged':
      return t(`voiceLab.handsFree.done.diaper.${outcome.diaper}`, { time: time(outcome.at), lng });
    case 'undone':
      return t(`voiceLab.handsFree.done.undone.${outcome.entry}`, { time: time(outcome.at), lng });
    case 'timer_paused':
    case 'timer_resumed': {
      const done = outcome.code === 'timer_paused' ? 'paused' : 'resumed';
      return t(`voiceLab.handsFree.done.${done}.${outcome.timer}`, { time: time(outcome.at), lng });
    }
    case 'already_paused':
    case 'not_paused':
      return t(`voiceLab.handsFree.nothing.${outcome.code}.${outcome.timer}`, {
        time: time(outcome.at),
        lng,
      });
    case 'pause_nothing_running':
      return t(`voiceLab.handsFree.nothing.${outcome.code}.${outcome.target ?? 'any'}`, { lng });
    case 'none_to_pause':
    case 'none_to_resume':
      return t(`voiceLab.handsFree.nothing.${outcome.code}.${outcome.target}`, { lng });
    case 'several_timers':
      return t(
        `voiceLab.handsFree.nothing.several_timers.${outcome.command}.${outcome.target ?? 'any'}`,
        { count: outcome.count, lng },
      );
    case 'last_feed': {
      const values = {
        time: time(outcome.at),
        ago: formatRelative(Date.parse(outcome.at), now.getTime(), locale),
        amount: outcome.amountMl === null ? '' : amount(outcome.amountMl),
        lng,
      };
      if (outcome.running) {
        return outcome.method === 'bottle'
          ? t('voiceLab.handsFree.answer.lastFeed.runningBottle', values)
          : t('voiceLab.handsFree.answer.lastFeed.running', values);
      }
      if (outcome.method === 'bottle' && outcome.amountMl !== null) {
        return t('voiceLab.handsFree.answer.lastFeed.bottle', values);
      }
      if (outcome.method === 'breast') {
        return t(`voiceLab.handsFree.answer.lastFeed.breast.${outcome.side ?? 'unknown'}`, values);
      }
      return t('voiceLab.handsFree.answer.lastFeed.other', values);
    }
    case 'no_feeds':
    case 'no_milk_today':
      return t(`voiceLab.handsFree.answer.${outcome.code}`, { lng });
    case 'no_diapers':
      return t(`voiceLab.handsFree.answer.noDiapers.${outcome.asked ?? 'any'}`, { lng });
    case 'no_sleeps':
      return t('voiceLab.handsFree.answer.noSleeps', { lng });
    case 'last_diaper': {
      const values = { time: time(outcome.at), ago: ago(outcome.at), lng };
      if (outcome.asked === null) {
        return t(`voiceLab.handsFree.answer.lastDiaper.${outcome.diaper}`, values);
      }
      const said = t(`voiceLab.handsFree.answer.lastDiaperOf.${outcome.asked}`, values);
      return outcome.diaper === outcome.asked || outcome.diaper === 'other'
        ? said
        : `${said} ${t(`voiceLab.handsFree.answer.diaperWas.${outcome.diaper}`, { lng })}`;
    }
    case 'last_sleep':
      return outcome.endedAt === null
        ? t(`voiceLab.handsFree.answer.sleepRunning.${outcome.sleepKind}`, {
            time: time(outcome.at),
            ago: ago(outcome.at),
            lng,
          })
        : t(`voiceLab.handsFree.answer.lastSleep.${outcome.sleepKind}`, {
            start: time(outcome.at),
            end: time(outcome.endedAt),
            ago: ago(outcome.endedAt),
            lng,
          });
    case 'milk_today':
      return outcome.preparedMl > outcome.drunkMl
        ? t('voiceLab.handsFree.answer.milkTodayPrepared', {
            drunk: amount(outcome.drunkMl),
            prepared: amount(outcome.preparedMl),
            lng,
          })
        : t('voiceLab.handsFree.answer.milkToday', { drunk: amount(outcome.drunkMl), lng });
    case 'medication_logged':
      return t('voiceLab.handsFree.done.medicationLogged', { time: time(outcome.at), lng });
    case 'medication_reminder': {
      // The family's own reminders: due now and the next time, then always the notice (design 51 section 18.7).
      const notice = t('voiceLab.handsFree.answer.medicationNotice', { lng });
      if (outcome.due === 0 && outcome.nextAt === null) {
        return `${t('voiceLab.handsFree.answer.medicationNone', { lng })} ${notice}`;
      }
      const due =
        outcome.due === 0
          ? t('voiceLab.handsFree.answer.medicationNoneDue', { lng })
          : t('voiceLab.handsFree.answer.medicationDue', { count: outcome.due, lng });
      const next =
        outcome.nextAt === null
          ? ''
          : ` ${t('voiceLab.handsFree.answer.medicationNext', { time: time(outcome.nextAt), lng })}`;
      return `${due}${next} ${notice}`;
    }
    case 'reminder_unknown':
      return `${t('voiceLab.handsFree.nothing.reminder_unknown', { lng })} ${t('voiceLab.handsFree.answer.medicationNotice', { lng })}`;
    case 'out_of_range':
      return t('voiceLab.handsFree.nothing.out_of_range', {
        amount: amount(outcome.amountMl),
        lng,
      });
    case 'not_understood':
      return t('voiceLab.handsFree.nothing.not_understood', {
        reason: t(`voiceLab.reason.${outcome.reason}`, {
          small: amount(BOTTLE_ASK_UP_TO_ML),
          large: amount(BOTTLE_ASK_ABOVE_ML),
          lng,
        }),
        lng,
      });
    case 'sleep_already_running':
    case 'nursing_already_running':
      return t(`voiceLab.handsFree.nothing.${outcome.code}`, { time: time(outcome.at), lng });
    case 'several_running_sleeps':
    case 'several_running_nursing':
      return t(`voiceLab.handsFree.nothing.${outcome.code}`, { count: outcome.count, lng });
    default:
      return t(`voiceLab.handsFree.nothing.${outcome.code}`, { lng });
  }
}
