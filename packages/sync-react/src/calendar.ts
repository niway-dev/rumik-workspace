// The Calendar: one lane per team the member belongs to, each with that team's sprints. Every row
// is already on the device (`sprints` is a team-scope synced table), so the Calendar reads the
// replica only: it draws offline, and a team whose scope was revoked simply stops being a lane.
// Writes (close, start now) are direct online mutations the app makes itself, as on the Sprints
// screen.
import { useMemo } from "react";
import { resolveTeamZone, teamToday } from "@rumik/domain/sprints";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";
import { useMinuteNow } from "./home";
import { ROSTER_TABLES, readRoster } from "./roster";
import { toSprintItems, type SprintItem } from "./sprints";

/** What one team's lane reads from the replica. */
export type CalendarSnapshotTeam = {
  id: string;
  key: string;
  name: string;
  timezone: string | null;
  /** The viewer leads the team. */
  lead: boolean;
  /** The team's scope has a cursor: an empty `sprints` list means no sprint exists. */
  ready: boolean;
  sprints: LocalRow[];
  issues: LocalRow[];
  statuses: LocalRow[];
};

export type CalendarSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      /** The viewer is an owner or an admin of the workspace. */
      admin: boolean;
      workspaceTimezone: string | null;
      teams: CalendarSnapshotTeam[];
    };

export type CalendarLane = {
  teamId: string;
  teamKey: string;
  teamName: string;
  /** The team's sprints are downloaded: an empty `sprints` means none is planned. */
  ready: boolean;
  /** The IANA zone the team's sprints start and end in. */
  zone: string;
  /** Today's civil date in that zone. */
  today: string;
  /** A lead of the team or an admin: may close and start its sprints. */
  canManage: boolean;
  sprints: SprintItem[];
};

export type Calendar = { state: "syncing" } | { state: "ready"; lanes: CalendarLane[] };

const CALENDAR_TABLES = [...ROSTER_TABLES, "workspaces", "sprints", "issues", "statuses"] as const;

const optStr = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;

/**
 * Reads every team the member belongs to: a team whose scope the server granted. An admin who is
 * not in a team has no scope for it, so it has no lane (and no replica to read).
 */
export async function readCalendarSnapshot(store: ILocalStore): Promise<CalendarSnapshot> {
  const roster = await readRoster(store);
  if (roster === null) return { state: "syncing" };
  const [access, cursors, workspaces, teamRows] = await Promise.all([
    store.getAccessState(),
    store.getCursors(),
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
  ]);
  const warm = new Set((access?.scopes ?? []).filter((scope) => scope.startsWith("team:")));
  const viewer = roster.members.find((member) => member.id === roster.viewerId);
  const teams: CalendarSnapshotTeam[] = [];
  for (const team of roster.teams) {
    const scopeKey = `team:${team.id}`;
    if (!warm.has(scopeKey)) continue;
    const ready = cursors[scopeKey] !== undefined;
    const [sprints, issues, statuses] = ready
      ? await Promise.all([
          store.listRows("sprints", { scopeKey }),
          store.listRows("issues", { scopeKey }),
          store.listRows("statuses", { scopeKey }),
        ])
      : [[], [], []];
    teams.push({
      id: team.id,
      key: team.key,
      name: team.name,
      timezone: optStr(teamRows.find((row) => row.id === team.id)?.data.timezone),
      lead: roster.entries.some(
        (entry) =>
          entry.teamId === team.id && entry.memberId === roster.viewerId && entry.role === "lead",
      ),
      ready,
      sprints,
      issues,
      statuses,
    });
  }
  teams.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return {
    state: "ready",
    admin: viewer?.role === "owner" || viewer?.role === "admin",
    workspaceTimezone: optStr(workspaces[0]?.data.timezone),
    teams,
  };
}

/**
 * Pure: the lanes at `nowMs`. Each lane judges its own sprints on its own team's civil date, so a
 * sprint turns over at the team's midnight and not at the viewer's.
 */
export function buildCalendar(snapshot: CalendarSnapshot, nowMs: number): Calendar {
  if (snapshot.state === "syncing") return { state: "syncing" };
  return {
    state: "ready",
    lanes: snapshot.teams.map((team) => {
      const zone = resolveTeamZone(team.timezone, snapshot.workspaceTimezone);
      const today = teamToday(nowMs, zone);
      return {
        teamId: team.id,
        teamKey: team.key,
        teamName: team.name,
        ready: team.ready,
        zone,
        today,
        canManage: snapshot.admin || team.lead,
        sprints: team.ready ? toSprintItems(team.sprints, team.issues, today, team.statuses) : [],
      };
    }),
  };
}

const NO_TABLES: readonly string[] = [];
const readNothing = async (): Promise<undefined> => undefined;

/**
 * The member's teams as lanes of sprints, read from the replica and moved on every minute.
 * `enabled: false` reads nothing and stays `syncing`: an always-mounted shell passes it outside the
 * Calendar, so a write to any team's issues does not re-read every team's issues on every screen.
 */
export function useCalendar({ enabled = true }: { enabled?: boolean } = {}): Calendar {
  const snapshot = useReplicaSnapshot(
    enabled ? "calendar" : "calendar-off",
    enabled ? readCalendarSnapshot : readNothing,
    enabled ? CALENDAR_TABLES : NO_TABLES,
  );
  // A sprint turns over at midnight in its own team's zone, which the viewer's clock does not mark.
  const nowMs = useMinuteNow({ enabled });
  return useMemo(
    () => (snapshot === undefined ? { state: "syncing" } : buildCalendar(snapshot, nowMs)),
    [snapshot, nowMs],
  );
}
