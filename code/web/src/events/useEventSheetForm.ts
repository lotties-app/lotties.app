import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { describeApiError } from '../api/errorMessages';
import { useDatabase } from '../db/DatabaseContext';
import { editEvent, finishEvent } from '../db/eventCommands';
import type { EventPayload, EventType } from '../db/models';
import { PAUSE_KEYS, SEGMENT_START_KEY } from '../timers/pauseMath';
import { ASSISTANT_KEYS } from './assistantOrigin';
import { valuesChanged } from './valueChange';
import { autoSignal } from '../voiceCheck/voiceCheckLedger';
import { useEventTypeText } from '../i18n/eventTypeText';
import { getOwn, setOwn, withOwn } from '../util/ownProperty';
import type { EventSheetProps } from './eventSheetTypes';
import {
  buildPayload,
  buildTimes,
  formProblems,
  defaultRunning,
  initialForm,
  pruneHiddenValues,
  switchFormType,
  type EventFormState,
  type FormProblem,
} from './formModel';
import { quickStartPayload, readLastUsed, recordLastUsed } from './lastUsedValues';
import { fillEmptyFields } from './stopPlan';
import { useFormulaChoice } from '../formulas/useFormulaChoice';
import { setCryConfirmed } from '../cryMonitor/autoSpells';
import { CRY_CONFIRMED_KEY, cryAnswer, isAutoDetected } from './cryDetection';
import { deleteEventWithWakeUp, editFollowingWakeUp } from '../now/nightEndsWakeUp';
import { createEventStoppingFeeding } from '../now/sleepStopsFeeding';
import { loadTimeBottles } from '../presets/timeBottlesStorage';
import { DRUNK_KEY, PREPARED_KEY } from './bottleAmounts';
import { lengthSeconds, retimeHistory, type HistoryEditProblem } from './bottleHistory';
import { SEGMENTS_KEY, historyTimeProblem, parseSegments } from './bottleSegments';
import { fromLocalInput, toLocalInput } from './time';

/** Required choices that are never pre-selected: a wrong silent value costs more than one tap. */
const NEVER_DEFAULT: ReadonlyMap<string, string> = new Map([['diaper', 'content']]);

/** Form values for a new event of `type`: the last used value of every required choice. */
function defaultValues(babyId: string, type: EventType | undefined): EventFormState['values'] {
  if (!type) return {};
  const remembered = { ...readLastUsed(babyId, type.id) };
  const skipped = type.babyId === null ? NEVER_DEFAULT.get(type.key) : undefined;
  if (skipped) delete remembered[skipped];
  const values: EventFormState['values'] = {};
  for (const [key, value] of Object.entries(quickStartPayload(type, {}, remembered))) {
    setOwn(values, key, typeof value === 'number' ? String(value) : (value as string | boolean));
  }
  return pruneHiddenValues(values, type);
}

/**
 * What an edit keeps of the stored payload besides the form's own values: the reserved pause keys
 * and the open nursing segment (valid for any type, never drawn), the assistants' origin marks
 * (`via`, `updated_via`, a delete request: an edit never strips them), and, with the same type, the
 * values of its hidden fields (a deprecated `mood`). Other members the form does not know are
 * dropped, as before.
 */
function editBase(stored: EventPayload, type: EventType, sameType: boolean): EventPayload {
  const keep = new Set<string>([...PAUSE_KEYS, SEGMENT_START_KEY, ...ASSISTANT_KEYS]);
  if (sameType) for (const field of type.fields) if (field.hidden === true) keep.add(field.key);
  const kept: EventPayload = {};
  for (const key of keep) {
    const value = getOwn(stored, key);
    if (value !== undefined) setOwn<unknown>(kept, key, value);
  }
  return kept;
}

function startForm({ babyId, types, event, initialTypeId, prefill, finish }: EventSheetProps) {
  const form = initialForm(types, event ?? prefill, initialTypeId, new Date());
  const type = types.find((candidate) => candidate.id === form.typeId);
  if (finish?.initialValues) {
    return {
      ...form,
      values: pruneHiddenValues({ ...finish.initialValues, ...form.values }, type),
    };
  }
  if (event || prefill) return form;
  return { ...form, values: { ...defaultValues(babyId, type), ...form.values } };
}

/** What changing the type did, so the banner can say it and Undo can go back. */
export interface TypeSwitch {
  name: string;
  cleared: boolean;
  previous: EventFormState;
}

/**
 * State and commands of the event sheet: the form, its problems (shown under the fields, the first
 * one focused after a failed save), type switching with undo, saving (create, edit or finish) and
 * deleting. The rules live in `formModel`, `payloadRules` and `lastUsedValues`.
 */
export function useEventSheetForm(props: EventSheetProps) {
  const { babyId, types, event, finish, onDone } = props;
  const { t } = useTranslation();
  const names = useEventTypeText();
  const db = useDatabase();
  const [form, setForm] = useState<EventFormState>(() => startForm(props));
  const [initial] = useState(() => JSON.stringify(form));
  const [openedAt] = useState(() => new Date());
  const [problems, setProblems] = useState<FormProblem[]>([]);
  const [focusTick, setFocusTick] = useState(0);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [switched, setSwitched] = useState<TypeSwitch | null>(null);
  // A new bottle is timed only with the "Time bottle feedings" setting; stored events keep their times.
  const [timeBottles] = useState(() => !!event || loadTimeBottles());
  // A cry monitor spell's "Was she crying?" answer: saved at once, and kept by a later Save.
  const [crying, setCrying] = useState<boolean | null>(() => (event ? cryAnswer(event) : null));
  // A bottle's history edited in the sheet (design 44): the payload with the new `segments` and
  // pause keys and the times it was edited at, saved with the rest; `null` until it is touched.
  const [historyBase, setHistoryBase] = useState<HistoryBase | null>(null);
  const [historyProblem, setHistoryProblem] = useState<HistoryEditProblem | null>(null);
  const cryQuestion = !!event && isAutoDetected(event);

  const type = types.find((candidate) => candidate.id === form.typeId);
  const formula = useFormulaChoice({ babyId, type, event, finish, values: form.values, setForm });
  const dirty = JSON.stringify(form) !== initial || historyBase !== null;
  // Solid food or a bedtime marker is a moment, not a timer; a finished event keeps its own length.
  const instant =
    !!type?.hasDuration &&
    !defaultRunning(type, form.values, timeBottles) &&
    (!event || event.endedAt === null || event.endedAt === event.startedAt);

  const edit = (changes: Partial<EventFormState>) => {
    setSwitched(null);
    setForm((f) => ({ ...f, ...changes }));
  };
  const setValue = (key: string, value: string | boolean) => {
    setSwitched(null);
    setForm((f) => ({ ...f, values: pruneHiddenValues(withOwn(f.values, key, value), type) }));
  };

  const changeType = (next: EventType) => {
    if (next.id === form.typeId) return;
    const result = switchFormType(form, type, next);
    const values = { ...defaultValues(babyId, next), ...result.form.values };
    setSwitched({ name: names.typeName(next), cleared: result.cleared, previous: form });
    setForm({ ...result.form, values: pruneHiddenValues(values, next) });
    setProblems([]);
  };
  const undoSwitch = () => {
    if (switched) setForm(switched.previous);
    setSwitched(null);
  };

  const persist = async (selected: EventType) => {
    // A bottle of formula left on the preselected formula names it (see `useFormulaChoice`).
    const toSave = { ...form, values: formula.valuesToSave(form.values) };
    if (event && finish) {
      const built = buildPayload(toSave, selected, event.payload);
      const payload = finish.restricted
        ? fillEmptyFields(event.payload, built, finish.fields)
        : built;
      // Finishing a running night ends it: its wake-up is logged in the same transaction.
      await editFollowingWakeUp(db, event, () =>
        finishEvent(db, event.id, payload, finish.endedAt),
      );
      return payload;
    }
    const times = buildTimes(toSave, selected, instant);
    const sameType = !!event && event.typeId === selected.id;
    const base = event ? editBase(historyBase?.payload ?? event.payload, selected, sameType) : {};
    if (event && crying !== null && sameType) {
      setOwn<unknown>(base, CRY_CONFIRMED_KEY, crying);
    }
    let payload = buildPayload(toSave, selected, base);
    if (event && sameType) {
      // The history keeps every pause at its clock time when the sheet's times move, and follows
      // a bottle that stops or runs again (design 44).
      const to = { startedAt: times.startedAt, endedAt: times.endedAt ?? null };
      payload = retimeHistory(payload, historyBase ?? event, to);
      const length = to.endedAt === null ? null : lengthSeconds(to.startedAt, to.endedAt);
      const timeProblem = historyTimeProblemOf(payload, length);
      if (timeProblem !== null) {
        setHistoryProblem(timeProblem);
        return null;
      }
    }
    const data = { typeId: selected.id, ...times, payload, notes: toSave.notes.trim() || null };
    await (event
      ? editFollowingWakeUp(db, event, () => editEvent(db, event.id, data))
      : createEventStoppingFeeding(db, { babyId, ...data }));
    // A changed value of a voice entry is a weak signal that it was not logged right (no row: nothing happens).
    if (event && valuesChanged(event, { ...data, endedAt: data.endedAt ?? null })) {
      autoSignal(event.id, 'edited');
    }
    return payload;
  };

  const submit = async () => {
    const found = formProblems(form, type, names, { instant });
    setProblems(found);
    setSaveError(null);
    if (found.length > 0 || !type) {
      setFocusTick((tick) => tick + 1);
      return;
    }
    setSaving(true);
    try {
      const saved = await persist(type);
      if (saved === null) {
        setSaving(false);
        return;
      }
      recordLastUsed(babyId, type, saved);
      onDone();
    } catch (error) {
      setSaveError(error instanceof Error ? describeApiError(error) : t('events.saveFailed'));
      setSaving(false);
    }
  };

  const answerCry = async (next: boolean) => {
    if (!event) return;
    const previous = crying;
    setCrying(next);
    try {
      await setCryConfirmed(db, event.id, next);
    } catch {
      setCrying(previous);
    }
  };

  const remove = async () => {
    if (!event) return null;
    // A night takes its automatic wake-up with it (see `deleteEventWithWakeUp`).
    const removed = await deleteEventWithWakeUp(db, event.id);
    autoSignal(event.id, 'deleted');
    return removed;
  };

  const historyTimes = event ? sheetTimes(form, event) : null;
  /** A new history from the sheet's History list, edited at the times it shows. */
  const editHistory = (payload: EventPayload) => {
    if (!historyTimes) return;
    setSwitched(null);
    setHistoryProblem(null);
    setHistoryBase({ payload, ...historyTimes });
  };
  /** Start, end or "still running" (`endedAt: null`) from the History list: the sheet's own times. */
  const setHistoryTimes = (changes: Partial<Times>) => {
    setHistoryProblem(null);
    const next: Partial<EventFormState> = {};
    if (changes.startedAt !== undefined) next.startedAt = toLocalInput(changes.startedAt);
    if (changes.endedAt !== undefined) {
      next.endedAt = changes.endedAt === null ? '' : toLocalInput(changes.endedAt);
    }
    edit(next);
  };
  const setEndLevel = (levelMl: number) => {
    const prepared = Number(getOwn(form.values, PREPARED_KEY));
    if (!Number.isFinite(prepared)) return;
    setValue(DRUNK_KEY, String(Math.max(0, prepared - levelMl)));
  };

  const problemFor = (key: string) => problems.find((p) => p.field === key)?.message;
  const errors: Record<string, string> = {};
  for (const problem of problems)
    if (!getOwn(errors, problem.field)) setOwn(errors, problem.field, problem.message);

  return {
    form,
    type,
    dirty,
    instant,
    openedAt,
    problems,
    errors,
    problemFor,
    focusTick,
    saveError,
    saving,
    switched,
    formula,
    edit,
    setValue,
    changeType,
    undoSwitch,
    submit,
    remove,
    cryQuestion,
    crying,
    answerCry,
    historyBase,
    historyTimes,
    historyProblem,
    editHistory,
    setHistoryTimes,
    setEndLevel,
  };
}

type Times = { startedAt: string; endedAt: string | null };

/** A bottle's history edited in the sheet and the times it was edited at. */
export interface HistoryBase extends Times {
  payload: EventPayload;
}

const sameMinute = (a: string, b: string) =>
  Math.floor(Date.parse(a) / 60_000) === Math.floor(Date.parse(b) / 60_000);

/**
 * The times the history shows: the sheet's Start and End ("Still running": no end), the stored
 * instant while the field still shows its minute (the fields drop seconds), the stored one while a
 * field is incomplete.
 */
function sheetTimes(form: EventFormState, event: Times): Times {
  const start = fromLocalInput(form.startedAt);
  const startedAt = start === null || sameMinute(start, event.startedAt) ? event.startedAt : start;
  if (form.endedAt === '') return { startedAt, endedAt: null };
  const end = fromLocalInput(form.endedAt);
  if (end === null) return { startedAt, endedAt: event.endedAt };
  return {
    startedAt,
    endedAt: event.endedAt && sameMinute(end, event.endedAt) ? event.endedAt : end,
  };
}

/** Why the times of the payload's history break the rules once saved with `length` (or `null`). */
function historyTimeProblemOf(payload: EventPayload, length: number | null) {
  const segments = parseSegments(getOwn(payload, SEGMENTS_KEY));
  return segments === null ? null : historyTimeProblem(segments, length);
}
