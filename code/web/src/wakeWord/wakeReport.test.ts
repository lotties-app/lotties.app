import { describe, expect, it, vi } from 'vitest';
import type { NativeShell } from '../platform/nativeShell';
import type { WakeStatus } from '../platform/wakeWordTypes';
import { GuidedRun } from './wakeGuided';
import { buildReport, deviceFromUserAgent, duration, isoTime, stableJson } from './wakeReport';
import {
  deleteWakeReportFiles,
  reportFileName,
  shareWakeReport,
  REPORT_FILE_PREFIX,
} from './wakeReportShare';
import { Soak } from './wakeSoak';

/*
 * The wake word report (docs/design/51-wake-word.md section 6.6): the iPhone prototype's format `lotties-wake-guided`
 * version 1 (same keys, ISO times without milliseconds, absent values left out), the readable summary, recognised text
 * only from guided steps with the switch on, no account, session or baby field; the share file in the cache and its
 * clean-up.
 */

const T0 = Date.parse('2026-11-29T21:00:00.000Z');
const CONTEXT = { commandMode: 'system', listeningState: 'listening' };

const STATUS = {
  available: true,
  sessionId: 'session-secret-id',
  accountKey: 'a0123456789abcdef',
  language: 'pt-BR',
  phase: 'listening',
  reason: null,
  since: T0,
  sessionEndsAt: null,
  pausedUntil: null,
  listenOnly: true,
  night: false,
  commandEngine: 'system',
  noisy: false,
  missingWords: [],
  models: {
    'pt-BR': { state: 'ready', problem: null, receivedBytes: 1, totalBytes: 1 },
    en: { state: 'absent', problem: null, receivedBytes: 0, totalBytes: 2 },
  },
  speech: 'offline_voice',
  lastWake: null,
  meters: null,
} satisfies WakeStatus;

function guidedRun(includeText: boolean): GuidedRun {
  const run = new GuidedRun('pt-BR', T0, includeText);
  run.begin(CONTEXT, T0);
  run.wake({
    at: T0 + 900,
    phrase: 'lotes',
    confidence: 0.91,
    partial: false,
    screenLocked: true,
    appState: 'hidden',
  });
  run.commandEnded({ reason: 'no_speech', durationMs: 1500 });
  for (let i = 0; i < 8; i += 1) run.next(CONTEXT, T0 + 10_000 + i);
  run.wake({
    at: T0 + 20_000,
    phrase: 'lotes',
    confidence: 0.88,
    partial: true,
    screenLocked: null,
    appState: 'visible',
  });
  run.commandEnded({
    reason: 'final',
    durationMs: 1400,
    alternatives: ['lótis, mamadeira de 120 ml', 'lótis, mamadeira de 20 ml'],
    confidences: [0.9, null],
    engine: 'system',
    audioPath: 'ours',
    noisy: false,
    paused: false,
    parse: {
      outcome: 'command',
      kind: 'bottle',
      reason: null,
      amountMl: 120,
      detail: null,
      amountsAgree: false,
      index: 0,
    },
  });
  run.next(CONTEXT, T0 + 30_000);
  return run;
}

function soak(): Soak {
  const s = new Soak();
  s.sessionStarted(T0, 'native-session-id', 'pt-BR', {
    cpuMs: 1000,
    batteryPercent: 90,
    charging: false,
    rejectedWakes: 0,
  });
  s.listened(3_600_000, T0 + 3_600_000);
  s.wake({
    at: T0 + 1000,
    phrase: 'lotes',
    confidence: 0.9,
    partial: false,
    outcome: 'command bottle',
  });
  s.meters(T0 + 3_600_000, {
    cpuMs: 61_000,
    batteryPercent: 87,
    charging: false,
    rejectedWakes: 2,
  });
  s.event({ at: T0 + 3_600_000, kind: 'stop', reason: 'limit', durationMs: null });
  s.sessionEnded(T0 + 3_600_000, 'limit');
  return s;
}

const input = (includeText: boolean) => ({
  runs: [guidedRun(includeText)],
  soak: soak(),
  status: STATUS,
  lastStop: { stoppedAt: T0 - 60_000, reason: 'killed' as const },
  language: 'pt-BR' as const,
  units: 'metric' as const,
  generatedAt: T0 + 4_000_000,
  build: { version: '1.4.0', commit: 'abc1234' },
  device: { model: 'Pixel 7', android: '14' },
});

describe('the wake word report', () => {
  it('lists the recogniser counters of an iPhone status as numbers and codes, and none without them', () => {
    expect(buildReport(input(false)).text).not.toContain('recogniser fed');
    const diagnostic = {
      sessionMs: 20_000,
      spotterFedMs: 12_340,
      lastSpotFeedAtMs: 15_000,
      spotArms: 3,
      audioFedMs: 20_000,
      audioChunks: 200,
      silentChunks: 4,
      inputPeakDb: -23,
      inputRmsDb: -38,
      spotterPartials: 17,
      spotterFinals: 3,
      rejectedWakes: 1,
      stalled: true,
      audioMode: 'measurement' as const,
    };
    const withCounters = { ...input(false), status: { ...STATUS, diagnostic } };
    const report = buildReport(withCounters);
    const feed =
      'recogniser fed 12340 ms of 20000 ms audio, armed 3, last feed 15000 ms into the session, session 20000 ms, stalled yes, audio mode measurement';
    const levels =
      'recogniser input (last 5 s) peak -23 dBFS, rms -38 dBFS, silent chunks 4 of 200, results partial 17 final 3, rejected wakes 1';
    expect(report.text).toContain(feed);
    expect(report.text).toContain(levels);
    const codes = (JSON.parse(report.json) as { codes: string[] }).codes;
    expect(codes).toContain(feed);
    expect(codes).toContain(levels);
    const never = buildReport({
      ...withCounters,
      status: {
        ...STATUS,
        diagnostic: {
          ...diagnostic,
          lastSpotFeedAtMs: null,
          stalled: false,
          inputPeakDb: null,
          inputRmsDb: null,
        },
      },
    });
    expect(never.text).toContain('last feed none, session 20000 ms, stalled no');
    expect(never.text).toContain('peak none, rms none');
  });

  it('says the iOS voice quality, the beep setting and the Live Activity, never a voice name (design 51 D7, T11)', () => {
    expect(buildReport(input(false)).text).not.toContain('voice quality');
    const status = {
      ...STATUS,
      voiceQuality: 'default' as const,
      beepOnWake: false,
      liveActivity: 'showing' as const,
    };
    const report = buildReport({ ...input(false), status });
    const line = 'voice quality default, beep when listening off, live activity showing';
    expect(report.text).toContain(line);
    expect((JSON.parse(report.json) as { codes: string[] }).codes).toContain(line);
  });

  it('uses the iPhone prototype format: same keys, ISO times without milliseconds, nulls left out', () => {
    const report = buildReport(input(false));
    const json = JSON.parse(report.json) as Record<string, unknown>;
    expect(Object.keys(json)).toEqual(['codes', 'format', 'meta', 'runs', 'soak', 'version']);
    expect(json.format).toBe('lotties-wake-guided');
    expect(json.version).toBe(1);
    expect(json.meta).toMatchObject({
      platform: 'android',
      device: 'Pixel 7',
      android: '14',
      app: '1.4.0',
      build: 'abc1234',
      language: 'pt-BR',
      generated: '2026-11-29T22:06:40Z',
    });
    const run = (json.runs as Record<string, unknown>[])[0];
    expect(Object.keys(run)).toEqual(
      expect.arrayContaining([
        'language',
        'startedAt',
        'includeText',
        'summary',
        'steps',
        'falseWakes',
      ]),
    );
    const steps = run.steps as Record<string, unknown>[];
    // Every field of the iPhone ExportStep that has a value.
    expect(Object.keys(steps[0])).toEqual(
      expect.arrayContaining([
        'seq',
        'promptId',
        'kind',
        'expected',
        'shouldWake',
        'attempt',
        'outcome',
        'startedAt',
        'endedAt',
        'woke',
        'spelling',
        'confidence',
        'partial',
        'latencyMs',
        'extraWakes',
        'command',
        'commandMode',
        'listeningState',
        'screenLocked',
        'appState',
      ]),
    );
    expect(steps[0]).toMatchObject({
      promptId: 'w1',
      outcome: 'hit',
      spelling: 'lotes',
      latencyMs: 900,
    });
    expect(steps[0].startedAt).toBe('2026-11-29T21:00:00Z');
    const c3 = steps.find((s) => s.promptId === 'c3') as Record<string, unknown>;
    expect(c3.command).toMatchObject({
      reason: 'final',
      recognisedSomething: true,
      parse: { outcome: 'command', kind: 'bottle', amountMl: 120, amountsAgree: false },
    });
    // The switch was off: no recognised text anywhere.
    expect(c3.command).not.toHaveProperty('text');
    expect(c3.command).not.toHaveProperty('alternatives');
    // The prompts are in it; what stage 2 heard (here an alternative no prompt has) is not.
    expect(report.text).not.toMatch(/mamadeira de 20 ml/);
    expect(report.holdsText).toBe(false);
    expect(json.soak).toMatchObject({
      wakes: 1,
      rejectedWakes: 2,
      cpuMs: 60_000,
      outcomes: { 'command bottle': 1 },
    });
  });

  it('holds recognised text only with the switch on, and says so at the top', () => {
    const report = buildReport(input(true));
    expect(report.holdsText).toBe(true);
    expect(report.text).toMatch(
      /NOTE: this report includes text recognised during guided test steps/,
    );
    expect(report.text).toContain('"lótis, mamadeira de 120 ml"');
    const json = JSON.parse(report.json) as {
      runs: { steps: { command?: { text?: string } }[] }[];
    };
    expect(json.runs[0].steps.find((s) => s.command?.text)?.command?.text).toBe(
      'lótis, mamadeira de 120 ml',
    );
  });

  it('holds no account, session or baby field', () => {
    const report = buildReport(input(true));
    for (const secret of [
      'a0123456789abcdef',
      'session-secret-id',
      'native-session-id',
      'accountKey',
      'sessionId',
      'nativeId',
      'Lia',
    ]) {
      expect(report.text).not.toContain(secret);
    }
  });

  it('writes the summary lines a person can read', () => {
    const text = buildReport(input(false)).text;
    expect(text).toMatch(/^Lotties wake word report \(Android\)/);
    expect(text).toMatch(/guided test pt-BR: started 2026-11-29T21:00:00Z/);
    expect(text).toMatch(/should wake \d+: hit 2/);
    expect(text).toMatch(/-> would: command bottle 120 ml \[amounts disagree\]/);
    expect(text).toMatch(/soak \(listen only/);
    expect(text).toMatch(/listening 1:00:00/);
    expect(text).toMatch(/rejected candidates 2/);
    expect(text).toMatch(/battery per listening hour, unplugged sessions only: 3\.00 points/);
    expect(text).toMatch(/last stop while closed 2026-11-29T20:59:00Z killed/);
    expect(text).toMatch(/---- JSON \(lotties-wake-guided 1\) ----/);
  });

  it('formats and reads what it needs', () => {
    expect(isoTime(T0 + 123)).toBe('2026-11-29T21:00:00Z');
    expect(duration(3_725_000)).toBe('1:02:05');
    expect(stableJson({ b: 1, a: null, c: [null, { z: 1, y: undefined }] })).toBe(
      JSON.stringify({ b: 1, c: [null, { z: 1 }] }, null, 2),
    );
    expect(
      deviceFromUserAgent(
        'Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240205.004; wv) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36',
      ),
    ).toEqual({ model: 'Pixel 7', android: '14' });
    expect(deviceFromUserAgent('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit')).toEqual({
      model: 'K',
      android: '10',
    });
    expect(deviceFromUserAgent('Mozilla/5.0 (Windows NT 10.0)')).toEqual({
      model: null,
      android: null,
    });
  });
});

describe('the iPhone wake report (design 51 17.11)', () => {
  const KEY = 'a0123456789abcdef';
  const UA =
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
  const cycle = {
    wakeAt: T0,
    heardAt: T0 + 50,
    endedAt: T0 + 9_000,
    phrase: 'lotis',
    confidence: 0.9,
    partial: false,
    screenLocked: true,
    listenOnly: false,
    night: false,
    voice: true,
    steps: [
      { step: 'wake', ms: 0 },
      { step: 'tone', ms: 1_000 },
      { step: 'empty', ms: 8_900 },
      { step: 'end', ms: 8_950 },
    ],
    tone: true,
    speech: 'unk_only',
    heard: [] as string[],
    result: 'empty',
    rewakes: 0,
    decide: null,
    confirmDecide: null,
    question: null,
    cue: null,
    answer: null,
    outcome: 'silent_return',
    code: null,
  };
  const ios = (cycles: (typeof cycle)[] = [cycle]) => ({
    ...input(false),
    runs: [],
    soak: new Soak(),
    platform: 'ios' as const,
    device: deviceFromUserAgent(UA),
    status: {
      ...STATUS,
      lastWake: { phrase: 'lotis', confidence: 0.9, partial: false, at: T0, screenLocked: true },
      diagnostic: {
        sessionMs: 20_000,
        spotterFedMs: 15_000,
        lastSpotFeedAtMs: 19_000,
        spotArms: 2,
        audioFedMs: 20_000,
        audioChunks: 200,
        silentChunks: 0,
        inputPeakDb: -20,
        inputRmsDb: -40,
        spotterPartials: 3,
        spotterFinals: 1,
        rejectedWakes: 0,
        stalled: false,
        audioMode: 'default' as const,
        cycles: { wakes: 1, stage2_began: 1, partial_unk_only: 1, answer_yes: 0 },
      },
    },
    cycles: { cycles, diagnostic: null },
  });

  it('reads an iPhone user agent', () => {
    expect(deviceFromUserAgent(UA)).toEqual({ model: 'iPhone', android: null, ios: '18.2.1' });
  });

  it('names the iPhone, prints the last wake, the session counters and the cycle log', () => {
    const report = buildReport(ios());
    expect(report.text).toMatch(/^Lotties wake word report \(iPhone\)\n/);
    expect(report.text).toContain('device iPhone iOS 18.2.1 (as the WebView reports it)');
    expect(report.text).toContain('last wake 2026-11-29T21:00:00Z lotis 0.90 final, locked');
    expect(report.text).toContain('session counters: wakes 1, stage2_began 1, partial_unk_only 1');
    expect(report.text).toContain('-> silent_return');
    expect(report.text).toContain('tone played, speech unk_only, result empty, heard -');
    const json = JSON.parse(report.json) as Record<string, Record<string, unknown>>;
    expect(json.meta).toMatchObject({ platform: 'ios', device: 'iPhone', ios: '18.2.1' });
    expect(json.meta).not.toHaveProperty('android');
    expect(json.cycleLog.cycles).toHaveLength(1);
    expect(report.text).not.toContain(KEY);
    expect(report.text).not.toContain('session-secret-id');
    // Nothing heard: no warning.
    expect(report.holdsText).toBe(false);
  });

  it('warns when the cycle log holds what was heard', () => {
    const heard = { ...cycle, heard: ['mamadeira de cento e vinte'], outcome: 'refused' };
    const report = buildReport(ios([heard]));
    expect(report.holdsText).toBe(true);
    expect(report.text).toContain('NOTE: this report includes what the recognisers heard');
    expect(report.text).toContain('heard "mamadeira de cento e vinte"');
  });

  it('keeps the Android report as it was', () => {
    const report = buildReport(input(false));
    expect(report.text).toMatch(/^Lotties wake word report \(Android\)\n/);
    expect(report.text).not.toContain('wake cycles');
  });
});

describe('sharing the report', () => {
  it('names the file as the iPhone prototype does and shares it as text through the app share sheet', async () => {
    const at = new Date(2026, 10, 29, 9, 5, 7);
    expect(reportFileName(at)).toBe('lotties-wake-report-20261129-090507.txt');
    const shareFile = vi.fn(async () => undefined);
    const shell = { shareFile } as unknown as NativeShell;
    await expect(shareWakeReport('relatório ✓', at, shell)).resolves.toBe('shared');
    const [file] = shareFile.mock.calls[0] as unknown as [
      { name: string; mimeType: string; base64: string },
    ];
    expect(file.name).toBe('lotties-wake-report-20261129-090507.txt');
    expect(file.mimeType).toBe('text/plain');
    expect(
      new TextDecoder().decode(Uint8Array.from(atob(file.base64), (c) => c.charCodeAt(0))),
    ).toBe('relatório ✓');
    const failing = {
      shareFile: vi.fn(async () => Promise.reject(new Error('x'))),
    } as unknown as NativeShell;
    await expect(shareWakeReport('x', at, failing)).resolves.toBe('failed');
  });

  it('deletes only its own files from the cache, and nothing outside the app', async () => {
    const removed: string[] = [];
    const files = {
      list: async () => [
        `${REPORT_FILE_PREFIX}20261129-090507.txt`,
        'lotties-backup-2026-11-29.json',
        `${REPORT_FILE_PREFIX}notes.json`,
      ],
      remove: async (name: string) => {
        removed.push(name);
      },
    };
    await deleteWakeReportFiles(files, true);
    expect(removed).toEqual([`${REPORT_FILE_PREFIX}20261129-090507.txt`]);
    removed.length = 0;
    await deleteWakeReportFiles(files, false);
    expect(removed).toEqual([]);
    await expect(
      deleteWakeReportFiles(
        { list: async () => Promise.reject(new Error('x')), remove: async () => undefined },
        true,
      ),
    ).resolves.toBeUndefined();
  });
});
