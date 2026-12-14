import { parseScopeKey, ScopeKeyError, type Actor, type ParsedScope } from "@rumik/domain/scope";
import type { WithoutSystemFields } from "convex/server";
import type { Rules } from "convex-helpers/server/rowLevelSecurity";
import type { DataModel, Doc, TableNames } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { appError } from "./errors";
import type { Access } from "./guard";
import { ROOT_KINDS } from "./rootKinds";

export function canRead(a: Access, scopeKey: string): boolean {
  return a.readableScopes.has(scopeKey);
}

export function canWrite(a: Access, scopeKey: string): boolean {
  return a.writableScopes.has(scopeKey);
}

export function requireSameWorkspace(a: Access, row: { workspaceId: string }): void {
  if (row.workspaceId !== a.workspaceId) {
    throw appError("FORBIDDEN", "Row belongs to another workspace");
  }
}

export async function requireWrite(
  a: Access,
  row: { workspaceId: string; scopeKey: string },
): Promise<true> {
  requireSameWorkspace(a, row);
  if (!canWrite(a, row.scopeKey)) throw appError("FORBIDDEN", "No write access to this scope");
  return true;
}

function parseOrNull(value: string): ParsedScope | null {
  try {
    return parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) return null;
    throw error;
  }
}

/** Statuses are written by an admin or by the lead of the team. */
export function canWriteStatus(a: Access, teamId: string): boolean {
  return a.isAdmin || a.leadTeamIds.has(teamId);
}

/** Labels: `ws` scope needs an admin, a team scope an admin or the team's lead. Any other scope is denied. */
export function canWriteLabel(a: Access, scope: string): boolean {
  const parsed = parseOrNull(scope);
  if (parsed === null) return false;
  if (parsed.kind === "ws") return a.isAdmin;
  if (parsed.kind === "team") return a.isAdmin || a.leadTeamIds.has(parsed.teamId);
  return false;
}

/** Projects: `ws` scope needs an admin, a team scope needs write access to the team (membership). */
export function canWriteProject(a: Access, scope: string): boolean {
  const parsed = parseOrNull(scope);
  if (parsed === null) return false;
  if (parsed.kind === "ws") return a.isAdmin;
  if (parsed.kind === "team") return canWrite(a, scope);
  return false;
}

/**
 * How `ctx.db` treats a table. A denied insert or modify must throw `FORBIDDEN` (or return
 * `true`): convex-helpers turns a `false` into a bare `Error`, which a client cannot tell from a bug.
 */
export type TablePolicy<T extends TableNames = TableNames> =
  // read: canRead(a, row.scopeKey); insert and modify: canWrite(a, row.scopeKey); all in the same workspace.
  | { mode: "scoped" }
  | {
      mode: "rule";
      read(a: Access, row: Doc<T>): boolean;
      insert(a: Access, row: WithoutSystemFields<Doc<T>>): true;
      modify(a: Access, row: Doc<T>): true;
    }
  // A child row has no scope of its own: it reads and writes with its root issue (`rootKind`,
  // `rootId`), looked up through the raw db. `rootTable` mirrors `rootKind: "issue"`.
  | { mode: "child"; rootTable: "issues" }
  // No rule through `ctx.db`; reachable through `ctx.sys.db` only.
  | { mode: "serverOnly" };

/** Every table needs an entry: a table added to `schema.ts` without one does not compile. */
export type Policy = { [T in TableNames]: TablePolicy<T> };

function allow(condition: boolean, message: string): true {
  if (!condition) throw appError("FORBIDDEN", message);
  return true;
}

const isAgentActor = (a: Access, actor: Actor | undefined): boolean =>
  actor !== undefined &&
  a.actor.kind === "agent" &&
  actor.kind === "agent" &&
  actor.id === a.actor.id;

/** An agent reads its own rows, and the delegator's others only with `personalScope`; an unstamped row is no agent's. */
function agentMayRead(a: Access, row: { createdBy?: Actor }): boolean {
  if (row.createdBy === undefined) return false;
  return isAgentActor(a, row.createdBy) || a.agentKey?.personalScope === true;
}

/** `scoped` write rule for a member; an agent also needs to be the row's creator (`reason: "agent"`). */
function allowDraftWrite(
  a: Access,
  row: { workspaceId: string; scopeKey: string; createdBy?: Actor },
): true {
  if (!canWrite(a, row.scopeKey)) throw appError("FORBIDDEN", "No write access to this scope");
  if (a.actor.kind === "agent" && !isAgentActor(a, row.createdBy)) {
    throw appError("FORBIDDEN", "An agent writes only the drafts it created", { reason: "agent" });
  }
  return true;
}

const isUserScope = (scope: string): boolean => parseOrNull(scope)?.kind === "user";

/** `scoped` write rule for a table only a member writes (`reason: "agent"` for an agent). */
function allowMemberWrite(a: Access, scope: string): true {
  if (a.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
  if (!canWrite(a, scope)) throw appError("FORBIDDEN", "No write access to this scope");
  return true;
}

export const policy: Policy = {
  workspaces: {
    mode: "rule",
    read: (a, row) => row.id === a.workspaceId,
    insert: () => {
      throw appError("FORBIDDEN", "A workspace is created by createWorkspace only");
    },
    modify: (a) => allow(a.isAdmin, "Admin role required"),
  },
  members: {
    mode: "rule",
    read: () => true,
    insert: (a) => allow(a.isAdmin, "Admin role required"),
    modify: (a) => allow(a.isAdmin, "Admin role required"),
  },
  teams: {
    mode: "rule",
    read: () => true,
    insert: (a) => allow(a.isAdmin, "Admin role required"),
    modify: (a, row) => allow(a.isAdmin || a.leadTeamIds.has(row.id), "Team lead role required"),
  },
  teamMembers: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) =>
      allow(a.isAdmin || a.leadTeamIds.has(row.teamId), "Team lead role required"),
    // The own-row clause lets a member leave a team; it cannot see which fields change.
    modify: (a, row) =>
      allow(
        a.isAdmin ||
          a.leadTeamIds.has(row.teamId) ||
          (a.actor.kind === "member" && row.memberId === a.member.id),
        "Team lead role required",
      ),
  },
  statuses: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) => allow(canWriteStatus(a, row.teamId), "Team lead role required"),
    modify: (a, row) => allow(canWriteStatus(a, row.teamId), "Team lead role required"),
  },
  labels: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) => allow(canWriteLabel(a, row.scopeKey), "No permission to write this label"),
    modify: (a, row) => allow(canWriteLabel(a, row.scopeKey), "No permission to write this label"),
  },
  projects: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) =>
      allow(canWriteProject(a, row.scopeKey), "No permission to write this project"),
    modify: (a, row) =>
      allow(canWriteProject(a, row.scopeKey), "No permission to write this project"),
  },
  issues: { mode: "scoped" },
  // Read like the issue. An agent with the `lease` scope writes it through the model functions that
  // check the token; a team member writes in the team's scope; an admin who is not in the team can
  // still force release (a member actor only: an agent is never an admin).
  issueLeases: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) =>
      allow(
        canWrite(a, row.scopeKey) || (a.actor.kind === "member" && a.isAdmin),
        "No write access to this scope",
      ),
    modify: (a, row) =>
      allow(
        canWrite(a, row.scopeKey) || (a.actor.kind === "member" && a.isAdmin),
        "No write access to this scope",
      ),
  },
  // Read and written by the delegating member only (the row's scope is their `user:` scope).
  agents: {
    mode: "rule",
    read: (a, row) => a.actor.kind === "member" && a.member.id === row.delegatingMemberId,
    insert: (a, row) =>
      allow(
        a.actor.kind === "member" && a.member.id === row.delegatingMemberId,
        "Only the delegating member can write an agent",
      ),
    modify: (a, row) =>
      allow(
        a.actor.kind === "member" && a.member.id === row.delegatingMemberId,
        "Only the delegating member can write an agent",
      ),
  },
  // A member behaves as in `scoped` mode. An agent shares the delegator's `user:` scope but touches
  // only the rows it created; `personalScope` adds reads of the delegator's others, never writes.
  changesets: {
    mode: "rule",
    read: (a, row) =>
      canRead(a, row.scopeKey) && (a.actor.kind !== "agent" || agentMayRead(a, row)),
    insert: (a, row) => allowDraftWrite(a, row),
    modify: (a, row) => allowDraftWrite(a, row),
  },
  // `createdBy` is copied from the changeset; a row without it (older than layer 8a) is no agent's.
  changesetOps: {
    mode: "rule",
    read: (a, row) =>
      canRead(a, row.scopeKey) && (a.actor.kind !== "agent" || agentMayRead(a, row)),
    insert: (a, row) => allowDraftWrite(a, row),
    modify: (a, row) => allowDraftWrite(a, row),
  },
  // Saved views and preferences are a member's own: an agent shares the delegator's `user:` scope
  // but never reads or writes the personal rows there. It may read a team's shared views.
  views: {
    mode: "rule",
    read: (a, row) =>
      canRead(a, row.scopeKey) && (a.actor.kind === "member" || !isUserScope(row.scopeKey)),
    insert: (a, row) => allowMemberWrite(a, row.scopeKey),
    modify: (a, row) => allowMemberWrite(a, row.scopeKey),
  },
  memberPrefs: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey) && a.actor.kind === "member",
    insert: (a, row) => allowMemberWrite(a, row.scopeKey),
    modify: (a, row) => allowMemberWrite(a, row.scopeKey),
  },
  bodies: { mode: "child", rootTable: "issues" },
  comments: { mode: "child", rootTable: "issues" },
  externalIdentities: {
    mode: "rule",
    read: () => true,
    insert: (a, row) =>
      allow(
        a.actor.kind === "member" && row.memberId === a.member.id,
        "Not your external identity",
      ),
    modify: (a, row) =>
      allow(
        a.actor.kind === "member" && row.memberId === a.member.id,
        "Not your external identity",
      ),
  },
  issueCounters: { mode: "serverOnly" },
  scopeSequences: { mode: "serverOnly" },
  linearImportMap: { mode: "serverOnly" },
  teamJoinRequests: { mode: "serverOnly" },
  invitations: { mode: "serverOnly" },
  operations: { mode: "serverOnly" },
  agentKeys: { mode: "serverOnly" },
  rateLimits: { mode: "serverOnly" },
  docOtSpike: { mode: "serverOnly" },
};

type ChildRow = { workspaceId: string; rootKind: "issue"; rootId: string };

/** The root issue of a child row, through the raw db (the wrapped one would hide an unreadable root). */
async function loadChildRoot(rawDb: DatabaseReader, row: ChildRow) {
  const table = ROOT_KINDS[row.rootKind].table;
  return await rawDb
    .query(table)
    .withIndex("by_logical_id", (q) => q.eq("id", row.rootId))
    .first();
}

/** `ctx.db` rules of one guarded call; `rawDb` is that call's unwrapped `ctx.db` (the `child` mode reads roots through it). */
export function toRules(p: Policy, rawDb: DatabaseReader): Rules<Access, DataModel> {
  const rules: Record<string, object> = {};
  for (const [table, entry] of Object.entries(p) as [string, TablePolicy<never>][]) {
    if (entry.mode === "serverOnly") continue; // no entry: defaultPolicy "deny" applies
    if (entry.mode === "child") {
      // A denial throws FORBIDDEN (convex-helpers would throw a bare Error on `false`); a missing
      // root denies. The read rule hides the row instead.
      const writable = async (a: Access, row: ChildRow): Promise<true> => {
        requireSameWorkspace(a, row);
        const root = await loadChildRoot(rawDb, row);
        if (root === null || root.workspaceId !== a.workspaceId) {
          throw appError("FORBIDDEN", "The root of this row is not available");
        }
        return await requireWrite(a, root);
      };
      rules[table] = {
        read: async (a: Access, row: ChildRow) => {
          if (row.workspaceId !== a.workspaceId) return false;
          const root = await loadChildRoot(rawDb, row);
          return root !== null && root.workspaceId === a.workspaceId && canRead(a, root.scopeKey);
        },
        insert: writable,
        modify: writable,
      };
      continue;
    }
    rules[table] =
      entry.mode === "scoped"
        ? {
            read: async (a: Access, row: AnyRow) =>
              row.workspaceId === a.workspaceId && canRead(a, row.scopeKey),
            insert: async (a: Access, row: AnyRow) => requireWrite(a, row),
            modify: async (a: Access, row: AnyRow) => requireWrite(a, row),
          }
        : {
            read: async (a: Access, row: AnyRow) =>
              row.workspaceId === a.workspaceId && entry.read(a, row as never),
            insert: async (a: Access, row: AnyRow) => {
              requireSameWorkspace(a, row);
              return entry.insert(a, row as never);
            },
            modify: async (a: Access, row: AnyRow) => {
              requireSameWorkspace(a, row);
              return entry.modify(a, row as never);
            },
          };
  }
  return rules as Rules<Access, DataModel>;
}

/** The inverse, for `ctx.sys.db`: every `serverOnly` table is open, every other table is denied. */
export function serverOnlyRules(p: Policy): Rules<Access, DataModel> {
  const rules: Record<string, object> = {};
  for (const [table, entry] of Object.entries(p) as [string, TablePolicy<never>][]) {
    if (entry.mode !== "serverOnly") continue;
    rules[table] = {
      read: async () => true,
      insert: async () => true,
      modify: async () => true,
    };
  }
  return rules as Rules<Access, DataModel>;
}

type AnyRow = { workspaceId: string; scopeKey: string };
