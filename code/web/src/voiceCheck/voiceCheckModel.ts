/*
 * The voice check ledger, pure part (docs/design/51-wake-word.md section 17.10, "check by entry: was it logged
 * right?"): what a row holds, what it never holds, how a stored text is read back (strictly, member by member), how a
 * verdict replaces another, which signals count and when, and how the counts and the two rates are made. Nothing here
 * touches storage or the clock (voiceCheckLedger.ts does).
 *
 * A row is made `unchecked` when hands-free writes the entry (the source and `asked` are only known then); the person's
 * tap or an automatic signal then updates it. A row never holds words said or heard, values (amounts, times,
 * durations), notes, a baby id or name, a person's name, audio, a confidence or a device identifier: `eventId` is the
 * local key only (and is left out of the report), `account` is the account's opaque database name, so a row of another
 * account is never listed.
 */

export const SOURCES = ['wake', 'tap'] as const;
export type VoiceCheckSource = (typeof SOURCES)[number];

export const PLATFORMS = ['android', 'ios', 'web'] as const;
export type VoiceCheckPlatform = (typeof PLATFORMS)[number];

export const LANGUAGES = ['pt-BR', 'en'] as const;
export type VoiceCheckLanguage = (typeof LANGUAGES)[number];

/** The entry kinds hands-free writes (handsFreeRules.ts `EntryKind`, repeated so this file imports nothing). */
export const ENTRY_KINDS = ['bottle', 'nursing', 'sleep', 'diaper'] as const;
export type VoiceCheckEntry = (typeof ENTRY_KINDS)[number];

/** Whether a spoken "sim" was asked and answered: `yes`, asked and not answered `no`, never asked `none`. */
export const ASKED = ['yes', 'no', 'none'] as const;
export type VoiceCheckAsked = (typeof ASKED)[number];

/** The person's own answers (a tap). They always replace an automatic verdict. */
export const TAP_VERDICTS = ['right', 'wrong_kind', 'wrong_value', 'not_requested'] as const;
export type TapVerdict = (typeof TAP_VERDICTS)[number];

/** Signals the app records without a tap: weaker than a tap, and never "right". */
export const AUTO_SIGNALS = ['undone', 'deleted', 'edited'] as const;
export type AutoSignal = (typeof AUTO_SIGNALS)[number];

export const VERDICTS = ['unchecked', ...TAP_VERDICTS, ...AUTO_SIGNALS] as const;
export type VoiceCheckVerdict = (typeof VERDICTS)[number];

export interface VoiceCheckRow {
  /** The entry's id: the local key to find and update the row, never reported. */
  eventId: string;
  /** The account's database name (`db.name`): another account's rows are never listed. */
  account: string;
  source: VoiceCheckSource;
  platform: VoiceCheckPlatform;
  language: VoiceCheckLanguage;
  /** The kind written. */
  entry: VoiceCheckEntry;
  asked: VoiceCheckAsked;
  verdict: VoiceCheckVerdict;
  /** What it should have been: only with `wrong_kind`, and never the kind written. */
  meant?: VoiceCheckEntry;
  /** ISO instant the entry was spoken (the spoken moment). */
  spokenAt: string;
  /**
   * ISO instant the row was made (when hands-free wrote the entry, on this device's clock). A late drain writes an entry
   * spoken up to 48 h earlier: the 24 h window of a delete or an edit runs from the later of `spokenAt` and `loggedAt`.
   */
  loggedAt: string;
  /** ISO instant of the person's tap (only with a tap verdict). */
  checkedAt?: string;
}

/** "I spoke and nothing happened": no entry, no words. */
export interface MissedRow {
  kind: 'missed';
  platform: VoiceCheckPlatform;
  language: VoiceCheckLanguage;
  /** ISO instant of the tap. (Whether the screen was locked is not stored: the app is in the foreground at a tap.) */
  at: string;
}

export interface VoiceCheckLedger {
  /** Oldest spoken first. */
  rows: VoiceCheckRow[];
  /** Oldest first. */
  missed: MissedRow[];
}

/** At most this many rows (and, apart, this many missed rows): the oldest are dropped. */
export const MAX_ROWS = 500;
/** An entry can be checked for this long after it was spoken (listed, and offered in the sheet). */
export const CHECK_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** A delete or an edit counts as a signal within this long of the spoken moment. */
export const SIGNAL_WINDOW_MS = 24 * 60 * 60_000;

/** The ledger with nothing in it (frozen: nothing can add to the one every empty read shares). */
export const EMPTY_LEDGER: VoiceCheckLedger = Object.freeze({
  rows: Object.freeze([]) as unknown as VoiceCheckRow[],
  missed: Object.freeze([]) as unknown as MissedRow[],
});

/**
 * A clock this far ahead of the page's own is read as the same moment; further ahead, an instant is not believable: a
 * row spoken then is never made, and one read back from storage is ignored (it would be listed for ever and, being the
 * newest, push real rows out of the cap).
 */
export const FUTURE_TOLERANCE_MS = 10 * 60_000;

const notAhead = (instant: string, now: Date): boolean =>
  Date.parse(instant) <= now.getTime() + FUTURE_TOLERANCE_MS;

const isMember = <T extends string>(set: readonly T[], value: unknown): value is T =>
  typeof value === 'string' && (set as readonly string[]).includes(value);

export const isTapVerdict = (verdict: VoiceCheckVerdict): verdict is TapVerdict =>
  isMember(TAP_VERDICTS, verdict);

const KEY_TEXT = /^[A-Za-z0-9._:-]{1,200}$/;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

const isKey = (value: unknown): value is string =>
  typeof value === 'string' && KEY_TEXT.test(value);
const isInstant = (value: unknown): value is string =>
  typeof value === 'string' && ISO.test(value) && Number.isFinite(Date.parse(value));

type Loose = Record<string, unknown>;
const isRecord = (value: unknown): value is Loose =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const own = (record: Loose, key: string): unknown =>
  Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/** One stored row, or null when it is not a valid row (members outside the closed sets are dropped, not kept). */
export function parseRow(value: unknown): VoiceCheckRow | null {
  if (!isRecord(value)) return null;
  const eventId = own(value, 'eventId');
  const account = own(value, 'account');
  const source = own(value, 'source');
  const platform = own(value, 'platform');
  const language = own(value, 'language');
  const entry = own(value, 'entry');
  const asked = own(value, 'asked');
  const verdict = own(value, 'verdict');
  const spokenAt = own(value, 'spokenAt');
  if (
    !isKey(eventId) ||
    !isKey(account) ||
    !isMember(SOURCES, source) ||
    !isMember(PLATFORMS, platform) ||
    !isMember(LANGUAGES, language) ||
    !isMember(ENTRY_KINDS, entry) ||
    !isMember(ASKED, asked) ||
    !isMember(VERDICTS, verdict) ||
    !isInstant(spokenAt)
  ) {
    return null;
  }
  // A row stored before `loggedAt` existed was made when it was spoken (the window then runs from `spokenAt`).
  const storedLogged = own(value, 'loggedAt');
  const loggedAt = isInstant(storedLogged) ? storedLogged : spokenAt;
  const base = { eventId, account, source, platform, language, entry, asked, spokenAt, loggedAt };
  const meant = own(value, 'meant');
  if (verdict === 'wrong_kind') {
    // A "wrong kind" without another kind meant is not an answer: the entry reads as unchecked again.
    if (!(isMember(ENTRY_KINDS, meant) && meant !== entry))
      return { ...base, verdict: 'unchecked' };
    return {
      ...base,
      verdict,
      meant,
      ...(isInstant(own(value, 'checkedAt'))
        ? { checkedAt: own(value, 'checkedAt') as string }
        : {}),
    };
  }
  const row: VoiceCheckRow = { ...base, verdict };
  const checkedAt = own(value, 'checkedAt');
  if (isTapVerdict(verdict) && isInstant(checkedAt)) row.checkedAt = checkedAt;
  return row;
}

/** One stored missed row, or null. */
export function parseMissed(value: unknown): MissedRow | null {
  if (!isRecord(value) || own(value, 'kind') !== 'missed') return null;
  const platform = own(value, 'platform');
  const language = own(value, 'language');
  const at = own(value, 'at');
  if (!isMember(PLATFORMS, platform) || !isMember(LANGUAGES, language) || !isInstant(at))
    return null;
  return { kind: 'missed', platform, language, at };
}

const bySpokenAt = (a: VoiceCheckRow, b: VoiceCheckRow) =>
  Date.parse(a.spokenAt) - Date.parse(b.spokenAt);
const byAt = (a: MissedRow, b: MissedRow) => Date.parse(a.at) - Date.parse(b.at);

/** Oldest first, the newest `MAX_ROWS` kept (the sort is stable: equal times keep their order). */
function capped<T>(items: T[], order: (a: T, b: T) => number): T[] {
  const sorted = [...items].sort(order);
  return sorted.length > MAX_ROWS ? sorted.slice(sorted.length - MAX_ROWS) : sorted;
}

/**
 * The stored text as a ledger: anything that is not valid is dropped (an unreadable text is an empty ledger), the first
 * row of an id wins, and the caps apply. Never trusts storage.
 */
export function parseLedger(text: string | null, now: Date = new Date()): VoiceCheckLedger {
  if (text === null) return EMPTY_LEDGER;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return EMPTY_LEDGER;
  }
  if (!isRecord(value)) return EMPTY_LEDGER;
  const storedRows = own(value, 'rows');
  const storedMissed = own(value, 'missed');
  const seen = new Set<string>();
  const rows: VoiceCheckRow[] = [];
  for (const item of Array.isArray(storedRows) ? storedRows : []) {
    const row = parseRow(item);
    // A row from a clock far ahead of this one is ignored (see FUTURE_TOLERANCE_MS).
    if (
      !row ||
      seen.has(row.eventId) ||
      !notAhead(row.spokenAt, now) ||
      !notAhead(row.loggedAt, now)
    ) {
      continue;
    }
    seen.add(row.eventId);
    rows.push(row);
  }
  const missed = (Array.isArray(storedMissed) ? storedMissed : [])
    .map(parseMissed)
    .filter((item): item is MissedRow => item !== null && notAhead(item.at, now));
  if (rows.length === 0 && missed.length === 0) return EMPTY_LEDGER;
  return { rows: capped(rows, bySpokenAt), missed: capped(missed, byAt) };
}

/** Only the members of a ledger, in a fixed order (nothing else ever reaches storage). */
export function serializeLedger(ledger: VoiceCheckLedger): string {
  return JSON.stringify({
    rows: ledger.rows.map((row) => ({
      eventId: row.eventId,
      account: row.account,
      source: row.source,
      platform: row.platform,
      language: row.language,
      entry: row.entry,
      asked: row.asked,
      verdict: row.verdict,
      ...(row.meant === undefined ? {} : { meant: row.meant }),
      spokenAt: row.spokenAt,
      loggedAt: row.loggedAt,
      ...(row.checkedAt === undefined ? {} : { checkedAt: row.checkedAt }),
    })),
    missed: ledger.missed.map((item) => ({
      kind: item.kind,
      platform: item.platform,
      language: item.language,
      at: item.at,
    })),
  });
}

/**
 * What a new row is made of: it starts `unchecked` (`verdict`, `meant` and `checkedAt` are not given). `loggedAt`
 * defaults to `spokenAt` (the ledger functions give the real clock's instant).
 */
export type NewVoiceCheckRow = Omit<
  VoiceCheckRow,
  'verdict' | 'meant' | 'checkedAt' | 'loggedAt'
> & {
  loggedAt?: string;
};

/**
 * `ledger` with a new `unchecked` row. The same ledger (the same object) when the row is invalid, its entry id has a
 * row already (a replayed write never makes a second one), it was spoken beyond `FUTURE_TOLERANCE_MS` after `now`, or
 * it is older than all `MAX_ROWS` rows kept and would be dropped at once.
 */
export function withRow(
  ledger: VoiceCheckLedger,
  row: NewVoiceCheckRow,
  now: Date = new Date(),
): VoiceCheckLedger {
  const valid = parseRow({ ...row, verdict: 'unchecked' });
  if (!valid || ledger.rows.some((existing) => existing.eventId === valid.eventId)) return ledger;
  if (!notAhead(valid.spokenAt, now) || !notAhead(valid.loggedAt, now)) return ledger;
  const rows = capped([...ledger.rows, valid], bySpokenAt);
  return rows.includes(valid) ? { ...ledger, rows } : ledger;
}

/** A row without its verdict members (`verdict`, `meant`, `checkedAt`): what a new verdict is built on. */
function core(row: VoiceCheckRow): Omit<VoiceCheckRow, 'meant' | 'checkedAt'> {
  return {
    eventId: row.eventId,
    account: row.account,
    source: row.source,
    platform: row.platform,
    language: row.language,
    entry: row.entry,
    asked: row.asked,
    verdict: row.verdict,
    spokenAt: row.spokenAt,
    loggedAt: row.loggedAt,
  };
}

function replaced(
  ledger: VoiceCheckLedger,
  eventId: string,
  next: VoiceCheckRow,
): VoiceCheckLedger {
  return { ...ledger, rows: ledger.rows.map((row) => (row.eventId === eventId ? next : row)) };
}

/**
 * `ledger` with the person's verdict on an entry: a tap always replaces what the row holds (unchecked, an automatic
 * signal or an earlier tap: the person may change her mind). `meant` counts only for `wrong_kind` and must be another
 * kind than the one written, else nothing changes (the same ledger). No row for the id: the same ledger.
 */
export function withVerdict(
  ledger: VoiceCheckLedger,
  eventId: string,
  verdict: TapVerdict,
  meant: VoiceCheckEntry | undefined,
  now: Date,
): VoiceCheckLedger {
  const row = ledger.rows.find((item) => item.eventId === eventId);
  if (!row || !isTapVerdict(verdict) || !Number.isFinite(now.getTime())) return ledger;
  if (verdict === 'wrong_kind' && !(isMember(ENTRY_KINDS, meant) && meant !== row.entry))
    return ledger;
  const next: VoiceCheckRow = {
    ...core(row),
    verdict,
    checkedAt: now.toISOString(),
    ...(verdict === 'wrong_kind' && meant ? { meant } : {}),
  };
  return replaced(ledger, eventId, next);
}

/** The instant a row's signal window runs from: the later of when it was spoken and when it was logged. */
export const windowStart = (row: Pick<VoiceCheckRow, 'spokenAt' | 'loggedAt'>): string =>
  Date.parse(row.loggedAt) > Date.parse(row.spokenAt) ? row.loggedAt : row.spokenAt;

/**
 * Whether a signal of this kind, at `now`, counts for a row whose window starts at `from` (`windowStart`: a late drain
 * writes an entry spoken up to 48 h before, and the person deletes it after the write, not after the speech).
 */
export function signalCounts(signal: AutoSignal, from: string, now: Date): boolean {
  // The undo has its own 60 minutes (handsFreeRules.ts): when it ran, the signal counts.
  if (signal === 'undone') return true;
  const age = now.getTime() - Date.parse(from);
  return Number.isFinite(age) && age <= SIGNAL_WINDOW_MS;
}

/**
 * `ledger` with an automatic signal on an entry: only on a row without a tap verdict (a tap is never overwritten) and
 * only inside the signal's window (`signalCounts`, from `windowStart`). `undone` and `deleted` are terminal among the
 * automatic signals (a stale `edited` never overwrites them, and neither replaces the other); an `edited` is replaced by
 * a later one. The same ledger when nothing changes.
 */
export function withSignal(
  ledger: VoiceCheckLedger,
  eventId: string,
  signal: AutoSignal,
  now: Date,
): VoiceCheckLedger {
  const row = ledger.rows.find((item) => item.eventId === eventId);
  if (!row || !isMember(AUTO_SIGNALS, signal) || isTapVerdict(row.verdict)) return ledger;
  if (row.verdict === 'undone' || row.verdict === 'deleted' || row.verdict === signal)
    return ledger;
  if (!signalCounts(signal, windowStart(row), now)) return ledger;
  return replaced(ledger, eventId, { ...core(row), verdict: signal });
}

/** `ledger` with a missed row (the same ledger when it is not valid). */
export function withMissed(
  ledger: VoiceCheckLedger,
  missed: Omit<MissedRow, 'kind'>,
  now: Date = new Date(),
): VoiceCheckLedger {
  const valid = parseMissed({
    platform: missed.platform,
    language: missed.language,
    at: missed.at,
    kind: 'missed',
  });
  if (!valid || !notAhead(valid.at, now)) return ledger;
  const all = capped([...ledger.missed, valid], byAt);
  return all.includes(valid) ? { ...ledger, missed: all } : ledger;
}

/** The account's unchecked rows spoken within the last 7 days (not in the future), newest first. */
export function uncheckedRows(
  ledger: VoiceCheckLedger,
  now: Date,
  account: string,
): VoiceCheckRow[] {
  const at = now.getTime();
  return ledger.rows
    .filter((row) => {
      if (row.account !== account || row.verdict !== 'unchecked') return false;
      const age = at - Date.parse(row.spokenAt);
      // Not in the future (beyond the clock tolerance) and within the 7 days.
      return age <= CHECK_WINDOW_MS && age >= -FUTURE_TOLERANCE_MS;
    })
    .sort((a, b) => Date.parse(b.spokenAt) - Date.parse(a.spokenAt));
}

/* ---------- the counts of the report (design 51 section 17.10, "What leaves the device") ---------- */

export interface VerdictCounts {
  /** Every row. */
  total: number;
  /** Rows with a tap verdict (right + wrong_kind + wrong_value + not_requested). */
  checked: number;
  unchecked: number;
  right: number;
  wrong_kind: number;
  wrong_value: number;
  not_requested: number;
  undone: number;
  deleted: number;
  edited: number;
}

export interface VoiceCheckSummary {
  all: VerdictCounts;
  bySource: Record<VoiceCheckSource, VerdictCounts>;
  byEntry: Record<VoiceCheckEntry, VerdictCounts>;
  /** How often a wrong kind was meant as each kind. */
  meant: Record<VoiceCheckEntry, number>;
  /** "I spoke and nothing happened" taps. */
  missed: number;
  /** checked / total of the rows; null with no rows. */
  checkRate: number | null;
  /** right / (right + wrong_kind + wrong_value + not_requested); null when nothing was checked. */
  rightRateAmongChecked: number | null;
}

const emptyCounts = (): VerdictCounts => ({
  total: 0,
  checked: 0,
  unchecked: 0,
  right: 0,
  wrong_kind: 0,
  wrong_value: 0,
  not_requested: 0,
  undone: 0,
  deleted: 0,
  edited: 0,
});

function count(counts: VerdictCounts, row: VoiceCheckRow): void {
  counts.total += 1;
  counts[row.verdict] += 1;
  if (isTapVerdict(row.verdict)) counts.checked += 1;
}

/**
 * Counts per source and per entry kind, the check rate and the right rate among the checked, exactly as design 51
 * section 17.10 reads them. The rates are only numbers to report: an entry left unchecked is a result too, and people
 * may check errors more than successes, so neither rate says how accurate the mode is.
 */
export function summarize(ledger: VoiceCheckLedger): VoiceCheckSummary {
  const all = emptyCounts();
  const bySource = Object.fromEntries(SOURCES.map((s) => [s, emptyCounts()])) as Record<
    VoiceCheckSource,
    VerdictCounts
  >;
  const byEntry = Object.fromEntries(ENTRY_KINDS.map((k) => [k, emptyCounts()])) as Record<
    VoiceCheckEntry,
    VerdictCounts
  >;
  const meant = Object.fromEntries(ENTRY_KINDS.map((k) => [k, 0])) as Record<
    VoiceCheckEntry,
    number
  >;
  for (const row of ledger.rows) {
    count(all, row);
    count(bySource[row.source], row);
    count(byEntry[row.entry], row);
    if (row.verdict === 'wrong_kind' && row.meant) meant[row.meant] += 1;
  }
  return {
    all,
    bySource,
    byEntry,
    meant,
    missed: ledger.missed.length,
    checkRate: all.total === 0 ? null : all.checked / all.total,
    rightRateAmongChecked: all.checked === 0 ? null : all.right / all.checked,
  };
}

/** A row as the report prints it: without the entry id, the account and the instant it was logged. */
export type ReportRow = Omit<VoiceCheckRow, 'eventId' | 'account' | 'loggedAt'>;

/** The rows of the report, newest first, without `eventId` and `account`; missed rows are listed apart. */
export function reportRows(ledger: VoiceCheckLedger): ReportRow[] {
  return [...ledger.rows]
    .sort((a, b) => Date.parse(b.spokenAt) - Date.parse(a.spokenAt))
    .map((row) => ({
      source: row.source,
      platform: row.platform,
      language: row.language,
      entry: row.entry,
      asked: row.asked,
      verdict: row.verdict,
      ...(row.meant === undefined ? {} : { meant: row.meant }),
      spokenAt: row.spokenAt,
      ...(row.checkedAt === undefined ? {} : { checkedAt: row.checkedAt }),
    }));
}
