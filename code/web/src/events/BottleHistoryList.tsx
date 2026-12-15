import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button, ButtonBase, Stack, Typography } from '@mui/material';
import type { BabyEvent, EventPayload } from '../db/models';
import { formatDuration, formatTime } from '../i18n/format';
import { ClockTimeField, Field, SegmentedControl } from '../ui/form';
import { QuantityStepper } from '../units/QuantityStepper';
import { useUnits } from '../units/useUnits';
import { BottleLevelChips } from './BottleLevelChips';
import {
  addPause,
  addResume,
  bottleState,
  canAddResume,
  canRemoveResume,
  canReshape,
  endHistory,
  historyRows,
  removePause,
  removeResume,
  retimeProblem,
  setRowLevel,
  setRowTime,
  setRunningState,
  type HistoryEdit,
  type HistoryEditProblem,
  type HistoryRow,
  type RunningState,
} from './bottleHistory';
import { MAX_LEVEL_ML, readSegments } from './bottleSegments';

type Bottle = Pick<BabyEvent, 'startedAt' | 'endedAt' | 'payload'>;

const LEVEL_STEP_ML = 10;
const MINUTE = 60_000;
const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM` (local) of an instant. */
const clockOf = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/** The instant of `HH:MM` on the day of `reference`, the next day when that falls before `notBefore`. */
function instantOf(clock: string, reference: number, notBefore: number): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(clock);
  if (!match) return null;
  const d = new Date(reference);
  d.setHours(Number(match[1]), Number(match[2]), 0, 0);
  const ms = d.getTime();
  return ms < notBefore - MINUTE ? ms + 24 * 60 * MINUTE : ms;
}

const ROW_LABEL = {
  start: 'feedingAmounts.history.start',
  pause: 'feedingAmounts.history.pause',
  resume: 'feedingAmounts.history.resume',
  end: 'feedingAmounts.history.end',
} as const;

/** The instant of `HH:MM` nearest to `reference` (the day before, of, or after it). */
function nearestInstantOf(clock: string, reference: number): number | null {
  const same = instantOf(clock, reference, -Infinity);
  if (same === null) return null;
  const day = 24 * 60 * MINUTE;
  return [same - day, same, same + day].reduce((best, ms) =>
    Math.abs(ms - reference) < Math.abs(best - reference) ? ms : best,
  );
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The level at the end of a history's last stretch, when known. */
const lastLevelOf = (payload: EventPayload) => readSegments(payload).at(-1)?.leftMl ?? null;

interface Props {
  /** The bottle as the history reads it (the sheet's times, edited payload). */
  bottle: Bottle;
  preparedMl: number | null;
  /** The time now (ms): where an added pause of a running bottle may go up to. */
  nowMs: number;
  /** Where "Ended" puts the end of a running bottle (its stored end, else now). */
  defaultEndMs?: number;
  /** Rows can be changed, pauses added and removed. */
  editable: boolean;
  /** A new history (segments and pause keys). */
  onChange?: (payload: EventPayload) => void;
  /**
   * A new start, end, or "still running" (`endedAt: null`): the sheet's own times, which the
   * history follows (design 44 section 9). Without it the start, the end and the state stay read-only.
   */
  onTimes?: (changes: { startedAt?: string; endedAt?: string | null }) => void;
  /**
   * The level at the end of an ended bottle (its end row, or its last pause when it stopped
   * paused): the sheet sets the drunk total from it, so the totals and the history agree.
   */
  onEndLevel?: (levelMl: number) => void;
}

function LevelControls({
  preparedMl,
  ceilingMl,
  value,
  onChange,
}: {
  preparedMl: number | null;
  ceilingMl: number | null;
  value: number | null;
  onChange: (ml: number) => void;
}) {
  const { t } = useTranslation();
  return (
    <Stack spacing={1}>
      <BottleLevelChips
        aria-label={t('feedingAmounts.history.level')}
        preparedMl={preparedMl}
        ceilingMl={ceilingMl}
        value={value}
        onChange={onChange}
      />
      <QuantityStepper
        quantity="volume"
        aria-label={t('feedingAmounts.history.otherLevel')}
        value={value}
        onChange={(next) => next !== null && onChange(Math.round(next))}
        step={LEVEL_STEP_ML}
        min={0}
        max={ceilingMl ?? preparedMl ?? MAX_LEVEL_ML}
        unit="ml"
      />
    </Stack>
  );
}

interface Problem {
  problem: HistoryEditProblem;
  /** The row it is about ("Paused 12:31"), when there is one. */
  row?: string;
}

/**
 * "History" of a timed bottle (docs/design/44-bottle-history.md): start, each pause with what was
 * left and drunk, each resume, the end, newest last. Editable: a row opens its time and level
 * (the same chips and stepper as the pause question); a pause can be removed and one added in a
 * gap; the last pause can get a resume and the last resume can go; the bottle can be reopened,
 * ended, and paused or drinking now (section 9). Every edit is checked as the API will and refused
 * with the row and the reason; the totals are recomputed from the history.
 */
export function BottleHistory({
  bottle,
  preparedMl,
  nowMs,
  defaultEndMs,
  editable,
  onChange,
  onTimes,
  onEndLevel,
}: Props) {
  const { t } = useTranslation();
  const units = useUnits();
  const [open, setOpen] = useState<number | null>(null);
  const [adding, setAdding] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const rows = historyRows(bottle);
  const reshape = editable && canReshape(bottle);
  const startMs = Date.parse(bottle.startedAt);
  const endMs = bottle.endedAt === null ? nowMs : Date.parse(bottle.endedAt);

  const labelOf = (row: HistoryRow) =>
    `${t(ROW_LABEL[row.kind])} ${row.atMs === null ? t('feedingAmounts.history.timeUnknown') : formatTime(row.atMs)}`;

  const apply = (edit: HistoryEdit, row?: HistoryRow) => {
    if ('problem' in edit) {
      setProblem({ problem: edit.problem, ...(row ? { row: labelOf(row) } : {}) });
      return null;
    }
    setProblem(null);
    onChange?.(edit.payload);
    return edit.payload;
  };

  /** New times from a row, checked first (never a half-moved history). */
  const moveTimes = (to: { startedAt: string; endedAt: string | null }, row: HistoryRow) => {
    const found = retimeProblem(bottle, to);
    if (found !== null) {
      setProblem({ problem: found, row: labelOf(row) });
      return;
    }
    setProblem(null);
    onTimes?.(to);
  };

  const lastIndex = rows.reduce((max, row) => Math.max(max, row.index), 0);
  const setsTotal = (row: HistoryRow) =>
    bottle.endedAt !== null &&
    (row.kind === 'end' || (row.kind === 'pause' && row.index === lastIndex)) &&
    preparedMl !== null;

  /** A history that ends with a known level sets the drunk total from it. */
  const followEndLevel = (payload: EventPayload) => {
    const level = lastLevelOf(payload);
    if (level !== null && preparedMl !== null) onEndLevel?.(level);
  };

  const changeLevel = (row: HistoryRow, ml: number) => {
    if (row.kind === 'end' && rows.length <= 2 && setsTotal(row)) {
      onEndLevel?.(ml);
      return;
    }
    if (apply(setRowLevel(bottle, row, ml), row) && setsTotal(row)) onEndLevel?.(ml);
  };

  const changeTime = (row: HistoryRow, clock: string) => {
    if (row.kind === 'start') {
      const at = nearestInstantOf(clock, startMs);
      if (at !== null) moveTimes({ startedAt: iso(at), endedAt: bottle.endedAt }, row);
      return;
    }
    const at = instantOf(clock, row.atMs ?? startMs, startMs);
    if (at === null) return;
    if (row.kind === 'end') moveTimes({ startedAt: bottle.startedAt, endedAt: iso(at) }, row);
    else apply(setRowTime(bottle, row, at), row);
  };

  const describe = (row: HistoryRow) => {
    const parts: string[] = [];
    if (row.levelMl === null) parts.push(t('feedingAmounts.history.levelUnknown'));
    else if (row.kind === 'start' || row.kind === 'resume') {
      parts.push(t('feedingAmounts.history.levelIn', { ml: units.formatVolume(row.levelMl) }));
    } else {
      parts.push(t('feedingAmounts.history.levelLeft', { ml: units.formatVolume(row.levelMl) }));
    }
    if (row.drunkMl !== null && row.drunkMl > 0) {
      parts.push(t('feedingAmounts.history.drank', { ml: units.formatVolume(row.drunkMl) }));
    }
    if (row.open) parts.push(t('feedingAmounts.history.drinkingNow'));
    return parts.join(' · ');
  };

  const closePanels = () => {
    setAdding(false);
    setResuming(false);
    setProblem(null);
  };

  const timeEditable = (row: HistoryRow) =>
    row.kind === 'pause' || row.kind === 'resume' || onTimes !== undefined;

  return (
    <Stack spacing={1} data-field-key="segments">
      <Typography variant="overline" component="h3" color="text.secondary">
        {t('feedingAmounts.history.title')}
      </Typography>
      <Stack component="ol" spacing={0.5} sx={{ listStyle: 'none', m: 0, p: 0 }}>
        {rows.map((row, i) => {
          const label = t(ROW_LABEL[row.kind]);
          const time =
            row.atMs === null ? t('feedingAmounts.history.timeUnknown') : formatTime(row.atMs);
          const rowEditable = editable && (row.kind !== 'start' || onTimes !== undefined);
          const content = (
            <Box sx={{ display: 'flex', gap: 1.5, alignItems: 'baseline', width: '100%' }}>
              <Box
                component="span"
                sx={{ minWidth: 56, fontVariantNumeric: 'lining-nums tabular-nums' }}
              >
                {time}
              </Box>
              <Box component="span" sx={{ fontWeight: 600, minWidth: 72 }}>
                {label}
              </Box>
              <Box component="span" sx={{ color: 'text.secondary', overflowWrap: 'anywhere' }}>
                {describe(row)}
              </Box>
            </Box>
          );
          return (
            <Box component="li" key={`${row.kind}-${row.index}`}>
              {rowEditable ? (
                <ButtonBase
                  onClick={() => {
                    setOpen(open === i ? null : i);
                    closePanels();
                  }}
                  aria-expanded={open === i}
                  aria-label={t('feedingAmounts.history.editRow', { row: `${label} ${time}` })}
                  sx={{
                    minHeight: 44,
                    width: '100%',
                    justifyContent: 'flex-start',
                    textAlign: 'left',
                    borderRadius: 1,
                    px: 0.5,
                  }}
                >
                  {content}
                </ButtonBase>
              ) : (
                <Box sx={{ minHeight: 44, display: 'flex', alignItems: 'center', px: 0.5 }}>
                  {content}
                </Box>
              )}
              {open === i && rowEditable && (
                <Stack spacing={1.5} sx={{ pl: 1, pr: 0.5, py: 1 }}>
                  {timeEditable(row) && (
                    <Field label={t('feedingAmounts.history.time')}>
                      <ClockTimeField
                        value={row.atMs === null ? '' : clockOf(row.atMs)}
                        onChange={(clock) => changeTime(row, clock)}
                      />
                    </Field>
                  )}
                  {row.kind !== 'resume' && row.kind !== 'start' && (
                    <Field
                      label={t('feedingAmounts.history.level')}
                      group
                      {...(setsTotal(row)
                        ? { help: t('feedingAmounts.history.endLevelHint') }
                        : {})}
                    >
                      <LevelControls
                        preparedMl={preparedMl}
                        ceilingMl={rows[i - 1]?.levelMl ?? null}
                        value={row.levelMl}
                        onChange={(ml) => changeLevel(row, ml)}
                      />
                    </Field>
                  )}
                  {resuming && canAddResume(bottle, row) && (
                    <AddResumeForm
                      initialMs={
                        bottle.endedAt === null
                          ? nowMs
                          : (row.atMs ?? startMs) +
                            Math.floor((endMs - (row.atMs ?? startMs)) / 2 / MINUTE) * MINUTE
                      }
                      pauseMs={row.atMs ?? startMs}
                      onCancel={closePanels}
                      onAdd={(at) => {
                        if (apply(addResume(bottle, at), row)) {
                          setResuming(false);
                          setOpen(null);
                        }
                      }}
                    />
                  )}
                  <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap' }}>
                    {reshape && row.kind === 'pause' && (
                      <Button
                        color="error"
                        onClick={() => {
                          if (apply(removePause(bottle, row.index), row)) setOpen(null);
                        }}
                        sx={{ minHeight: 44 }}
                      >
                        {t('feedingAmounts.history.remove')}
                      </Button>
                    )}
                    {reshape && !resuming && canAddResume(bottle, row) && (
                      <Button
                        onClick={() => {
                          setResuming(true);
                          setProblem(null);
                        }}
                        sx={{ minHeight: 44 }}
                      >
                        {t('feedingAmounts.history.addResume')}
                      </Button>
                    )}
                    {reshape && canRemoveResume(bottle, row) && (
                      <Button
                        color="error"
                        onClick={() => {
                          const payload = apply(removeResume(bottle), row);
                          if (payload) {
                            if (bottle.endedAt !== null) followEndLevel(payload);
                            setOpen(null);
                          }
                        }}
                        sx={{ minHeight: 44 }}
                      >
                        {t('feedingAmounts.history.removeResume')}
                      </Button>
                    )}
                    <Button onClick={() => setOpen(null)} sx={{ minHeight: 44, ml: 'auto' }}>
                      {t('feedingAmounts.history.done')}
                    </Button>
                  </Box>
                </Stack>
              )}
            </Box>
          );
        })}
      </Stack>
      {reshape && onTimes && (
        <BottleStateControls
          bottle={bottle}
          onRunning={() => {
            setOpen(null);
            closePanels();
            onTimes({ endedAt: null });
          }}
          onEnded={() => {
            setOpen(null);
            closePanels();
            const candidates = [defaultEndMs ?? nowMs, nowMs];
            const end = candidates.find(
              (ms) =>
                retimeProblem(bottle, { startedAt: bottle.startedAt, endedAt: iso(ms) }) === null,
            );
            if (end === undefined) {
              setProblem({ problem: 'afterEnd' });
              return;
            }
            const ended = endHistory(bottle, end);
            onTimes({ endedAt: iso(end) });
            if (!('problem' in ended)) followEndLevel(ended.payload);
          }}
          onRunningState={(state) => {
            setOpen(null);
            closePanels();
            apply(setRunningState(bottle, state, nowMs));
          }}
        />
      )}
      {reshape &&
        (adding ? (
          <AddPauseForm
            preparedMl={preparedMl}
            startMs={startMs}
            endMs={endMs}
            onCancel={closePanels}
            onAdd={(pauseAt, resumeAt, level) => {
              if (apply(addPause(bottle, pauseAt, resumeAt, level))) setAdding(false);
            }}
          />
        ) : (
          <Button
            onClick={() => {
              setOpen(null);
              closePanels();
              setAdding(true);
            }}
            sx={{ minHeight: 44, alignSelf: 'flex-start' }}
          >
            {t('feedingAmounts.history.add')}
          </Button>
        ))}
      {problem && (
        <Typography role="alert" variant="body2" color="error">
          {problem.row
            ? t('feedingAmounts.history.problemAt', {
                row: problem.row,
                reason: t(`feedingAmounts.history.problem.${problem.problem}`),
              })
            : t(`feedingAmounts.history.problem.${problem.problem}`)}
        </Typography>
      )}
    </Stack>
  );
}

/**
 * Whether the bottle still runs ("Still running" / "Ended at 12:53") and, while it runs, whether it
 * is drinking or paused now: one tap each (design 44 section 9).
 */
function BottleStateControls({
  bottle,
  onRunning,
  onEnded,
  onRunningState,
}: {
  bottle: Bottle;
  onRunning: () => void;
  onEnded: () => void;
  onRunningState: (state: RunningState) => void;
}) {
  const { t } = useTranslation();
  const state = bottleState(bottle);
  return (
    <Stack spacing={1}>
      <SegmentedControl<'running' | 'ended'>
        aria-label={t('feedingAmounts.history.runningLabel')}
        value={state === 'ended' ? 'ended' : 'running'}
        options={[
          { value: 'running', label: t('feedingAmounts.history.stillRunning') },
          {
            value: 'ended',
            label:
              bottle.endedAt === null
                ? t('feedingAmounts.history.ended')
                : t('feedingAmounts.history.endedAt', { time: formatTime(bottle.endedAt) }),
          },
        ]}
        onChange={(value) => {
          if (value === 'running' && state === 'ended') onRunning();
          if (value === 'ended' && state !== 'ended') onEnded();
        }}
      />
      {state !== 'ended' && (
        <SegmentedControl<RunningState>
          aria-label={t('feedingAmounts.history.nowLabel')}
          value={state}
          options={[
            { value: 'drinking', label: t('feedingAmounts.history.drinkingNowOption') },
            { value: 'paused', label: t('feedingAmounts.history.pausedNowOption') },
          ]}
          onChange={(value) => value !== null && value !== state && onRunningState(value)}
        />
      )}
    </Stack>
  );
}

/** One resume time after the last pause (the pause's own time at the earliest). */
function AddResumeForm({
  initialMs,
  pauseMs,
  onCancel,
  onAdd,
}: {
  initialMs: number;
  pauseMs: number;
  onCancel: () => void;
  onAdd: (resumeAt: number) => void;
}) {
  const { t } = useTranslation();
  const [clock, setClock] = useState(clockOf(Math.max(initialMs, pauseMs)));
  const at = nearestInstantOf(clock, pauseMs);
  return (
    <Stack spacing={1.5}>
      <Field label={t('feedingAmounts.history.resumedAt')}>
        <ClockTimeField value={clock} onChange={setClock} />
      </Field>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button onClick={onCancel} sx={{ minHeight: 44, flex: 1 }}>
          {t('feedingAmounts.history.cancel')}
        </Button>
        <Button
          variant="outlined"
          disabled={at === null}
          onClick={() => at !== null && onAdd(at)}
          sx={{ minHeight: 44, flex: 1 }}
        >
          {t('feedingAmounts.history.addConfirm')}
        </Button>
      </Box>
    </Stack>
  );
}

function AddPauseForm({
  preparedMl,
  startMs,
  endMs,
  onCancel,
  onAdd,
}: {
  preparedMl: number | null;
  startMs: number;
  endMs: number;
  onCancel: () => void;
  onAdd: (pauseAt: number, resumeAt: number, levelMl: number | null) => void;
}) {
  const { t } = useTranslation();
  const middle = startMs + Math.floor((endMs - startMs) / 2 / MINUTE) * MINUTE;
  const [pauseClock, setPauseClock] = useState(clockOf(middle));
  const [resumeClock, setResumeClock] = useState(clockOf(Math.min(endMs, middle + MINUTE)));
  const [level, setLevel] = useState<number | null>(null);
  const pauseAt = instantOf(pauseClock, startMs, startMs);
  const resumeAt = instantOf(resumeClock, startMs, startMs);
  return (
    <Stack spacing={1.5} sx={{ pl: 1, py: 1 }}>
      <Field label={t('feedingAmounts.history.pausedAt')}>
        <ClockTimeField value={pauseClock} onChange={setPauseClock} />
      </Field>
      <Field label={t('feedingAmounts.history.resumedAt')}>
        <ClockTimeField value={resumeClock} onChange={setResumeClock} />
      </Field>
      <Field label={t('feedingAmounts.history.level')} group optional>
        <LevelControls preparedMl={preparedMl} ceilingMl={null} value={level} onChange={setLevel} />
      </Field>
      <Box sx={{ display: 'flex', gap: 1 }}>
        <Button onClick={onCancel} sx={{ minHeight: 44, flex: 1 }}>
          {t('feedingAmounts.history.cancel')}
        </Button>
        <Button
          variant="outlined"
          disabled={pauseAt === null || resumeAt === null}
          onClick={() => pauseAt !== null && resumeAt !== null && onAdd(pauseAt, resumeAt, level)}
          sx={{ minHeight: 44, flex: 1 }}
        >
          {t('feedingAmounts.history.addConfirm')}
        </Button>
      </Box>
    </Stack>
  );
}

/** The live totals of the history above the Save button: drunk, pauses, paused and drinking time. */
export function BottleHistoryTotals({
  drunkMl,
  pauseCount,
  pausedSeconds,
  drinkingSeconds,
}: {
  drunkMl: number | null;
  pauseCount: number;
  pausedSeconds: number;
  drinkingSeconds: number;
}) {
  const { t } = useTranslation();
  const units = useUnits();
  const parts = [
    ...(drunkMl === null
      ? []
      : [t('feedingAmounts.history.totalDrunk', { ml: units.formatVolume(drunkMl) })]),
    t('feedingAmounts.history.totalPauses', { count: pauseCount }),
    t('feedingAmounts.history.totalPaused', { duration: formatDuration(pausedSeconds * 1000) }),
    t('feedingAmounts.history.totalDrinking', {
      duration: formatDuration(drinkingSeconds * 1000),
    }),
  ];
  return (
    <Typography variant="body2" color="text.secondary" aria-live="polite">
      {parts.join(' · ')}
    </Typography>
  );
}
