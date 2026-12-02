import {
  ENTRY_KINDS,
  SOURCES,
  reportRows,
  summarize,
  type MissedRow,
  type ReportRow,
  type VerdictCounts,
  type VoiceCheckLanguage,
  type VoiceCheckLedger,
  type VoiceCheckPlatform,
} from './voiceCheckModel';

/*
 * The voice check report the person shares with "Share results" (docs/design/51-wake-word.md section 17.10, "What leaves
 * the device"): plain English text, counts per source and per entry kind, the two rates, then the rows without their
 * entry id and account. Pure: the ledger, the time and the app facts come in. It never holds words said or heard, values,
 * notes, names, an account, a baby, audio or a device identifier: only the closed fields of the model.
 */

/** What the report says about the app (no account, no device name). */
export interface VoiceCheckReportMeta {
  version: string;
  platform: VoiceCheckPlatform;
  language: VoiceCheckLanguage;
}

const VERDICT_FIELDS = [
  ['total', 'total'],
  ['checked', 'checked'],
  ['right', 'right'],
  ['wrong_kind', 'wrong kind'],
  ['wrong_value', 'wrong value'],
  ['not_requested', 'not requested'],
  ['unchecked', 'unchecked'],
  ['undone', 'undone'],
  ['deleted', 'deleted'],
  ['edited', 'edited'],
] as const satisfies readonly (readonly [keyof VerdictCounts, string])[];

const line = (label: string, counts: VerdictCounts) =>
  `${label}: ${VERDICT_FIELDS.map(([key, name]) => `${name} ${counts[key]}`).join(', ')}`;

/** `0.5` -> `50%`; null -> `n/a`. */
export const rateText = (rate: number | null): string =>
  rate === null ? 'n/a' : `${Math.round(rate * 100)}%`;

const rowLine = (row: ReportRow): string =>
  [
    row.spokenAt,
    row.source,
    row.platform,
    row.language,
    `entry ${row.entry}`,
    `asked ${row.asked}`,
    `verdict ${row.verdict}`,
    row.meant ? `meant ${row.meant}` : null,
    row.checkedAt ? `checked ${row.checkedAt}` : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' | ');

const missedLine = (item: MissedRow): string =>
  [
    item.at,
    'wake',
    item.platform,
    item.language,
    `locked ${item.locked === null ? 'unknown' : item.locked ? 'yes' : 'no'}`,
  ].join(' | ');

/** The report text for `ledger` (an empty ledger still makes a report: it says there is nothing yet). */
export function buildVoiceCheckReport(
  ledger: VoiceCheckLedger,
  nowIso: string,
  meta: VoiceCheckReportMeta,
): string {
  const summary = summarize(ledger);
  const rows = reportRows(ledger);
  const missed = [...ledger.missed].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const out: string[] = [
    'Lotties voice entries check',
    `App version: ${meta.version}`,
    `Platform: ${meta.platform}`,
    `Language: ${meta.language}`,
    `Generated: ${nowIso}`,
    '',
    'Totals',
    line('All entries', summary.all),
    `I spoke and nothing happened: ${summary.missed}`,
    '',
    'By source',
    ...SOURCES.map((source) => line(source, summary.bySource[source])),
    '',
    'By entry kind',
    ...ENTRY_KINDS.map((kind) => line(kind, summary.byEntry[kind])),
    '',
    'Wrong kind, what was meant',
    ...ENTRY_KINDS.map((kind) => `meant ${kind}: ${summary.meant[kind]}`),
    '',
    'Rates',
    `Check rate (checked / total): ${rateText(summary.checkRate)}`,
    `Right rate among checked (right / checked): ${rateText(summary.rightRateAmongChecked)}`,
    'People may check errors more than successes, and an entry left unchecked is a result too. These numbers do not measure the accuracy of the mode.',
    '',
    `Entries (${rows.length}, newest first)`,
    ...(rows.length === 0 ? ['none'] : rows.map(rowLine)),
    '',
    `Nothing happened (${missed.length}, newest first)`,
    ...(missed.length === 0 ? ['none'] : missed.map(missedLine)),
    '',
  ];
  return out.join('\n');
}
