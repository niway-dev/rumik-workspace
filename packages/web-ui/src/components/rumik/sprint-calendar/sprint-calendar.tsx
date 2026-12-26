"use client";

import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useState } from "react";
import { parseIsoDay } from "../../../lib/date-iso";
import { Button } from "../../ui/button";
import { Chip } from "../chip";
import {
  SprintCloseDialog,
  type SprintCarryTo,
  type SprintCloseCopy,
} from "../sprint-close-dialog";
import type { SprintsPanelItem } from "../sprints-panel";
import { barSpan, calendarWindow, dayOffset, weekTicks } from "./window";
import { useUiLocale } from "../../../lib/copy/context";

/** Pixels one day takes in a lane, and the width of the team column before the dates. */
const DAY_PX = 16;
const LABEL_PX = 168;

const styles = stylex.create({
  root: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
  muted: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  scroller: {
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    overflowX: "auto",
  },
  header: { borderBottomColor: v5.line, borderBottomStyle: "solid", borderBottomWidth: "1px" },
  row: { display: "flex" },
  laneRow: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    minHeight: "64px",
  },
  labelCell: {
    backgroundColor: v5.surf,
    borderRightColor: v5.line,
    borderRightStyle: "solid",
    borderRightWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    gap: "2px",
    justifyContent: "center",
    left: 0,
    paddingInline: "12px",
    position: "sticky",
    width: `${LABEL_PX}px`,
    zIndex: layers.raised,
  },
  teamName: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 500 },
  teamZone: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  track: { flexShrink: 0, position: "relative" },
  tick: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "28px",
    lineHeight: "28px",
    paddingInline: "4px",
    position: "absolute",
    top: 0,
    whiteSpace: "nowrap",
  },
  today: {
    backgroundColor: v5Accent.acc,
    bottom: 0,
    position: "absolute",
    top: 0,
    width: "2px",
    zIndex: 1,
  },
  laneNote: {
    color: v5.ink2,
    fontSize: typeScale.label,
    left: "12px",
    margin: 0,
    position: "absolute",
    top: "22px",
  },
  barButton: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.chip },
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "6px",
    height: "32px",
    outlineColor: v5Accent.acc,
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    overflow: "hidden",
    paddingInline: "8px",
    position: "absolute",
    top: "16px",
    whiteSpace: "nowrap",
  },
  barSelected: { borderColor: v5Accent.acc },
  barClosed: { color: v5.ink3 },
  barLabel: { overflow: "hidden", textOverflow: "ellipsis" },
  dot: { borderRadius: "50%", flexShrink: 0, height: "6px", width: "6px" },
  detail: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "14px",
  },
  detailTitle: { color: v5.ink, fontSize: typeScale.body, fontWeight: 600, margin: 0 },
  detailMeta: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: typeScale.small,
    gap: "10px",
  },
  dates: { fontFamily: v5.fontMono, fontSize: typeScale.mono },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  blockedButton: { opacity: 0.5, cursor: "not-allowed" },
});

const STATE_DOT: Record<SprintsPanelItem["state"], string | undefined> = {
  upcoming: undefined,
  active: v5.live,
  ended: v5.dink,
  closing: v5.agent,
  closed: undefined,
};

/** A sprint as the Calendar draws it: the panel's row plus the "Start next now" it may offer. */
export type CalendarSprint = SprintsPanelItem & {
  /**
   * Set only on a closed sprint whose next open sprint has not started: starting it now moves its
   * first day to `startsOn`. Absent while the close is still running.
   */
  startNext: { id: string; label: string; startsOn: string } | null;
};

export type CalendarLaneView = {
  teamId: string;
  teamKey: string;
  teamName: string;
  /** The team's sprints are downloaded: an empty list means none is planned. */
  ready: boolean;
  /** The IANA zone the team's sprints end in. */
  zone: string;
  /** Today's civil date in that zone. */
  today: string;
  /** A lead of the team or an admin: sees Close and Start now. */
  canManage: boolean;
  sprints: readonly CalendarSprint[];
};

export type SprintCalendarCopy = SprintCloseCopy & {
  /** The accessible name of the lane grid. */
  label: string;
  zone: (zone: string) => string;
  loadingLane: (team: string) => string;
  noSprints: string;
  today: (day: string) => string;
  detail: string;
  pickSprint: string;
  states: Record<SprintsPanelItem["state"], string>;
  issues: (count: number) => string;
  unfinished: (count: number) => string;
  close: string;
  closeUpcoming: string;
  startNow: (nextLabel: string) => string;
  readOnly: string;
  bar: (label: string, startsOn: string, endsOn: string, state: string) => string;
};

export const DEFAULT_CALENDAR_COPY: SprintCalendarCopy = {
  label: "Sprints by team",
  zone: (zone) => zone,
  loadingLane: (team) => `Loading ${team} sprints`,
  noSprints: "No sprints planned",
  today: (day) => `Today, ${day}`,
  detail: "Sprint detail",
  pickSprint: "Pick a sprint to see its dates and close it.",
  states: {
    upcoming: "Upcoming",
    active: "Active",
    ended: "Ended, closing soon",
    closing: "Closing",
    closed: "Closed",
  },
  issues: (count) => `${count} ${count === 1 ? "issue" : "issues"}`,
  unfinished: (count) => `${count} unfinished`,
  close: "Close sprint",
  closeUpcoming: "A sprint can be closed once it has started",
  startNow: (nextLabel) => `Start ${nextLabel} now`,
  readOnly: "Only team leads and admins close and start sprints.",
  bar: (label, startsOn, endsOn, state) => `${label}, ${startsOn} to ${endsOn}, ${state}`,
  cancel: "Cancel",
  closeTitle: (label) => `Close ${label}?`,
  closeBody: (label, count) =>
    `${count} unfinished ${count === 1 ? "issue leaves" : "issues leave"} ${label}. Done and canceled issues stay in ${label}.`,
  closeChoice: "Where should the unfinished issues go?",
  carryNext: (nextLabel) => `Move them to ${nextLabel}`,
  carryNone: "No sprint",
  carryNoNext: "No later sprint exists, so they will have no sprint.",
  closeConfirm: "Close sprint",
};

const DAY_TEXT: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
/** `locale` is the app's language when it is not English; absent keeps the browser's. */
const dayText = (iso: string, locale: string | undefined): string => {
  const date = parseIsoDay(iso);
  return date === null ? iso : new Intl.DateTimeFormat(locale, DAY_TEXT).format(date);
};

export type SprintCalendarProps = {
  lanes: readonly CalendarLaneView[];
  /** The sprint whose detail is open, or `null`; the panel's sprint rows set it too. */
  selectedSprintId: string | null;
  onSelect(sprintId: string | null): void;
  /** A write is in flight: the buttons that send it are disabled. */
  busy?: boolean;
  /** The last write's refusal, shown above the lanes. */
  error?: string | null;
  /** `carryTo` is what the member chose: `"next"` only when a later open sprint exists. */
  onClose(sprintId: string, carryTo: SprintCarryTo): void;
  /** Moves the sprint's first day to `startsOn` (the first free day). */
  onStart(sprintId: string, startsOn: string): void;
  copy?: SprintCalendarCopy;
};

/**
 * Every team's sprints on the same dates: one lane per team, a bar per sprint, today marked in
 * each lane (a team's today is the date in its own zone). Picking a bar opens its detail, where a
 * lead or an admin closes the sprint or starts the next one; anyone else sees the lanes read-only.
 * Plain props: the app reads the replica and wires the mutations.
 */
export function SprintCalendar({
  lanes,
  selectedSprintId,
  onSelect,
  busy = false,
  error = null,
  onClose,
  onStart,
  copy = DEFAULT_CALENDAR_COPY,
}: SprintCalendarProps) {
  const locale = useUiLocale();
  const [closingId, setClosingId] = useState<string | null>(null);
  const window = calendarWindow(lanes);
  const width = window === null ? 0 : window.days * DAY_PX;
  const selected = lanes
    .flatMap((lane) => lane.sprints.map((sprint) => ({ lane, sprint })))
    .find((entry) => entry.sprint.id === selectedSprintId);
  // The dialog follows the live lanes: it goes away when the sprint, the member's right to manage
  // its team, or the team itself is gone, or when the sprint is no longer one that can be closed.
  const closing =
    lanes
      .filter((lane) => lane.canManage)
      .flatMap((lane) => lane.sprints)
      .find(
        (sprint) =>
          sprint.id === closingId &&
          sprint.state !== "upcoming" &&
          sprint.state !== "closing" &&
          sprint.state !== "closed",
      ) ?? null;

  return (
    <div {...stylex.props(styles.root)}>
      {error ? (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      ) : null}
      {window === null ? null : (
        <div role="group" aria-label={copy.label} {...stylex.props(styles.scroller)}>
          <div style={{ minWidth: LABEL_PX + width }}>
            <div {...stylex.props(styles.row, styles.header)}>
              <div
                aria-hidden
                {...stylex.props(styles.labelCell)}
                style={{ height: 28, justifyContent: "flex-start" }}
              />
              <div {...stylex.props(styles.track)} style={{ height: 28, width }}>
                {weekTicks(window).map((tick) => (
                  <span
                    key={tick.day}
                    aria-hidden
                    {...stylex.props(styles.tick)}
                    style={{ left: tick.offset * DAY_PX }}
                  >
                    {dayText(tick.day, locale)}
                  </span>
                ))}
              </div>
            </div>
            {lanes.map((lane) => {
              const todayAt = dayOffset(window, lane.today);
              return (
                <div
                  key={lane.teamId}
                  role="group"
                  aria-label={lane.teamName}
                  {...stylex.props(styles.row, styles.laneRow)}
                >
                  <div {...stylex.props(styles.labelCell)}>
                    <span {...stylex.props(styles.teamName)}>{lane.teamName}</span>
                    <span {...stylex.props(styles.teamZone)}>
                      {lane.teamKey} · {copy.zone(lane.zone)}
                    </span>
                  </div>
                  <div {...stylex.props(styles.track)} style={{ width }}>
                    {todayAt === null ? null : (
                      <span
                        role="img"
                        aria-label={copy.today(lane.today)}
                        {...stylex.props(styles.today)}
                        style={{ left: todayAt * DAY_PX }}
                      />
                    )}
                    {!lane.ready ? (
                      <p role="status" aria-busy {...stylex.props(styles.laneNote)}>
                        {copy.loadingLane(lane.teamName)}
                      </p>
                    ) : lane.sprints.length === 0 ? (
                      <p {...stylex.props(styles.laneNote)}>{copy.noSprints}</p>
                    ) : (
                      lane.sprints.map((sprint) => {
                        const span = barSpan(window, sprint);
                        if (span === null) return null;
                        return (
                          <button
                            key={sprint.id}
                            type="button"
                            aria-pressed={sprint.id === selectedSprintId}
                            aria-label={copy.bar(
                              sprint.label,
                              sprint.startsOn,
                              sprint.endsOn,
                              copy.states[sprint.state],
                            )}
                            {...stylex.props(
                              styles.barButton,
                              sprint.id === selectedSprintId && styles.barSelected,
                              sprint.state === "closed" && styles.barClosed,
                            )}
                            style={{ left: span.start * DAY_PX, width: span.length * DAY_PX }}
                            onClick={() =>
                              onSelect(sprint.id === selectedSprintId ? null : sprint.id)
                            }
                          >
                            <span
                              aria-hidden
                              {...stylex.props(styles.dot)}
                              style={{ backgroundColor: STATE_DOT[sprint.state] ?? v5.ink3 }}
                            />
                            <span {...stylex.props(styles.barLabel)}>{sprint.label}</span>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
      <section aria-label={copy.detail} {...stylex.props(styles.detail)}>
        {selected === undefined ? (
          <p {...stylex.props(styles.muted)}>{copy.pickSprint}</p>
        ) : (
          <>
            <h2 {...stylex.props(styles.detailTitle)}>
              {selected.lane.teamName}: {selected.sprint.label}
            </h2>
            <div {...stylex.props(styles.detailMeta)}>
              <Chip dotColor={STATE_DOT[selected.sprint.state]}>
                {copy.states[selected.sprint.state]}
              </Chip>
              <span {...stylex.props(styles.dates)}>
                {selected.sprint.startsOn} → {selected.sprint.endsOn}
              </span>
              <span>{copy.issues(selected.sprint.issueCount)}</span>
              {selected.sprint.state === "closed" ? null : (
                <span>{copy.unfinished(selected.sprint.unfinishedCount)}</span>
              )}
            </div>
            {selected.lane.canManage ? (
              <div {...stylex.props(styles.actions)}>
                {selected.sprint.state === "closed" ||
                selected.sprint.state === "closing" ? null : (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    aria-disabled={selected.sprint.state === "upcoming" || undefined}
                    style={selected.sprint.state === "upcoming" ? styles.blockedButton : undefined}
                    title={selected.sprint.state === "upcoming" ? copy.closeUpcoming : undefined}
                    onClick={() => {
                      if (selected.sprint.state !== "upcoming") setClosingId(selected.sprint.id);
                    }}
                  >
                    {copy.close}
                  </Button>
                )}
                {selected.sprint.startNext === null ? null : (
                  <Button
                    type="button"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      const next = selected.sprint.startNext;
                      if (next !== null) onStart(next.id, next.startsOn);
                    }}
                  >
                    {copy.startNow(selected.sprint.startNext.label)}
                  </Button>
                )}
              </div>
            ) : (
              <p {...stylex.props(styles.muted)}>{copy.readOnly}</p>
            )}
          </>
        )}
      </section>
      <SprintCloseDialog
        sprint={closing}
        busy={busy}
        copy={copy}
        onCancel={() => setClosingId(null)}
        onConfirm={(id, carryTo) => {
          onClose(id, carryTo);
          setClosingId(null);
        }}
      />
    </div>
  );
}
