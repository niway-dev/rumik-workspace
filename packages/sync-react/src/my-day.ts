// The data of Today and This week: the viewer's own issues across every warm team, read once from
// the replica, grouped by the shared domain code and kept fresh by the minute clock.
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import {
  groupThisWeek,
  groupToday,
  leaseMinutesLeft,
  leasesFromRows,
  resolveTimeZone,
} from "@rumik/domain/views";
import type {
  DayGroup,
  EvalContext,
  EvalIssue,
  IsoWeekday,
  StatusCategory,
} from "@rumik/domain/views";
import { STATUS_CATEGORIES } from "@rumik/domain/views";
import { useReplicaSnapshot } from "./hooks";
import { issueKeyOf } from "./issue-key";
import { isWeekday, zoneNoticeOf } from "./member-prefs";
import { useClock } from "./use-clock";

export type MyDayView = "today" | "this-week";

type SnapshotIssue = {
  id: string;
  teamId: string;
  statusId: string;
  priority: number;
  labelIds: string[];
  assigneeMemberId: string;
  projectId: string | null;
  dueDate: string | null;
  startDate: string | null;
  title: string;
  key: string | null;
  unsynced: boolean;
};

type MyDaySnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      memberId: string;
      workspaceTimezone: string | null;
      prefsTimezone: string | null;
      weekStartsOn: number | null;
      teams: { id: string; key: string; name: string }[];
      statuses: { id: string; name: string; category: StatusCategory }[];
      issues: SnapshotIssue[];
      leaseRows: { issueId: unknown; holder: unknown }[];
    };

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const optStr = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
const isCategory = (value: unknown): value is StatusCategory =>
  (STATUS_CATEGORIES as readonly unknown[]).includes(value);

/**
 * Reads everything Today needs in one pass. It says `syncing` until the `ws` and `user:` scopes
 * have a cursor: before that, "nothing due" cannot be told from "not downloaded yet" (AC16).
 */
export async function readMyDaySnapshot(store: ILocalStore): Promise<MyDaySnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { state: "syncing" };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return { state: "syncing" };
  const memberId = userScope.slice("user:".length);

  const [workspaces, teamRows, prefs] = await Promise.all([
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
    store.getRow("memberPrefs", memberId),
  ]);
  const workspace = workspaces[0];
  const warmTeamIds = access.scopes
    .filter((scope) => scope.startsWith("team:"))
    .map((scope) => scope.slice("team:".length));

  const teams = teamRows
    .filter((row) => warmTeamIds.includes(row.id) && row.data.archivedAt === undefined)
    .map((row) => ({ id: row.id, key: str(row.data.key), name: str(row.data.name) }));

  const statuses: { id: string; name: string; category: StatusCategory }[] = [];
  const issues: SnapshotIssue[] = [];
  const leaseRows: { issueId: unknown; holder: unknown }[] = [];
  for (const team of teams) {
    const scopeKey = `team:${team.id}`;
    const [statusRows, issueRows, leases] = await Promise.all([
      store.listRows("statuses", { scopeKey }),
      store.listRows("issues", { scopeKey }),
      store.listRows("issueLeases", { scopeKey }),
    ]);
    for (const row of statusRows) {
      const category = isCategory(row.data.category) ? row.data.category : "backlog";
      statuses.push({ id: row.id, name: str(row.data.name), category });
    }
    for (const row of issueRows) {
      const { data } = row;
      // Only the viewer's live issues: the rest never reach a Today row.
      if (data.assigneeMemberId !== memberId || data.archivedAt !== undefined) continue;
      issues.push({
        id: row.id,
        teamId: team.id,
        statusId: str(data.statusId),
        priority: typeof data.priority === "number" ? data.priority : 0,
        labelIds: Array.isArray(data.labelIds) ? (data.labelIds as string[]) : [],
        assigneeMemberId: memberId,
        projectId: optStr(data.projectId),
        dueDate: optStr(data.dueDate),
        startDate: optStr(data.startDate),
        title: str(data.title),
        key: issueKeyOf(row, workspace),
        // A create the server has not numbered yet: the row shows "Not synced yet" (AC19).
        unsynced: typeof data.number !== "number",
      });
    }
    for (const lease of leases) {
      leaseRows.push({ issueId: lease.data.issueId, holder: lease.data.holder });
    }
  }
  const weekStartsOn = prefs?.data.weekStartsOn;
  return {
    state: "ready",
    memberId,
    workspaceTimezone: optStr(workspace?.data.timezone),
    prefsTimezone: optStr(prefs?.data.timezone),
    weekStartsOn: isWeekday(weekStartsOn) ? weekStartsOn : null,
    teams,
    statuses,
    issues,
    leaseRows,
  };
}

export type MyDayItem = EvalIssue & {
  title: string;
  /** `RMK-12`; `null` for a create the server has not numbered (the row shows "Not synced yet"). */
  key: string | null;
  unsynced: boolean;
  startDate: string | null;
  teamKey: string;
  teamName: string;
  statusName: string;
  statusCategory: StatusCategory | null;
  /** The agent holding the issue, with the lease's end; `null` when none or once it ends. */
  lease: { agentName: string; expiresAt: number; runUrl?: string } | null;
};

export type MyDay =
  | { state: "syncing" }
  | {
      state: "ready";
      view: MyDayView;
      groups: DayGroup<MyDayItem>[];
      today: string;
      zone: string;
      weekStartsOn: IsoWeekday;
      /** Set when the member's stored zone is unknown on this device. */
      zoneNotice: string | null;
      /** Unexpired leases known to the replica (zero before the agents server). */
      leaseCount: number;
    };

const SYNCING: MyDay = { state: "syncing" };

const MY_DAY_TABLES = [
  "$access",
  "$cursors",
  "workspaces",
  "memberPrefs",
  "teams",
  "statuses",
  "issues",
  "issueLeases",
] as const;

/** Today and tomorrow, or This week, for the signed-in member. Waits for the `ws` and `user:` scopes. */
export function useMyDay(view: MyDayView, unknownStatus = "Unknown"): MyDay {
  const snapshot = useReplicaSnapshot("myday", readMyDaySnapshot, MY_DAY_TABLES);
  const ready = snapshot?.state === "ready" ? snapshot : null;

  const zone = resolveTimeZone([ready?.prefsTimezone, ready?.workspaceTimezone]);
  const expiries = useMemo(
    () =>
      (ready?.leaseRows ?? []).flatMap((row) => {
        const holder = row.holder as { expiresAt?: unknown } | null | undefined;
        return typeof holder?.expiresAt === "number" ? [holder.expiresAt] : [];
      }),
    [ready],
  );
  const clock = useClock(zone, expiries);

  return useMemo<MyDay>(() => {
    if (ready === null) return SYNCING;
    const weekStartsOn: IsoWeekday = isWeekday(ready.weekStartsOn) ? ready.weekStartsOn : 1;
    const leases = leasesFromRows(ready.leaseRows, clock.nowMs);
    const ctx: EvalContext = {
      memberId: ready.memberId,
      today: clock.today,
      weekStartsOn,
      statusCategoryById: new Map(ready.statuses.map((status) => [status.id, status.category])),
      leasesByIssue: leases,
      nowMs: clock.nowMs,
    };
    const statusById = new Map(ready.statuses.map((status) => [status.id, status]));
    const teamById = new Map(ready.teams.map((team) => [team.id, team]));
    const items: MyDayItem[] = ready.issues.map((issue) => {
      const lease = leases.get(issue.id);
      const minutesLeft =
        lease === undefined ? null : leaseMinutesLeft(lease.expiresAt, clock.nowMs);
      return {
        ...issue,
        teamKey: teamById.get(issue.teamId)?.key ?? "",
        teamName: teamById.get(issue.teamId)?.name ?? "",
        statusName: statusById.get(issue.statusId)?.name ?? unknownStatus,
        statusCategory: statusById.get(issue.statusId)?.category ?? null,
        lease:
          lease === undefined || minutesLeft === null
            ? null
            : {
                agentName: lease.agentName,
                expiresAt: lease.expiresAt,
                ...(lease.runUrl === undefined ? {} : { runUrl: lease.runUrl }),
              },
      };
    });
    const groups = view === "today" ? groupToday(items, ctx) : groupThisWeek(items, ctx);
    return {
      state: "ready",
      view,
      groups,
      today: clock.today,
      zone,
      weekStartsOn,
      zoneNotice: zoneNoticeOf(ready.prefsTimezone, zone),
      leaseCount: leases.size,
    };
  }, [ready, clock, zone, view, unknownStatus]);
}

const DAY_FORMAT: Intl.DateTimeFormatOptions = {
  weekday: "short",
  month: "short",
  day: "numeric",
  timeZone: "UTC",
};

/** The words of the day headings; the default is English, an app passes its language's. */
export const DAY_GROUP_WORDS = {
  overdue: "Overdue",
  today: "Today",
  tomorrow: "Tomorrow",
  inProgress: "In progress",
};

/** The heading of a day group: "Overdue", "Today", "Tomorrow", "Thu, Dec 17", "In progress". */
export function dayGroupHeading(
  group: { kind: DayGroup<MyDayItem>["kind"]; date?: string },
  words: typeof DAY_GROUP_WORDS = DAY_GROUP_WORDS,
  locale = "en-US",
): string {
  switch (group.kind) {
    case "overdue":
      return words.overdue;
    case "today":
      return words.today;
    case "tomorrow":
      return words.tomorrow;
    case "in-progress":
      return words.inProgress;
    case "day":
      // The civil date is formatted as UTC midnight so the member's zone cannot move it.
      return group.date === undefined
        ? ""
        : new Intl.DateTimeFormat(locale, DAY_FORMAT).format(new Date(`${group.date}T00:00:00Z`));
  }
}
