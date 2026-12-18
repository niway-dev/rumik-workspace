// The data of the Workspace page: who is in the workspace and in which teams, each team with its
// lead and size, the counts of the four places a doc can live, and each member's agents. The
// roster and the counts come from the replica, so the page renders offline; the agents come from
// the one guarded query `agents:listWorkspaceAgents` (the app passes its result in), and a page
// without it says the agents need a connection instead of waiting.
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";
import { ROSTER_TABLES, readRoster } from "./roster";
import type { MemberRole, Roster, TeamRole } from "./roster";

/** One agent as `agents:listWorkspaceAgents` returns it: nothing of its keys. */
export type DirectoryAgent = {
  id: string;
  name: string;
  status: "active";
  delegatingMemberId: string;
  /** The teams the agent can act in now (effective teams, computed by the server). */
  teamIds: string[];
};

/** The server's answer; `undefined` while it is loading or the viewer is offline. */
export type AgentsSource = readonly DirectoryAgent[] | undefined;

export type DirectoryAgentView = { id: string; name: string; teams: { id: string; key: string }[] };

export type DirectoryMember = {
  id: string;
  displayName: string;
  role: MemberRole;
  status: "active" | "suspended";
  isYou: boolean;
  teams: { id: string; key: string; role: TeamRole }[];
  /** Under their delegator, never as members, with no role of their own. */
  agents: DirectoryAgentView[];
};

/** What the viewer can do about a team, as the page words it. */
export type TeamJoinState = "member" | "can-join" | "can-request";

export type DirectoryTeam = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  leads: { id: string; displayName: string }[];
  memberCount: number;
  join: TeamJoinState;
};

/** `null` is "not counted": a scope the replica has not downloaded yet cannot be told from an empty one. */
export type DirectoryCounts = {
  workspaceDocs: number;
  workspaceProjects: number;
  teams: number;
  privateDrafts: number | null;
  shares: number | null;
};

export type WorkspaceDirectory =
  | { state: "syncing" }
  | {
      state: "ready";
      workspace: { id: string; name: string; description: string | null };
      viewer: { memberId: string; role: MemberRole; isAdmin: boolean };
      members: DirectoryMember[];
      teams: DirectoryTeam[];
      /** `unavailable` offline: the rest of the page still renders from the replica. */
      agents: "ready" | "unavailable";
      counts: DirectoryCounts;
    };

type DirectorySnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      roster: Roster;
      workspace: { id: string; name: string; description: string | null };
      counts: DirectoryCounts;
    };

const DIRECTORY_TABLES = [...ROSTER_TABLES, "workspaces", "docs", "projects", "docGrants"] as const;

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;

export async function readDirectorySnapshot(store: ILocalStore): Promise<DirectorySnapshot> {
  const roster = await readRoster(store);
  if (roster === null) return { state: "syncing" };
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  const scopes = access?.scopes ?? [];
  const userScope = `user:${roster.viewerId}`;
  const teamScopes = scopes.filter((scope) => scope.startsWith("team:"));
  const [workspaces, wsDocs, wsProjects, userDocs] = await Promise.all([
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.listRows("docs", { scopeKey: "ws" }),
    store.listRows("projects", { scopeKey: "ws" }),
    store.listRows("docs", { scopeKey: userScope }),
  ]);
  const workspace = workspaces[0];
  const live = (rows: { data: Record<string, unknown> }[]) =>
    rows.filter((row) => row.data.archivedAt === undefined).length;

  const userReady = scopes.includes(userScope) && cursors[userScope] !== undefined;
  const teamsReady = teamScopes.every((scope) => cursors[scope] !== undefined);
  let shares: number | null = null;
  if (teamsReady) {
    const grantIds = new Set<string>();
    for (const scopeKey of teamScopes) {
      for (const row of await store.listRows("docGrants", { scopeKey })) {
        if (row.data.archivedAt === undefined) grantIds.add(row.id);
      }
    }
    shares = grantIds.size;
  }
  const description = str(workspace?.data.description);
  return {
    state: "ready",
    roster,
    workspace: {
      id: workspace?.id ?? "",
      name: str(workspace?.data.name, "Workspace"),
      description: description === "" ? null : description,
    },
    counts: {
      workspaceDocs: live(wsDocs),
      workspaceProjects: live(wsProjects),
      teams: roster.teams.length,
      privateDrafts: userReady ? live(userDocs) : null,
      shares,
    },
  };
}

const ROLE_RANK: Record<MemberRole, number> = { owner: 0, admin: 1, member: 2 };

/** Pure: the page model from the replica snapshot and the server's agent list. */
export function buildWorkspaceDirectory(
  snapshot: Extract<DirectorySnapshot, { state: "ready" }>,
  agents: AgentsSource,
): Extract<WorkspaceDirectory, { state: "ready" }> {
  const { roster, workspace, counts } = snapshot;
  const viewer = roster.members.find((member) => member.id === roster.viewerId);
  const viewerRole: MemberRole = viewer?.role ?? "member";
  const isAdmin = viewerRole === "owner" || viewerRole === "admin";
  const teamsById = new Map(roster.teams.map((team) => [team.id, team]));
  const joined = new Set(
    roster.entries.filter((entry) => entry.memberId === roster.viewerId).map((e) => e.teamId),
  );
  const nameOf = new Map(roster.members.map((member) => [member.id, member.displayName]));
  const activeIds = new Set(
    roster.members.filter((member) => member.status === "active").map((member) => member.id),
  );

  const agentViews = new Map<string, DirectoryAgentView[]>();
  for (const agent of agents ?? []) {
    const view: DirectoryAgentView = {
      id: agent.id,
      name: agent.name,
      teams: agent.teamIds.flatMap((id) => {
        const team = teamsById.get(id);
        return team === undefined ? [] : [{ id, key: team.key }];
      }),
    };
    agentViews.set(agent.delegatingMemberId, [
      ...(agentViews.get(agent.delegatingMemberId) ?? []),
      view,
    ]);
  }

  const members = roster.members
    .map<DirectoryMember>((member) => ({
      id: member.id,
      displayName: member.displayName,
      role: member.role,
      status: member.status,
      isYou: member.id === roster.viewerId,
      teams: roster.entries
        .filter((entry) => entry.memberId === member.id)
        .flatMap((entry) => {
          const team = teamsById.get(entry.teamId);
          return team === undefined ? [] : [{ id: team.id, key: team.key, role: entry.role }];
        })
        .sort((a, b) => a.key.localeCompare(b.key)),
      agents: agentViews.get(member.id) ?? [],
    }))
    .sort(
      (a, b) =>
        Number(b.isYou) - Number(a.isYou) ||
        ROLE_RANK[a.role] - ROLE_RANK[b.role] ||
        a.displayName.localeCompare(b.displayName),
    );

  const teams = roster.teams
    .map<DirectoryTeam>((team) => {
      const entries = roster.entries.filter(
        (entry) => entry.teamId === team.id && activeIds.has(entry.memberId),
      );
      return {
        id: team.id,
        key: team.key,
        name: team.name,
        description: team.description,
        leads: entries
          .filter((entry) => entry.role === "lead")
          .map((entry) => ({ id: entry.memberId, displayName: nameOf.get(entry.memberId) ?? "" })),
        memberCount: entries.length,
        join: joined.has(team.id) ? "member" : isAdmin ? "can-join" : "can-request",
      };
    })
    .sort((a, b) => a.key.localeCompare(b.key));

  return {
    state: "ready",
    workspace,
    viewer: { memberId: roster.viewerId, role: viewerRole, isAdmin },
    members,
    teams,
    agents: agents === undefined ? "unavailable" : "ready",
    counts,
  };
}

const SYNCING: WorkspaceDirectory = { state: "syncing" };

/** The Workspace page's data. `agents` is the result of `agents:listWorkspaceAgents` (undefined offline). */
export function useWorkspaceDirectory(options: { agents: AgentsSource }): WorkspaceDirectory {
  const snapshot = useReplicaSnapshot(
    "workspace-directory",
    readDirectorySnapshot,
    DIRECTORY_TABLES,
  );
  const { agents } = options;
  return useMemo<WorkspaceDirectory>(
    () =>
      snapshot === undefined || snapshot.state !== "ready"
        ? SYNCING
        : buildWorkspaceDirectory(snapshot, agents),
    [snapshot, agents],
  );
}
