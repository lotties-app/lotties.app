import { describe, expect, it } from 'vitest';
import { isLoggingCommand, isReadOnlyCommand } from '../commandParser';
import {
  PHRASE_INTENTS,
  phraseCommand,
  phraseIntentOf,
  slotsValid,
  type PhraseIntent,
} from './phraseIntents';

/* The intents registry of v1 (docs/design/53-voice-synonym-catalog.md section 2.3). */

const intents = Object.keys(PHRASE_INTENTS) as PhraseIntent[];

describe('PHRASE_INTENTS', () => {
  it('holds exactly the intents of v1', () => {
    expect(intents.sort()).toEqual(
      [
        'ask_last_diaper',
        'ask_last_feed',
        'ask_last_sleep',
        'ask_milk_today',
        'bottle',
        'diaper',
        'nursing_start',
        'nursing_stop',
        'pause',
        'resume',
        'sleep_end',
        'sleep_start',
      ].sort(),
    );
  });

  it.each(['undo', 'log_medication', 'ask_medication_reminder', 'stop', 'pause_listening'])(
    'never teaches %s (never delete; medicine stays in code; session controls)',
    (key) => {
      expect(phraseIntentOf(key)).toBeNull();
    },
  );

  it.each(['constructor', '__proto__', 'toString', 'hasOwnProperty', ''])(
    'never resolves an inherited key: %s',
    (key) => {
      expect(phraseIntentOf(key)).toBeNull();
    },
  );

  it('says which intents write the way the parser does', () => {
    for (const intent of intents) {
      const command = phraseCommand(intent, firstSlots(intent), 120);
      expect(PHRASE_INTENTS[intent].writes, intent).toBe(isLoggingCommand(command));
      expect(PHRASE_INTENTS[intent].writes, intent).toBe(!isReadOnlyCommand(command));
    }
  });

  it('gives the slot only to the bottle', () => {
    expect(intents.filter((intent) => PHRASE_INTENTS[intent].amount)).toEqual(['bottle']);
  });
});

function firstSlots(intent: PhraseIntent): Record<string, string | null> {
  return Object.fromEntries(
    Object.entries(PHRASE_INTENTS[intent].slots).map(([key, choices]) => [
      key,
      choices[choices.length - 1],
    ]),
  );
}

describe('slotsValid', () => {
  it.each([
    ['bottle', { content: null }, true],
    ['bottle', { content: 'formula' }, true],
    ['bottle', { content: 'juice' }, false],
    ['bottle', {}, false],
    ['bottle', { content: null, amountMl: 120 }, false],
    ['diaper', { diaper: 'dirty' }, true],
    ['diaper', { diaper: null }, false],
    ['diaper', { diaper: 'DIRTY' }, false],
    ['ask_last_diaper', { diaper: null }, true],
    ['nursing_start', { side: 'left' }, true],
    ['nursing_start', { side: 'both' }, false],
    ['pause', { target: 'sleep' }, true],
    ['pause', { target: 'night_waking' }, false],
    ['resume', { target: null }, true],
    ['sleep_start', {}, true],
    ['sleep_start', { side: null }, false],
    ['ask_last_feed', {}, true],
  ] as const)('%s %j -> %s', (intent, slots, valid) => {
    expect(slotsValid(intent, slots)).toBe(valid);
  });

  it('never reads an inherited slot', () => {
    expect(slotsValid('bottle', JSON.parse('{"__proto__": null}'))).toBe(false);
  });
});

describe('phraseCommand', () => {
  it('gives the ordinary commands', () => {
    expect(phraseCommand('bottle', { content: 'breast_milk' }, 90)).toEqual({
      kind: 'bottle',
      amountMl: 90,
      content: 'breast_milk',
    });
    expect(phraseCommand('diaper', { diaper: 'both' })).toEqual({ kind: 'diaper', diaper: 'both' });
    expect(phraseCommand('nursing_start', { side: null })).toEqual({
      kind: 'nursing_start',
      side: null,
    });
    expect(phraseCommand('pause', { target: 'bottle' })).toEqual({
      kind: 'pause',
      target: 'bottle',
    });
    expect(phraseCommand('resume', { target: null })).toEqual({ kind: 'resume', target: null });
    expect(phraseCommand('ask_last_diaper', { diaper: null })).toEqual({
      kind: 'ask_last_diaper',
      diaper: null,
    });
    expect(phraseCommand('sleep_end', {})).toEqual({ kind: 'sleep_end' });
  });
});
