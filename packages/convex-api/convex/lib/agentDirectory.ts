import type { DatabaseReader } from "../_generated/server";

/**
 * One live agent as every active member may see it. Nothing of its keys leaves: no key id, prefix,
 * hash, scopes, `personalScope`, expiry or last use.
 */
export type AgentDirectoryEntry = {
  id: string;
  name: string;
  status: "active";
  delegatingMemberId: string;
  /** The teams the agent can act in now (see `effectiveTeamIds`), sorted. */
  teamIds: string[];
};

/**
 * The teams one key reaches: the delegator's live team memberships, cut down to the key's `teamIds`
 * when it has some (all of them when it has none). `computeAgentAccess` applies the same rule.
 */
export function effectiveTeamIds(
  memberTeamIds: Iterable<string>,
  keyTeamIds: readonly string[] | undefined,
): string[] {
  const allowed = keyTeamIds === undefined ? null : new Set(keyTeamIds);
  return [...memberTeamIds].filter((id) => allowed === null || allowed.has(id));
}

/**
 * The one narrow reader of `agents` and `agentKeys` for the workspace directory. It runs over the
 * raw database because the `agents` policy (delegator only) and `agentKeys` (server only) hide
 * these rows from the guarded reader, and it returns only `AgentDirectoryEntry`: an archived agent
 * and the agents of a delegator who is not `active` are dropped, and a revoked or expired key adds
 * no team. Effective teams are the union over the live keys.
 */
export async function readAgentDirectory(
  db: DatabaseReader,
  workspaceId: string,
  now: number,
): Promise<AgentDirectoryEntry[]> {
  const agents = await db
    .query("agents")
    .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId))
    .collect();

  /** A delegator's live team ids, or `null` when they are not an active member of this workspace. */
  const memberships = new Map<string, string[] | null>();
  const teamsOf = async (memberId: string) => {
    const cached = memberships.get(memberId);
    if (cached !== undefined) return cached;
    const member = await db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first();
    let teamIds: string[] | null = null;
    if (member !== null && member.workspaceId === workspaceId && member.status === "active") {
      const rows = await db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId).eq("memberId", memberId))
        .collect();
      teamIds = rows.filter((row) => row.archivedAt === undefined).map((row) => row.teamId);
    }
    memberships.set(memberId, teamIds);
    return teamIds;
  };

  const entries: AgentDirectoryEntry[] = [];
  for (const agent of agents) {
    if (agent.status !== "active") continue;
    const memberTeamIds = await teamsOf(agent.delegatingMemberId);
    if (memberTeamIds === null) continue;
    const keys = await db
      .query("agentKeys")
      .withIndex("by_ws_agent", (q) => q.eq("workspaceId", workspaceId).eq("agentId", agent.id))
      .collect();
    const teamIds = new Set<string>();
    for (const key of keys) {
      if (key.revokedAt !== undefined) continue;
      if (key.expiresAt !== undefined && key.expiresAt <= now) continue;
      for (const id of effectiveTeamIds(memberTeamIds, key.teamIds)) teamIds.add(id);
    }
    entries.push({
      id: agent.id,
      name: agent.name,
      status: "active",
      delegatingMemberId: agent.delegatingMemberId,
      teamIds: [...teamIds].sort(),
    });
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
