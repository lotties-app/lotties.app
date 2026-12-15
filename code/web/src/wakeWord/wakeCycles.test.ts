import { describe, expect, it } from 'vitest';
import {
  CYCLE_LOG_FORMAT,
  countersText,
  cycleJson,
  cycleLines,
  cyclesHoldText,
  EMPTY_CYCLE_LOG,
  readCycleLog,
} from './wakeCycles';

/*
 * The iPhone wake test build's cycle log as the page reads it (docs/design/51-wake-word.md 17.11): strictly (another
 * account's file, another format or a damaged one is empty), cut to sane sizes, and written into the report's lines.
 */

const KEY = 'a0123456789abcdef0123456789abcdef01234567';
const T = Date.UTC(2026, 11, 4, 2, 10, 0);

const CYCLE = {
  wakeAt: T,
  heardAt: T + 100,
  endedAt: T + 12_000,
  phrase: 'lotis',
  confidence: 0.91,
  partial: false,
  screenLocked: true,
  listenOnly: false,
  night: false,
  voice: true,
  steps: [
    { step: 'wake', ms: 0 },
    { step: 'unk', ms: 300 },
    { step: 'speech', ms: 1_400 },
    { step: 'result', ms: 4_000 },
    { step: 'decided', ms: 4_100 },
    { step: 'question', ms: 4_100 },
    { step: 'said', ms: 7_000 },
    { step: 'cue', ms: 7_600 },
    { step: 'answer', ms: 11_000 },
    { step: 'end', ms: 11_900 },
  ],
  tone: false,
  speech: 'words',
  heard: ['acaba de dormir', 'acabou de dormir'],
  result: 'text',
  rewakes: 0,
  decide: { kind: 'ask', code: 'sleep_started' },
  question: 'spoken',
  cue: 'played',
  answer: { text: '[unk]', reading: 'none', early: 'sim', windowOpened: true },
  outcome: 'not_confirmed',
  code: 'none',
};

const SAVED = {
  savedAt: T + 60_000,
  sessionId: 'session-1',
  language: 'pt-BR',
  running: false,
  stopReason: 'user',
  listenOnly: false,
  night: false,
  counters: { wakes: 2, stage2_began: 2, partial_unk_only: 1, answer_none: 1, answer_yes: 0 },
  spotter: { spotterFedMs: 120_000, audioFedMs: 130_000, inputPeakDb: -30 },
  stalled: false,
  audioMode: 'default',
  lastWake: { phrase: 'lotis', confidence: 0.91, partial: false, at: T, screenLocked: true },
};

const cycleFile = (cycles: unknown[] = [CYCLE], diagnostic: unknown = SAVED, key = KEY) =>
  JSON.stringify({ format: CYCLE_LOG_FORMAT, version: 1, accountKey: key, cycles, diagnostic });

describe('the cycle log', () => {
  it('reads native file of this account, text or parsed', () => {
    const log = readCycleLog(cycleFile(), KEY);
    expect(log.cycles).toHaveLength(1);
    expect(log.cycles[0]).toMatchObject({
      phrase: 'lotis',
      screenLocked: true,
      heard: ['acaba de dormir', 'acabou de dormir'],
      decide: { kind: 'ask', code: 'sleep_started' },
      answer: { text: '[unk]', reading: 'none', afterOpenMs: null, early: 'sim' },
      outcome: 'not_confirmed',
      confirmDecide: null,
    });
    expect(log.diagnostic).toMatchObject({ running: false, stopReason: 'user' });
    expect(log.diagnostic).not.toHaveProperty('sessionId');
    expect(readCycleLog(JSON.parse(cycleFile()), KEY).cycles).toHaveLength(1);
  });

  it('is empty for another account, another format or a damaged file, and drops bad cycles', () => {
    expect(readCycleLog(cycleFile([CYCLE], SAVED, 'aother'), KEY)).toEqual(EMPTY_CYCLE_LOG);
    expect(readCycleLog('{not json', KEY)).toEqual(EMPTY_CYCLE_LOG);
    expect(readCycleLog({ format: 'x', version: 1, accountKey: KEY, cycles: [] }, KEY)).toEqual(
      EMPTY_CYCLE_LOG,
    );
    expect(readCycleLog(null, KEY)).toEqual(EMPTY_CYCLE_LOG);
    const log = readCycleLog(
      cycleFile([{ ...CYCLE, outcome: 'Not A Code' }, { ...CYCLE, wakeAt: -1 }, CYCLE], null),
      KEY,
    );
    expect(log.cycles).toHaveLength(1);
    expect(log.diagnostic).toBeNull();
  });

  it('keeps at most 20 cycles and cuts long text', () => {
    const many = Array.from({ length: 25 }, (_, n) => ({ ...CYCLE, wakeAt: T + n }));
    const log = readCycleLog(cycleFile(many), KEY);
    expect(log.cycles).toHaveLength(20);
    expect(log.cycles[0].wakeAt).toBe(T + 5);
    const long = readCycleLog(cycleFile([{ ...CYCLE, heard: ['x'.repeat(500)] }]), KEY);
    expect(long.cycles[0].heard[0]).toHaveLength(200);
  });

  it('says when it holds heard text', () => {
    expect(cyclesHoldText(readCycleLog(cycleFile(), KEY))).toBe(true);
    const silent = { ...CYCLE, heard: [], answer: null };
    expect(cyclesHoldText(readCycleLog(cycleFile([silent]), KEY))).toBe(false);
    expect(cyclesHoldText(EMPTY_CYCLE_LOG)).toBe(false);
  });

  it('writes each cycle into the report: trail, stage 2, decision, answer and outcome', () => {
    const lines = cycleLines(readCycleLog(cycleFile(), KEY)).join('\n');
    expect(lines).toContain(
      'last saved diagnostic 2026-12-04T02:11:00Z (session stopped user, pt-BR',
    );
    expect(lines).toContain('counters: wakes 2, stage2_began 2, partial_unk_only 1, answer_none 1');
    expect(lines).not.toContain('answer_yes');
    expect(lines).toContain('last wake 2026-12-04T02:10:00Z lotis 0.91 final, locked');
    expect(lines).toContain(
      '1 2026-12-04T02:10:00Z lotis 0.91 final, locked -> not_confirmed none',
    );
    expect(lines).toContain('trail wake+0 unk+300 speech+1400 result+4000');
    expect(lines).toContain('heard "acaba de dormir" | "acabou de dormir"');
    expect(lines).toContain(
      'decide ask sleep_started, question spoken, cue played, answer "[unk]" read none, too soon after the beep "sim"',
    );
    expect(cycleLines(EMPTY_CYCLE_LOG)).toEqual(['wake cycles (last 20, 24 h): none']);
    expect(cycleLines(null)).toEqual([]);
  });

  it('gives the JSON with ISO times and no session id', () => {
    const json = cycleJson(readCycleLog(cycleFile(), KEY));
    expect(json?.cycles[0].wakeAt).toBe('2026-12-04T02:10:00Z');
    expect(json?.diagnostic?.savedAt).toBe('2026-12-04T02:11:00Z');
    expect(JSON.stringify(json)).not.toContain('session-1');
  });

  it('adds the voice quality and the Live Activity a newer build saves (design 51 D7, T11)', () => {
    expect(readCycleLog(cycleFile(), KEY).diagnostic).toMatchObject({
      voiceQuality: null,
      liveActivity: null,
    });
    const saved = { ...SAVED, voiceQuality: 'enhanced', liveActivity: 'disabled' };
    const lines = cycleLines(readCycleLog(cycleFile([CYCLE], saved), KEY)).join(' | ');
    expect(lines).toContain('audio mode default, voice enhanced, live activity disabled)');
    const odd = { ...SAVED, voiceQuality: 'Siri Voice 3', liveActivity: 7 };
    expect(readCycleLog(cycleFile([CYCLE], odd), KEY).diagnostic).toMatchObject({
      voiceQuality: null,
      liveActivity: null,
    });
  });

  it('counts only what is not zero', () => {
    expect(countersText(null)).toBe('not reported');
    expect(countersText({ wakes: 0 })).toBe('all zero');
    expect(countersText({ wakes: 1, answer_yes: 0 })).toBe('wakes 1');
  });
});
