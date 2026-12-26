import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { placeSprintBands, type CalendarSprint } from "@rumik/domain/views/calendar";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { StatusGlyph, type StatusCategory } from "../status-glyph";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  root: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    width: "100%",
  },
  bar: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    gap: "4px",
    paddingBlock: "8px",
    paddingInline: "16px",
  },
  month: {
    color: v5.ink,
    fontSize: typeScale.body,
    fontWeight: 500,
    margin: 0,
    marginInlineEnd: "8px",
  },
  iconButton: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    height: "24px",
    justifyContent: "center",
    width: "24px",
  },
  textButton: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontSize: typeScale.small,
    height: "24px",
    paddingInline: "8px",
  },
  body: { display: "flex", flex: "1 1 auto", gap: "12px", minHeight: 0, paddingInline: "16px" },
  gridArea: { display: "flex", flex: "1 1 auto", flexDirection: "column", minWidth: 0 },
  weekdays: {
    display: "grid",
    flexShrink: 0,
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
  },
  weekday: { color: v5.ink3, fontSize: typeScale.small, paddingBlock: "4px", paddingInline: "6px" },
  weeks: {
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    marginBottom: "12px",
    overflow: "auto",
  },
  week: {
    display: "grid",
    flex: "1 0 96px",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    position: "relative",
  },
  bandLayer: {
    bottom: 0,
    display: "grid",
    gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
    left: 0,
    paddingTop: "4px",
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 1,
  },
  band: {
    alignItems: "center",
    borderRadius: radii.chip,
    borderTopStyle: "solid",
    borderTopWidth: "2px",
    boxSizing: "border-box",
    display: "flex",
    height: "20px",
    marginInline: "1px",
    minWidth: 0,
    overflow: "hidden",
    paddingInline: "2px",
  },
  bandUpcoming: {
    backgroundColor: `color-mix(in srgb, ${v5.ink3} 10%, transparent)`,
    borderTopColor: v5.ink3,
  },
  bandActive: {
    backgroundColor: `color-mix(in srgb, ${v5.live} 12%, transparent)`,
    borderTopColor: v5.live,
  },
  bandEnded: {
    backgroundColor: `color-mix(in srgb, ${v5.dink} 13%, transparent)`,
    borderTopColor: v5.dink,
  },
  bandClosing: {
    backgroundColor: `color-mix(in srgb, ${v5.agent} 12%, transparent)`,
    borderTopColor: v5.agent,
  },
  bandClosed: {
    backgroundColor: `color-mix(in srgb, ${v5.ink3} 7%, transparent)`,
    borderTopColor: v5.ink3,
    opacity: 0.75,
  },
  bandLabel: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "3px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: typeScale.caption,
    fontWeight: 500,
    height: "15px",
    lineHeight: "13px",
    maxWidth: "100%",
    outlineColor: v5Accent.acc,
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    overflow: "hidden",
    paddingInline: "5px",
    pointerEvents: "auto",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  bandLabelStatic: { cursor: "default", pointerEvents: "none" },
  sprintPill: {
    left: "28px",
    maxWidth: "calc(100% - 32px)",
    position: "absolute",
    top: "6px",
    zIndex: layers.raised,
  },
  day: {
    borderColor: v5.line,
    borderStyle: "solid",
    borderWidth: "0 1px 1px 0",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minHeight: 0,
    minWidth: 0,
    padding: "4px",
    position: "relative",
  },
  dayOutside: { backgroundColor: v5.col },
  dayOver: {
    backgroundColor: v5Accent.accSoft,
    boxShadow: `inset 0 0 0 1px ${v5Accent.acc}`,
    zIndex: layers.raised,
  },
  dayNumber: {
    alignItems: "center",
    alignSelf: "flex-start",
    borderRadius: "50%",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    height: "20px",
    justifyContent: "center",
    marginBottom: "2px",
    minWidth: "20px",
    paddingInline: "2px",
    position: "relative",
    zIndex: layers.raised,
  },
  dayNumberOutside: { color: v5.ink3 },
  dayNumberToday: { backgroundColor: v5Accent.acc, color: v5.ctaInk, fontWeight: 600 },
  chip: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.surf },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "5px",
    height: "22px",
    minWidth: 0,
    outlineColor: v5Accent.acc,
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    paddingInline: "5px",
    position: "relative",
    textAlign: "start",
    touchAction: "none",
    userSelect: "none",
    width: "100%",
    zIndex: layers.raised,
  },
  chipSelected: { borderColor: v5Accent.acc },
  chipLocked: { cursor: "default" },
  // A color, not opacity: the title must stay readable.
  chipDimmed: { backgroundColor: { ":hover": v5.hov, default: v5.col }, color: v5.ink3 },
  chipHeld: { opacity: 0.35 },
  chipDraft: { borderColor: v5.dline, borderStyle: "dashed" },
  chipKey: { color: v5.ink3, flexShrink: 0, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  chipTitle: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  queued: { color: v5.ink3, flexShrink: 0, fontSize: typeScale.caption },
  more: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    fontSize: typeScale.small,
    paddingBlock: "1px",
    paddingInline: "5px",
    position: "relative",
    textAlign: "start",
    zIndex: layers.raised,
  },
  ghost: {
    boxShadow: v5.shadow,
    opacity: 0.96,
    pointerEvents: "none",
    position: "fixed",
    width: "200px",
    zIndex: layers.popover,
  },
  tray: {
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 232px",
    flexDirection: "column",
    marginBottom: "12px",
    marginTop: "28px",
    minHeight: 0,
    width: "232px",
  },
  trayClosed: { alignSelf: "flex-start", flex: "0 0 auto", width: "auto" },
  trayHead: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderStyle: "none",
    borderRadius: radii.card,
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    gap: "6px",
    justifyContent: "space-between",
    paddingBlock: "7px",
    paddingInline: "10px",
  },
  trayCount: { color: v5.ink3 },
  trayList: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "2px",
    minHeight: 0,
    overflowY: "auto",
    padding: "0 6px 6px",
  },
});

/** The most issues a day cell lists before it offers "+N more". */
export const CALENDAR_DAY_LIMIT = 3;
/** Pixels the pointer must travel before a press becomes a drag; below it, it is a click. */
const DRAG_THRESHOLD = 4;

/** What the calendar needs of one issue. */
export type CalendarCardItem = {
  id: string;
  /** `null` for a private draft or an unsynced create, which has no number yet. */
  issueKey: string | null;
  title: string;
  statusCategory: StatusCategory;
  statusName: string;
  specReview?: boolean;
  draft?: boolean;
  unsynced?: boolean;
  /** A change to this issue waits in the outbox (offline). */
  queued?: boolean;
};

const keyTextOf = (item: CalendarCardItem, unsynced: string, draft = "DRAFT"): string =>
  item.issueKey ?? (item.unsynced === true ? unsynced : draft);

export type CalendarDay = { date: string; inMonth: boolean };

export type IssueCalendarProps<T extends CalendarCardItem> = {
  /** Six rows of seven days, from the week start. */
  weeks: readonly (readonly CalendarDay[])[];
  /** The month on screen, such as "December 2026". */
  monthLabel: string;
  /** Seven short names, in the grid's column order. */
  weekdayLabels: readonly string[];
  /** The viewer's today, `YYYY-MM-DD`. */
  today: string;
  /** Each day's issues, in the order they are drawn. */
  byDay: ReadonlyMap<string, readonly T[]>;
  /** The issues without a due date, in the order they are drawn. */
  unscheduled: readonly T[];
  /** The team's non-archived sprints, drawn as clipped bands behind each week's cells. */
  sprints?: readonly CalendarSprint[];
  /** Opens a sprint (the team's Sprints screen). Called only by a band pill. */
  onOpenSprint?: (sprintId: string) => void;
  selectedId?: string | undefined;
  onPreviousMonth(): void;
  onNextMonth(): void;
  onToday(): void;
  /** Why an issue cannot be dragged right now (a tooltip), or `null`. */
  moveBlock(item: T): string | null;
  /** A drop on a day. The calendar keeps the card where it was dropped until the rows show it. */
  onMove(item: T, day: string): void | Promise<unknown>;
  onOpen(item: T, event?: MouseEvent<HTMLElement>): void;
  onAuxClick?(item: T, event: MouseEvent<HTMLElement>): void;
};

type Held<T> = { item: T; x: number; y: number; over: string | null };
type Press<T> = { item: T; pointerId: number; startX: number; startY: number; started: boolean };

function dayAt(x: number, y: number): string | null {
  if (typeof document.elementsFromPoint !== "function") return null;
  for (const element of document.elementsFromPoint(x, y)) {
    const day = (element as HTMLElement).dataset?.calendarDay;
    if (day !== undefined) return day;
  }
  return null;
}

const BAND_STATE_STYLES = {
  upcoming: styles.bandUpcoming,
  active: styles.bandActive,
  ended: styles.bandEnded,
  closing: styles.bandClosing,
  closed: styles.bandClosed,
};

/**
 * The month calendar of web and desktop: six weeks of days with the issues due on them, and a
 * "No due date" tray beside the grid. A card is moved by the pointer (pointer events, never the
 * HTML5 drag API: Tauri's file-drop handler breaks that on Windows); a drop on a day is reported
 * through `onMove`. Sprint bands sit in a `pointer-events: none` layer behind the top of each week,
 * so only their label pills are interactive and the day cells keep receiving drops.
 */
export function IssueCalendar<T extends CalendarCardItem>({
  weeks,
  monthLabel,
  weekdayLabels,
  today,
  byDay,
  unscheduled,
  sprints,
  onOpenSprint,
  selectedId,
  onPreviousMonth,
  onNextMonth,
  onToday,
  moveBlock,
  onMove,
  onOpen,
  onAuxClick,
}: IssueCalendarProps<T>) {
  const {
    calendar: copy,
    card: { unsynced },
  } = useUiCopy().issues;
  const [trayOpen, setTrayOpen] = useState(true);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [held, setHeld] = useState<Held<T> | null>(null);
  const press = useRef<Press<T> | null>(null);
  const suppressClick = useRef(false);
  const latest = useRef({ onMove });
  latest.current = { onMove };

  useEffect(() => {
    const finish = (drop: boolean, event?: globalThis.PointerEvent) => {
      const current = press.current;
      press.current = null;
      if (current === null || !current.started) return;
      // The click that follows a drag must not open the issue. After Escape the button is usually
      // still down, so the click comes when it is released: keep the flag until that release.
      suppressClick.current = true;
      const clear = () => setTimeout(() => (suppressClick.current = false), 0);
      if (event === undefined) window.addEventListener("pointerup", clear, { once: true });
      else clear();
      setHeld(null);
      if (!drop || event === undefined) return;
      const day = dayAt(event.clientX, event.clientY);
      if (day === null) return;
      // A day shows three cards; open the target one so the dropped card is not hidden.
      setExpanded((current) => new Set(current).add(day));
      const result = latest.current.onMove(current.item, day);
      void Promise.resolve(result).catch(() => {});
    };
    const onMovePointer = (event: globalThis.PointerEvent) => {
      const current = press.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      if (
        !current.started &&
        Math.hypot(event.clientX - current.startX, event.clientY - current.startY) < DRAG_THRESHOLD
      ) {
        return;
      }
      current.started = true;
      setHeld({
        item: current.item,
        x: event.clientX,
        y: event.clientY,
        over: dayAt(event.clientX, event.clientY),
      });
    };
    const onUp = (event: globalThis.PointerEvent) => {
      const current = press.current;
      if (current === null || event.pointerId !== current.pointerId) return;
      finish(event.type === "pointerup", event);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && press.current?.started) {
        event.stopPropagation();
        finish(false);
      }
    };
    window.addEventListener("pointermove", onMovePointer);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointermove", onMovePointer);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      window.removeEventListener("keydown", onKey, true);
    };
  }, []);

  // The key costs a third of a day cell's width, so the grid shows only the title and keeps the
  // key in the tooltip; the tray has room for both.
  const chip = (item: T, withKey: boolean) => {
    const block = moveBlock(item);
    const completed = item.statusCategory === "completed" || item.statusCategory === "canceled";
    const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0 || block !== null) return;
      press.current = {
        item,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        started: false,
      };
    };
    return (
      <button
        key={item.id}
        type="button"
        data-calendar-card={item.id}
        title={block ?? `${keyTextOf(item, unsynced, copy.draft)} ${item.title}`}
        aria-label={`${keyTextOf(item, unsynced, copy.draft)} ${item.title}`}
        aria-pressed={selectedId === item.id}
        onPointerDown={onPointerDown}
        onClick={(event) => {
          if (suppressClick.current) return;
          onOpen(item, event);
        }}
        onAuxClick={onAuxClick === undefined ? undefined : (event) => onAuxClick(item, event)}
        {...stylex.props(
          styles.chip,
          selectedId === item.id && styles.chipSelected,
          block !== null && styles.chipLocked,
          completed && styles.chipDimmed,
          item.draft === true && styles.chipDraft,
          held?.item.id === item.id && styles.chipHeld,
        )}
      >
        <StatusGlyph
          category={item.statusCategory}
          label={item.statusName}
          specReview={item.specReview === true}
        />
        {withKey ? (
          <span {...stylex.props(styles.chipKey)}>{keyTextOf(item, unsynced)}</span>
        ) : null}
        <span {...stylex.props(styles.chipTitle)}>{item.title}</span>
        {item.queued === true ? <span {...stylex.props(styles.queued)}>{copy.queued}</span> : null}
      </button>
    );
  };

  return (
    <div {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.bar)}>
        <h2 aria-live="polite" {...stylex.props(styles.month)}>
          {monthLabel}
        </h2>
        <button
          type="button"
          aria-label={copy.previousMonth}
          onClick={onPreviousMonth}
          {...stylex.props(styles.iconButton)}
        >
          <ChevronLeft size={15} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={copy.nextMonth}
          onClick={onNextMonth}
          {...stylex.props(styles.iconButton)}
        >
          <ChevronRight size={15} aria-hidden />
        </button>
        <button type="button" onClick={onToday} {...stylex.props(styles.textButton)}>
          {copy.today}
        </button>
      </div>
      <div {...stylex.props(styles.body)}>
        <div {...stylex.props(styles.gridArea)}>
          <div aria-hidden {...stylex.props(styles.weekdays)}>
            {weekdayLabels.map((label) => (
              <span key={label} {...stylex.props(styles.weekday)}>
                {label}
              </span>
            ))}
          </div>
          <div role="grid" aria-label={monthLabel} {...stylex.props(styles.weeks)}>
            {weeks.map((week) => {
              const bands = placeSprintBands(week, sprints ?? []);
              const hasBands = bands.length > 0;
              return (
                <div key={week[0]!.date} role="row" {...stylex.props(styles.week)}>
                  {hasBands ? (
                    <div
                      data-calendar-sprint-layer=""
                      aria-hidden
                      style={{ pointerEvents: "none" }}
                      {...stylex.props(styles.bandLayer)}
                    >
                      {bands.map((band) => {
                        const sprint = band.sprint;
                        return (
                          <div
                            key={sprint.id}
                            data-calendar-sprint-band={sprint.id}
                            data-sprint-state={sprint.state}
                            data-start-col={band.startCol}
                            data-span-cols={band.spanCols}
                            data-starts-in-week={String(band.startsInWeek)}
                            data-ends-in-week={String(band.endsInWeek)}
                            style={{ gridColumn: `${band.startCol + 1} / span ${band.spanCols}` }}
                            {...stylex.props(styles.band, BAND_STATE_STYLES[sprint.state])}
                          />
                        );
                      })}
                    </div>
                  ) : null}
                  {week.map((day, dayIndex) => {
                    const issues = byDay.get(day.date) ?? [];
                    const open = expanded.has(day.date);
                    const shown = open ? issues : issues.slice(0, CALENDAR_DAY_LIMIT);
                    const isToday = day.date === today;
                    const band = bands.find((segment) => segment.startCol === dayIndex);
                    const sprint = band?.sprint;
                    const sprintAccessibleName =
                      sprint === undefined
                        ? ""
                        : copy.bandLabel({
                            name: sprint.label,
                            from: sprint.startsOn,
                            to: sprint.endsOn,
                            state: copy[sprint.state],
                          });
                    return (
                      <div
                        key={day.date}
                        role="gridcell"
                        data-calendar-day={day.date}
                        aria-label={day.date}
                        {...stylex.props(
                          styles.day,
                          !day.inMonth && styles.dayOutside,
                          held?.over === day.date && styles.dayOver,
                        )}
                      >
                        {sprint === undefined ? null : onOpenSprint === undefined ? (
                          <span
                            data-calendar-sprint-label={sprint.id}
                            title={sprintAccessibleName}
                            {...stylex.props(
                              styles.bandLabel,
                              styles.bandLabelStatic,
                              styles.sprintPill,
                            )}
                          >
                            {sprint.label}
                          </span>
                        ) : (
                          <button
                            type="button"
                            data-calendar-sprint-label={sprint.id}
                            title={sprintAccessibleName}
                            aria-label={sprintAccessibleName}
                            onClick={() => onOpenSprint(sprint.id)}
                            style={{ pointerEvents: "auto" }}
                            {...stylex.props(styles.bandLabel, styles.sprintPill)}
                          >
                            {sprint.label}
                          </button>
                        )}
                        <span
                          aria-current={isToday ? "date" : undefined}
                          {...stylex.props(
                            styles.dayNumber,
                            !day.inMonth && styles.dayNumberOutside,
                            isToday && styles.dayNumberToday,
                          )}
                        >
                          {Number(day.date.slice(8, 10))}
                        </span>
                        {shown.map((item) => chip(item, false))}
                        {issues.length > CALENDAR_DAY_LIMIT ? (
                          <button
                            type="button"
                            aria-expanded={open}
                            onClick={() =>
                              setExpanded((current) => {
                                const next = new Set(current);
                                if (!next.delete(day.date)) next.add(day.date);
                                return next;
                              })
                            }
                            {...stylex.props(styles.more)}
                          >
                            {open
                              ? copy.showLess
                              : copy.showMore({ count: issues.length - CALENDAR_DAY_LIMIT })}
                          </button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
        <aside
          aria-label={copy.noDueDate}
          {...stylex.props(styles.tray, !trayOpen && styles.trayClosed)}
        >
          <button
            type="button"
            aria-expanded={trayOpen}
            onClick={() => setTrayOpen((current) => !current)}
            {...stylex.props(styles.trayHead)}
          >
            <span>
              {copy.noDueDate} <span {...stylex.props(styles.trayCount)}>{unscheduled.length}</span>
            </span>
            <ChevronDown
              size={14}
              aria-hidden
              style={{ transform: trayOpen ? undefined : "rotate(-90deg)" }}
            />
          </button>
          {trayOpen ? (
            <div {...stylex.props(styles.trayList)}>
              {unscheduled.map((item) => chip(item, true))}
            </div>
          ) : null}
        </aside>
      </div>
      {held === null ? null : (
        <div
          aria-hidden
          style={{ left: held.x + 8, top: held.y + 8 }}
          {...stylex.props(styles.ghost)}
        >
          <div {...stylex.props(styles.chip)}>
            <StatusGlyph
              category={held.item.statusCategory}
              label={held.item.statusName}
              specReview={held.item.specReview === true}
            />
            <span {...stylex.props(styles.chipKey)}>{keyTextOf(held.item, unsynced)}</span>
            <span {...stylex.props(styles.chipTitle)}>{held.item.title}</span>
          </div>
        </div>
      )}
    </div>
  );
}
