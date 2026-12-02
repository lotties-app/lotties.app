import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Box, Button, Skeleton, Typography, useMediaQuery } from '@mui/material';
import { dayKeyOf } from '../appointments/calendarModel';
import { DayAppointmentsStrip } from '../appointments/DayAppointmentsStrip';
import { useAppointmentSheets } from '../appointments/useAppointmentSheets';
import { canSeeAppointments } from '../baby/permissions';
import { useEventAccess } from '../baby/useEventAccess';
import {
  useAllPrescriptions,
  useAppointments,
  useEntitySyncStates,
  useEventsInRange,
  useEventTypes,
  useMedications,
} from '../db/hooks';
import type { Baby, BabyEvent, EventType } from '../db/models';
import { EventReadOnlySheet } from '../events/EventReadOnlySheet';
import { useDeleteRequestResponse } from '../events/useDeleteRequestResponse';
import { EventSheet } from '../events/EventSheet';
import type { FormPrefill } from '../events/formModel';
import { useNow } from '../events/time';
import { ErrorBoundary } from '../layout/ErrorBoundary';
import { fedToSleep } from '../now/bottleFollowUp';
import { typeIdsForKey } from '../now/eventFacts';
import { AddEventFlow } from '../layout/AddEventFlow';
import { useAddRequests } from '../layout/addSheetContext';
import { usePresetActions } from '../presets/usePresetActions';
import { RADIUS, type CategoryName } from '../theme/tokens';
import { Icon } from '../ui/Icon';
import { Illustration } from '../ui/illustrations';
import { DateBar } from './DateBar';
import { DayRibbon } from './DayRibbon';
import { DayFilterSheet } from './DayFilterSheet';
import { DayRow, SessionSeparatorRow } from './DayRow';
import { DayRowMenu } from './DayRowMenu';
import { DaySummary } from './DaySummary';
import {
  addDays,
  categoriesOf,
  dayBounds,
  eventsOfDay,
  filterByCategory,
  isSameDay,
  queryRange,
  startOfDay,
  summarizeDay,
  withSessionSeparators,
} from './dayModel';
import { ribbonLabel } from './ribbonLabel';
import { ribbonModel } from './ribbonModel';
import { useDayLabel } from './useDayLabel';
import { useSwipe } from './useSwipe';

function DaySkeleton() {
  const { t } = useTranslation();
  return (
    <Box
      role="status"
      aria-busy="true"
      aria-label={t('common.loading')}
      sx={{ display: 'grid', gap: 1.5 }}
    >
      <Skeleton variant="rounded" height={44} />
      <Skeleton variant="rounded" height={72} />
      {[0, 1, 2, 3].map((index) => (
        <Skeleton
          key={index}
          variant="rounded"
          height={64}
          sx={{ borderRadius: `${RADIUS.tile}px` }}
        />
      ))}
    </Box>
  );
}

function EmptyDay({ readOnly, onAdd }: { readOnly: boolean; onAdd: () => void }) {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'grid', justifyItems: 'center', gap: 1.5, py: 5, textAlign: 'center' }}>
      <Box sx={{ display: 'flex', alignItems: 'flex-end', gap: 1 }} aria-hidden>
        <Illustration name="bottle" size={48} />
        <Illustration name="nap" size={96} glow />
        <Illustration name="diaper" size={48} />
      </Box>
      <Typography variant="h6" component="h2">
        {t('day.empty.title')}
      </Typography>
      {!readOnly && (
        <Button
          variant="contained"
          onClick={onAdd}
          startIcon={<Icon name="add" size={20} />}
          sx={{ minHeight: 48, borderRadius: '999px', px: 3 }}
        >
          {t('day.addEvent')}
        </Button>
      )}
    </Box>
  );
}

function NoMatches({ onClear }: { onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <Box sx={{ display: 'grid', justifyItems: 'center', gap: 1, py: 4, textAlign: 'center' }}>
      <Typography color="text.secondary">{t('day.noMatches')}</Typography>
      <Button onClick={onClear} sx={{ minHeight: 44 }}>
        {t('day.clear')}
      </Button>
    </Box>
  );
}

/** How long a row stays highlighted after "Show in list" on the ribbon. */
const HIGHLIGHT_MS = 2000;

/**
 * Scrolls the row of `id` into view, highlights it for a moment and moves the focus to it (after
 * the ribbon's popover gave the focus back to its mark, so this effect runs last).
 */
function useRowHighlight(list: RefObject<HTMLUListElement | null>) {
  const reducedMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const [highlight, setHighlight] = useState<{ id: string; at: number } | null>(null);
  useEffect(() => {
    if (!highlight) return;
    const row = Array.from(
      list.current?.querySelectorAll<HTMLElement>('[data-event-id]') ?? [],
    ).find((element) => element.dataset.eventId === highlight.id);
    row?.scrollIntoView?.({ block: 'center', behavior: reducedMotion ? 'auto' : 'smooth' });
    row?.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => setHighlight(null), HIGHLIGHT_MS);
    return () => window.clearTimeout(timer);
  }, [highlight, list, reducedMotion]);
  return {
    highlighted: highlight?.id ?? null,
    show: (id: string) => setHighlight({ id, at: Date.now() }),
  };
}

/** Noon of `day` as a new-event prefill (adding to a past day must not land on today). */
function prefillFor(typeId: string, day: Date): FormPrefill {
  return {
    typeId,
    startedAt: new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12).toISOString(),
    endedAt: null,
    payload: {},
  };
}

/**
 * The Day tab (docs/DESIGN.md section 11): date bar with swipe, a summary strip and 24-hour ribbon,
 * a category filter, the day's appointments (a compact strip above the ribbon, tap for the detail),
 * and the day's events as rows (newest first). Tap a row to edit it, Stop a
 * running one in place. The data is a live query for the local day (by the `[babyId+startedAt]`
 * index), so a busy history stays fast. `initialDay` opens another day (the dev preview).
 */
export function DayScreen({ baby, initialDay }: { baby: Baby; initialDay?: Date }) {
  const { t } = useTranslation();
  const clock = useNow(60_000);
  const today = useMemo(() => startOfDay(new Date(clock)), [clock]);
  const [picked, setPicked] = useState<Date | null>(initialDay ?? null);
  const day = picked ?? today;
  const bounds = useMemo(() => dayBounds(day), [day]);
  const range = useMemo(() => queryRange(bounds), [bounds]);
  const [selected, setSelected] = useState<ReadonlySet<CategoryName>>(() => new Set());
  const [filtering, setFiltering] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<BabyEvent | null>(null);
  const [viewing, setViewing] = useState<BabyEvent | null>(null);
  const [creating, setCreating] = useState<string | null>(null);
  /** The row whose action menu is open (press and hold, right-click, Menu key). */
  const [menuId, setMenuId] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const rowHighlight = useRowHighlight(listRef);

  const types = useEventTypes(baby.id);
  const medications = useMedications(baby.id);
  const prescriptions = useAllPrescriptions(baby.id);
  const events = useEventsInRange(baby.id, range.from, range.to);
  const syncStates = useEntitySyncStates(baby.id);
  const appointments = useAppointments(baby.id);
  const appointmentSheets = useAppointmentSheets(baby, appointments, clock);
  const actions = usePresetActions(baby.id, types ?? []);
  const deleteRequests = useDeleteRequestResponse((event) =>
    types?.find((type) => type.id === event.typeId),
  );
  const label = useDayLabel(day, today);
  const access = useEventAccess(baby);
  const writable = access.canLog;
  /** Opens the edit sheet, or the read-only one for an entry the user may not change. */
  const open = (event: BabyEvent) => (access.canChange(event) ? setEditing : setViewing)(event);

  const go = (next: Date) => setPicked(isSameDay(next, today) ? null : next);
  // Swiping left reveals the next (later) day, right the previous one.
  const swipe = useSwipe(
    () => {
      if (!isSameDay(day, today)) go(addDays(day, 1));
    },
    () => go(addDays(day, -1)),
  );
  const addEvent = () => {
    if (!types) return;
    if (isSameDay(day, today)) setAdding(true);
    else if (types[0]) setCreating(types[0].id);
  };
  useAddRequests(addEvent);

  if (!types || !medications || !events) return <DaySkeleton />;

  const now = new Date(clock);
  const summary = summarizeDay(events, types, bounds, now);
  const ribbon = ribbonModel(events, types, bounds, now);
  const isToday = isSameDay(day, today);
  const dayLength = bounds.end.getTime() - bounds.start.getTime();
  const nowAt = Math.min(1, Math.max(0, (clock - bounds.start.getTime()) / dayLength));
  const dayEvents = eventsOfDay(events, bounds);
  const rows = filterByCategory(dayEvents, types, selected);
  const items = withSessionSeparators(rows, types);
  const listedIds = new Set(rows.map((row) => row.id));
  const categories = categoriesOf(types);
  const typeOf = (event: BabyEvent): EventType | undefined =>
    types.find((candidate) => candidate.id === event.typeId);
  /** Stop of the action menu, as the row's Stop button. */
  const stopOf = (event: BabyEvent) =>
    writable && access.controlLockedBy(event) === null
      ? (running: BabyEvent) => void actions.stop(running, { name: typeOf(running)?.name })
      : undefined;
  // A deleted (or no longer loaded) entry closes its menu.
  const menuEvent = menuId ? (dayEvents.find((event) => event.id === menuId) ?? null) : null;
  const menuStop = menuEvent ? stopOf(menuEvent) : undefined;
  const feedingIds = typeIdsForKey(types, 'feeding');
  const feedings = events.filter((event) => feedingIds.has(event.typeId));
  const fedBefore = (event: BabyEvent) =>
    typeOf(event)?.key === 'sleep' ? fedToSleep(event, feedings) : null;

  const dayKey = dayKeyOf(day.getTime());
  // A Doctor never sees the family's appointments (docs/design/16-doctor-access.md, "Doctor read audit").
  const showsAppointments = canSeeAppointments(baby);
  const dayAppointments = showsAppointments
    ? (appointments ?? []).filter((appointment) => dayKeyOf(appointment.startsAt) === dayKey)
    : [];

  const creatingPrefill =
    creating && !isSameDay(day, today) ? prefillFor(creating, day) : undefined;

  return (
    <Box
      {...swipe}
      sx={{
        display: 'grid',
        gridTemplateColumns: 'minmax(0, 1fr)',
        gap: 2,
        // Swipes change the day; vertical scroll and pinch zoom stay with the browser.
        touchAction: 'pan-y pinch-zoom',
        minHeight: '60dvh',
        alignContent: 'start',
      }}
    >
      <Typography component="h1" sx={visuallyHidden}>
        {t('day.title')}
      </Typography>
      <DateBar
        day={day}
        today={today}
        onChange={go}
        filterCount={selected.size}
        onOpenFilter={() => setFiltering(true)}
        showAppointments={showsAppointments}
      />
      {showsAppointments && (
        <DayAppointmentsStrip
          appointments={dayAppointments}
          now={clock}
          onOpen={(appointment) => appointmentSheets.openDetail(appointment.id)}
        />
      )}
      <DaySummary summary={summary}>
        <DayRibbon
          model={ribbon}
          label={ribbonLabel(summary, t)}
          types={types}
          medications={medications}
          {...(prescriptions ? { prescriptions } : {})}
          categories={categories}
          selected={selected}
          onSelectedChange={setSelected}
          now={now}
          isToday={isToday}
          nowAt={nowAt}
          listedIds={listedIds}
          {...(writable ? { onOpen: open } : {})}
          onShowInList={(event) => rowHighlight.show(event.id)}
        />
      </DaySummary>
      {dayEvents.length === 0 && <EmptyDay readOnly={!writable} onAdd={addEvent} />}
      {dayEvents.length > 0 && rows.length === 0 && (
        <NoMatches onClear={() => setSelected(new Set())} />
      )}
      {rows.length > 0 && (
        <Box component="ul" ref={listRef} aria-label={label} sx={{ m: 0, p: 0 }}>
          {items.map((item, index) =>
            item.kind === 'separator' ? (
              <SessionSeparatorRow
                key={`sep-${item.id}`}
                endedAt={item.endedAt}
                durationMs={item.durationMs}
              />
            ) : (
              <ErrorBoundary key={item.event.id}>
                <DayRow
                  event={item.event}
                  type={typeOf(item.event)}
                  medications={medications}
                  {...(prescriptions ? { prescriptions } : {})}
                  syncState={syncStates?.get(item.event.id)}
                  hasNext={index < items.length - 1}
                  highlighted={rowHighlight.highlighted === item.event.id}
                  onEdit={open}
                  onMenu={(event) => setMenuId(event.id)}
                  {...(writable && access.controlLockedBy(item.event) === null
                    ? {
                        onStop: (running: BabyEvent) =>
                          void actions.stop(running, { name: typeOf(running)?.name }),
                      }
                    : {})}
                  readOnly={!writable}
                  author={access.authorOf(item.event)}
                  viewOnly={writable && !access.canChange(item.event)}
                  fedToSleep={fedBefore(item.event)}
                  {...(writable && access.canChange(item.event)
                    ? {
                        deleteRequest: {
                          onDelete: () => void deleteRequests.approve(item.event),
                          onKeep: () => void deleteRequests.keep(item.event),
                        },
                      }
                    : {})}
                />
              </ErrorBoundary>
            ),
          )}
        </Box>
      )}
      <DayFilterSheet
        open={filtering}
        onClose={() => setFiltering(false)}
        categories={categories}
        selected={selected}
        onChange={setSelected}
      />
      <AddEventFlow
        baby={baby}
        types={types}
        events={dayEvents}
        open={adding}
        onClose={() => setAdding(false)}
      />
      <DayRowMenu
        event={menuEvent}
        type={menuEvent ? typeOf(menuEvent) : undefined}
        medications={medications}
        {...(prescriptions ? { prescriptions } : {})}
        canChange={!!menuEvent && writable && access.canChange(menuEvent)}
        onOpen={open}
        {...(menuStop ? { onStop: menuStop } : {})}
        onClose={() => setMenuId(null)}
      />
      {viewing && (
        <EventReadOnlySheet
          event={viewing}
          type={typeOf(viewing)}
          medications={medications}
          {...(prescriptions ? { prescriptions } : {})}
          author={access.authorOf(viewing) ?? ''}
          fedToSleep={fedBefore(viewing)}
          canLog={writable}
          onClose={() => setViewing(null)}
        />
      )}
      {editing && (
        <EventSheet
          babyId={baby.id}
          types={types}
          event={editing}
          onDone={() => setEditing(null)}
        />
      )}
      {creating && (
        <EventSheet
          babyId={baby.id}
          types={types}
          initialTypeId={creating}
          {...(creatingPrefill ? { prefill: creatingPrefill } : {})}
          onDone={() => setCreating(null)}
        />
      )}
      {writable && actions.elements}
      {showsAppointments && appointmentSheets.elements}
    </Box>
  );
}

const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
} as const;
