// The data of the workspace Home ("My work"): the viewer's open issues, the latest changes in their
// teams, the agent leases, the latest docs and the team list, all read from the replica in one pass.
// Nothing here asks the server: the replica already holds every scope the viewer can read, and the
// snapshot keeps only what Home draws (the viewer's issues, the ten newest, the leased ones, the
// five newest docs), so a large team does not grow it.
import { useEffect, useMemo, useRef, useState } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { docKey } from "@rumik/domain/docs";
import {
  isOpenSprint,
  resolveTeamZone,
  sprintLabel,
  sprintState,
  teamToday,
} from "@rumik/domain/sprints";
import {
  daysBetween,
  leaseMinutesLeft,
  leasesFromRows,
  resolveTimeZone,
} from "@rumik/domain/views";
import type { StatusCategory } from "@rumik/domain/views";
import { STATUS_CATEGORIES } from "@rumik/domain/views";
import { docRowOf } from "./docs";
import { useReplicaSnapshot } from "./hooks";
import { issueKeyOf } from "./issue-key";
import { useClock } from "./use-clock";

/** How many rows "Recently updated" and "Recent docs" show. */
export const HOME_RECENT_ISSUES = 10;
export const HOME_RECENT_DOCS = 5;

type HomeSnapshotIssue = {
  id: string;
  teamId: string;
  statusId: string;
  priority: number;
  labelIds: string[];
  assigneeMemberId: string | null;
  createdByMemberId: string | null;
  sprintId: string | null;
  title: string;
  key: string | null;
  unsynced: boolean;
  updatedAt: number;
};

/** A team's sprint with the progress of its issues, as the snapshot keeps it. */
type HomeSnapshotSprint = {
  id: string;
  teamId: string;
  number: number;
  name: string | null;
  startsOn: string;
  endsOn: string;
  closingAt: number | null;
  closedAt: number | null;
  /** The zone the sprint's dates are read in (the team's, else the workspace's). */
  zone: string;
  /** Live issues in the sprint, canceled ones not counted. */
  total: number;
  /** Of `total`, the completed ones. */
  done: number;
};

type HomeSnapshotStatus = { id: string; name: string; category: StatusCategory; position: number };

type HomeSnapshotDoc = {
  id: string;
  number: number;
  title: string;
  scopeKey: string;
  updatedAt: number;
};

type HomeSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      memberId: string;
      memberName: string;
      workspaceTimezone: string | null;
      prefsTimezone: string | null;
      teams: { id: string; key: string; name: string; open: number }[];
      statuses: HomeSnapshotStatus[];
      labels: { id: string; name: string; color: string }[];
      memberNames: Record<string, string>;
      mine: HomeSnapshotIssue[];
      /** Open issues the viewer created. */
      created: HomeSnapshotIssue[];
      sprints: HomeSnapshotSprint[];
      /** The viewer's newest private drafts (docs in the `user:` scope). */
      drafts: HomeSnapshotDoc[];
      recent: HomeSnapshotIssue[];
      leased: HomeSnapshotIssue[];
      leaseRows: { issueId: unknown; holder: unknown }[];
      docs: HomeSnapshotDoc[];
    };

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const optStr = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
/** The member id of a row's `createdBy` actor; `null` for an agent, the system or no actor. */
const createdByMember = (value: unknown): string | null => {
  const actor = value as { kind?: unknown; id?: unknown } | null | undefined;
  return actor?.kind === "member" && typeof actor.id === "string" ? actor.id : null;
};
const isCategory = (value: unknown): value is StatusCategory =>
  (STATUS_CATEGORIES as readonly unknown[]).includes(value);
const isClosed = (category: StatusCategory | undefined) =>
  category === "completed" || category === "canceled";

/** Newest first; the id breaks a tie so two equal stamps never swap between reads. */
const byUpdated = (a: { updatedAt: number; id: string }, b: { updatedAt: number; id: string }) =>
  b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1);

const HOME_TABLES = [
  "$access",
  "$cursors",
  "workspaces",
  "memberPrefs",
  "teams",
  "members",
  "statuses",
  "labels",
  "issues",
  "issueLeases",
  "docs",
  "sprints",
] as const;

/** How many private drafts the Home block lists. */
export const HOME_DRAFTS = 5;

/**
 * Reads everything Home needs in one pass. It says `syncing` until the `ws`, `user:` and every
 * team scope have a cursor: before that, an empty block cannot be told from one not downloaded yet.
 */
export async function readHomeSnapshot(store: ILocalStore): Promise<HomeSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { state: "syncing" };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return { state: "syncing" };
  // A team whose issues are still downloading would draw as an empty block: wait for it as well.
  const teamScopes = access.scopes.filter((scope) => scope.startsWith("team:"));
  if (!teamScopes.every(isReady)) return { state: "syncing" };
  const memberId = userScope.slice("user:".length);

  const [workspaces, teamRows, memberRows, wsLabels, prefs, wsDocs, userDocs] = await Promise.all([
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
    store.listRows("members", { scopeKey: "ws" }),
    store.listRows("labels", { scopeKey: "ws" }),
    store.getRow("memberPrefs", memberId),
    store.listRows("docs", { scopeKey: "ws" }),
    store.listRows("docs", { scopeKey: userScope }),
  ]);
  const workspace = workspaces[0];
  const warmTeamIds = access.scopes
    .filter((scope) => scope.startsWith("team:"))
    .map((scope) => scope.slice("team:".length));
  const liveTeams = teamRows.filter(
    (row) => warmTeamIds.includes(row.id) && row.data.archivedAt === undefined,
  );

  const memberNames: Record<string, string> = {};
  for (const row of memberRows) memberNames[row.id] = str(row.data.displayName);

  const statuses: HomeSnapshotStatus[] = [];
  const labels = wsLabels
    .filter((row) => row.data.archivedAt === undefined)
    .map((row) => ({ id: row.id, name: str(row.data.name), color: str(row.data.color) }));
  const teams: { id: string; key: string; name: string; open: number }[] = [];
  const mine: HomeSnapshotIssue[] = [];
  const created: HomeSnapshotIssue[] = [];
  const sprints: HomeSnapshotSprint[] = [];
  const everyIssue: HomeSnapshotIssue[] = [];
  const leaseRows: { issueId: unknown; holder: unknown }[] = [];
  const docRows = [...wsDocs, ...userDocs];

  for (const team of liveTeams) {
    const scopeKey = `team:${team.id}`;
    const [statusRows, issueRows, leases, teamLabels, teamDocs, sprintRows] = await Promise.all([
      store.listRows("statuses", { scopeKey }),
      store.listRows("issues", { scopeKey }),
      store.listRows("issueLeases", { scopeKey }),
      store.listRows("labels", { scopeKey }),
      store.listRows("docs", { scopeKey }),
      store.listRows("sprints", { scopeKey }),
    ]);
    const categoryOf = new Map<string, StatusCategory>();
    for (const row of statusRows) {
      const category = isCategory(row.data.category) ? row.data.category : "backlog";
      categoryOf.set(row.id, category);
      statuses.push({
        id: row.id,
        name: str(row.data.name),
        category,
        position: typeof row.data.position === "number" ? row.data.position : 0,
      });
    }
    for (const row of teamLabels) {
      if (row.data.archivedAt !== undefined) continue;
      labels.push({ id: row.id, name: str(row.data.name), color: str(row.data.color) });
    }
    docRows.push(...teamDocs);

    let open = 0;
    const progress = new Map<string, { total: number; done: number }>();
    for (const row of issueRows) {
      const { data } = row;
      if (data.archivedAt !== undefined) continue;
      const issue: HomeSnapshotIssue = {
        id: row.id,
        teamId: team.id,
        statusId: str(data.statusId),
        priority: typeof data.priority === "number" ? data.priority : 0,
        labelIds: Array.isArray(data.labelIds) ? (data.labelIds as string[]) : [],
        assigneeMemberId: optStr(data.assigneeMemberId),
        createdByMemberId: createdByMember(data.createdBy),
        sprintId: optStr(data.sprintId),
        title: str(data.title),
        key: issueKeyOf(row, workspace),
        // A create the server has not numbered yet: the row shows "Not synced yet".
        unsynced: typeof data.number !== "number",
        updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
      };
      if (!isClosed(categoryOf.get(issue.statusId))) open += 1;
      const category = categoryOf.get(issue.statusId);
      if (issue.assigneeMemberId === memberId && !isClosed(category)) mine.push(issue);
      if (issue.createdByMemberId === memberId && !isClosed(category)) created.push(issue);
      if (issue.sprintId !== null && category !== "canceled") {
        const entry = progress.get(issue.sprintId) ?? { total: 0, done: 0 };
        entry.total += 1;
        if (category === "completed") entry.done += 1;
        progress.set(issue.sprintId, entry);
      }
      everyIssue.push(issue);
    }
    const zone = resolveTeamZone(optStr(team.data.timezone), optStr(workspace?.data.timezone));
    for (const row of sprintRows) {
      const { data } = row;
      if (data.archivedAt != null) continue;
      if (typeof data.startsOn !== "string" || typeof data.endsOn !== "string") continue;
      const entry = progress.get(row.id);
      sprints.push({
        id: row.id,
        teamId: team.id,
        number: typeof data.number === "number" ? data.number : 0,
        name: optStr(data.name),
        startsOn: data.startsOn,
        endsOn: data.endsOn,
        closingAt: typeof data.closingAt === "number" ? data.closingAt : null,
        closedAt: typeof data.closedAt === "number" ? data.closedAt : null,
        zone,
        total: entry?.total ?? 0,
        done: entry?.done ?? 0,
      });
    }
    teams.push({ id: team.id, key: str(team.data.key), name: str(team.data.name), open });
    for (const lease of leases) {
      leaseRows.push({ issueId: lease.data.issueId, holder: lease.data.holder });
    }
  }

  // Only the issues Home draws leave this function: the ten newest, and the ones an agent holds.
  const leasedIds = new Set(
    leaseRows.flatMap((row) =>
      typeof row.issueId === "string" && typeof row.holder === "object" && row.holder !== null
        ? [row.issueId]
        : [],
    ),
  );
  const sorted = [...everyIssue].sort(byUpdated);
  const recent = sorted.slice(0, HOME_RECENT_ISSUES);
  const leased = sorted.filter((issue) => leasedIds.has(issue.id));

  const liveDocs = docRows
    .map(docRowOf)
    .filter((doc) => doc.archivedAt === undefined)
    .map((doc) => ({
      id: doc.id,
      number: doc.number,
      title: doc.title,
      scopeKey: doc.scopeKey,
      updatedAt: doc.updatedAt ?? 0,
    }))
    .sort(byUpdated);
  const docs = liveDocs.slice(0, HOME_RECENT_DOCS);
  const drafts = liveDocs.filter((doc) => doc.scopeKey === userScope).slice(0, HOME_DRAFTS);

  return {
    state: "ready",
    memberId,
    memberName: memberNames[memberId] ?? "",
    workspaceTimezone: optStr(workspace?.data.timezone),
    prefsTimezone: optStr(prefs?.data.timezone),
    teams: teams.sort((a, b) => a.name.localeCompare(b.name)),
    statuses,
    labels,
    memberNames,
    mine,
    created,
    sprints,
    drafts,
    recent,
    leased,
    leaseRows,
    docs,
  };
}

/** An issue row of Home, with its status, team and labels resolved. */
export type HomeIssue = {
  id: string;
  /** `RMK-12`; `null` for a create the server has not numbered (the row shows "Not synced yet"). */
  key: string | null;
  unsynced: boolean;
  title: string;
  priority: number;
  teamKey: string;
  statusName: string;
  statusCategory: StatusCategory;
  labels: { name: string; color: string }[];
  assigneeName: string | null;
  updatedAt: number;
  lease: { agentName: string; expiresAt: number; runUrl?: string } | null;
};

export type HomeStatusGroup = {
  id: string;
  name: string;
  category: StatusCategory;
  items: HomeIssue[];
};

export type HomeDoc = {
  id: string;
  /** `DOC-11`, or `DRAFT` for a private draft that has no number yet. */
  key: string;
  title: string;
  /** `team:WEB` docs live in `teamKey`; workspace docs and private drafts open from the workspace. */
  teamKey: string | null;
  origin: "team" | "workspace" | "draft";
  updatedAt: number;
};

/** A team's running sprint with how far along it is, for Home's sprint card. */
export type HomeSprintCard = {
  id: string;
  teamId: string;
  teamKey: string;
  teamName: string;
  /** `Sprint 12`, or `Sprint 12: Hardening`. */
  label: string;
  startsOn: string;
  endsOn: string;
  /** Whole days left, counting today; 1 on the last day. */
  daysLeft: number;
  /** Issues in the sprint, canceled ones not counted. */
  total: number;
  done: number;
};

export type Home =
  | { state: "syncing" }
  | {
      state: "ready";
      memberName: string;
      today: string;
      zone: string;
      nowMs: number;
      /** The viewer's open issues, grouped by status (started first, backlog last). */
      assigned: HomeStatusGroup[];
      assignedCount: number;
      /** The viewer's open issues that sit in a running sprint, grouped like `assigned`. */
      inSprints: HomeStatusGroup[];
      inSprintsCount: number;
      /** Open issues the viewer created, grouped like `assigned`. */
      created: HomeStatusGroup[];
      createdCount: number;
      /** The viewer's newest private drafts. */
      drafts: HomeDoc[];
      /** One card per team that has a running sprint, in team order. */
      sprintCards: HomeSprintCard[];
      recent: HomeIssue[];
      /** Unexpired leases only: the block hides itself when empty. */
      leases: HomeIssue[];
      docs: HomeDoc[];
      teams: { id: string; key: string; name: string; open: number }[];
    };

const SYNCING: Home = { state: "syncing" };

/** The order of the status groups: what is being worked on comes before what waits. */
const CATEGORY_RANK: Record<StatusCategory, number> = {
  started: 0,
  review: 1,
  unstarted: 2,
  backlog: 3,
  completed: 4,
  canceled: 5,
};

/** "now", "6m", "3h", "2d", then "Dec 4": the age of a row, never a full date for fresh rows. */
export function formatAgo(
  updatedAt: number,
  nowMs: number,
  words: { now: string } = { now: "now" },
  locale = "en-US",
): string {
  if (updatedAt <= 0) return "";
  const ms = Math.max(0, nowMs - updatedAt);
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return words.now;
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d`;
  return new Date(updatedAt).toLocaleDateString(locale, { month: "short", day: "numeric" });
}

/**
 * The current time, moved every minute. Home's relative times ("6m") and its greeting follow it:
 * the replica does not re-read when only time passes, so `Home.nowMs` alone would stay frozen.
 */
export function useMinuteNow({ enabled = true }: { enabled?: boolean } = {}): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Re-enabled after a pause, the stored time is stale; on the first mount it is not.
  const paused = useRef(!enabled);
  useEffect(() => {
    if (!enabled) {
      paused.current = true;
      return;
    }
    if (paused.current) {
      paused.current = false;
      setNowMs(Date.now());
    }
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, [enabled]);
  return nowMs;
}

/** The viewer's Home: open issues by status, latest changes, live leases, latest docs, teams. */
export function useHome(unknownStatus = "Unknown"): Home {
  const snapshot = useReplicaSnapshot("home", readHomeSnapshot, HOME_TABLES);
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
  // A sprint turns over at midnight in its own team's zone, which the viewer's clock does not mark.
  const minuteNow = useMinuteNow();

  return useMemo<Home>(() => {
    if (ready === null) return SYNCING;
    const leases = leasesFromRows(ready.leaseRows, clock.nowMs);
    const statusById = new Map(ready.statuses.map((status) => [status.id, status]));
    const teamById = new Map(ready.teams.map((team) => [team.id, team]));
    const labelById = new Map(ready.labels.map((label) => [label.id, label]));

    const resolve = (issue: HomeSnapshotIssue): HomeIssue => {
      const lease = leases.get(issue.id);
      const minutesLeft =
        lease === undefined ? null : leaseMinutesLeft(lease.expiresAt, clock.nowMs);
      const status = statusById.get(issue.statusId);
      return {
        id: issue.id,
        key: issue.key,
        unsynced: issue.unsynced,
        title: issue.title,
        priority: issue.priority,
        teamKey: teamById.get(issue.teamId)?.key ?? "",
        statusName: status?.name ?? unknownStatus,
        statusCategory: status?.category ?? "backlog",
        labels: issue.labelIds.flatMap((id) => {
          const label = labelById.get(id);
          return label === undefined ? [] : [{ name: label.name, color: label.color }];
        }),
        assigneeName:
          issue.assigneeMemberId === null
            ? null
            : (ready.memberNames[issue.assigneeMemberId] ?? null),
        updatedAt: issue.updatedAt,
        lease:
          lease === undefined || minutesLeft === null
            ? null
            : {
                agentName: lease.agentName,
                expiresAt: lease.expiresAt,
                ...(lease.runUrl === undefined ? {} : { runUrl: lease.runUrl }),
              },
      };
    };

    // One group per status name and category: two teams that both have "In Progress" share a group.
    const groupIssues = (list: readonly HomeSnapshotIssue[]): HomeStatusGroup[] => {
      const groups = new Map<string, HomeStatusGroup & { position: number }>();
      for (const issue of [...list].sort(byUpdated)) {
        const status = statusById.get(issue.statusId);
        const name = status?.name ?? unknownStatus;
        const category = status?.category ?? "backlog";
        const id = `${category}|${name}`;
        const group = groups.get(id) ?? {
          id,
          name,
          category,
          position: status?.position ?? 0,
          items: [],
        };
        group.position = Math.min(group.position, status?.position ?? 0);
        group.items.push(resolve(issue));
        groups.set(id, group);
      }
      return [...groups.values()]
        .sort(
          (a, b) =>
            CATEGORY_RANK[a.category] - CATEGORY_RANK[b.category] ||
            a.position - b.position ||
            a.name.localeCompare(b.name),
        )
        .map(({ position: _position, ...group }) => group);
    };
    const assigned = groupIssues(ready.mine);

    // A running sprint: open and inside its dates in its own team's zone. A team has at most one.
    const running = ready.sprints.filter(
      (sprint) =>
        isOpenSprint(sprint) && sprintState(sprint, teamToday(minuteNow, sprint.zone)) === "active",
    );
    const runningIds = new Set(running.map((sprint) => sprint.id));
    const inSprint = ready.mine.filter(
      (issue) => issue.sprintId !== null && runningIds.has(issue.sprintId),
    );
    const sprintCards = ready.teams.flatMap((team): HomeSprintCard[] => {
      const sprint = running.find((entry) => entry.teamId === team.id);
      if (sprint === undefined) return [];
      return [
        {
          id: sprint.id,
          teamId: team.id,
          teamKey: team.key,
          teamName: team.name,
          label: sprintLabel(sprint),
          startsOn: sprint.startsOn,
          endsOn: sprint.endsOn,
          daysLeft: daysBetween(teamToday(minuteNow, sprint.zone), sprint.endsOn) + 1,
          total: sprint.total,
          done: sprint.done,
        },
      ];
    });

    const docOf = (doc: HomeSnapshotDoc): HomeDoc => {
      const teamId = doc.scopeKey.startsWith("team:") ? doc.scopeKey.slice("team:".length) : null;
      const team = teamId === null ? undefined : teamById.get(teamId);
      return {
        id: doc.id,
        key: doc.number > 0 ? docKey(doc.number) : "DRAFT",
        title: doc.title,
        teamKey: team?.key ?? null,
        origin: team !== undefined ? "team" : doc.scopeKey === "ws" ? "workspace" : "draft",
        updatedAt: doc.updatedAt,
      };
    };
    const docs = ready.docs.map(docOf);

    return {
      state: "ready",
      memberName: ready.memberName,
      today: clock.today,
      zone,
      nowMs: clock.nowMs,
      assigned,
      assignedCount: ready.mine.length,
      inSprints: groupIssues(inSprint),
      inSprintsCount: inSprint.length,
      created: groupIssues(ready.created),
      createdCount: ready.created.length,
      drafts: ready.drafts.map(docOf),
      sprintCards,
      recent: ready.recent.map(resolve),
      leases: ready.leased.map(resolve).filter((issue) => issue.lease !== null),
      docs,
      teams: ready.teams,
    };
  }, [ready, clock, zone, minuteNow, unknownStatus]);
}
