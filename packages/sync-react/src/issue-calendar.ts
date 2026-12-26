import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  calendarDropPatch,
  monthGrid,
  monthStartOf,
  placeOnCalendar,
  shiftMonth,
  type CalendarDatePatch,
  type CalendarIssue,
  type CalendarSprint,
  type IsoWeekday,
} from "@rumik/domain/views";
import { MOVE_REFUSALS, type MoveGuardItem } from "./board-moves";
import { useTeamSprints } from "./sprints";

/** The copy of a calendar card that cannot be dragged: its tooltip, the same on web and desktop. */
export const CALENDAR_REFUSALS = {
  readOnly: "You can view this team but not edit it",
  draftMode: "Draft mode is on",
} as const;

/**
 * Why a calendar card cannot be dragged right now, or `null`. Draft mode refuses the drag
 * outright: a drafted date would not move the card on the grid until the draft is published.
 */
export function calendarMoveBlock(
  state: { canWrite: boolean; draftMode: boolean },
  item: MoveGuardItem,
  refusals: { readOnly: string; draftMode: string; draftCreate: string } = {
    ...CALENDAR_REFUSALS,
    draftCreate: MOVE_REFUSALS.draftCreate,
  },
): string | null {
  if (!state.canWrite) return refusals.readOnly;
  if (state.draftMode) return refusals.draftMode;
  if (item.draft) return refusals.draftCreate;
  return null;
}

export type CalendarSource = CalendarIssue & { startDate: string | null };

/**
 * The team's non-archived sprints as the month calendar draws them, with each state judged in the
 * team's effective timezone. Reads the synced replica only, so it works offline and adds no query.
 */
export function useCalendarSprints(teamId: string): CalendarSprint[] {
  return useTeamSprints(teamId).calendarSprints;
}

export type IssueCalendarInput<T extends CalendarSource> = {
  items: readonly T[];
  /** Today's civil date in the viewer's zone. */
  today: string;
  weekStartsOn: IsoWeekday;
  /** For the month and weekday names; English when absent. */
  locale?: string | undefined;
  /** One `updateIssue` patch; rejects when nothing was written. */
  write(item: T, patch: CalendarDatePatch): Promise<unknown>;
};

/** How long a dropped card stays on its new day while the rows catch up, at most. */
const HOLD_MS = 2000;

const utcNoon = (civil: string) => new Date(`${civil}T12:00:00Z`);

/**
 * The state behind the month calendar, shared by web and desktop: which month is on screen, the six
 * weeks, the issues placed on their due dates, and the drop. A dropped card stays on its new day
 * until the rows show the new date (or the write fails), so it never jumps back and forth.
 */
export function useIssueCalendar<T extends CalendarSource>(input: IssueCalendarInput<T>) {
  const { items, today, weekStartsOn, write, locale = "en-US" } = input;
  const monthFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { month: "long", year: "numeric", timeZone: "UTC" }),
    [locale],
  );
  const weekdayFormat = useMemo(
    () => new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }),
    [locale],
  );
  const [monthStart, setMonthStart] = useState(() => monthStartOf(today));
  const [held, setHeld] = useState<ReadonlyMap<string, CalendarDatePatch>>(new Map());
  // One release timer per held card, so a new hold never inherits the previous one's timer.
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const mounted = useRef(true);
  const writeRef = useRef(write);
  writeRef.current = write;

  useEffect(() => {
    mounted.current = true;
    const live = timers.current;
    return () => {
      mounted.current = false;
      for (const timer of live.values()) clearTimeout(timer);
      live.clear();
    };
  }, []);

  const clearTimer = useCallback((id: string) => {
    const timer = timers.current.get(id);
    if (timer === undefined) return;
    clearTimeout(timer);
    timers.current.delete(id);
  }, []);

  // A hold ends once the rows carry its date, or when the issue left the rows.
  useEffect(() => {
    if (held.size === 0) return;
    const byId = new Map(items.map((item) => [item.id, item]));
    const settled = [...held].filter(([id, patch]) => {
      const item = byId.get(id);
      return item === undefined || item.dueDate === patch.dueDate;
    });
    if (settled.length === 0) return;
    for (const [id] of settled) clearTimer(id);
    setHeld((current) => {
      const next = new Map(current);
      for (const [id] of settled) next.delete(id);
      return next;
    });
  }, [items, held, clearTimer]);

  const placed = useMemo(
    () =>
      placeOnCalendar(
        held.size === 0
          ? items
          : items.map((item) => {
              const patch = held.get(item.id);
              return patch === undefined
                ? item
                : ({
                    ...item,
                    dueDate: patch.dueDate,
                    startDate: patch.startDate ?? item.startDate,
                  } as T);
            }),
      ),
    [items, held],
  );

  const weeks = useMemo(() => monthGrid(monthStart, weekStartsOn), [monthStart, weekStartsOn]);
  const monthLabel = monthFormat.format(utcNoon(monthStart));
  const weekdayLabels = useMemo(
    () => weeks[0]!.map((day) => weekdayFormat.format(utcNoon(day.date))),
    [weeks, weekdayFormat],
  );

  const release = useCallback((id: string) => {
    setHeld((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  const onMove = useCallback(
    async (item: T, day: string) => {
      if (item.dueDate === day) return;
      const patch = calendarDropPatch(item, day);
      clearTimer(item.id);
      setHeld((current) => new Map(current).set(item.id, patch));
      try {
        await writeRef.current(item, patch);
      } catch (error) {
        clearTimer(item.id);
        release(item.id);
        throw error;
      }
      if (!mounted.current) return;
      clearTimer(item.id);
      timers.current.set(
        item.id,
        setTimeout(() => {
          timers.current.delete(item.id);
          release(item.id);
        }, HOLD_MS),
      );
    },
    [release, clearTimer],
  );

  return {
    weeks,
    monthLabel,
    weekdayLabels,
    today,
    byDay: placed.byDay as ReadonlyMap<string, readonly T[]>,
    unscheduled: placed.unscheduled as readonly T[],
    onPreviousMonth: () => setMonthStart((current) => shiftMonth(current, -1)),
    onNextMonth: () => setMonthStart((current) => shiftMonth(current, 1)),
    onToday: () => setMonthStart(monthStartOf(today)),
    onMove,
  };
}
