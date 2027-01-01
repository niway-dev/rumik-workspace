// The shared reading of the workspace roster from the replica: members, teams and `teamMembers`
// rows all live in the `ws` scope, so every member's replica holds every roster (offline too) and
// the pages below never ask the server for who is where.
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";

export type MemberRole = "owner" | "admin" | "member";
export type TeamRole = "lead" | "member";

export type RosterMember = {
  id: string;
  displayName: string;
  username: string | null;
  role: MemberRole;
  /** A removed member never reaches the roster; a suspended one is kept so a page can say so. */
  status: "active" | "suspended";
};
export type RosterTeam = { id: string; key: string; name: string; description: string | null };
export type RosterEntry = { teamId: string; memberId: string; role: TeamRole };

export type Roster = {
  /** Set once the access state names the viewer's `user:` scope. */
  viewerId: string;
  members: RosterMember[];
  teams: RosterTeam[];
  /** Live `teamMembers` rows only: an archived row is a person who left. */
  entries: RosterEntry[];
};

export const ROSTER_TABLES = ["$access", "$cursors", "members", "teams", "teamMembers"] as const;

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

export const memberRoleOf = (value: unknown): MemberRole =>
  value === "owner" || value === "admin" ? value : "member";

function memberOf(row: LocalRow): RosterMember | null {
  const status = row.data.status;
  if (status !== "active" && status !== "suspended") return null;
  return {
    id: row.id,
    displayName: str(row.data.displayName, "Member"),
    username: typeof row.data.username === "string" ? row.data.username : null,
    role: memberRoleOf(row.data.role),
    status,
  };
}

/** `null` until the access state names the viewer and `ws` has a cursor: an empty roster is not "not downloaded yet". */
export async function readRoster(store: ILocalStore): Promise<Roster | null> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return null;
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  if (userScope === undefined || !access.scopes.includes("ws") || cursors.ws === undefined) {
    return null;
  }
  const [memberRows, teamRows, entryRows] = await Promise.all([
    store.listRows("members", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
    store.listRows("teamMembers", { scopeKey: "ws" }),
  ]);
  const members = memberRows.flatMap((row) => {
    const member = memberOf(row);
    return member === null ? [] : [member];
  });
  const teams = teamRows
    .filter((row) => row.data.archivedAt === undefined)
    .map((row) => ({
      id: row.id,
      key: str(row.data.key),
      name: str(row.data.name),
      description: str(row.data.description) === "" ? null : str(row.data.description),
    }));
  const liveTeamIds = new Set(teams.map((team) => team.id));
  const memberIds = new Set(members.map((member) => member.id));
  const entries = entryRows
    // A row of an archived team, of a removed member or one archived itself never counts.
    .filter(
      (row) =>
        row.data.archivedAt === undefined &&
        liveTeamIds.has(str(row.data.teamId)) &&
        memberIds.has(str(row.data.memberId)),
    )
    .map((row) => ({
      teamId: str(row.data.teamId),
      memberId: str(row.data.memberId),
      role: row.data.role === "lead" ? ("lead" as const) : ("member" as const),
    }));
  return { viewerId: userScope.slice("user:".length), members, teams, entries };
}
