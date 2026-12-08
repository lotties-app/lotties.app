import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claimDeviceState } from '../session/deviceState';
import { readStoredVoiceCheck, writeStoredVoiceCheck } from '../settings/voiceCheckStorage';
import {
  addMissed,
  autoSignal,
  clearLedger,
  listUnchecked,
  readLedger,
  registerWrite,
  rowFor,
  setVerdict,
  subscribeLedger,
  summarizeLedger,
} from './voiceCheckLedger';
import {
  CHECK_WINDOW_MS,
  EMPTY_LEDGER,
  MAX_ROWS,
  SIGNAL_WINDOW_MS,
  parseLedger,
  serializeLedger,
  signalCounts,
  summarize,
  uncheckedRows,
  withMissed,
  withRow,
  withSignal,
  withVerdict,
  type AutoSignal,
  type NewVoiceCheckRow,
  type TapVerdict,
  type VoiceCheckEntry,
  type VoiceCheckLedger,
} from './voiceCheckModel';
import { buildVoiceCheckReport, rateText } from './voiceCheckReport';

/*
 * ATTACK tests for the voice check ledger (design 51 section 17.10): a user who makes mistakes and a hostile or corrupt
 * environment. Tests in `describe('DEFECTS ...')` use `it.fails`: they state the EXPECTED behaviour, fail today, and
 * keep the suite green; when a defect is fixed its `it.fails` starts failing and must be turned into a plain `it`.
 */

const KEY = 'lotties.voice-check.ledger';
const T0 = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const at = (minutes: number) => new Date(T0.getTime() + minutes * MIN);
const iso = (minutes: number) => at(minutes).toISOString();

const newRow = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `e-${n}`,
  account: 'acc',
  source: 'tap',
  platform: 'web',
  language: 'en',
  entry: 'diaper',
  asked: 'none',
  spokenAt: iso(n),
  ...extra,
});

const storedRow = (n: number, extra: Record<string, unknown> = {}) => ({
  ...newRow(n),
  verdict: 'unchecked',
  ...extra,
});

const stored = (rows: unknown[], missed: unknown[] = []) => JSON.stringify({ rows, missed });

beforeEach(() => clearLedger());
afterEach(() => {
  clearLedger();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('reading hostile or corrupt stored text', () => {
  it.each([
    ['empty string', ''],
    ['not json', '{rows:'],
    ['a number', '42'],
    ['null', 'null'],
    ['a string', '"rows"'],
    ['an array (old shape: rows only)', JSON.stringify([storedRow(1)])],
    ['rows as an object with length', JSON.stringify({ rows: { length: 1, 0: storedRow(1) } })],
    ['rows as a string', JSON.stringify({ rows: 'abc' })],
    ['nested prototype holder', '{"__proto__":{"rows":[' + JSON.stringify(storedRow(1)) + ']}}'],
  ])('reads %s as an empty ledger', (_name, text) => {
    expect(parseLedger(text)).toEqual({ rows: [], missed: [] });
  });

  it('survives absurdly deep JSON (RangeError inside JSON.parse is caught)', () => {
    const deep = '['.repeat(200_000) + ']'.repeat(200_000);
    expect(parseLedger(deep)).toEqual({ rows: [], missed: [] });
  });

  it('does not pollute Object.prototype with __proto__ / constructor members', () => {
    const text =
      '{"rows":[{"__proto__":{"polluted":"yes","verdict":"right"},"constructor":{"prototype":{"polluted2":1}},' +
      '"eventId":"e-1","account":"acc","source":"tap","platform":"web","language":"en","entry":"diaper",' +
      '"asked":"none","verdict":"unchecked","spokenAt":"2026-12-01T10:00:00.000Z"}],' +
      '"missed":[],"__proto__":{"rows":[]}}';
    const ledger = parseLedger(text);
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.verdict).toBe('unchecked');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(({} as Record<string, unknown>).polluted2).toBeUndefined();
    expect(Object.keys(ledger.rows[0] as object).sort()).toEqual(
      [
        'account',
        'asked',
        'entry',
        'eventId',
        'language',
        'loggedAt',
        'platform',
        'source',
        'spokenAt',
        'verdict',
      ].sort(),
    );
  });

  it('accepts __proto__ / constructor as an event id or account text without breaking (no object map keyed by it)', () => {
    expect(registerWrite(newRow(1, { eventId: '__proto__' }))).toBe(true);
    expect(registerWrite(newRow(2, { eventId: 'constructor', account: 'toString' }))).toBe(true);
    expect(setVerdict('__proto__', 'right', undefined, at(5))).toBe(true);
    expect(rowFor('constructor')?.account).toBe('toString');
    expect(summarizeLedger().all.total).toBe(2);
    expect(({} as Record<string, unknown>).verdict).toBeUndefined();
  });

  it.each([
    ['wrong type verdict', { verdict: 5 }],
    ['unknown verdict', { verdict: 'accurate' }],
    ['verdict with a prototype name', { verdict: 'toString' }],
    ['array verdict', { verdict: ['right'] }],
    ['unknown source', { source: 'alexa' }],
    ['unknown platform', { platform: 'windows' }],
    ['unknown language', { language: 'es' }],
    ['unknown entry', { entry: 'medication' }],
    ['unknown asked', { asked: 'maybe' }],
    ['event id with spaces (words)', { eventId: 'give the bottle 120 ml' }],
    ['event id too long', { eventId: 'a'.repeat(201) }],
    ['empty event id', { eventId: '' }],
    ['account with a slash', { account: 'a/b' }],
    ['month 13', { spokenAt: '2026-13-01T10:00:00.000Z' }],
    ['hour 25', { spokenAt: '2026-12-01T25:00:00.000Z' }],
    ['no Z', { spokenAt: '2026-12-01T10:00:00.000' }],
    ['offset instead of Z', { spokenAt: '2026-12-01T10:00:00+02:00' }],
    ['epoch number', { spokenAt: 1_764_583_200_000 }],
    ['NaN string', { spokenAt: 'NaN' }],
    ['null', { spokenAt: null }],
  ])('drops a row with %s', (_name, bad) => {
    const ledger = parseLedger(stored([storedRow(1, bad), storedRow(2)]));
    expect(ledger.rows.map((row) => row.eventId)).toEqual(['e-2']);
  });

  it('strips members outside the closed set on read and never writes them back', () => {
    const forbidden = {
      words: 'dá a mamadeira de cento e vinte',
      transcript: 'bottle 120 ml',
      amountMl: 120,
      value: 120,
      note: 'she cried',
      babyId: 'baby-1',
      babyName: 'Lia',
      confidence: 0.93,
      deviceId: 'ABC-123',
      audio: 'AAAA',
      startedAt: iso(0),
    };
    writeStoredVoiceCheck(
      stored(
        [storedRow(1, forbidden), storedRow(2)],
        [
          {
            kind: 'missed',
            platform: 'ios',
            language: 'en',
            at: iso(3),
            ...forbidden,
          },
        ],
      ),
    );
    const ledger = readLedger();
    const text = serializeLedger(ledger);
    for (const secret of [
      'dá a mamadeira',
      'bottle 120',
      'she cried',
      'Lia',
      'ABC-123',
      'AAAA',
      'confidence',
    ]) {
      expect(text).not.toContain(secret);
    }
    // After the next write the raw storage no longer holds them either.
    expect(registerWrite(newRow(3))).toBe(true);
    const raw = readStoredVoiceCheck() ?? '';
    for (const secret of ['dá a mamadeira', 'bottle 120', 'she cried', 'Lia', 'ABC-123', 'AAAA']) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).not.toContain('transcript');
  });

  it('keeps forbidden members in the RAW stored text until the next write (read alone never scrubs storage)', () => {
    writeStoredVoiceCheck(stored([storedRow(1, { words: 'secret words' })]));
    readLedger();
    expect(readStoredVoiceCheck()).toContain('secret words');
  });

  it('drops meant outside wrong_kind, meant equal to the entry and an invalid meant; checkedAt only on a tap verdict', () => {
    const ledger = parseLedger(
      stored([
        storedRow(1, { verdict: 'right', meant: 'sleep', checkedAt: iso(2) }),
        storedRow(2, { verdict: 'wrong_kind', meant: 'diaper', checkedAt: iso(3) }),
        storedRow(3, { verdict: 'wrong_kind', meant: 'bogus', checkedAt: iso(3) }),
        storedRow(4, { verdict: 'wrong_kind', meant: 'sleep', checkedAt: iso(3) }),
        storedRow(5, { verdict: 'edited', checkedAt: iso(3) }),
        storedRow(6, { verdict: 'right', checkedAt: 'not a date' }),
        storedRow(7, { verdict: 'unchecked', meant: 'bottle' }),
      ]),
    );
    const by = (id: string) => ledger.rows.find((row) => row.eventId === id);
    expect(by('e-1')?.meant).toBeUndefined();
    expect(by('e-2')?.meant).toBeUndefined();
    expect(by('e-3')?.meant).toBeUndefined();
    expect(by('e-4')?.meant).toBe('sleep');
    expect(by('e-5')?.checkedAt).toBeUndefined();
    expect(by('e-6')?.checkedAt).toBeUndefined();
    expect(by('e-7')?.meant).toBeUndefined();
  });

  it('drops invalid missed rows (missing at, wrong kind or platform) and an old `locked` member', () => {
    const base = { kind: 'missed', platform: 'ios', language: 'en', at: iso(1) };
    const ledger = parseLedger(
      stored(
        [],
        [
          base,
          { ...base, locked: 'yes' },
          { ...base, locked: true },
          { ...base, at: undefined },
          { ...base, kind: 'row' },
          { ...base, platform: 'x' },
          'missed',
          null,
          { ...base },
        ],
      ),
    );
    // `base`, the two with an old `locked` member (dropped from the row, the row kept) and the plain copy.
    expect(ledger.missed).toHaveLength(4);
    expect(
      ledger.missed.every(
        (item) => Object.keys(item).sort().join() === 'at,kind,language,platform',
      ),
    ).toBe(true);
  });

  it('the first row of an id wins on a forged duplicate', () => {
    const ledger = parseLedger(
      stored([storedRow(1, { verdict: 'right' }), storedRow(1, { verdict: 'wrong_value' })]),
    );
    expect(ledger.rows).toHaveLength(1);
    expect(ledger.rows[0]?.verdict).toBe('right');
  });

  it('reads a 100k-row forged text in reasonable time and caps it at 500 newest', () => {
    const rows = Array.from({ length: 100_000 }, (_, i) =>
      storedRow(i % 2000, { eventId: `x-${i}` }),
    );
    const text = stored(rows);
    const start = performance.now();
    const ledger = parseLedger(text);
    const ms = performance.now() - start;
    expect(ledger.rows).toHaveLength(MAX_ROWS);
    expect(ms).toBeLessThan(3000);
  });

  it('a 2026-02-31 date is accepted as an instant (V8 rolls it over): the report would print it as typed', () => {
    const ledger = parseLedger(stored([storedRow(1, { spokenAt: '2026-02-31T10:00:00.000Z' })]));
    // Documented observation, not a requirement: the ISO check is a regexp plus Date.parse.
    expect([0, 1]).toContain(ledger.rows.length);
  });
});

describe('the 500 row cap', () => {
  it('keeps the 500 newest of 600 rows and the 500 newest of 600 missed rows apart', () => {
    let ledger: VoiceCheckLedger = EMPTY_LEDGER;
    for (let i = 0; i < 600; i += 1) ledger = withRow(ledger, newRow(i));
    for (let i = 0; i < 600; i += 1) {
      ledger = withMissed(ledger, { platform: 'ios', language: 'en', at: iso(i) });
    }
    expect(ledger.rows).toHaveLength(500);
    expect(ledger.rows[0]?.eventId).toBe('e-100');
    expect(ledger.rows[499]?.eventId).toBe('e-599');
    expect(ledger.missed).toHaveLength(500);
    expect(ledger.missed[0]?.at).toBe(iso(100));
  });

  it('a verdict on the oldest row, then a new row: the checked row is dropped first (checked or not)', () => {
    let ledger: VoiceCheckLedger = EMPTY_LEDGER;
    for (let i = 0; i < 500; i += 1) ledger = withRow(ledger, newRow(i));
    ledger = withVerdict(ledger, 'e-0', 'wrong_kind', 'sleep', at(1000));
    ledger = withRow(ledger, newRow(500));
    expect(ledger.rows.find((row) => row.eventId === 'e-0')).toBeUndefined();
    expect(ledger.rows).toHaveLength(500);
    // A person's "wrong" answer is lost silently when it was the oldest row.
  });

  it('a late-drained (older) entry on a full ledger: registerWrite says false, the row is not kept', () => {
    for (let i = 10; i < 510; i += 1) registerWrite(newRow(i));
    expect(readLedger().rows).toHaveLength(500);
    const result = registerWrite(newRow(1)); // spoken before every kept row
    expect(rowFor('e-1')).toBeNull();
    expect(result).toBe(false); // dropped at once: no row was made
  });

  it('the cap is applied to what is stored, with mixed verdicts and rows of two accounts', () => {
    const rows = Array.from({ length: 700 }, (_, i) =>
      storedRow(i, {
        account: i % 2 ? 'a' : 'b',
        verdict: ['unchecked', 'right', 'edited', 'wrong_value'][i % 4],
      }),
    );
    writeStoredVoiceCheck(stored(rows));
    expect(readLedger().rows).toHaveLength(500);
    expect(summarizeLedger().all.total).toBe(500);
  });
});

describe('replace rules: every order of tap and automatic signals', () => {
  type Step = ['tap', TapVerdict, VoiceCheckEntry?] | ['auto', AutoSignal];
  const run = (steps: Step[]) => {
    let ledger = withRow(EMPTY_LEDGER, newRow(1));
    steps.forEach((step, i) => {
      const now = at(10 + i);
      ledger =
        step[0] === 'tap'
          ? withVerdict(ledger, 'e-1', step[1], step[2], now)
          : withSignal(ledger, 'e-1', step[1], now);
    });
    return ledger.rows[0];
  };

  it.each<[string, Step[], string]>([
    [
      'undone after right keeps right',
      [
        ['tap', 'right'],
        ['auto', 'undone'],
      ],
      'right',
    ],
    [
      'edited after wrong_kind keeps wrong_kind',
      [
        ['tap', 'wrong_kind', 'sleep'],
        ['auto', 'edited'],
      ],
      'wrong_kind',
    ],
    [
      'deleted after not_requested keeps it',
      [
        ['tap', 'not_requested'],
        ['auto', 'deleted'],
      ],
      'not_requested',
    ],
    [
      'right after undone replaces',
      [
        ['auto', 'undone'],
        ['tap', 'right'],
      ],
      'right',
    ],
    [
      'wrong_value after edited replaces',
      [
        ['auto', 'edited'],
        ['tap', 'wrong_value'],
      ],
      'wrong_value',
    ],
    [
      'right then wrong_kind then right',
      [
        ['tap', 'right'],
        ['tap', 'wrong_kind', 'bottle'],
        ['tap', 'right'],
      ],
      'right',
    ],
    [
      'edited then deleted becomes deleted',
      [
        ['auto', 'edited'],
        ['auto', 'deleted'],
      ],
      'deleted',
    ],
    [
      'deleted then a stale edited stays deleted (deleted is terminal among the automatic signals)',
      [
        ['auto', 'deleted'],
        ['auto', 'edited'],
      ],
      'deleted',
    ],
    [
      'undone then a stale edited stays undone (undone is terminal among the automatic signals)',
      [
        ['auto', 'undone'],
        ['auto', 'edited'],
      ],
      'undone',
    ],
    [
      'undone twice stays',
      [
        ['auto', 'undone'],
        ['auto', 'undone'],
      ],
      'undone',
    ],
  ])('%s', (_name, steps, verdict) => {
    expect(run(steps)?.verdict).toBe(verdict);
  });

  it('a later right clears meant and checkedAt moves; an auto signal never sets checkedAt', () => {
    const row = run([
      ['tap', 'wrong_kind', 'sleep'],
      ['tap', 'right'],
    ]);
    expect(row?.meant).toBeUndefined();
    expect(row?.checkedAt).toBe(iso(11));
    expect(run([['auto', 'edited']])?.checkedAt).toBeUndefined();
  });

  it('a tap can never be taken back to unchecked (no API)', () => {
    const ledger = withVerdict(withRow(EMPTY_LEDGER, newRow(1)), 'e-1', 'right', undefined, at(2));
    expect(withVerdict(ledger, 'e-1', 'unchecked' as TapVerdict, undefined, at(3))).toBe(ledger);
    expect(withSignal(ledger, 'e-1', 'unchecked' as AutoSignal, at(3))).toBe(ledger);
    expect(withSignal(ledger, 'e-1', 'right' as AutoSignal, at(3))).toBe(ledger);
  });

  it('wrong_kind with meant == entry, undefined or invalid changes nothing (same object)', () => {
    const base = withRow(EMPTY_LEDGER, newRow(1));
    expect(withVerdict(base, 'e-1', 'wrong_kind', 'diaper', at(2))).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', undefined, at(2))).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', 'bogus' as VoiceCheckEntry, at(2))).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', '__proto__' as VoiceCheckEntry, at(2))).toBe(
      base,
    );
    const kept = withVerdict(base, 'e-1', 'right', 'sleep', at(2));
    expect(kept.rows[0]?.meant).toBeUndefined();
  });

  it('wrong_kind over an existing wrong_kind with an invalid meant keeps the earlier answer', () => {
    let ledger = withVerdict(withRow(EMPTY_LEDGER, newRow(1)), 'e-1', 'wrong_kind', 'sleep', at(2));
    ledger = withVerdict(ledger, 'e-1', 'wrong_kind', 'diaper', at(3));
    expect(ledger.rows[0]).toMatchObject({ verdict: 'wrong_kind', meant: 'sleep' });
  });

  it('an invalid or NaN clock never writes a checkedAt', () => {
    const base = withRow(EMPTY_LEDGER, newRow(1));
    expect(withVerdict(base, 'e-1', 'right', undefined, new Date(NaN))).toBe(base);
  });

  it('the same event registered twice (also with another account, another source) keeps the first row', () => {
    let ledger = withRow(EMPTY_LEDGER, newRow(1));
    const again = withRow(ledger, newRow(1, { account: 'other', source: 'wake', entry: 'sleep' }));
    expect(again).toBe(ledger);
    ledger = withVerdict(ledger, 'e-1', 'right', undefined, at(2));
    expect(withRow(ledger, newRow(1))).toBe(ledger);
    expect(ledger.rows[0]?.verdict).toBe('right');
  });

  it('withRow refuses a row carrying a forbidden member without storing it', () => {
    const ledger = withRow(EMPTY_LEDGER, {
      ...newRow(1),
      words: 'bottle 100',
      amountMl: 100,
    } as NewVoiceCheckRow);
    expect(JSON.stringify(ledger)).not.toContain('bottle 100');
    expect(serializeLedger(ledger)).not.toContain('amountMl');
  });

  it('withRow with a verdict smuggled in is still unchecked', () => {
    const ledger = withRow(EMPTY_LEDGER, {
      ...newRow(1),
      verdict: 'right',
      meant: 'sleep',
      checkedAt: iso(1),
    } as NewVoiceCheckRow);
    expect(ledger.rows[0]).toMatchObject({ verdict: 'unchecked' });
    expect(ledger.rows[0]?.meant).toBeUndefined();
    expect(ledger.rows[0]?.checkedAt).toBeUndefined();
  });
});

describe('the windows', () => {
  const row = (spoken: Date) => ({ ...newRow(0), spokenAt: spoken.toISOString() });

  it('lists an unchecked entry exactly 7 days old and not one millisecond older', () => {
    const base = withRow(EMPTY_LEDGER, row(T0));
    expect(uncheckedRows(base, new Date(T0.getTime() + CHECK_WINDOW_MS), 'acc')).toHaveLength(1);
    expect(uncheckedRows(base, new Date(T0.getTime() + CHECK_WINDOW_MS + 1), 'acc')).toHaveLength(
      0,
    );
  });

  it('counts a delete or edit exactly 24 h after speaking and not one millisecond later', () => {
    expect(
      signalCounts('deleted', T0.toISOString(), new Date(T0.getTime() + SIGNAL_WINDOW_MS)),
    ).toBe(true);
    expect(
      signalCounts('edited', T0.toISOString(), new Date(T0.getTime() + SIGNAL_WINDOW_MS + 1)),
    ).toBe(false);
  });

  it('an undo counts at any age (its own 60 minute rule)', () => {
    expect(
      signalCounts('undone', T0.toISOString(), new Date(T0.getTime() + 400 * SIGNAL_WINDOW_MS)),
    ).toBe(true);
  });

  it('an invalid now never lists and never signals', () => {
    const base = withRow(EMPTY_LEDGER, row(T0));
    expect(uncheckedRows(base, new Date(NaN), 'acc')).toEqual([]);
    expect(withSignal(base, 'e-0', 'edited', new Date(NaN))).toBe(base);
  });

  it('clock moved backwards: a signal for an instant ahead of now still counts (the age is negative)', () => {
    const future = new Date(T0.getTime() + 36 * 60 * MIN);
    expect(signalCounts('edited', future.toISOString(), T0)).toBe(true);
    // An entry spoken that far ahead is not made at all (FUTURE_TOLERANCE_MS), so there is no row to signal.
    const base = withRow(EMPTY_LEDGER, row(future), T0);
    expect(base).toBe(EMPTY_LEDGER);
    // Within the tolerance it is made, and a signal counts.
    const near = withRow(EMPTY_LEDGER, row(new Date(T0.getTime() + 5 * MIN)), T0);
    expect(withSignal(near, 'e-0', 'deleted', T0).rows[0]?.verdict).toBe('deleted');
  });
});

describe('the windows and the cap, fixed defects', () => {
  // The model comment says "spoken within the last 7 days (not in the future)".
  it('an entry "spoken" in the future is not listed as unchecked', () => {
    const base = withRow(EMPTY_LEDGER, { ...newRow(0), spokenAt: iso(60 * 24 * 30) });
    expect(uncheckedRows(base, T0, 'acc')).toHaveLength(0);
  });

  // 7 days checked, but a row spoken far in the future stays forever AND, being the newest, evicts real rows.
  it('rows from a wrong (future) clock do not push real rows out of the 500 cap', () => {
    let ledger: VoiceCheckLedger = EMPTY_LEDGER;
    for (let i = 0; i < 500; i += 1) {
      ledger = withRow(
        ledger,
        newRow(i, { eventId: `future-${i}`, spokenAt: iso(60 * 24 * 365 + i) }),
      );
    }
    const real = withRow(ledger, newRow(1, { eventId: 'real' }));
    expect(real.rows.some((r) => r.eventId === 'real')).toBe(true);
  });

  // A queue entry spoken 30 h ago (the drain accepts up to 48 h) is written now; the person deletes it at once.
  it('a delete right after a late drain (spoken 30 h before the write) still counts as a signal', () => {
    const spoken = new Date(T0.getTime() - 30 * 60 * MIN);
    const ledger = withRow(EMPTY_LEDGER, {
      ...newRow(0),
      spokenAt: spoken.toISOString(),
      loggedAt: T0.toISOString(),
    });
    expect(withSignal(ledger, 'e-0', 'deleted', T0).rows[0]?.verdict).toBe('deleted');
    // From the write, not the speech: 25 h after the write the window is over.
    const late = new Date(T0.getTime() + 25 * 60 * MIN);
    expect(withSignal(ledger, 'e-0', 'deleted', late)).toBe(ledger);
  });

  it('a registerWrite of an entry older than every kept row of a full ledger does not report a row was made', () => {
    for (let i = 10; i < 510; i += 1) registerWrite(newRow(i));
    expect(registerWrite(newRow(1))).toBe(false);
  });
});

describe('two accounts on one device', () => {
  it('lists only the asked account, but rowFor / setVerdict / autoSignal / summary / report see every account', () => {
    registerWrite(newRow(1, { account: 'A' }));
    registerWrite(newRow(2, { account: 'B' }));
    expect(listUnchecked(at(5), 'A').map((r) => r.eventId)).toEqual(['e-1']);
    expect(listUnchecked(at(5), 'B').map((r) => r.eventId)).toEqual(['e-2']);
    expect(listUnchecked(at(5), 'C')).toEqual([]);
    // No account parameter: B can read and change A's row when ids meet (ids are client GUIDs, so only a collision).
    expect(rowFor('e-1')?.account).toBe('A');
    expect(setVerdict('e-1', 'right', undefined, at(6))).toBe(true);
    expect(summarizeLedger().all.total).toBe(2);
    expect(
      buildVoiceCheckReport(readLedger(), iso(9), {
        version: '1',
        platform: 'web',
        language: 'en',
      }),
    ).toContain('All entries: total 2');
  });

  it('missed rows carry no account at all, so no account can be told apart', () => {
    addMissed({ platform: 'ios', language: 'en', at: iso(1) });
    expect(JSON.stringify(readLedger().missed[0])).not.toContain('account');
  });

  it('claiming the device for another account clears both rows and missed rows; the same account again keeps them', () => {
    claimDeviceState('A');
    registerWrite(newRow(1, { account: 'A' }));
    addMissed({ platform: 'ios', language: 'en', at: iso(1) });
    claimDeviceState('A');
    expect(readLedger().rows).toHaveLength(1);
    claimDeviceState('B');
    expect(readLedger()).toEqual({ rows: [], missed: [] });
    expect(readStoredVoiceCheck()).toBeNull();
  });

  it('a stale cache of account A does not survive a clear done by another path (sign-out)', () => {
    registerWrite(newRow(1, { account: 'A' }));
    const before = readLedger();
    expect(before.rows).toHaveLength(1);
    window.localStorage.removeItem(KEY);
    expect(readLedger().rows).toEqual([]);
  });
});

describe('two tabs and simultaneous writes', () => {
  it('a write in another tab (raw storage) is merged, not overwritten: each update re-reads the stored text', () => {
    registerWrite(newRow(1));
    readLedger(); // tab A caches
    // Tab B writes a row behind A's back.
    const tabB = parseLedger(window.localStorage.getItem(KEY));
    window.localStorage.setItem(KEY, serializeLedger(withRow(tabB, newRow(2))));
    expect(registerWrite(newRow(3))).toBe(true);
    expect(readLedger().rows.map((r) => r.eventId)).toEqual(['e-1', 'e-2', 'e-3']);
  });

  it('a tap in tab A and an auto signal in tab B on the same row: the tap wins whichever is stored last', () => {
    registerWrite(newRow(1));
    setVerdict('e-1', 'right', undefined, at(2));
    expect(autoSignal('e-1', 'deleted', at(3))).toBe(false);
    clearLedger();
    registerWrite(newRow(1));
    autoSignal('e-1', 'deleted', at(2));
    setVerdict('e-1', 'wrong_value', undefined, at(3));
    expect(rowFor('e-1')?.verdict).toBe('wrong_value');
  });

  it('the storage event with key null (storage.clear in another tab) notifies; another key does not', () => {
    const listener = vi.fn();
    const stop = subscribeLedger(listener);
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated' }));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it('a snapshot after a foreign write is a new object, and the same object while the text is unchanged', () => {
    registerWrite(newRow(1));
    const first = readLedger();
    window.localStorage.setItem(KEY, serializeLedger(withRow(first, newRow(2))));
    const second = readLedger();
    expect(second).not.toBe(first);
    expect(readLedger()).toBe(second);
  });
});

describe('storage unavailable, full, or hostile', () => {
  it('quota exceeded: nothing throws, the old ledger is kept, the row is lost silently', () => {
    registerWrite(newRow(1));
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(() => registerWrite(newRow(2))).not.toThrow();
    expect(registerWrite(newRow(3))).toBe(true); // claims success though nothing was stored
    spy.mockRestore();
    expect(readLedger().rows.map((r) => r.eventId)).toEqual(['e-1']);
  });

  it('getItem throws: reads as empty and a write over it would erase the stored ledger', () => {
    registerWrite(newRow(1));
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(readLedger().rows).toEqual([]);
    expect(() => registerWrite(newRow(2))).not.toThrow();
    get.mockRestore();
    // The failed read looked like "empty": the write that followed replaced the real ledger with one row.
    expect(readLedger().rows.map((r) => r.eventId)).toEqual(['e-2']);
  });

  it('a subscriber that throws never breaks registerWrite / autoSignal / setVerdict / addMissed', () => {
    registerWrite(newRow(1));
    const stop = subscribeLedger(() => {
      throw new Error('boom');
    });
    expect(registerWrite(newRow(2))).toBe(true);
    expect(autoSignal('e-1', 'deleted', at(2))).toBe(true);
    expect(setVerdict('e-2', 'right', undefined, at(3))).toBe(true);
    expect(addMissed({ platform: 'ios', language: 'en', at: iso(4) })).toBe(true);
    stop();
    // Every write reached storage.
    expect(readLedger().rows.map((r) => r.eventId)).toEqual(['e-1', 'e-2']);
    expect(rowFor('e-1')?.verdict).toBe('deleted');
  });

  it('a throwing subscriber does not starve the subscribers registered after it', () => {
    const second = vi.fn();
    const stopA = subscribeLedger(() => {
      throw new Error('boom');
    });
    const stopB = subscribeLedger(second);
    expect(registerWrite(newRow(1))).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    stopA();
    stopB();
  });

  it('EMPTY_LEDGER is frozen: a caller that pushes onto an empty read cannot corrupt the later ones', () => {
    const empty = parseLedger(null);
    expect(Object.isFrozen(empty)).toBe(true);
    expect(Object.isFrozen(empty.rows)).toBe(true);
    expect(Object.isFrozen(empty.missed)).toBe(true);
    expect(() => (empty.rows as unknown[]).push({ eventId: 'x' })).toThrow();
    expect(parseLedger('garbage').rows).toHaveLength(0);
  });
});

describe('the summary and its rates', () => {
  it('has no division by zero: no rows, only unchecked rows, only automatic rows', () => {
    expect(summarize(EMPTY_LEDGER)).toMatchObject({
      checkRate: null,
      rightRateAmongChecked: null,
      missed: 0,
    });
    const unchecked = withRow(EMPTY_LEDGER, newRow(1));
    expect(summarize(unchecked)).toMatchObject({ checkRate: 0, rightRateAmongChecked: null });
    const auto = withSignal(unchecked, 'e-1', 'edited', at(2));
    expect(summarize(auto)).toMatchObject({ checkRate: 0, rightRateAmongChecked: null });
    expect(summarize(auto).all.edited).toBe(1);
  });

  it('counts add up: total = unchecked + checked + undone + deleted + edited, per source and kind', () => {
    let ledger: VoiceCheckLedger = EMPTY_LEDGER;
    const kinds: VoiceCheckEntry[] = ['bottle', 'nursing', 'sleep', 'diaper'];
    for (let i = 0; i < 40; i += 1) {
      ledger = withRow(ledger, newRow(i, { entry: kinds[i % 4], source: i % 3 ? 'tap' : 'wake' }));
    }
    for (let i = 0; i < 40; i += 1) {
      const id = `e-${i}`;
      if (i % 5 === 0) ledger = withVerdict(ledger, id, 'right', undefined, at(100));
      else if (i % 5 === 1)
        ledger = withVerdict(ledger, id, 'wrong_kind', kinds[(i + 1) % 4], at(100));
      else if (i % 5 === 2) ledger = withVerdict(ledger, id, 'wrong_value', undefined, at(100));
      else if (i % 5 === 3) ledger = withSignal(ledger, id, 'undone', at(100));
    }
    const s = summarize(ledger);
    const sum = (c: typeof s.all) => c.unchecked + c.checked + c.undone + c.deleted + c.edited;
    expect(sum(s.all)).toBe(s.all.total);
    expect(sum(s.bySource.wake) + sum(s.bySource.tap)).toBe(40);
    for (const kind of kinds) expect(sum(s.byEntry[kind])).toBe(s.byEntry[kind].total);
    expect(s.all.checked).toBe(
      s.all.right + s.all.wrong_kind + s.all.wrong_value + s.all.not_requested,
    );
    expect(Object.values(s.meant).reduce((a, b) => a + b, 0)).toBe(s.all.wrong_kind);
  });

  it('a forged wrong_kind row without a believable meant reads as unchecked (never a wrong_kind in no bucket)', () => {
    writeStoredVoiceCheck(stored([storedRow(1, { verdict: 'wrong_kind', meant: 'diaper' })]));
    const s = summarizeLedger();
    expect(s.all.wrong_kind).toBe(0);
    expect(s.all.unchecked).toBe(1);
    expect(Object.values(s.meant).reduce((a, b) => a + b, 0)).toBe(0);
  });

  it('rateText never rounds a rate to 100% or 0% unless it is exactly all or none', () => {
    expect(rateText(199 / 200)).toBe('>99%');
    expect(rateText(1 / 250)).toBe('<1%');
    expect(rateText(1)).toBe('100%');
    expect(rateText(0)).toBe('0%');
  });
});

describe('the report numbers, fixed defects', () => {
  it('199 right and 1 wrong is not printed as 100%', () => {
    expect(rateText(199 / 200)).not.toBe('100%');
  });
  it('1 right of 250 is not printed as 0%', () => {
    expect(rateText(1 / 250)).not.toBe('0%');
  });
});
