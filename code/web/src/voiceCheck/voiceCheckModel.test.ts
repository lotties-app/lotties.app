import { describe, expect, it } from 'vitest';
import {
  CHECK_WINDOW_MS,
  EMPTY_LEDGER,
  MAX_ROWS,
  SIGNAL_WINDOW_MS,
  parseLedger,
  reportRows,
  serializeLedger,
  signalCounts,
  summarize,
  uncheckedRows,
  withMissed,
  withRow,
  withSignal,
  withVerdict,
  type NewVoiceCheckRow,
  type VoiceCheckLedger,
  FUTURE_TOLERANCE_MS,
  windowStart,
} from './voiceCheckModel';

/*
 * The pure part of the voice check ledger (docs/design/51-wake-word.md section 17.10): strict reading of the stored text,
 * the replace rules between a tap and an automatic signal, the windows, the caps, the counts and the two rates.
 */

const T0 = new Date('2026-12-01T10:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number) => new Date(ms).toISOString();

const fresh = (n: number, extra: Partial<NewVoiceCheckRow> = {}): NewVoiceCheckRow => ({
  eventId: `e-${n}`,
  account: 'acc',
  source: 'wake',
  platform: 'ios',
  language: 'pt-BR',
  entry: 'bottle',
  asked: 'none',
  spokenAt: iso(T0.getTime() + n * MIN),
  ...extra,
});

const ledgerOf = (...rows: NewVoiceCheckRow[]): VoiceCheckLedger =>
  rows.reduce<VoiceCheckLedger>((ledger, row) => withRow(ledger, row), EMPTY_LEDGER);

const verdictOf = (ledger: VoiceCheckLedger, id: string) =>
  ledger.rows.find((row) => row.eventId === id)?.verdict;

describe('reading the stored text', () => {
  it('reads nothing, garbage and a wrong shape as an empty ledger', () => {
    for (const text of [null, '', 'nope', '[]', '"x"', '7', '{}', '{"rows":3,"missed":"x"}']) {
      expect(parseLedger(text)).toEqual(EMPTY_LEDGER);
    }
  });

  it('keeps what it wrote, in a fixed member order, and reads it back equal', () => {
    let ledger = ledgerOf(fresh(1), fresh(2, { entry: 'nursing' }));
    ledger = withVerdict(ledger, 'e-2', 'wrong_kind', 'sleep', new Date(T0.getTime() + 9 * MIN));
    ledger = withMissed(ledger, {
      platform: 'android',
      language: 'en',
      at: iso(T0.getTime()),
    });
    const text = serializeLedger(ledger);
    expect(parseLedger(text)).toEqual(ledger);
    expect(Object.keys(JSON.parse(text).rows[0])).toEqual([
      'eventId',
      'account',
      'source',
      'platform',
      'language',
      'entry',
      'asked',
      'verdict',
      'spokenAt',
      'loggedAt',
    ]);
  });

  it('drops a row with a value outside its closed set, and an unknown member of a good row', () => {
    const good = { ...fresh(1), verdict: 'unchecked' };
    const bad = [
      { ...good, eventId: 'e-2', source: 'alexa' },
      { ...good, eventId: 'e-3', platform: 'windows' },
      { ...good, eventId: 'e-4', language: 'fr' },
      { ...good, eventId: 'e-5', entry: 'pump' },
      { ...good, eventId: 'e-6', asked: 'maybe' },
      { ...good, eventId: 'e-7', verdict: 'accurate' },
      { ...good, eventId: 'e-8', spokenAt: 'yesterday' },
      { ...good, eventId: 'e-9', spokenAt: '2026-12-01' },
      { ...good, eventId: '' },
      { ...good, eventId: 'has spaces and words' },
      { ...good, account: 7 },
      'row',
      null,
      [],
    ];
    const text = JSON.stringify({
      rows: [
        { ...good, text: 'dei mamadeira de 120', babyId: 'b', confidence: 0.9, amountMl: 120 },
        ...bad,
      ],
      missed: [],
    });
    const ledger = parseLedger(text);
    expect(ledger.rows).toHaveLength(1);
    expect(Object.keys(ledger.rows[0] ?? {}).sort()).toEqual(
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

  it('keeps only a valid meant (with wrong_kind, another kind) and a checkedAt only with a tap verdict', () => {
    const base = { ...fresh(1), verdict: 'unchecked' };
    const rows = [
      {
        ...base,
        eventId: 'a',
        verdict: 'wrong_kind',
        meant: 'sleep',
        checkedAt: iso(T0.getTime()),
      },
      {
        ...base,
        eventId: 'b',
        verdict: 'wrong_kind',
        meant: 'bottle',
        checkedAt: iso(T0.getTime()),
      },
      { ...base, eventId: 'c', verdict: 'wrong_kind', meant: 'pump', checkedAt: iso(T0.getTime()) },
      { ...base, eventId: 'd', verdict: 'right', meant: 'sleep', checkedAt: iso(T0.getTime()) },
      { ...base, eventId: 'e', verdict: 'undone', checkedAt: iso(T0.getTime()) },
      { ...base, eventId: 'f', verdict: 'right', checkedAt: 'later' },
    ];
    const read = parseLedger(JSON.stringify({ rows })).rows;
    const by = (id: string) => read.find((row) => row.eventId === id);
    expect(by('a')).toMatchObject({ meant: 'sleep', checkedAt: iso(T0.getTime()) });
    // A wrong kind without another kind meant is not an answer: the entry reads as unchecked again.
    expect(by('b')).toMatchObject({ verdict: 'unchecked' });
    expect(by('c')).toMatchObject({ verdict: 'unchecked' });
    expect(by('b')?.meant).toBeUndefined();
    expect(by('b')?.checkedAt).toBeUndefined();
    expect(by('c')?.meant).toBeUndefined();
    expect(by('d')?.meant).toBeUndefined();
    expect(by('e')?.checkedAt).toBeUndefined();
    expect(by('f')?.checkedAt).toBeUndefined();
  });

  it('keeps the first row of an entry id and orders by spoken moment', () => {
    const a = { ...fresh(5), verdict: 'unchecked' };
    const b = { ...fresh(1), verdict: 'unchecked' };
    const again = { ...a, verdict: 'right' };
    const ledger = parseLedger(JSON.stringify({ rows: [a, b, again] }));
    expect(ledger.rows.map((row) => [row.eventId, row.verdict])).toEqual([
      ['e-1', 'unchecked'],
      ['e-5', 'unchecked'],
    ]);
  });

  it('reads missed rows strictly (platform, language, instant) and drops every other member, an old `locked` too', () => {
    const ok = {
      kind: 'missed',
      platform: 'ios',
      language: 'en',
      at: iso(T0.getTime()),
    };
    const text = JSON.stringify({
      missed: [
        ok,
        { ...ok },
        { ...ok, locked: true },
        { ...ok, platform: 'mac' },
        { ...ok, at: 'noon' },
        { ...ok, kind: 'row' },
        { ...ok, note: 'free text' },
      ],
    });
    const { missed } = parseLedger(text);
    expect(missed).toHaveLength(4);
    expect(missed.every((m) => Object.keys(m).sort().join() === 'at,kind,language,platform')).toBe(
      true,
    );
  });

  it('reads an own member only (a polluted prototype gives nothing)', () => {
    const text = '{"rows":[{"__proto__":{"eventId":"x"}}]}';
    expect(parseLedger(text)).toEqual(EMPTY_LEDGER);
  });
});

describe('making a row', () => {
  it('starts unchecked, once per entry (a replay never makes a second row)', () => {
    const one = ledgerOf(fresh(1));
    expect(one.rows).toHaveLength(1);
    expect(verdictOf(one, 'e-1')).toBe('unchecked');
    expect(withRow(one, fresh(1, { entry: 'sleep' }))).toBe(one);
  });

  it('refuses an invalid row without changing the ledger', () => {
    const empty = EMPTY_LEDGER;
    expect(withRow(empty, { ...fresh(1), eventId: 'a b' })).toBe(empty);
    expect(withRow(empty, { ...fresh(1), spokenAt: 'x' })).toBe(empty);
    expect(withRow(empty, { ...fresh(1), entry: 'x' as 'bottle' })).toBe(empty);
  });

  it('keeps at most 500 rows, the oldest spoken dropped', () => {
    let ledger = EMPTY_LEDGER;
    for (let n = 0; n < MAX_ROWS + 5; n += 1) ledger = withRow(ledger, fresh(n));
    expect(ledger.rows).toHaveLength(MAX_ROWS);
    expect(ledger.rows[0]?.eventId).toBe('e-5');
    expect(ledger.rows.at(-1)?.eventId).toBe(`e-${MAX_ROWS + 4}`);
    // A row spoken before all of them is the oldest: it is the one dropped.
    const older = withRow(ledger, fresh(-1));
    expect(older.rows.some((row) => row.eventId === 'e--1')).toBe(false);
  });

  it('caps the missed rows apart from the entries', () => {
    let ledger = ledgerOf(fresh(1));
    for (let n = 0; n < MAX_ROWS + 3; n += 1) {
      ledger = withMissed(ledger, {
        platform: 'ios',
        language: 'en',
        at: iso(T0.getTime() + n * MIN),
      });
    }
    expect(ledger.missed).toHaveLength(MAX_ROWS);
    expect(ledger.rows).toHaveLength(1);
  });
});

describe('the replace rules', () => {
  const at = new Date(T0.getTime() + 5 * MIN);

  it('a tap replaces unchecked, every automatic signal and an earlier tap', () => {
    for (const signal of ['undone', 'deleted', 'edited'] as const) {
      const signalled = withSignal(ledgerOf(fresh(1)), 'e-1', signal, at);
      expect(verdictOf(signalled, 'e-1')).toBe(signal);
      const tapped = withVerdict(signalled, 'e-1', 'right', undefined, at);
      expect(tapped.rows[0]).toMatchObject({ verdict: 'right', checkedAt: at.toISOString() });
    }
    const wrong = withVerdict(ledgerOf(fresh(1)), 'e-1', 'not_requested', undefined, at);
    expect(verdictOf(withVerdict(wrong, 'e-1', 'wrong_value', undefined, at), 'e-1')).toBe(
      'wrong_value',
    );
  });

  it('an automatic signal never overwrites a tap verdict', () => {
    for (const verdict of ['right', 'wrong_value', 'not_requested'] as const) {
      const tapped = withVerdict(ledgerOf(fresh(1)), 'e-1', verdict, undefined, at);
      for (const signal of ['undone', 'deleted', 'edited'] as const) {
        expect(withSignal(tapped, 'e-1', signal, at)).toBe(tapped);
      }
    }
    const kind = withVerdict(ledgerOf(fresh(1)), 'e-1', 'wrong_kind', 'diaper', at);
    expect(withSignal(kind, 'e-1', 'deleted', at)).toBe(kind);
  });

  it('a later automatic signal replaces an earlier one; the same one changes nothing', () => {
    const edited = withSignal(ledgerOf(fresh(1)), 'e-1', 'edited', at);
    expect(withSignal(edited, 'e-1', 'edited', at)).toBe(edited);
    expect(verdictOf(withSignal(edited, 'e-1', 'deleted', at), 'e-1')).toBe('deleted');
  });

  it('wrong_kind needs another kind to be meant; meant is dropped for the other verdicts', () => {
    const base = ledgerOf(fresh(1, { entry: 'bottle' }));
    expect(withVerdict(base, 'e-1', 'wrong_kind', undefined, at)).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', 'bottle', at)).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', 'x' as 'sleep', at)).toBe(base);
    expect(withVerdict(base, 'e-1', 'wrong_kind', 'diaper', at).rows[0]?.meant).toBe('diaper');
    expect(withVerdict(base, 'e-1', 'right', 'diaper', at).rows[0]?.meant).toBeUndefined();
    // Changing her mind from wrong_kind drops the old meant.
    const kind = withVerdict(base, 'e-1', 'wrong_kind', 'diaper', at);
    expect(withVerdict(kind, 'e-1', 'wrong_value', undefined, at).rows[0]?.meant).toBeUndefined();
  });

  it('an unknown entry and an unknown verdict change nothing', () => {
    const base = ledgerOf(fresh(1));
    expect(withVerdict(base, 'nope', 'right', undefined, at)).toBe(base);
    expect(withVerdict(base, 'e-1', 'unchecked' as 'right', undefined, at)).toBe(base);
    expect(withVerdict(base, 'e-1', 'right', undefined, new Date('x'))).toBe(base);
    expect(withSignal(base, 'nope', 'undone', at)).toBe(base);
    expect(withSignal(base, 'e-1', 'right' as 'undone', at)).toBe(base);
  });
});

describe('the windows', () => {
  const spokenAt = iso(T0.getTime());

  it('undone counts at any time (the undo has its own 60 minutes)', () => {
    expect(signalCounts('undone', spokenAt, new Date(T0.getTime() + 59 * MIN))).toBe(true);
    expect(signalCounts('undone', spokenAt, new Date(T0.getTime() + 3 * SIGNAL_WINDOW_MS))).toBe(
      true,
    );
  });

  it('deleted and edited count within 24 hours of the spoken moment, inclusive, and not after', () => {
    for (const signal of ['deleted', 'edited'] as const) {
      expect(signalCounts(signal, spokenAt, new Date(T0.getTime() + SIGNAL_WINDOW_MS))).toBe(true);
      expect(signalCounts(signal, spokenAt, new Date(T0.getTime() + SIGNAL_WINDOW_MS + 1))).toBe(
        false,
      );
      expect(signalCounts(signal, spokenAt, new Date(T0.getTime() + 60 * MIN))).toBe(true);
    }
  });

  it('a signal after its window leaves the row unchecked', () => {
    const base = ledgerOf(fresh(0));
    const late = new Date(T0.getTime() + SIGNAL_WINDOW_MS + MIN);
    expect(withSignal(base, 'e-0', 'deleted', late)).toBe(base);
    expect(withSignal(base, 'e-0', 'edited', late)).toBe(base);
    expect(verdictOf(withSignal(base, 'e-0', 'undone', late), 'e-0')).toBe('undone');
  });

  it('lists the unchecked of this account within 7 days, newest first', () => {
    const now = new Date(T0.getTime() + 6 * 24 * 60 * MIN);
    const ledger = ledgerOf(
      fresh(0),
      fresh(10),
      fresh(20, { account: 'other' }),
      fresh(30),
      fresh(40, { spokenAt: iso(now.getTime() - CHECK_WINDOW_MS - MIN) }),
      fresh(50, { spokenAt: iso(now.getTime() - CHECK_WINDOW_MS) }),
    );
    const checked = withVerdict(ledger, 'e-30', 'right', undefined, now);
    const signalled = withSignal(checked, 'e-10', 'undone', now);
    // e-50 was spoken exactly 7 days ago (still listed, the oldest); e-40 a minute earlier (gone).
    expect(uncheckedRows(ledger, now, 'acc').map((row) => row.eventId)).toEqual([
      'e-30',
      'e-10',
      'e-0',
      'e-50',
    ]);
    expect(uncheckedRows(signalled, now, 'acc').map((row) => row.eventId)).toEqual(['e-0', 'e-50']);
    expect(uncheckedRows(ledger, now, 'other').map((row) => row.eventId)).toEqual(['e-20']);
    expect(uncheckedRows(ledger, now, 'nobody')).toEqual([]);
  });
});

describe('the counts and the rates', () => {
  const at = new Date(T0.getTime() + MIN);

  it('counts nothing as zeros and no rates', () => {
    const summary = summarize(EMPTY_LEDGER);
    expect(summary.all).toMatchObject({ total: 0, checked: 0, unchecked: 0, right: 0 });
    expect(summary.checkRate).toBeNull();
    expect(summary.rightRateAmongChecked).toBeNull();
    expect(summary.missed).toBe(0);
  });

  it('has a check rate and no right rate when nothing was checked (zero checked)', () => {
    const ledger = withSignal(ledgerOf(fresh(1), fresh(2), fresh(3)), 'e-1', 'undone', at);
    const summary = summarize(ledger);
    expect(summary.all).toMatchObject({ total: 3, checked: 0, unchecked: 2, undone: 1 });
    expect(summary.checkRate).toBe(0);
    expect(summary.rightRateAmongChecked).toBeNull();
  });

  it('reads the two rates as the design defines them', () => {
    let ledger = ledgerOf(
      fresh(1, { source: 'wake', entry: 'bottle' }),
      fresh(2, { source: 'wake', entry: 'bottle' }),
      fresh(3, { source: 'tap', entry: 'sleep' }),
      fresh(4, { source: 'tap', entry: 'diaper' }),
      fresh(5, { source: 'tap', entry: 'diaper' }),
      fresh(6, { source: 'wake', entry: 'nursing' }),
      fresh(7, { source: 'wake', entry: 'nursing' }),
      fresh(8, { source: 'wake', entry: 'nursing' }),
    );
    ledger = withVerdict(ledger, 'e-1', 'right', undefined, at);
    ledger = withVerdict(ledger, 'e-2', 'right', undefined, at);
    ledger = withVerdict(ledger, 'e-3', 'wrong_kind', 'nursing', at);
    ledger = withVerdict(ledger, 'e-4', 'wrong_value', undefined, at);
    ledger = withVerdict(ledger, 'e-5', 'not_requested', undefined, at);
    ledger = withSignal(ledger, 'e-6', 'undone', at);
    ledger = withSignal(ledger, 'e-7', 'deleted', at);
    ledger = withMissed(ledger, {
      platform: 'ios',
      language: 'en',
      at: at.toISOString(),
    });
    const summary = summarize(ledger);
    expect(summary.all).toEqual({
      total: 8,
      checked: 5,
      unchecked: 1,
      right: 2,
      wrong_kind: 1,
      wrong_value: 1,
      not_requested: 1,
      undone: 1,
      deleted: 1,
      edited: 0,
    });
    // checked / total of the entries; right / (right + wrong kind + wrong value + not requested); missed is no entry.
    expect(summary.checkRate).toBe(5 / 8);
    expect(summary.rightRateAmongChecked).toBe(2 / 5);
    expect(summary.missed).toBe(1);
    expect(summary.bySource.wake).toMatchObject({
      total: 5,
      checked: 2,
      right: 2,
      undone: 1,
      deleted: 1,
      unchecked: 1,
    });
    expect(summary.bySource.tap).toMatchObject({
      total: 3,
      checked: 3,
      right: 0,
      wrong_kind: 1,
      wrong_value: 1,
      not_requested: 1,
    });
    expect(summary.byEntry.bottle).toMatchObject({ total: 2, right: 2 });
    expect(summary.byEntry.diaper).toMatchObject({ total: 2, checked: 2 });
    expect(summary.byEntry.sleep).toMatchObject({ total: 1, wrong_kind: 1 });
    expect(summary.meant).toEqual({ bottle: 0, nursing: 1, sleep: 0, diaper: 0 });
    expect(summary.bySource.wake.total + summary.bySource.tap.total).toBe(summary.all.total);
  });

  it('the report rows leave out the entry id and the account, newest first', () => {
    const rows = reportRows(ledgerOf(fresh(1), fresh(2)));
    expect(rows.map((row) => row.spokenAt)).toEqual([fresh(2).spokenAt, fresh(1).spokenAt]);
    for (const row of rows) {
      expect(Object.keys(row)).not.toContain('eventId');
      expect(Object.keys(row)).not.toContain('account');
    }
  });
});

describe('what a row never holds', () => {
  const FORBIDDEN = [
    'text',
    'words',
    'transcript',
    'heard',
    'said',
    'alternatives',
    'amount',
    'amountMl',
    'ml',
    'duration',
    'startedAt',
    'endedAt',
    'time',
    'note',
    'notes',
    'babyId',
    'baby',
    'name',
    'audio',
    'confidence',
    'confidences',
    'deviceId',
    'device',
    'payload',
    'value',
    'command',
  ];

  it('stores only the closed members, whatever a caller passes in', () => {
    const smuggled = {
      ...fresh(1),
      text: 'dei mamadeira de 120',
      transcript: 'x',
      amountMl: 120,
      babyId: 'baby-1',
      name: 'Lia',
      audio: 'AAAA',
      confidence: 0.91,
      deviceId: 'abc',
    } as NewVoiceCheckRow;
    const text = serializeLedger(
      withVerdict(withRow(EMPTY_LEDGER, smuggled), 'e-1', 'right', undefined, T0),
    );
    const members = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (typeof value === 'object' && value !== null) {
        for (const [key, item] of Object.entries(value)) {
          members.add(key);
          walk(item);
        }
      }
    };
    walk(JSON.parse(text));
    for (const forbidden of FORBIDDEN) expect(members.has(forbidden), forbidden).toBe(false);
    expect(text).not.toMatch(/mamadeira|Lia|baby-1|AAAA|0\.91|abc/);
  });

  it('reads back no member outside the closed sets, even when storage holds them', () => {
    const extra = Object.fromEntries(FORBIDDEN.map((key) => [key, 'x']));
    const stuffed = JSON.stringify({
      rows: [{ ...fresh(1), verdict: 'unchecked', ...extra }],
      missed: [
        {
          kind: 'missed',
          platform: 'ios',
          language: 'en',
          at: iso(T0.getTime()),
          ...extra,
        },
      ],
    });
    const again = serializeLedger(parseLedger(stuffed));
    const members = [...again.matchAll(/"([A-Za-z]+)":/g)].map((match) => match[1] ?? '');
    for (const forbidden of FORBIDDEN) expect(members, forbidden).not.toContain(forbidden);
  });
});

describe('when the row was logged, and clocks that are ahead', () => {
  const NOW = new Date(T0.getTime() + 60 * MIN);

  it('stores loggedAt, defaulting to spokenAt, and reads an old row without it as logged when spoken', () => {
    const made = withRow(
      EMPTY_LEDGER,
      { ...fresh(1), loggedAt: iso(T0.getTime() + 50 * MIN) },
      NOW,
    );
    expect(made.rows[0]?.loggedAt).toBe(iso(T0.getTime() + 50 * MIN));
    expect(withRow(EMPTY_LEDGER, fresh(1), NOW).rows[0]?.loggedAt).toBe(fresh(1).spokenAt);
    const old = { ...fresh(2), verdict: 'unchecked' };
    expect(parseLedger(JSON.stringify({ rows: [old] }), NOW).rows[0]?.loggedAt).toBe(old.spokenAt);
    expect(parseLedger(serializeLedger(made), NOW)).toEqual(made);
  });

  it('runs the 24 h window of a delete or an edit from the later of spoken and logged', () => {
    const spoken = new Date(NOW.getTime() - 40 * 60 * MIN);
    const ledger = withRow(
      EMPTY_LEDGER,
      { ...fresh(1), spokenAt: spoken.toISOString(), loggedAt: NOW.toISOString() },
      NOW,
    );
    expect(windowStart(ledger.rows[0]!)).toBe(NOW.toISOString());
    for (const signal of ['deleted', 'edited'] as const) {
      expect(
        withSignal(ledger, 'e-1', signal, new Date(NOW.getTime() + 23 * 60 * MIN)).rows[0]?.verdict,
      ).toBe(signal);
      expect(withSignal(ledger, 'e-1', signal, new Date(NOW.getTime() + 25 * 60 * MIN))).toBe(
        ledger,
      );
    }
    // A row logged before it was spoken (a clock quirk) still runs from the speech.
    expect(windowStart({ spokenAt: iso(5), loggedAt: iso(1) })).toBe(iso(5));
  });

  it('never makes a row spoken beyond the clock tolerance, and ignores one read back from storage', () => {
    const ahead = new Date(NOW.getTime() + FUTURE_TOLERANCE_MS + MIN).toISOString();
    expect(withRow(EMPTY_LEDGER, { ...fresh(1), spokenAt: ahead }, NOW)).toBe(EMPTY_LEDGER);
    expect(withRow(EMPTY_LEDGER, { ...fresh(1), loggedAt: ahead }, NOW)).toBe(EMPTY_LEDGER);
    const near = new Date(NOW.getTime() + FUTURE_TOLERANCE_MS).toISOString();
    expect(withRow(EMPTY_LEDGER, { ...fresh(1), spokenAt: near }, NOW).rows).toHaveLength(1);
    const stored = JSON.stringify({
      rows: [
        { ...fresh(1), verdict: 'unchecked', spokenAt: ahead },
        { ...fresh(2), verdict: 'unchecked' },
      ],
      missed: [
        { kind: 'missed', platform: 'ios', language: 'en', at: ahead },
        { kind: 'missed', platform: 'ios', language: 'en', at: iso(T0.getTime()) },
      ],
    });
    const read = parseLedger(stored, NOW);
    expect(read.rows.map((row) => row.eventId)).toEqual(['e-2']);
    expect(read.missed).toHaveLength(1);
    expect(withMissed(EMPTY_LEDGER, { platform: 'ios', language: 'en', at: ahead }, NOW)).toBe(
      EMPTY_LEDGER,
    );
  });

  it('a row older than all 500 kept is dropped at once: the same ledger comes back', () => {
    const NOW = new Date(T0.getTime() + 24 * 60 * MIN);
    let ledger = EMPTY_LEDGER;
    for (let n = 10; n < 10 + MAX_ROWS; n += 1) ledger = withRow(ledger, fresh(n), NOW);
    expect(ledger.rows).toHaveLength(MAX_ROWS);
    expect(withRow(ledger, fresh(1), NOW)).toBe(ledger);
    let missed = EMPTY_LEDGER;
    for (let n = 10; n < 10 + MAX_ROWS; n += 1) {
      missed = withMissed(
        missed,
        { platform: 'ios', language: 'en', at: iso(T0.getTime() + n * MIN) },
        NOW,
      );
    }
    expect(
      withMissed(missed, { platform: 'ios', language: 'en', at: iso(T0.getTime()) }, NOW),
    ).toBe(missed);
  });

  it('undone and deleted are terminal among automatic signals; a tap still overrides them', () => {
    const base = ledgerOf(fresh(1));
    const at = new Date(T0.getTime() + 5 * MIN);
    const undone = withSignal(base, 'e-1', 'undone', at);
    expect(withSignal(undone, 'e-1', 'edited', at)).toBe(undone);
    expect(withSignal(undone, 'e-1', 'deleted', at)).toBe(undone);
    const deleted = withSignal(base, 'e-1', 'deleted', at);
    expect(withSignal(deleted, 'e-1', 'edited', at)).toBe(deleted);
    expect(withSignal(deleted, 'e-1', 'undone', at)).toBe(deleted);
    expect(verdictOf(withVerdict(undone, 'e-1', 'right', undefined, at), 'e-1')).toBe('right');
    expect(verdictOf(withVerdict(deleted, 'e-1', 'wrong_value', undefined, at), 'e-1')).toBe(
      'wrong_value',
    );
    // An edit is replaced by a later signal.
    const edited = withSignal(base, 'e-1', 'edited', at);
    expect(verdictOf(withSignal(edited, 'e-1', 'undone', at), 'e-1')).toBe('undone');
  });

  it('the empty ledger is frozen', () => {
    expect(Object.isFrozen(EMPTY_LEDGER)).toBe(true);
    expect(Object.isFrozen(EMPTY_LEDGER.rows)).toBe(true);
    expect(Object.isFrozen(EMPTY_LEDGER.missed)).toBe(true);
    expect(() => (EMPTY_LEDGER.rows as unknown[]).push(1)).toThrow();
  });
});
