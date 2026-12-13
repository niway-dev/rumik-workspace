import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";

/**
 * Governance (who has access, roles, rules, identity) is a member's act: an agent acts for its
 * delegator but never changes them. The first statement of every governance operation, before it
 * loads any row, so a refused agent learns nothing about which ids exist.
 */
export function requireMemberActor(access: Access): void {
  if (access.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
}

/**
 * An agent route needs one of the key's scopes (`read`, `drafts:write`, `publish`, `lease`). A
 * member `Access` has no key and is refused too: these routes are the agents' only.
 */
export function requireKeyScope(access: Access, scope: string): void {
  if (access.agentKey === undefined || !access.agentKey.scopes.includes(scope)) {
    throw appError("FORBIDDEN", "This key lacks the required scope", { reason: "scope" });
  }
}

/** Owner or admin. */
export function requireAdmin(access: Access): void {
  if (!access.isAdmin) throw appError("FORBIDDEN", "Admin role required");
}

export function requireOwner(access: Access): void {
  if (!access.isOwner) throw appError("FORBIDDEN", "Owner role required");
}

/** A lead of `teamId`, or an admin. */
export function requireTeamManager(access: Access, teamId: string): void {
  if (!access.isAdmin && !access.leadTeamIds.has(teamId)) {
    throw appError("FORBIDDEN", "Team lead role required");
  }
}

export type OwnerChange = "demote" | "suspend" | "remove";

/**
 * Throws `LAST_OWNER` when the target is an active owner and no other active owner exists. A target
 * that is not an active owner passes. Run it before any write. `ctx` is the guarded ctx.
 */
export async function assertKeepsAnOwner(
  ctx: { db: GenericDatabaseReader<DataModel> },
  workspaceId: string,
  targetMemberId: string,
  change: OwnerChange,
): Promise<void> {
  const active = await ctx.db
    .query("members")
    .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
    .collect();
  const owners = active.filter((member) => member.role === "owner");
  if (!owners.some((owner) => owner.id === targetMemberId)) return;
  if (owners.every((owner) => owner.id === targetMemberId)) {
    throw appError("LAST_OWNER", `The last active owner cannot be ${pastTense[change]}`, {
      change,
    });
  }
}

const pastTense: Record<OwnerChange, string> = {
  demote: "demoted",
  suspend: "suspended",
  remove: "removed",
};
