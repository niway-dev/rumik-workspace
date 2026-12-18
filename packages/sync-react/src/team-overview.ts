// The data of a Team overview page. The roster, the lead and the agents are open to every member;
// the counts and doc titles come from the replica and only for a team the viewer belongs to (its
// scope is warm there). A non-member sees no count and no title, and an admin outside the team is
// told to join to load its work: the replica holds nothing of it, and a zero would read as "empty".
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { OPEN_STATUS_CATEGORIES } from "@rumik/domain/views";
import type { StatusCategory } from "@rumik/domain/views";
import { useReplicaSnapshot } from "./hooks";
import { ROSTER_TABLES, readRoster } from "./roster";
import type { MemberRole, Roster, TeamRole } from "./roster";
import type { AgentsSource } from "./workspace-directory";

/** A grant of one of the team's docs to another team, from `docGrants:listDocGrants` (online only). */
export type SharedOutGrant = { docId: string; granteeTeamId: string; role: "view" | "edit" };

/**
 * Which of the three views the page draws: a member, a non-member (roster only) or an admin
 * outside the team (roster plus "Join to load its work here").
 */
export type TeamOverviewView = "member" | "non-member" | "admin-outside";

export type TeamOverviewWork =
  | { state: "hidden" }
  | { state: "loading" }
  | {
      state: "ready";
      openIssues: number;
      docs: number;
      /** Docs other teams lend to this one, from the replica's grant shells. */
      sharedIn: {
        grantId: string;
        docId: string;
        title: string;
        fromTeamKey: string;
        role: "view" | "edit";
      }[];
      /** Docs of this team lent out, from `listDocGrants`; `null` offline. */
      sharedOut:
        | { docId: string; title: string; toTeamKey: string; role: "view" | "edit" }[]
        | null;
      /** The ids of this team's docs: the app asks `listDocGrants` for each when online. */
      docIds: string[];
    };

export type TeamOverview =
  | { state: "syncing" }
  | { state: "missing" }
  | {
      state: "ready";
      team: { id: string; key: string; name: string; description: string | null };
      view: TeamOverviewView;
      viewer: {
        memberId: string;
        role: MemberRole;
        isAdmin: boolean;
        isMember: boolean;
        isLead: boolean;
      };
      leads: { id: string; displayName: string }[];
      /** Active members only. */
      members: { id: string; displayName: string; role: TeamRole; isYou: boolean }[];
      agentsState: "ready" | "unavailable";
      /** Agents whose effective teams include this team, under their delegator. */
      agents: { id: string; name: string; delegatorName: string }[];
      work: TeamOverviewWork;
    };

type TeamSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      roster: Roster;
      /** The team scopes the viewer holds, and which of them have a cursor. */
      warm: Set<string>;
      ready: Set<string>;
      work: Record<
        string,
        {
          statuses: { id: string; category: StatusCategory }[];
          issues: { statusId: string }[];
          docs: { id: string; title: string }[];
        }
      >;
      grants: {
        id: string;
        scopeKey: string;
        docId: string;
        sourceTeamId: string;
        granteeTeamId: string;
        role: "view" | "edit";
        docTitle: string;
      }[];
    };

const TEAM_TABLES = [...ROSTER_TABLES, "statuses", "issues", "docs", "docGrants"] as const;

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" ? value : fallback;
const isCategory = (value: unknown): value is StatusCategory =>
  (OPEN_STATUS_CATEGORIES as readonly unknown[]).includes(value) ||
  value === "completed" ||
  value === "canceled";

/** Reads the work of every team the viewer holds; a team the replica lacks is never read. */
export async function readTeamSnapshot(store: ILocalStore): Promise<TeamSnapshot> {
  const roster = await readRoster(store);
  if (roster === null) return { state: "syncing" };
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  const scopes = access?.scopes ?? [];
  const warm = new Set(scopes.filter((scope) => scope.startsWith("team:")));
  const ready = new Set([...warm].filter((scope) => cursors[scope] !== undefined));
  const work: Extract<TeamSnapshot, { state: "ready" }>["work"] = {};
  const grants: Extract<TeamSnapshot, { state: "ready" }>["grants"] = [];
  for (const scopeKey of ready) {
    const [statusRows, issueRows, docRows, grantRows] = await Promise.all([
      store.listRows("statuses", { scopeKey }),
      store.listRows("issues", { scopeKey }),
      store.listRows("docs", { scopeKey }),
      store.listRows("docGrants", { scopeKey }),
    ]);
    work[scopeKey] = {
      statuses: statusRows.flatMap((row) =>
        isCategory(row.data.category) ? [{ id: row.id, category: row.data.category }] : [],
      ),
      issues: issueRows
        .filter((row) => row.data.archivedAt === undefined)
        .map((row) => ({ statusId: str(row.data.statusId) })),
      docs: docRows
        .filter((row) => row.data.archivedAt === undefined)
        .map((row) => ({ id: row.id, title: str(row.data.title) })),
    };
    for (const row of grantRows) {
      if (row.data.archivedAt !== undefined) continue;
      grants.push({
        id: row.id,
        scopeKey,
        docId: str(row.data.docId),
        sourceTeamId: str(row.data.sourceTeamId),
        granteeTeamId: str(row.data.granteeTeamId),
        role: row.data.role === "edit" ? "edit" : "view",
        docTitle: str(row.data.docTitle),
      });
    }
  }
  return { state: "ready", roster, warm, ready, work, grants };
}

/** Pure: the page model from the replica snapshot, the server's agent list and the sharing list. */
export function buildTeamOverview(
  snapshot: Extract<TeamSnapshot, { state: "ready" }>,
  target: { teamId?: string; teamKey?: string },
  agents: AgentsSource,
  sharedOut: readonly SharedOutGrant[] | undefined,
): TeamOverview {
  const { roster } = snapshot;
  const team = roster.teams.find((entry) =>
    target.teamId !== undefined ? entry.id === target.teamId : entry.key === target.teamKey,
  );
  if (team === undefined) return { state: "missing" };

  const viewerRow = roster.members.find((member) => member.id === roster.viewerId);
  const role: MemberRole = viewerRow?.role ?? "member";
  const isAdmin = role === "owner" || role === "admin";
  const active = new Map(
    roster.members.filter((member) => member.status === "active").map((m) => [m.id, m]),
  );
  const entries = roster.entries.filter(
    (entry) => entry.teamId === team.id && active.has(entry.memberId),
  );
  const mine = entries.find((entry) => entry.memberId === roster.viewerId);
  const isMember = mine !== undefined;
  const view: TeamOverviewView = isMember ? "member" : isAdmin ? "admin-outside" : "non-member";
  const members = entries
    .map((entry) => ({
      id: entry.memberId,
      displayName: active.get(entry.memberId)?.displayName ?? "",
      role: entry.role,
      isYou: entry.memberId === roster.viewerId,
    }))
    .sort(
      (a, b) =>
        Number(b.role === "lead") - Number(a.role === "lead") ||
        a.displayName.localeCompare(b.displayName),
    );

  const scope = `team:${team.id}`;
  let work: TeamOverviewWork = { state: "hidden" };
  if (isMember) {
    const data = snapshot.work[scope];
    if (data === undefined) work = { state: "loading" };
    else {
      const open = new Set(
        data.statuses
          .filter((status) =>
            (OPEN_STATUS_CATEGORIES as readonly string[]).includes(status.category),
          )
          .map((status) => status.id),
      );
      const titles = new Map(data.docs.map((doc) => [doc.id, doc.title]));
      const keyOf = (id: string) => roster.teams.find((entry) => entry.id === id)?.key ?? "";
      work = {
        state: "ready",
        openIssues: data.issues.filter((issue) => open.has(issue.statusId)).length,
        docs: data.docs.length,
        sharedIn: snapshot.grants
          .filter((grant) => grant.scopeKey === scope && grant.granteeTeamId === team.id)
          .map((grant) => ({
            grantId: grant.id,
            docId: grant.docId,
            title: grant.docTitle,
            fromTeamKey: keyOf(grant.sourceTeamId),
            role: grant.role,
          })),
        sharedOut:
          sharedOut === undefined
            ? null
            : sharedOut
                .filter((grant) => titles.has(grant.docId))
                .map((grant) => ({
                  docId: grant.docId,
                  title: titles.get(grant.docId) ?? "",
                  toTeamKey: keyOf(grant.granteeTeamId),
                  role: grant.role,
                })),
        docIds: data.docs.map((doc) => doc.id),
      };
    }
  }

  return {
    state: "ready",
    team,
    view,
    viewer: {
      memberId: roster.viewerId,
      role,
      isAdmin,
      isMember,
      isLead: mine?.role === "lead",
    },
    leads: members.filter((member) => member.role === "lead"),
    members,
    agentsState: agents === undefined ? "unavailable" : "ready",
    agents: (agents ?? [])
      .filter((agent) => agent.teamIds.includes(team.id) && active.has(agent.delegatingMemberId))
      .map((agent) => ({
        id: agent.id,
        name: agent.name,
        delegatorName: active.get(agent.delegatingMemberId)?.displayName ?? "",
      })),
    work,
  };
}

const SYNCING: TeamOverview = { state: "syncing" };

/**
 * One team's overview, by id (desktop) or by key (web route). `agents` is the result of
 * `agents:listWorkspaceAgents` and `sharedOut` the grants of the team's docs from
 * `docGrants:listDocGrants` (both `undefined` offline).
 */
export function useTeamOverview(
  target: { teamId?: string; teamKey?: string },
  options: { agents: AgentsSource; sharedOut?: readonly SharedOutGrant[] | undefined },
): TeamOverview {
  const snapshot = useReplicaSnapshot("team-overview", readTeamSnapshot, TEAM_TABLES);
  const { teamId, teamKey } = target;
  const { agents, sharedOut } = options;
  return useMemo<TeamOverview>(
    () =>
      snapshot === undefined || snapshot.state !== "ready"
        ? SYNCING
        : buildTeamOverview(
            snapshot,
            {
              ...(teamId === undefined ? {} : { teamId }),
              ...(teamKey === undefined ? {} : { teamKey }),
            },
            agents,
            sharedOut,
          ),
    [snapshot, teamId, teamKey, agents, sharedOut],
  );
}
