// A team's sprints on the replica: the rows the Sprints screen lists and the open ones the issue
// peek offers. Nothing here makes a network request: `sprints` is a synced table of the team scope,
// so the rows are already on the device. Writing a sprint is a direct, online mutation the app
// calls itself (the server numbers it and checks overlap), not an outbox write.
import { useMemo } from "react";
import {
  defaultSprintDates,
  isFinishedCategory,
  isOpenSprint,
  nextSprint,
  resolveTeamZone,
  sprintLabel,
  sprintState,
  startNextSprintOn,
  type SprintState,
} from "@rumik/domain/sprints";
import type { LocalRow } from "@rumik/domain/repositories";
import type { CalendarSprint } from "@rumik/domain/views";
import { useReplicaRows, useScopeReady } from "./hooks";
import { useClock } from "./use-clock";

/** A sprint as a screen reads it. */
export type SprintItem = {
  id: string;
  teamId: string;
  number: number;
  name: string | null;
  /** `Sprint 12`, or `Sprint 12: Hardening`. */
  label: string;
  startsOn: string;
  endsOn: string;
  state: SprintState;
  /** Open (not archived, closed or closing): an issue may be put in it. */
  open: boolean;
  /** Live issues in the sprint: not archived. A closed sprint keeps only the ones that finished. */
  issueCount: number;
  /** Live issues that are not completed or canceled: what a close would move out of the sprint. */
  unfinishedCount: number;
  rolloverToSprintId: string | null;
  closedAt: number | null;
  /** The label of the open sprint that follows this one: where its unfinished issues would go. */
  nextLabel: string | null;
  /** The id of that sprint. */
  nextId: string | null;
  /**
   * Set on a closed sprint whose next open sprint has not started: starting that sprint now moves
   * its first day to `startsOn`, the first free day. Never set while the close is still running
   * (`closedAt` is what ends it), so the next sprint cannot start under issues still moving.
   */
  startNext: { id: string; label: string; startsOn: string } | null;
};

/** The fields the month calendar's bands read; archived rows are already dropped by `toSprintItems`. */
export function toCalendarSprints(sprints: readonly SprintItem[]): CalendarSprint[] {
  return sprints.map(({ id, label, startsOn, endsOn, state }) => ({
    id,
    label,
    startsOn,
    endsOn,
    state,
  }));
}

export type TeamSprints = {
  /** The team's scope is warm and bootstrapped, so an empty list means no sprint exists. */
  ready: boolean;
  /** The IANA zone the team's sprints end in (the team's, else the workspace's, else `UTC`). */
  zone: string;
  /** Today's civil date in that zone. */
  today: string;
  /** The dates the create form starts with: after the last sprint, two weeks long. */
  defaultDates: { startsOn: string; endsOn: string };
  /** Newest first: the open sprints by start date, then the closed ones, most recent first. */
  sprints: SprintItem[];
  /** The same non-archived sprints in the month calendar's band shape. */
  calendarSprints: CalendarSprint[];
};

const num = (value: unknown, fallback: number): number =>
  typeof value === "number" ? value : fallback;

/** Rows to screen items, archived ones dropped. Exported for tests. */
export function toSprintItems(
  rows: readonly LocalRow[],
  issueRows: readonly LocalRow[],
  today: string,
  statusRows: readonly LocalRow[] = [],
): SprintItem[] {
  const counts = new Map<string, number>();
  const unfinished = new Map<string, number>();
  const categoryOf = new Map<string, string>();
  for (const status of statusRows) {
    if (typeof status.data.category === "string") categoryOf.set(status.id, status.data.category);
  }
  for (const issue of issueRows) {
    const sprintId = issue.data.sprintId;
    if (typeof sprintId !== "string" || issue.data.archivedAt != null) continue;
    counts.set(sprintId, (counts.get(sprintId) ?? 0) + 1);
    // The rollover's rule: a status that is not known yet counts as unfinished.
    const statusId = issue.data.statusId;
    const category = typeof statusId === "string" ? categoryOf.get(statusId) : undefined;
    if (!isFinishedCategory(category))
      unfinished.set(sprintId, (unfinished.get(sprintId) ?? 0) + 1);
  }
  const items: SprintItem[] = [];
  for (const row of rows) {
    const { data } = row;
    if (data.archivedAt != null) continue;
    if (typeof data.teamId !== "string") continue;
    if (typeof data.startsOn !== "string" || typeof data.endsOn !== "string") continue;
    const sprint = {
      id: row.id,
      startsOn: data.startsOn,
      endsOn: data.endsOn,
      closingAt: typeof data.closingAt === "number" ? data.closingAt : null,
      closedAt: typeof data.closedAt === "number" ? data.closedAt : null,
      archivedAt: null,
    };
    const name = typeof data.name === "string" && data.name !== "" ? data.name : null;
    const number = num(data.number, 0);
    items.push({
      id: row.id,
      teamId: data.teamId,
      number,
      name,
      label: sprintLabel({ number, name }),
      startsOn: data.startsOn,
      endsOn: data.endsOn,
      state: sprintState(sprint, today),
      open: isOpenSprint(sprint),
      issueCount: counts.get(row.id) ?? 0,
      unfinishedCount: unfinished.get(row.id) ?? 0,
      rolloverToSprintId:
        typeof data.rolloverToSprintId === "string" ? data.rolloverToSprintId : null,
      closedAt: sprint.closedAt,
      nextLabel: null,
      nextId: null,
      startNext: null,
    });
  }
  const bare = items.map((item) => ({
    id: item.id,
    startsOn: item.startsOn,
    endsOn: item.endsOn,
    closingAt: item.state === "closing" ? 1 : null,
    closedAt: item.closedAt,
    archivedAt: null,
  }));
  for (const item of items) {
    const next = nextSprint(bare, item);
    if (next === null) continue;
    item.nextLabel = items.find((candidate) => candidate.id === next.id)?.label ?? null;
    item.nextId = next.id;
    const target = items.find((candidate) => candidate.id === next.id);
    // Only the sprint right before the next one offers it: an older closed sprint has the same
    // next open sprint, and "start it now" there would read as if it were that sprint's handoff.
    const between = (other: SprintItem) =>
      other.id !== item.id &&
      other.id !== next.id &&
      other.startsOn > item.endsOn &&
      other.startsOn < next.startsOn;
    if (
      item.state === "closed" &&
      target !== undefined &&
      target.state === "upcoming" &&
      !items.some(between)
    ) {
      const startsOn = startNextSprintOn(item, target, today);
      if (startsOn !== null) item.startNext = { id: target.id, label: target.label, startsOn };
    }
  }
  const closed = (item: SprintItem) => item.state === "closed";
  return items.sort((a, b) =>
    closed(a) !== closed(b)
      ? closed(a)
        ? 1
        : -1
      : closed(a)
        ? b.startsOn.localeCompare(a.startsOn)
        : a.startsOn.localeCompare(b.startsOn),
  );
}

/**
 * Whether the team has a sprint running today, without reading its issues or statuses: the New
 * menu's line only needs this yes/no, so a change to an issue never re-renders the shell for it.
 */
export function useRunningSprint(teamId: string): boolean {
  const active = teamId !== "";
  const scope = `team:${teamId}`;
  const zone = useSprintZone(teamId, active);
  const { today } = useClock(zone, [], active);
  const rows = useReplicaRows("sprints", { scopeKey: scope }, active);
  return useMemo(
    () =>
      active &&
      rows !== undefined &&
      currentSprint(toSprintItems(rows, [], today, [])) !== undefined,
    [active, rows, today],
  );
}

/**
 * The team's current sprint: the open one whose dates include today (`active`). The New menu starts
 * an issue in it. None when the team has no sprint running; an upcoming or ended one is not current.
 */
export function currentSprint(sprints: readonly SprintItem[]): SprintItem | undefined {
  return sprints.find((sprint) => sprint.open && sprint.state === "active");
}

/** The zone sprints end in: the team's, else the workspace's, else `UTC`. */
function useSprintZone(teamId: string, enabled = true): string {
  const teams = useReplicaRows("teams", undefined, enabled);
  const workspaces = useReplicaRows("workspaces", undefined, enabled);
  return useMemo(() => {
    const team = teams?.find((row) => row.id === teamId);
    const workspace = workspaces?.[0];
    const zoneOf = (row: LocalRow | undefined) =>
      typeof row?.data.timezone === "string" ? row.data.timezone : null;
    return resolveTeamZone(zoneOf(team), zoneOf(workspace));
  }, [teams, workspaces, teamId]);
}

/**
 * The team's sprints from the replica, with each one's state and issue count at today's date in the
 * team's zone. Re-reads on every sync change and when the date turns.
 */
export function useTeamSprints(teamId: string): TeamSprints {
  const scopeKey = `team:${teamId}`;
  const ready = useScopeReady(scopeKey) === true;
  const zone = useSprintZone(teamId);
  const { today } = useClock(zone, []);
  const rows = useReplicaRows("sprints", { scopeKey });
  const issues = useReplicaRows("issues", { scopeKey });
  const statuses = useReplicaRows("statuses", { scopeKey });
  const sprints = useMemo(
    () => (rows === undefined ? [] : toSprintItems(rows, issues ?? [], today, statuses ?? [])),
    [rows, issues, today, statuses],
  );
  const defaultDates = useMemo(() => defaultSprintDates(sprints, today), [sprints, today]);
  const calendarSprints = useMemo(() => toCalendarSprints(sprints), [sprints]);
  return {
    ready: ready && rows !== undefined,
    zone,
    today,
    defaultDates,
    sprints,
    calendarSprints,
  };
}
