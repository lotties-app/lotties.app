import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BabyRoutineDb } from '../db/database';
import { DIAPER_TYPE, FEEDING_TYPE, SLEEP_TYPE } from '../test/builtInTypes';
import { BABY_ID, testDatabase } from '../test/fakeApi';
import { phraseDoc } from '../test/voicePhraseLists';
import { usablePhrases } from '../voice/phrases/phraseCache';
import { applyPhrases } from '../voice/phrases/phraseGate';
import type { AppliedPhrases } from '../voice/phrases/phraseReading';
import { planWakeHeard, runHeard, type HandsFreeRunContext } from './handsFreeRunner';
import { rememberLastWrite } from './lastWrite';

/*
 * The voice phrases through the only writer (docs/design/53-voice-synonym-catalog.md section 5.2, task V5): tap and
 * speak's `runHeard` and the wake mode's `planWakeHeard` read with the list the page passes, and exactly as before
 * without one. Tap and speak writes a trusted phrase and never an untrusted one (it has no spoken "sim").
 */

const T0 = new Date('2026-12-08T10:00:00.000Z');
let db: BabyRoutineDb;
let ids = 0;

beforeEach(async () => {
  db = testDatabase();
  rememberLastWrite(null);
  await db.babies.put({
    id: BABY_ID,
    name: 'Lia',
    birthDate: '2026-08-01',
    role: 'Owner',
    userId: 'me',
  });
  await db.eventTypes.bulkPut([FEEDING_TYPE, SLEEP_TYPE, DIAPER_TYPE]);
});

afterEach(async () => {
  rememberLastWrite(null);
  await db.delete();
});

const list = (trusted: boolean): AppliedPhrases =>
  applyPhrases(
    phraseDoc('pt-BR', [
      { id: 'c1', phrase: 'fralda de caca', intent: 'diaper', slots: { diaper: 'dirty' }, trusted },
    ]),
    'pt-BR',
  );

function context(phrases: AppliedPhrases | null): HandsFreeRunContext {
  return {
    baby: { id: BABY_ID, role: 'Owner', userId: 'me' },
    locale: 'pt-BR',
    units: 'metric',
    timeBottles: false,
    ...(phrases === null ? {} : { phrases }),
    options: { now: () => T0, newId: () => `hf-${(ids += 1)}` },
  };
}

const tap = (text: string | string[], phrases: AppliedPhrases | null) =>
  runHeard(
    db,
    { alternatives: Array.isArray(text) ? text : [text], confidences: [0.9, 0.9] },
    context(phrases),
  );

const live = async () => (await db.events.toArray()).filter((e) => e.deletedAt === null);

describe('tap and speak with voice phrases', () => {
  it('reads as before without a list', async () => {
    const run = await tap('fralda de caca', null);
    expect(run.outcome.code).toBe('not_understood');
    expect(await live()).toEqual([]);
  });

  it('writes a trusted phrase through the runner, marked handsfree', async () => {
    const run = await tap('fralda de caca', list(true));
    expect(run.outcome.code).toBe('diaper_logged');
    const [stored] = await live();
    expect(stored?.payload).toMatchObject({ via: 'handsfree' });
  });

  it('never writes an untrusted phrase (no spoken "sim" in tap and speak)', async () => {
    const run = await tap('fralda de caca', list(false));
    expect(run.outcome.code).toBe('not_understood');
    expect(await live()).toEqual([]);
  });

  it('never writes when a medicine is said in another alternative', async () => {
    const run = await tap(['fralda de caca', 'dei o remédio'], list(true));
    expect(run.outcome.code).not.toBe('diaper_logged');
    expect(await live()).toEqual([]);
  });

  it('an empty list (version 0, the feature off) gives the parser no list at all', () => {
    expect(usablePhrases(applyPhrases(phraseDoc('pt-BR', []), 'pt-BR'))).toBeNull();
  });
});

describe('the wake plan with voice phrases', () => {
  const wake = (text: string, phrases: AppliedPhrases | null) =>
    planWakeHeard(
      db,
      { alternatives: [text], confidences: [0.9] },
      {
        ...context(phrases),
        eventId: '00000000-0000-4000-8000-000000000001',
        spokenAt: T0.getTime() - 1000,
        noisy: false,
        confirmEveryWrite: false,
        plannedAt: () => T0.getTime(),
      },
    );

  it('plans nothing without a list, tier A for a trusted phrase, tier B added_phrase for an untrusted one', async () => {
    expect((await wake('lótis, fralda de caca', null)).kind).toBe('refused');
    const trusted = await wake('lótis, fralda de caca', list(true));
    expect(trusted).toMatchObject({
      kind: 'plan',
      command: { kind: 'diaper' },
      tier: { tier: 'A' },
    });
    const untrusted = await wake('lótis, fralda de caca', list(false));
    expect(untrusted).toMatchObject({ kind: 'plan', tier: { tier: 'B' } });
    if (untrusted.kind === 'plan' && untrusted.tier.tier === 'B') {
      expect(untrusted.tier.reasons).toContain('added_phrase');
    }
  });
});
