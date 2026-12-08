import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { VOICE_COMMANDS, type VoiceCommandShape, type WakeKind } from '../assistants/voiceCommands';

/*
 * The wake mode's coverage of the Alexa intents (docs/design/51-wake-word.md section 18.6): every intent of both Alexa
 * interaction models has a state here, so a new Alexa intent fails this test until someone decides what the wake mode does
 * with it. `covered` names the wake command(s) of the catalog that answer the same need; the rest say why not yet.
 */
type Coverage =
  | { state: 'covered'; wake: readonly WakeKind[] }
  | { state: 'questionMissing' | 'writeMissing' | 'excluded'; why: string };

const NEEDS_TODAY = 'needs today’s entries of that kind in the iPhone snapshot';
const NEEDS_DAYS = 'needs several days of entries on the phone';
const PREDICTION = 'an estimate: the Domain prediction functions do not run in the wake core';
const OTHER_ACTIVITY = 'another activity: a new tier B write and new grammar words';

const ALEXA_TO_WAKE: Readonly<Record<string, Coverage>> = {
  SleepStartIntent: { state: 'covered', wake: ['sleep_start'] },
  SleepEndIntent: { state: 'covered', wake: ['sleep_end'] },
  BottleIntent: { state: 'covered', wake: ['bottle'] },
  NursingIntent: { state: 'covered', wake: ['nursing_start', 'nursing_stop'] },
  DiaperIntent: { state: 'covered', wake: ['diaper'] },
  LastFeedIntent: { state: 'covered', wake: ['ask_last_feed'] },
  SleepStatusIntent: { state: 'covered', wake: ['ask_last_sleep'] },
  LastDiaperIntent: { state: 'covered', wake: ['ask_last_diaper'] },
  BottleTodayIntent: { state: 'covered', wake: ['ask_milk_today'] },
  RequestDeleteLastIntent: { state: 'covered', wake: ['undo'] },
  DiapersTodayIntent: { state: 'questionMissing', why: NEEDS_TODAY },
  FeedsTodayIntent: { state: 'questionMissing', why: NEEDS_TODAY },
  SleepTodayIntent: { state: 'questionMissing', why: NEEDS_TODAY },
  BabyProfileIntent: { state: 'questionMissing', why: 'needs the birth date in the snapshot' },
  DiapersAverageIntent: { state: 'questionMissing', why: NEEDS_DAYS },
  BottleAverageIntent: { state: 'questionMissing', why: NEEDS_DAYS },
  NextFeedIntent: { state: 'questionMissing', why: PREDICTION },
  NextNapWindowIntent: { state: 'questionMissing', why: PREDICTION },
  NextDiaperIntent: { state: 'questionMissing', why: PREDICTION },
  BathIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  TummyTimeIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  BreastPumpIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  NasalSuctionIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  BellyMassageIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  FussyIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  NailTrimIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  SpitUpIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  TeethingIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  OutdoorIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  SkinCareIntent: { state: 'writeMissing', why: OTHER_ACTIVITY },
  BellyPainIntent: { state: 'writeMissing', why: 'a health reading with a level: an owner decision first' },
  TemperatureIntent: { state: 'writeMissing', why: 'a health number by voice: an owner decision first' },
  MilestoneIntent: { state: 'writeMissing', why: 'a closed list of milestones: new grammar words' },
  SymptomIntent: { state: 'writeMissing', why: 'a closed list of symptoms: an owner decision first' },
  // Design 51 section 18.7: only "dei o remédio" / "gave the medicine" with exactly one active medicine (no name).
  MedicationIntent: { state: 'covered', wake: ['log_medication'] },
  MedicationReminderIntent: { state: 'covered', wake: ['ask_medication_reminder'] },
  NextAppointmentIntent: { state: 'excluded', why: 'appointments are not on the phone for the wake core' },
  DueVaccinesIntent: { state: 'excluded', why: 'the schedule is not on the phone for the wake core' },
  CryReasonsIntent: { state: 'excluded', why: 'its answer and red flags do not fit a short sentence' },
  DaySummaryIntent: { state: 'excluded', why: 'a long answer' },
  WeekSummaryIntent: { state: 'excluded', why: 'a long answer' },
  PanelIntent: { state: 'excluded', why: 'the Echo Show screen' },
  SetBabyHelpIntent: { state: 'excluded', why: 'the wake mode logs for the baby selected in the app' },
  ListBabiesIntent: { state: 'excluded', why: 'the wake mode never says a baby name list' },
};

const REPO = resolve(__dirname, '..', '..', '..', '..');

function customIntents(file: string): string[] {
  const model = JSON.parse(readFileSync(resolve(REPO, file), 'utf8')) as {
    interactionModel: { languageModel: { intents: { name: string }[] } };
  };
  return model.interactionModel.languageModel.intents
    .map((intent) => intent.name)
    .filter((name) => !name.startsWith('AMAZON.'))
    .sort();
}

describe('the wake mode against the Alexa intents (design 51 section 18.6)', () => {
  it('gives every Alexa intent of both models a state, and nothing else', () => {
    const mapped = Object.keys(ALEXA_TO_WAKE).sort();
    expect(customIntents('alexa/interaction-model.en-US.json')).toEqual(mapped);
    expect(customIntents('alexa/interaction-model.pt-BR.json')).toEqual(mapped);
  });

  it('points every covered intent at wake commands the catalog lists', () => {
    const wake: readonly VoiceCommandShape[] = VOICE_COMMANDS.wake;
    const listed = new Set(wake.map((command) => command.wake));
    for (const [intent, coverage] of Object.entries(ALEXA_TO_WAKE)) {
      if (coverage.state !== 'covered') continue;
      for (const kind of coverage.wake) expect(listed.has(kind), `${intent}: ${kind}`).toBe(true);
    }
  });
});
