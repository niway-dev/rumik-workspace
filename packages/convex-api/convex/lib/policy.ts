import {
  parseScopeKey,
  ScopeKeyError,
  scopeKey,
  type Actor,
  type ParsedScope,
} from "@rumik/domain/scope";
import type { WithoutSystemFields } from "convex/server";
import { ConvexError } from "convex/values";
import type { Rules } from "convex-helpers/server/rowLevelSecurity";
import type { DataModel, Doc, TableNames } from "../_generated/dataModel";
import type { DatabaseReader } from "../_generated/server";
import { appError } from "./errors";
import type { Access } from "./guard";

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

/** Sprints are a team's cadence: an admin or the team's lead writes them, never an agent. */
export function canWriteSprint(a: Access, teamId: string): boolean {
  return a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(teamId));
}

/** Labels: `ws` scope needs an admin, a team scope an admin or the team's lead. Any other scope is denied. */
export function canWriteLabel(a: Access, scope: string): boolean {
  const parsed = parseOrNull(scope);
  if (parsed === null) return false;
  if (parsed.kind === "ws") return a.isAdmin;
  if (parsed.kind === "team") return a.isAdmin || a.leadTeamIds.has(parsed.teamId);
  return false;
}

/** A team's label by an agent with `structure:write`; never a `ws` one. */
export function canAgentCreateLabel(a: Access, scope: string): boolean {
  const parsed = parseOrNull(scope);
  return parsed?.kind === "team" && a.structureTeamIds.has(parsed.teamId);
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
  // Like `rule`, for a table whose rules read other rows (a `docs` row is readable through a
  // `docGrants` row). `rawDb` is the call's unwrapped `ctx.db`.
  | {
      mode: "asyncRule";
      read(a: Access, row: Doc<T>, rawDb: DatabaseReader): Promise<boolean>;
      insert(a: Access, row: WithoutSystemFields<Doc<T>>, rawDb: DatabaseReader): Promise<true>;
      modify(a: Access, row: Doc<T>, rawDb: DatabaseReader): Promise<true>;
    }
  // A child row has no scope of its own: it reads and writes with its root (`rootKind`, `rootId`),
  // looked up through the raw db. `rootTables` lists the root tables a row of this table may name.
  | { mode: "child"; rootTables: readonly ("issues" | "docs")[] }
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

const isUploader = (a: Access, uploadedBy: Actor): boolean =>
  uploadedBy.kind === a.actor.kind && uploadedBy.id === a.actor.id;

const isUserScope = (scope: string): boolean => parseOrNull(scope)?.kind === "user";

/** `scoped` write rule for a table only a member writes (`reason: "agent"` for an agent). */
function allowMemberWrite(a: Access, scope: string): true {
  if (a.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
  if (!canWrite(a, scope)) throw appError("FORBIDDEN", "No write access to this scope");
  return true;
}

/** A `notes` or `noteBodies` row of the calling member: their workspace and their own `user:` scope. */
function isOwnNoteRow(a: Access, row: { workspaceId: string; scopeKey: string }): boolean {
  return (
    a.actor.kind === "member" &&
    row.workspaceId === a.workspaceId &&
    row.scopeKey === scopeKey.user(a.member.id)
  );
}

function allowOwnNoteWrite(a: Access, row: { workspaceId: string; scopeKey: string }): true {
  if (a.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
  return allow(isOwnNoteRow(a, row), "Notes live in your own scope");
}

/** Also decides what `syncPull` delivers of a notification: docs/features/inbox.md (Gotchas). */
function isOwnNotificationRow(
  a: Access,
  row: { workspaceId: string; scopeKey: string; recipientMemberId: string; teamId: string },
): boolean {
  return (
    a.actor.kind === "member" &&
    row.workspaceId === a.workspaceId &&
    row.scopeKey === scopeKey.user(a.member.id) &&
    row.recipientMemberId === a.member.id &&
    (a.isAdmin || canRead(a, scopeKey.team(row.teamId)))
  );
}

function allowOwnNotificationWrite(
  a: Access,
  row: { workspaceId: string; scopeKey: string; recipientMemberId: string; teamId: string },
): true {
  if (a.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
  return allow(isOwnNotificationRow(a, row), "Notifications live in a team the member can read");
}

/**
 * Does the caller hold `requiredRole` on a doc? The fast path is the doc's own scope (zero reads).
 * Only a `team:` doc can be reached another way: through an active `docGrants` row for one of the
 * caller's teams (`a.teamIds` already holds an agent key's intersection).
 */
export async function hasDocGrant(
  rawDb: DatabaseReader,
  a: Access,
  doc: { id: string; workspaceId: string; scopeKey: string },
  requiredRole: "view" | "edit",
): Promise<boolean> {
  if (requiredRole === "view" ? canRead(a, doc.scopeKey) : canWrite(a, doc.scopeKey)) return true;
  if (!doc.scopeKey.startsWith("team:")) return false;
  for (const teamId of a.teamIds) {
    const grant = await rawDb
      .query("docGrants")
      .withIndex("by_ws_doc_grantee", (q) =>
        q.eq("workspaceId", doc.workspaceId).eq("docId", doc.id).eq("granteeTeamId", teamId),
      )
      .first();
    if (
      grant !== null &&
      grant.archivedAt === undefined &&
      (requiredRole === "view" || grant.role === "edit")
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Can every member of `teamId` read this doc? `ws`, the team's own scope, or an active grant to the
 * team; a `user:` doc and an archived doc, never. This is the rule for `issues.specDocId`.
 */
export async function teamCanReadDoc(
  rawDb: DatabaseReader,
  doc: { id: string; workspaceId: string; scopeKey: string; archivedAt?: number },
  teamId: string,
): Promise<boolean> {
  if (doc.archivedAt !== undefined) return false;
  if (doc.scopeKey === "ws" || doc.scopeKey === `team:${teamId}`) return true;
  if (!doc.scopeKey.startsWith("team:")) return false;
  const grant = await rawDb
    .query("docGrants")
    .withIndex("by_ws_doc_grantee", (q) =>
      q.eq("workspaceId", doc.workspaceId).eq("docId", doc.id).eq("granteeTeamId", teamId),
    )
    .first();
  return grant !== null && grant.archivedAt === undefined;
}

export type DocAccessRow = { id: string; workspaceId: string; scopeKey: string; createdBy?: Actor };

/** A `user:` doc reads like a changeset; a `ws:` or `team:` doc also through a grant. */
async function docReadable(rawDb: DatabaseReader, a: Access, row: DocAccessRow): Promise<boolean> {
  if (isUserScope(row.scopeKey)) {
    return canRead(a, row.scopeKey) && (a.actor.kind !== "agent" || agentMayRead(a, row));
  }
  return await hasDocGrant(rawDb, a, row, "view");
}

/** The scope's own write rule for a doc (a grant is not included). */
export function docScopeWritable(a: Access, row: DocAccessRow): true {
  if (isUserScope(row.scopeKey)) return allowDraftWrite(a, row);
  const ok =
    a.actor.kind === "member"
      ? canWrite(a, row.scopeKey)
      : row.scopeKey !== "ws" && canWrite(a, row.scopeKey);
  return allow(ok, "No write access to this scope");
}

/** Whether the caller may change a doc's body or comments: the scope's rule, or an `edit` grant. */
async function docWritable(rawDb: DatabaseReader, a: Access, row: DocAccessRow): Promise<true> {
  requireSameWorkspace(a, row);
  try {
    return docScopeWritable(a, row);
  } catch (error) {
    if (
      row.scopeKey.startsWith("team:") &&
      !isUserScope(row.scopeKey) &&
      (await hasDocGrant(rawDb, a, row, "edit"))
    ) {
      return true;
    }
    throw error;
  }
}

/** Whether the caller may change a doc's body or comments, as a boolean for the model's own checks. */
export async function canWriteDoc(
  rawDb: DatabaseReader,
  a: Access,
  row: DocAccessRow,
): Promise<boolean> {
  try {
    await docWritable(rawDb, a, row);
    return true;
  } catch (error) {
    if (error instanceof ConvexError) return false;
    throw error;
  }
}

/** Folders: `ws` is the admin's, a team's folder any member of the team's, a `user:` folder its owner's. */
export function docFolderWritable(a: Access, row: DocAccessRow): true {
  if (isUserScope(row.scopeKey)) return allowDraftWrite(a, row);
  if (row.scopeKey === "ws") {
    return allow(a.actor.kind === "member" && a.isAdmin, "Admin role required");
  }
  return allow(canWrite(a, row.scopeKey), "No write access to this scope");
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
    insert: (a, row) =>
      allow(
        canWriteStatus(a, row.teamId) || a.workflowTeamIds.has(row.teamId),
        "Team lead role required",
      ),
    modify: (a, row) =>
      allow(
        canWriteStatus(a, row.teamId) || a.workflowTeamIds.has(row.teamId),
        "Team lead role required",
      ),
  },
  labels: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    // Insert only: an agent never renames a label (`modify` stays as a member's).
    insert: (a, row) =>
      allow(
        canWriteLabel(a, row.scopeKey) || canAgentCreateLabel(a, row.scopeKey),
        "No permission to write this label",
      ),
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
  // Read with the team. Written only by a member who is an admin or a lead of the team: an agent
  // never governs, and the rollover job writes through the raw database like `leases:expire`.
  sprints: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey),
    insert: (a, row) => allow(canWriteSprint(a, row.teamId), "No permission to write this sprint"),
    modify: (a, row) => allow(canWriteSprint(a, row.teamId), "No permission to write this sprint"),
  },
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
  // A note and its body are their owner's alone: a member in their own `user:` scope. Every agent
  // is denied whatever its `personalScope`, and an admin never holds another member's `user:` scope.
  notes: {
    mode: "rule",
    read: (a, row) => isOwnNoteRow(a, row),
    insert: (a, row) => allowOwnNoteWrite(a, row),
    modify: (a, row) => allowOwnNoteWrite(a, row),
  },
  noteBodies: {
    mode: "rule",
    read: (a, row) => isOwnNoteRow(a, row),
    insert: (a, row) => allowOwnNoteWrite(a, row),
    modify: (a, row) => allowOwnNoteWrite(a, row),
  },
  // Server-emitted notifications live in the recipient's own `user:` scope and stay readable only
  // while that member can read the issue's team; every agent is denied.
  notifications: {
    mode: "rule",
    read: (a, row) => isOwnNotificationRow(a, row),
    insert: (a, row) => allowOwnNotificationWrite(a, row),
    modify: (a, row) => allowOwnNotificationWrite(a, row),
  },
  // Safety copies of a member's own draft, private like `memberPrefs`: no agent, teammate or admin.
  docDraftVersions: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey) && a.actor.kind === "member",
    insert: (a, row) => allowMemberWrite(a, row.scopeKey),
    modify: (a, row) => allowMemberWrite(a, row.scopeKey),
  },
  docDraftVersionBodies: {
    mode: "rule",
    read: (a, row) => canRead(a, row.scopeKey) && a.actor.kind === "member",
    insert: (a, row) => allowMemberWrite(a, row.scopeKey),
    modify: (a, row) => allowMemberWrite(a, row.scopeKey),
  },
  bodies: { mode: "child", rootTables: ["issues", "docs"] },
  comments: { mode: "child", rootTables: ["issues", "docs"] },
  // Folders never read through a grant: only the doc's own shell does.
  docFolders: {
    mode: "rule",
    // A `user:` folder reads like a draft: an agent sees only its own, or all with `personalScope`.
    read: (a, row) =>
      canRead(a, row.scopeKey) &&
      (!isUserScope(row.scopeKey) || a.actor.kind !== "agent" || agentMayRead(a, row)),
    insert: (a, row) => docFolderWritable(a, row),
    modify: (a, row) => docFolderWritable(a, row),
  },
  // The model-level field guard (`model/docs.ts`) keeps an `edit` grantee to body and comments.
  docs: {
    mode: "asyncRule",
    read: (a, row, rawDb) => docReadable(rawDb, a, row),
    insert: async (a, row) => docScopeWritable(a, row),
    modify: (a, row, rawDb) => docWritable(rawDb, a, row),
  },
  // The shell a grantee team syncs: readable by the grantee's team and by the source scope, until
  // revoked. Only a member of the source scope writes it; an agent never grants or revokes.
  docGrants: {
    mode: "rule",
    // A revoked row is hidden at once (its replica copy is scrubbed by the `archive` operation).
    // Reviving it on a re-grant goes through the raw db (`ctx.sys.reviveDocGrant`).
    read: (a, row) =>
      row.archivedAt === undefined && (canRead(a, row.scopeKey) || canRead(a, row.sourceScopeKey)),
    insert: (a, row) =>
      allow(
        a.actor.kind === "member" && canWrite(a, row.sourceScopeKey),
        "No write access to the source scope",
      ),
    modify: (a, row) =>
      allow(
        a.actor.kind === "member" && canWrite(a, row.sourceScopeKey),
        "No write access to the source scope",
      ),
  },
  // An image of an issue or a doc body. A `pending` row (uploaded, not yet named by a saved body)
  // is its uploader's alone; an `attached` or `orphaned` row follows its root: an issue like a
  // child, a doc through the doc rules (scope, grants, `user:` owner). It is not mode `child`
  // because a pending row may name an issue the modal has not created yet, and `child` denies every
  // row whose root is missing. A doc root must exist: a doc is created before its first image.
  attachments: {
    mode: "asyncRule",
    read: async (a, row, rawDb) => {
      if (row.state === "pending") return isUploader(a, row.uploadedBy);
      const root = await loadChildRoot(rawDb, row);
      if (root === null || root.workspaceId !== a.workspaceId) return false;
      if (row.rootKind === "doc") return await docReadable(rawDb, a, root as Doc<"docs">);
      return canRead(a, root.scopeKey);
    },
    insert: async (a, row, rawDb) => {
      allow(
        row.state === "pending" && isUploader(a, row.uploadedBy),
        "An upload starts pending and belongs to its uploader",
      );
      // The model checked the team when the issue does not exist yet; an existing root decides here.
      const root = await loadChildRoot(rawDb, row);
      if (row.rootKind === "doc") {
        if (root === null) throw appError("FORBIDDEN", "The root of this row is not available");
        return await docWritable(rawDb, a, root as Doc<"docs">);
      }
      if (root !== null) await requireWrite(a, root);
      return true;
    },
    modify: async (a, row, rawDb) => {
      const root = await loadChildRoot(rawDb, row);
      if (row.state === "pending") {
        allow(isUploader(a, row.uploadedBy), "Only the uploader may change a pending upload");
        if (row.rootKind === "doc") {
          if (root === null) throw appError("FORBIDDEN", "The root of this row is not available");
          return await docWritable(rawDb, a, root as Doc<"docs">);
        }
        if (root !== null) await requireWrite(a, root);
        return true;
      }
      if (root === null) throw appError("FORBIDDEN", "The root of this row is not available");
      if (row.rootKind === "doc") return await docWritable(rawDb, a, root as Doc<"docs">);
      return await requireWrite(a, root);
    },
  },
  docRevisions: { mode: "child", rootTables: ["docs"] },
  docRevisionBodies: { mode: "child", rootTables: ["docs"] },
  docLinks: { mode: "child", rootTables: ["docs"] },
  // Synced in `ws`, but never written through `ctx.db`: a member patching their own row could claim
  // another person's GitHub login. The Layer 9b.2 OAuth confirmation and disconnect write it with
  // the raw database, after verifying the GitHub identity (`ctx.sys.db` opens serverOnly tables only).
  externalIdentities: {
    mode: "rule",
    read: () => true,
    insert: () => allow(false, "External identities are created by verified OAuth only"),
    modify: () => allow(false, "External identities are managed through OAuth disconnect only"),
  },
  // ---- GitHub integration (Layer 9b): unsynced tables, read live on the Settings screens.
  githubInstallations: {
    mode: "rule",
    read: () => true,
    insert: (a) => allow(a.actor.kind === "member" && a.isOwner, "Owner role required"),
    modify: (a) => allow(a.actor.kind === "member" && a.isOwner, "Owner role required"),
  },
  repoLinks: {
    mode: "rule",
    read: (a, row) => canRead(a, `team:${row.teamId}`),
    insert: (a, row) =>
      allow(
        a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId)),
        "Team lead or admin required",
      ),
    modify: (a, row) =>
      allow(
        a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId)),
        "Team lead or admin required",
      ),
  },
  automationRules: {
    mode: "rule",
    read: (a, row) => canRead(a, `team:${row.teamId}`),
    insert: (a, row) =>
      allow(
        (a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId))) ||
          a.workflowTeamIds.has(row.teamId),
        "Team lead or admin required",
      ),
    modify: (a, row) =>
      allow(
        (a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId))) ||
          a.workflowTeamIds.has(row.teamId),
        "Team lead or admin required",
      ),
  },
  // A child of an issue, like `bodies` and `comments`: it reads and writes with its root.
  pullRequestLinks: { mode: "child", rootTables: ["issues"] },
  githubAppConfig: { mode: "serverOnly" },
  githubOAuthStates: { mode: "serverOnly" },
  githubInstallationTokens: { mode: "serverOnly" },
  installationRepos: { mode: "serverOnly" },
  pullRequestSyncCursors: { mode: "serverOnly" },
  ruleEvaluationState: { mode: "serverOnly" },
  issueDocLinks: { mode: "serverOnly" },
  externalEvents: { mode: "serverOnly" },
  webhookDeliveryCursors: { mode: "serverOnly" },
  webhookRedeliveries: { mode: "serverOnly" },
  issueCounters: { mode: "serverOnly" },
  docCounters: { mode: "serverOnly" },
  scopeSequences: { mode: "serverOnly" },
  linearImportMap: { mode: "serverOnly" },
  teamJoinRequests: { mode: "serverOnly" },
  invitations: { mode: "serverOnly" },
  operations: { mode: "serverOnly" },
  docPublishUndos: { mode: "serverOnly" },
  agentKeys: { mode: "serverOnly" },
  rateLimits: { mode: "serverOnly" },
  workspaceQuotas: { mode: "serverOnly" },
  workspaceStorage: { mode: "serverOnly" },
  workspaceExportFiles: { mode: "serverOnly" },
  accountDeletions: { mode: "serverOnly" },
  accountExportFiles: { mode: "serverOnly" },
  signupAllowlist: { mode: "serverOnly" },
  auditEvents: { mode: "serverOnly" },
};

type ChildRow = { workspaceId: string; rootKind: "issue" | "doc"; rootId: string };

/** The root of a child row, through the raw db (the wrapped one would hide an unreadable root). */
export async function loadChildRoot(rawDb: DatabaseReader, row: ChildRow) {
  if (row.rootKind === "doc") {
    return await rawDb
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", row.rootId))
      .first();
  }
  return await rawDb
    .query("issues")
    .withIndex("by_logical_id", (q) => q.eq("id", row.rootId))
    .first();
}

/**
 * `ctx.db` rules of one guarded call; `rawDb` is that call's unwrapped `ctx.db` (`child` and
 * `asyncRule` read through it). `cacheChildRoots` stays per-query-call only: concurrent child reads
 * in one read-only query share the in-flight root and doc-grant promises; a mutation must observe
 * a root that changes mid-write, so it never enables this.
 */
export function toRules(
  p: Policy,
  rawDb: DatabaseReader,
  options: { cacheChildRoots?: boolean } = {},
): Rules<Access, DataModel> {
  const rules: Record<string, object> = {};
  for (const [table, entry] of Object.entries(p) as [string, TablePolicy<never>][]) {
    if (entry.mode === "serverOnly") continue; // no entry: defaultPolicy "deny" applies
    if (entry.mode === "child") {
      const allowed = entry.rootTables;
      const rootTable = (row: ChildRow) => (row.rootKind === "doc" ? "docs" : "issues");
      const cache = options.cacheChildRoots === true;
      type ChildRoot = Awaited<ReturnType<typeof loadChildRoot>>;
      const rootPromises = cache ? new Map<string, Promise<ChildRoot>>() : null;
      const docReadablePromises = cache
        ? new WeakMap<Access, Map<string, Promise<boolean>>>()
        : null;
      const rootOf = (row: ChildRow): Promise<ChildRoot> => {
        if (rootPromises === null) return loadChildRoot(rawDb, row);
        const key = `${row.rootKind}:${row.rootId}`;
        const cached = rootPromises.get(key);
        if (cached !== undefined) return cached;
        const promise = loadChildRoot(rawDb, row);
        rootPromises.set(key, promise);
        return promise;
      };
      const cachedDocReadable = (a: Access, root: Doc<"docs">): Promise<boolean> => {
        if (docReadablePromises === null) return docReadable(rawDb, a, root);
        let byDoc = docReadablePromises.get(a);
        if (byDoc === undefined) {
          byDoc = new Map();
          docReadablePromises.set(a, byDoc);
        }
        const cached = byDoc.get(root.id);
        if (cached !== undefined) return cached;
        const promise = docReadable(rawDb, a, root);
        byDoc.set(root.id, promise);
        return promise;
      };
      // A denial throws FORBIDDEN (convex-helpers would throw a bare Error on `false`); a missing
      // root denies. The read rule hides the row instead.
      const writable = async (a: Access, row: ChildRow): Promise<true> => {
        requireSameWorkspace(a, row);
        const root = await loadChildRoot(rawDb, row);
        if (
          !allowed.includes(rootTable(row)) ||
          root === null ||
          root.workspaceId !== a.workspaceId
        ) {
          throw appError("FORBIDDEN", "The root of this row is not available");
        }
        if (row.rootKind === "doc") return await docWritable(rawDb, a, root as Doc<"docs">);
        return await requireWrite(a, root);
      };
      rules[table] = {
        read: async (a: Access, row: ChildRow) => {
          if (row.workspaceId !== a.workspaceId || !allowed.includes(rootTable(row))) return false;
          const root = await rootOf(row);
          if (root === null || root.workspaceId !== a.workspaceId) return false;
          if (row.rootKind === "doc") return await cachedDocReadable(a, root as Doc<"docs">);
          return canRead(a, root.scopeKey);
        },
        insert: writable,
        modify: writable,
      };
      continue;
    }
    if (entry.mode === "asyncRule") {
      rules[table] = {
        read: async (a: Access, row: AnyRow) =>
          row.workspaceId === a.workspaceId && (await entry.read(a, row as never, rawDb)),
        insert: async (a: Access, row: AnyRow) => {
          requireSameWorkspace(a, row);
          return await entry.insert(a, row as never, rawDb);
        },
        modify: async (a: Access, row: AnyRow) => {
          requireSameWorkspace(a, row);
          return await entry.modify(a, row as never, rawDb);
        },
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

/**
 * The only rows `teams.create` writes for an agent, over the raw database: one new team led by the
 * key's delegator, with its statuses and rules. Use with `defaultPolicy: "deny"`.
 */
export function newAgentTeamRules(): Rules<Access, DataModel> {
  let teamId: string | null = null;
  const ofNewTeam = async (_: Access, row: { teamId: string }) => row.teamId === teamId;
  return {
    teams: {
      insert: async (a, row) => {
        if (!a.canCreateTeam || teamId !== null || row.workspaceId !== a.workspaceId) return false;
        teamId = row.id;
        return true;
      },
    },
    teamMembers: {
      insert: async (a, row) =>
        row.teamId === teamId && row.memberId === a.member.id && row.role === "lead",
    },
    statuses: { insert: ofNewTeam },
    automationRules: { insert: ofNewTeam },
  };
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
