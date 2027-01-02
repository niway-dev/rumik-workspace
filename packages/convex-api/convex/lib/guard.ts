import {
  newLogicalId,
  parseScopeKey,
  scopeKey,
  ScopeKeyError,
  type Actor,
  type OperationEnvelope,
  type OperationSource,
} from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import { customAction, customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { wrapDatabaseReader, wrapDatabaseWriter } from "convex-helpers/server/rowLevelSecurity";
import { v } from "convex/values";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { action, internalMutation, internalQuery, mutation, query } from "../_generated/server";
import type { DatabaseReader, MutationCtx, QueryCtx } from "../_generated/server";
import { hasDeletionRecord } from "./accountState";
import { readAgentDirectory, effectiveTeamIds, type AgentDirectoryEntry } from "./agentDirectory";
import { appError } from "./errors";
import { requireVerifiedIdentity, type VerifiedIdentity } from "./identity";
import { refreshGrantSnapshots, revokeGrants } from "./docGrants";
import {
  archiveOwnExternalIdentity,
  installationBindings,
  upsertExternalIdentity,
} from "./externalIdentities";
import { emitMeterTag } from "./metering";
import {
  availablePublishUndo,
  parkDraftEra,
  touchPublishUndo,
  unparkDraftEra,
} from "./publishUndo";
import { clearUnreadableDocLinks, type ClearDocLinksRequest } from "./issueDocLinks";
import {
  canWriteDoc,
  newAgentTeamRules,
  policy,
  serverOnlyRules,
  teamCanReadDoc,
  toRules,
} from "./policy";
import { isRootKind, type RootKind } from "./rootKinds";
import type { DocRemoval } from "./validators";
import { requireActiveWorkspace } from "./workspaceState";

/** `ctx.access` in a guarded function (`ctx.auth` stays Convex's own). */
export type Access = {
  workspaceId: string;
  member: Doc<"members">;
  /** A member call: `{ kind: "member", id: member.id }`. An agent call: `{ kind: "agent", id }`. */
  actor: Actor;
  accessVersion: number;
  /** `ws`, `user:<memberId>`, `team:<id>` for the caller's own teams, and every team for an admin. */
  readableScopes: ReadonlySet<string>;
  /** `ws` (members only), `user:<memberId>` and `team:<id>` for the caller's own teams only. */
  writableScopes: ReadonlySet<string>;
  /** Memberships only: an admin's `teamIds` hold just the teams they belong to. */
  teamIds: ReadonlySet<string>;
  leadTeamIds: ReadonlySet<string>;
  /** Agent calls with `workflow:write` only: the key's effective teams where the delegator leads or is an admin. */
  workflowTeamIds: ReadonlySet<string>;
  /** Agent calls with `structure:write` only: the teams where it may create a label. */
  structureTeamIds: ReadonlySet<string>;
  /** `structure:write`, an owner or admin delegator and a key that is not limited to some teams. */
  canCreateTeam: boolean;
  /** True for owners too. */
  isOwner: boolean;
  isAdmin: boolean;
  /** An agent call only: the delegating member the agent acts for (`actor` is the agent). */
  onBehalfOf?: Actor;
  /** An agent call only: the key's scopes, `lastUsedAt` and whether it also reads the delegator's other drafts. */
  agentKey?: {
    id: string;
    agentName: string;
    scopes: readonly string[];
    personalScope: boolean;
    lastUsedAt?: number;
  };
  /** An agent call only: where the request came from; `ctx.sys.appendOperation` defaults to it. */
  source?: OperationSource;
};

/** `lastUsedAt` is refreshed at most this often per key: a read writes at most one row a minute. */
export const AGENT_KEY_TOUCH_INTERVAL_MS = 60_000;

/** Pure. True when a key has never been touched or its `lastUsedAt` is at least one interval old. */
export function shouldTouchAgentKey(lastUsedAt: number | undefined, now: number): boolean {
  return lastUsedAt === undefined || now - lastUsedAt >= AGENT_KEY_TOUCH_INTERVAL_MS;
}

/** A suspended or removed member is `MEMBER_REVOKED`; shared by the member and the agent paths. */
function requireActiveMember(member: Doc<"members">): Doc<"members"> {
  if (member.status === "suspended") throw appError("MEMBER_REVOKED", "Membership is suspended");
  if (member.status === "removed") throw appError("MEMBER_REVOKED", "Membership was removed");
  return member;
}

/** The member's live (not archived) `teamMembers` rows. */
async function loadMemberships(
  db: DatabaseReader,
  workspaceId: string,
  member: Doc<"members">,
): Promise<Doc<"teamMembers">[]> {
  return (
    await db
      .query("teamMembers")
      .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId).eq("memberId", member.id))
      .collect()
  ).filter((row) => row.archivedAt === undefined);
}

/**
 * Resolves the caller's access to one workspace. Order: workspace (NOT_FOUND), the one member row
 * that is not removed (two of them is INTERNAL, suspended is MEMBER_REVOKED), else FORBIDDEN with
 * no row at all and MEMBER_REVOKED with only removed rows; then live `teamMembers` rows.
 */
export async function computeAuth(
  db: DatabaseReader,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<Access> {
  await requireActiveWorkspace(db, workspaceId);

  const live = await db
    .query("members")
    .withIndex("by_ws_user", (q) =>
      q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
    )
    .filter((q) => q.neq(q.field("status"), "removed"))
    .take(2);
  if (live.length > 1) throw appError("INTERNAL", "Two active member rows");
  const member = live[0];
  if (member === undefined) {
    const anyRow = await db
      .query("members")
      .withIndex("by_ws_user", (q) =>
        q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
      )
      .first();
    if (anyRow === null) throw appError("FORBIDDEN", "Not a member of this workspace");
    throw appError("MEMBER_REVOKED", "Membership was removed");
  }
  const memberships = await loadMemberships(db, workspaceId, requireActiveMember(member));
  const teamIds = new Set(memberships.map((row) => row.teamId));
  const leadTeamIds = new Set(
    memberships.filter((row) => row.role === "lead").map((row) => row.teamId),
  );
  const writableScopes = new Set<string>([
    scopeKey.ws(),
    scopeKey.user(member.id),
    ...[...teamIds].map((id) => scopeKey.team(id)),
  ]);
  const readableScopes = new Set(writableScopes);
  const isAdmin = member.role === "owner" || member.role === "admin";
  if (isAdmin) {
    const teams = await db
      .query("teams")
      .withIndex("by_ws_key", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    for (const team of teams) readableScopes.add(scopeKey.team(team.id));
  }

  return {
    workspaceId,
    member,
    actor: { kind: "member", id: member.id },
    accessVersion: member.accessVersion,
    readableScopes,
    writableScopes,
    teamIds,
    leadTeamIds,
    workflowTeamIds: new Set(),
    structureTeamIds: new Set(),
    canCreateTeam: false,
    isOwner: member.role === "owner",
    isAdmin,
  };
}

/**
 * Resolves an agent call from the hash of its key. A missing, revoked or expired key and a missing
 * or archived agent are `UNAUTHENTICATED`; a suspended or removed delegator is `MEMBER_REVOKED`.
 * The agent reads and writes the delegator's memberships (cut down by the key's `teamIds`) and their
 * `user:` scope, never an admin's read-all: it has no role, `isAdmin` and `isOwner` are false and it
 * leads no team. `source` is the request's (`"cli"` by default), stamped on every operation it writes.
 */
export async function computeAgentAccess(
  db: DatabaseReader,
  keyHash: string,
  now: number,
  source: "cli" | "mcp" = "cli",
): Promise<Access> {
  const key = await db
    .query("agentKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash))
    .first();
  if (
    key === null ||
    key.revokedAt !== undefined ||
    (key.expiresAt !== undefined && key.expiresAt <= now)
  ) {
    throw appError("UNAUTHENTICATED", "Invalid agent key");
  }
  const agent = await db
    .query("agents")
    .withIndex("by_logical_id", (q) => q.eq("id", key.agentId))
    .first();
  if (agent === null || agent.status !== "active" || agent.workspaceId !== key.workspaceId) {
    throw appError("UNAUTHENTICATED", "Invalid agent key");
  }
  await requireActiveWorkspace(db, key.workspaceId);
  const member = await db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", agent.delegatingMemberId))
    .first();
  if (member === null || member.workspaceId !== key.workspaceId) {
    throw appError("MEMBER_REVOKED", "The delegating member is gone");
  }
  // Keep this check: docs/features/data-export-and-deletion.md
  if (await hasDeletionRecord(db, member.userId)) {
    throw appError("UNAUTHENTICATED", "This account was deleted");
  }
  const memberships = await loadMemberships(db, key.workspaceId, requireActiveMember(member));

  const teamIds = new Set(
    effectiveTeamIds(
      memberships.map((row) => row.teamId),
      key.teamIds,
    ),
  );
  const writableScopes = new Set<string>([
    scopeKey.user(member.id),
    ...[...teamIds].map((id) => scopeKey.team(id)),
  ]);
  const readableScopes = new Set<string>([scopeKey.ws(), ...writableScopes]);
  const isAdminRole = member.role === "owner" || member.role === "admin";
  const managedTeamIds = new Set(
    memberships
      .filter((row) => teamIds.has(row.teamId) && (isAdminRole || row.role === "lead"))
      .map((row) => row.teamId),
  );
  const workflowTeamIds = key.scopes.includes("workflow:write")
    ? managedTeamIds
    : new Set<string>();
  const hasStructure = key.scopes.includes("structure:write");
  const structureTeamIds = hasStructure ? managedTeamIds : new Set<string>();

  return {
    workspaceId: key.workspaceId,
    member,
    actor: { kind: "agent", id: agent.id },
    onBehalfOf: { kind: "member", id: member.id },
    accessVersion: member.accessVersion,
    readableScopes,
    writableScopes,
    teamIds,
    leadTeamIds: new Set(),
    workflowTeamIds,
    structureTeamIds,
    // Keep both checks: a key limited to some teams must not reach a new one (docs/features/agents.md).
    canCreateTeam: hasStructure && isAdminRole && key.teamIds === undefined,
    isOwner: false,
    isAdmin: false,
    agentKey: {
      id: key.id,
      agentName: agent.name,
      scopes: key.scopes,
      personalScope: key.personalScope,
      ...(key.lastUsedAt === undefined ? {} : { lastUsedAt: key.lastUsedAt }),
    },
    source,
  };
}

/**
 * An operation without its actor. `operationId` defaults to a fresh `newLogicalId()` per call and
 * `source` to `"app"`.
 */
export type AppendOperationInput = Omit<
  OperationEnvelope,
  "actor" | "operationId" | "source" | "rootKind"
> & {
  /** A registered root kind (`ROOT_KINDS`); the feed refuses to serve anything else. */
  rootKind: RootKind;
  operationId?: string;
  source?: OperationSource;
  /** The delegating member of an agent's write; `ctx.sys.appendOperation` fills it from the `Access`. */
  onBehalfOf?: Actor;
  /** The root's `rev` after the write; every writer sets it (a static test enforces that). */
  rootRev: number;
  /** The automation rule that caused the write (`source: "integration"` only). */
  ruleId?: string;
  /** Why a document left an issue; stored beside `patch`, never inside it. */
  docRemoval?: DocRemoval;
};

/**
 * Raw-database lookups for the attachment checks, on `ctx.sys` of a query and of a mutation. The
 * guarded `ctx.db` hides a row the caller cannot read, which here would make an unreadable issue of
 * another team look absent (and let any member upload against it) or a held `storageId` look free.
 */
export type RawLookups = {
  /**
   * Where the issue with this logical id lives, as seen from `workspaceId`: `absent` when no issue
   * has the id, `foreign` when it belongs to another workspace (nothing else about it leaves here),
   * else its scope, with `deletedAt` when it is in the Trash and `purging` once a purge started.
   */
  issueScope(
    rootId: string,
    workspaceId: string,
  ): Promise<
    | { kind: "absent" }
    | { kind: "foreign" }
    | { kind: "own"; scopeKey: string; deletedAt?: number; purging?: true }
  >;
  /**
   * The doc with this logical id, as seen from the caller's workspace: `absent` when none has the
   * id, `foreign` when it belongs to another workspace (nothing else about it leaves here), else
   * whether the caller may change its body (scope rule or an `edit` grant), whether it is archived,
   * and `purging` once a purge started.
   */
  docRoot(
    rootId: string,
  ): Promise<
    | { kind: "absent" }
    | { kind: "foreign" }
    | { kind: "own"; writable: boolean; archived: boolean; purging?: true }
  >;
  /**
   * Is the logical id already taken by a note, whoever owns it (any workspace: `by_logical_id` is
   * global)? Raw db: the policy db hides another member's note, so its id would look free.
   */
  noteIdUsed(noteId: string): Promise<boolean>;
  /** The same for a saved view: docs/features/issues.md */
  viewIdUsed(viewId: string): Promise<boolean>;
  /** Convex's own record of an uploaded file (`_storage`), or `null` when there is none. */
  storageFile(
    storageId: Id<"_storage">,
  ): Promise<{ size: number; sha256: string; contentType?: string } | null>;
  /** Does any `attachments` row, whoever owns it, hold this file? */
  storageReferenced(storageId: Id<"_storage">): Promise<boolean>;
  /**
   * Does any live (not archived) issue of the caller's workspace sit in this sprint? Raw db:
   * an admin who is not in the team cannot read the team's issues through the policy db, and a
   * sprint must not be archived behind a reader's back.
   */
  sprintHasIssues(sprintId: string): Promise<boolean>;
  // See docs/features/docs-bank.md, "Undo publish".
  publishUndo(docId: string): Promise<Doc<"docPublishUndos"> | null>;
  /**
   * How many workspaces the caller owns (active owner memberships, in every workspace). Raw db:
   * the policy db shows only the current workspace's `members`, which would make the trial meter
   * count 0 or 1 where `createWorkspace` counts them all. A number only: no other row leaves here.
   */
  ownedWorkspaceCount(): Promise<number>;
  /**
   * The live agents of the caller's workspace with the teams they can act in, as the only thing
   * that leaves `agents` and `agentKeys` for a reader who is not their delegator (the policy of
   * both tables stays as it is). See `readAgentDirectory`.
   */
  agentDirectory(): Promise<AgentDirectoryEntry[]>;
  /** The current display name of a workspace row named by an audit event, or `null` when it is gone. */
  auditName(
    kind: "member" | "agent" | "team" | "workspace" | "doc" | "repo_link",
    id: string,
  ): Promise<string | null>;
};

/** `ctx.sys` of a guarded mutation: the server-owned tables and the bookkeeping that must not go through `ctx.db`. */
export type Sys = RawLookups & {
  /** Wrapped: only the `serverOnly` tables are allowed, everything else is denied. */
  db: GenericDatabaseWriter<DataModel>;
  appendOperation(op: AppendOperationInput): Promise<{ seq: number }>;
  /** Returns the workspace's next issue number and advances the counter; no counter row is `INTERNAL`. */
  allocateIssueNumber(): Promise<number>;
  /** Returns the workspace's next `DOC-N` number and advances the counter; the counter row is created on first use. */
  allocateDocNumber(): Promise<number>;
  /** Copies the doc's title, slug, icon and status into its active grants (raw db); returns how many changed. */
  refreshDocGrantSnapshots(docId: string): Promise<number>;
  /**
   * Revokes the doc's active grants, or only the one for `granteeTeamId`: archived and scrubbed, with
   * an `archive` operation on the grantee's scope. Raw db, no role check: the model decides who may.
   */
  revokeDocGrants(docId: string, granteeTeamId?: string): Promise<number>;
  // See docs/features/docs-bank.md, "Undo publish".
  parkDraftEra(undo: { id: string; docId: string }): Promise<void>;
  unparkDraftEra(undo: Doc<"docPublishUndos">): Promise<void>;
  /** Every `docGrants` row of the doc, archived ones included (raw db: the policy hides revoked rows). */
  docGrantRows(docId: string): Promise<Doc<"docGrants">[]>;
  /**
   * Is the logical id already taken by a doc, folder or grant row, or by an operation of that root
   * kind (a changeset's included)? Raw db: the policy db hides rows the caller cannot read, so an
   * id of another scope would look free. Any workspace counts (`by_logical_id` is global).
   */
  docIdUsed(rootKind: "doc" | "docFolder" | "docGrant" | "changeset", id: string): Promise<boolean>;
  /**
   * Revives a revoked `docGrants` row (raw db: the policy hides revoked rows) with `fields` and no
   * `archivedAt`. The model has already checked the caller may grant; it appends the `update` operation.
   */
  reviveDocGrant(
    rowId: Id<"docGrants">,
    fields: Partial<Omit<Doc<"docGrants">, "_id" | "_creationTime">>,
  ): Promise<void>;
  /** May the caller change the doc's body and comments (its scope's write rule, or an `edit` grant)? Raw db. */
  canWriteDoc(docId: string): Promise<boolean>;
  /**
   * Sets the server-owned collaboration state of a doc (`otEpoch`, `otSession`; `otSession: undefined`
   * clears it) through the raw db: an `edit` grantee may not patch `docs` rows, and the state is not a
   * content change (no `rev`, no operation). The model has already checked `canWriteDoc`.
   */
  patchDocOt(
    docId: string,
    fields: { otEpoch?: number; otSession: Doc<"docs">["otSession"] },
  ): Promise<void>;
  /** Can every member of `teamId` read the doc (`ws`, its own scope or an active grant)? Raw db. */
  teamCanReadDoc(docId: string, teamId: string): Promise<boolean>;
  /**
   * Clears `issues.specDocId` and drops the doc from `issues.docIds` on every issue whose team can
   * no longer read the doc (it was archived, deleted, moved or a grant was revoked), through the
   * raw db: the caller may not read those issues. Each cleared issue gets `rev + 1` and an `update`
   * operation in its own team scope carrying `docRemoval`. Returns how many it cleared.
   */
  clearUnreadableSpecDocLinks(docId: string, removal: ClearDocLinksRequest): Promise<number>;
  /**
   * Patches `accessVersion + 1`, `rev + 1` and `updatedAt` on a member through the raw db and
   * returns the new `accessVersion`. It writes no operation: the caller appends the `member update`.
   */
  bumpAccessVersion(memberId: string): Promise<number>;
  /**
   * The writers of `teams.create` for an agent: `rows` holds one new team led by the delegator and
   * nothing else, and `bumpAccessVersion` bumps the delegator only. `FORBIDDEN` unless
   * `canCreateTeam`.
   */
  newAgentTeam(): {
    rows: GenericDatabaseWriter<DataModel>;
    bumpAccessVersion: () => Promise<number>;
  };
  /**
   * Sets `revokedAt` on every still-live key of every agent the member delegates (any agent
   * status) and returns how many it revoked. The raw db: `agents` reads are delegator-only.
   */
  revokeAgentKeysOfMember(memberId: string): Promise<number>;
  /**
   * Sets `revokedAt` on every pending (neither accepted nor revoked) invitation created by
   * `memberId` in this workspace (optionally only those for `options.role`) and returns how many
   * it revoked. The raw db: `invitations` is server-only.
   */
  revokeInvitationsOfMember(memberId: string, options?: { role?: "admin" }): Promise<number>;
  /**
   * Links the caller's member to a GitHub account the OAuth callback verified (raw db: the policy
   * denies every client write to `externalIdentities`). Appends a `ws` operation. `CONFLICT` when
   * another active member of the workspace holds that account.
   */
  upsertExternalIdentity(input: {
    externalUserId: string;
    login: string;
  }): Promise<{ id: string; created: boolean }>;
  setOwnUsername(username: string): Promise<number>;
  /** Archives the caller's own GitHub identity (never another member's); `true` when one was linked. */
  archiveOwnExternalIdentity(): Promise<boolean>;
  /** Every workspace's `githubInstallations` row for a GitHub installation id (raw db). */
  githubInstallationBindings(
    installationId: string,
  ): Promise<{ id: string; workspaceId: string; status: Doc<"githubInstallations">["status"] }[]>;
  /**
   * Inserts a server-emitted notification into its recipient's `user:` scope through the raw db:
   * the actor emitting it is not the recipient, so the recipient-only policy would deny it.
   */
  insertNotification(row: Omit<Doc<"notifications">, "_id" | "_creationTime">): Promise<void>;
};

const deny = { defaultPolicy: "deny" } as const;

/**
 * Builds `{ access, db, sys }` for one call: `computeAuth`, then the wrapped `db` and `sys.db`. A
 * mutation ctx gets the wrapped writer and the full `Sys`; a query ctx gets the wrapped reader and
 * `{ db }`. The mode is `"insert" in ctx.db`: a query ctx's `db` has no `insert` member.
 */
export async function buildGuardedCtx(
  ctx: MutationCtx,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<{ access: Access; db: GenericDatabaseWriter<DataModel>; sys: Sys }>;
export async function buildGuardedCtx(
  ctx: QueryCtx,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<{
  access: Access;
  db: GenericDatabaseReader<DataModel>;
  sys: RawLookups & { db: GenericDatabaseReader<DataModel> };
}>;
export async function buildGuardedCtx(
  ctx: QueryCtx | MutationCtx,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<{ access: Access; db: GenericDatabaseReader<DataModel>; sys: object }> {
  return wrapCtx(ctx, await computeAuth(ctx.db, identity, workspaceId));
}

/**
 * The ctx of an agent call: `computeAgentAccess` at `Date.now()`, then the same wrapped `db` and
 * `sys` as a member's, so every row rule applies to the agent's own `Access`.
 */
export async function buildAgentCtx(
  ctx: MutationCtx,
  keyHash: string,
  source?: "cli" | "mcp",
): Promise<{ access: Access; db: GenericDatabaseWriter<DataModel>; sys: Sys }>;
export async function buildAgentCtx(
  ctx: QueryCtx,
  keyHash: string,
  source?: "cli" | "mcp",
): Promise<{
  access: Access;
  db: GenericDatabaseReader<DataModel>;
  sys: RawLookups & { db: GenericDatabaseReader<DataModel> };
}>;
export async function buildAgentCtx(
  ctx: QueryCtx | MutationCtx,
  keyHash: string,
  source?: "cli" | "mcp",
): Promise<{ access: Access; db: GenericDatabaseReader<DataModel>; sys: object }> {
  return wrapCtx(ctx, await computeAgentAccess(ctx.db, keyHash, Date.now(), source));
}

/** The raw-database lookups of `RawLookups`, over the call's unwrapped reader. */
function rawLookups(db: DatabaseReader, access: Access): RawLookups {
  return {
    issueScope: async (rootId, workspaceId) => {
      const row = await db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", rootId))
        .first();
      if (row === null) return { kind: "absent" };
      if (row.workspaceId !== workspaceId) return { kind: "foreign" };
      return {
        kind: "own",
        scopeKey: row.scopeKey,
        ...(row.deletedAt === undefined ? {} : { deletedAt: row.deletedAt }),
        ...(row.purgingAt === undefined ? {} : { purging: true as const }),
      };
    },
    docRoot: async (rootId) => {
      const row = await db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", rootId))
        .first();
      if (row === null) return { kind: "absent" };
      if (row.workspaceId !== access.workspaceId) return { kind: "foreign" };
      return {
        kind: "own",
        writable: await canWriteDoc(db, access, row),
        archived: row.archivedAt !== undefined,
        ...(row.purgingAt === undefined ? {} : { purging: true as const }),
      };
    },
    noteIdUsed: async (noteId) =>
      (await db
        .query("notes")
        .withIndex("by_logical_id", (q) => q.eq("id", noteId))
        .first()) !== null,
    viewIdUsed: async (viewId) =>
      (await db
        .query("views")
        .withIndex("by_logical_id", (q) => q.eq("id", viewId))
        .first()) !== null,
    storageFile: async (storageId) => {
      const file = await db.system.get(storageId);
      return file === null
        ? null
        : {
            size: file.size,
            sha256: file.sha256,
            ...(file.contentType === undefined ? {} : { contentType: file.contentType }),
          };
    },
    agentDirectory: () => readAgentDirectory(db, access.workspaceId, Date.now()),
    auditName: async (kind, id) => {
      if (kind === "member") {
        const row = await db
          .query("members")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row === null || row.workspaceId !== access.workspaceId || row.status === "removed"
          ? null
          : row.displayName;
      }
      if (kind === "agent") {
        const row = await db
          .query("agents")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row === null || row.workspaceId !== access.workspaceId ? null : row.name;
      }
      if (kind === "team") {
        const row = await db
          .query("teams")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row === null || row.workspaceId !== access.workspaceId ? null : row.name;
      }
      if (kind === "workspace") {
        const row = await db
          .query("workspaces")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row === null || row.id !== access.workspaceId ? null : row.name;
      }
      if (kind === "doc") {
        const row = await db
          .query("docs")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first();
        return row === null || row.workspaceId !== access.workspaceId ? null : row.title;
      }
      const row = await db
        .query("repoLinks")
        .withIndex("by_logical_id", (q) => q.eq("id", id))
        .first();
      return row === null || row.workspaceId !== access.workspaceId ? null : row.repoFullName;
    },
    ownedWorkspaceCount: async () => {
      const rows = await db
        .query("members")
        .withIndex("by_user", (q) => q.eq("userId", access.member.userId))
        .collect();
      return rows.filter((row) => row.role === "owner" && row.status === "active").length;
    },
    sprintHasIssues: async (sprintId) => {
      const rows = db
        .query("issues")
        .withIndex("by_ws_sprint", (q) =>
          q.eq("workspaceId", access.workspaceId).eq("sprintId", sprintId),
        );
      for await (const issue of rows) if (issue.archivedAt === undefined) return true;
      return false;
    },
    publishUndo: (docId) => availablePublishUndo(db, access.workspaceId, access.member.id, docId),
    storageReferenced: async (storageId) =>
      (await db
        .query("attachments")
        .withIndex("by_storage_id", (q) => q.eq("storageId", storageId))
        .first()) !== null,
  };
}

function wrapCtx(
  ctx: QueryCtx | MutationCtx,
  access: Access,
): { access: Access; db: GenericDatabaseReader<DataModel>; sys: object } {
  if ("insert" in ctx.db) {
    const db = ctx.db;
    const sysDb = wrapDatabaseWriter(access, db, serverOnlyRules(policy), deny);
    return {
      access,
      db: wrapDatabaseWriter(access, db, toRules(policy, db), deny),
      sys: {
        ...rawLookups(db, access),
        db: sysDb,
        appendOperation: (op) =>
          appendOperationWith(sysDb, access.workspaceId, access.actor, {
            ...(access.onBehalfOf === undefined ? {} : { onBehalfOf: access.onBehalfOf }),
            ...(access.source === undefined ? {} : { source: access.source }),
            ...op,
          }),
        allocateIssueNumber: () => allocateIssueNumber(sysDb, access.workspaceId),
        allocateDocNumber: () => allocateDocNumber(sysDb, access.workspaceId),
        refreshDocGrantSnapshots: async (docId) => {
          const doc = await db
            .query("docs")
            .withIndex("by_logical_id", (q) => q.eq("id", docId))
            .first();
          return doc !== null && doc.workspaceId === access.workspaceId
            ? await refreshGrantSnapshots(db, sysDb, access, doc)
            : 0;
        },
        docIdUsed: async (rootKind, id) => {
          const row =
            rootKind === "doc"
              ? await db
                  .query("docs")
                  .withIndex("by_logical_id", (q) => q.eq("id", id))
                  .first()
              : rootKind === "docFolder"
                ? await db
                    .query("docFolders")
                    .withIndex("by_logical_id", (q) => q.eq("id", id))
                    .first()
                : rootKind === "changeset"
                  ? await db
                      .query("changesets")
                      .withIndex("by_logical_id", (q) => q.eq("id", id))
                      .first()
                  : await db
                      .query("docGrants")
                      .withIndex("by_logical_id", (q) => q.eq("id", id))
                      .first();
          if (row !== null) return true;
          const ops = await db
            .query("operations")
            .withIndex("by_ws_root", (q) =>
              q.eq("workspaceId", access.workspaceId).eq("rootId", id),
            )
            .collect();
          return ops.some((op) => op.rootKind === rootKind);
        },
        reviveDocGrant: async (rowId, fields) => {
          await db.patch(rowId, { ...fields, archivedAt: undefined });
        },
        docGrantRows: (docId) =>
          db
            .query("docGrants")
            .withIndex("by_ws_doc", (q) =>
              q.eq("workspaceId", access.workspaceId).eq("docId", docId),
            )
            .collect(),
        parkDraftEra: (undo) => parkDraftEra(db, { ...undo, workspaceId: access.workspaceId }),
        unparkDraftEra: (undo) => unparkDraftEra(db, undo),
        revokeDocGrants: (docId, granteeTeamId) =>
          revokeGrants(db, sysDb, access, docId, granteeTeamId),
        patchDocOt: async (docId, fields) => {
          const doc = await db
            .query("docs")
            .withIndex("by_logical_id", (q) => q.eq("id", docId))
            .first();
          if (doc === null || doc.workspaceId !== access.workspaceId) return;
          await db.patch(doc._id, {
            ...(fields.otEpoch === undefined ? {} : { otEpoch: fields.otEpoch }),
            otSession: fields.otSession,
          });
        },
        canWriteDoc: async (docId) => {
          const doc = await db
            .query("docs")
            .withIndex("by_logical_id", (q) => q.eq("id", docId))
            .first();
          return doc !== null && doc.workspaceId === access.workspaceId
            ? await canWriteDoc(db, access, doc)
            : false;
        },
        teamCanReadDoc: async (docId, teamId) => {
          const doc = await db
            .query("docs")
            .withIndex("by_logical_id", (q) => q.eq("id", docId))
            .first();
          return doc !== null && doc.workspaceId === access.workspaceId
            ? await teamCanReadDoc(db, doc, teamId)
            : false;
        },
        clearUnreadableSpecDocLinks: (docId, removal) =>
          clearUnreadableDocLinks({
            db,
            sysDb,
            workspaceId: access.workspaceId,
            actor: access.actor,
            ...(access.onBehalfOf === undefined ? {} : { onBehalfOf: access.onBehalfOf }),
            ...(access.source === undefined ? {} : { source: access.source }),
            docId,
            removal,
            teamCanRead: (doc, teamId) => teamCanReadDoc(db, doc, teamId),
            append: (op) => appendOperationWith(sysDb, access.workspaceId, access.actor, op),
          }),
        bumpAccessVersion: (memberId) => {
          requireMemberSys(access);
          return bumpAccessVersion(db, access.workspaceId, memberId);
        },
        newAgentTeam: () => {
          if (!access.canCreateTeam) {
            throw appError(
              "FORBIDDEN",
              "Creating a team needs an owner or admin and a key that is not limited to some teams",
            );
          }
          return {
            rows: wrapDatabaseWriter(access, db, newAgentTeamRules(), deny),
            bumpAccessVersion: () => bumpAccessVersion(db, access.workspaceId, access.member.id),
          };
        },
        revokeAgentKeysOfMember: (memberId) => {
          requireMemberSys(access);
          return revokeAgentKeysOfMember(db, access.workspaceId, memberId);
        },
        revokeInvitationsOfMember: (memberId, options) => {
          requireMemberSys(access);
          return revokeInvitationsOfMember(db, access.workspaceId, memberId, options);
        },
        upsertExternalIdentity: (input) => {
          requireMemberSys(access);
          return upsertExternalIdentity(db, sysDb, access, input);
        },
        setOwnUsername: async (username) => {
          requireMemberSys(access);
          const rev = access.member.rev + 1;
          await db.patch(access.member._id, { username, rev, updatedAt: Date.now() });
          return rev;
        },
        archiveOwnExternalIdentity: () => {
          requireMemberSys(access);
          return archiveOwnExternalIdentity(db, sysDb, access);
        },
        githubInstallationBindings: (installationId) => {
          requireMemberSys(access);
          return installationBindings(db, installationId);
        },
        insertNotification: async (row) => {
          await db.insert("notifications", row);
        },
      } satisfies Sys,
    };
  }
  return {
    access,
    db: wrapDatabaseReader(
      access,
      ctx.db,
      toRules(policy, ctx.db, { cacheChildRoots: true }),
      deny,
    ),
    sys: {
      ...rawLookups(ctx.db, access),
      db: wrapDatabaseReader(access, ctx.db, serverOnlyRules(policy), deny),
    },
  };
}

function assertScopeKey(value: string): void {
  try {
    parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) throw appError("VALIDATION", error.message);
    throw error;
  }
}

/** The plan's `operationEnvelopeSchema` bounds an explicit operation id to 1..200 characters. */
const MAX_OPERATION_ID_LENGTH = 200;

/**
 * Appends one operation through `db`, which must be allowed to write `operations` and
 * `scopeSequences`: `ctx.sys.db`, or the raw `ctx.db` of a function that runs before the caller is a
 * member (`createWorkspace`). `ctx.sys.appendOperation` calls this with the caller's actor.
 */
export async function appendOperationWith(
  sysDb: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  actor: Actor,
  op: AppendOperationInput,
): Promise<{ seq: number }> {
  const { rootRev, onBehalfOf, ...envelope } = op;
  // The feed refuses to serve an operation without these, so refuse to write one (a bad writer fails
  // its own mutation instead of poisoning every later `syncPull` of the scope).
  if (!isRootKind(envelope.rootKind)) {
    throw appError("INTERNAL", "Operation names an unregistered root kind");
  }
  if (!Number.isInteger(rootRev)) {
    throw appError("INTERNAL", "Operation without rootRev");
  }
  assertScopeKey(envelope.scopeKey);
  if (envelope.fromScopeKey !== undefined) assertScopeKey(envelope.fromScopeKey);

  if (
    envelope.operationId !== undefined &&
    (envelope.operationId === "" || envelope.operationId.length > MAX_OPERATION_ID_LENGTH)
  ) {
    throw appError("VALIDATION", "operationId must be 1 to 200 characters");
  }
  const operationId = envelope.operationId ?? newLogicalId();
  const duplicate = await sysDb
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  if (duplicate !== null) throw appError("CONFLICT", "Operation already exists", { operationId });

  const sequence = await sysDb
    .query("scopeSequences")
    .withIndex("by_ws_scope", (q) =>
      q.eq("workspaceId", workspaceId).eq("scopeKey", envelope.scopeKey),
    )
    .first();
  const seq = (sequence?.lastSeq ?? 0) + 1;
  if (sequence === null) {
    await sysDb.insert("scopeSequences", {
      workspaceId,
      scopeKey: envelope.scopeKey,
      lastSeq: seq,
    });
  } else {
    await sysDb.patch(sequence._id, { lastSeq: seq });
  }

  await sysDb.insert("operations", {
    ...envelope,
    workspaceId,
    operationId,
    seq,
    patch: envelope.kind === "pointer" ? { ...envelope.patch, headRev: seq } : envelope.patch,
    rootRev,
    actor,
    ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
    source: envelope.source ?? "app",
    createdAt: Date.now(),
  });
  const person = [actor, onBehalfOf].find((who) => who?.kind === "member");
  if (envelope.rootKind === "doc" && person !== undefined) {
    await touchPublishUndo(sysDb, workspaceId, envelope.rootId, person.id);
  }
  return { seq };
}

async function allocateIssueNumber(
  sysDb: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
): Promise<number> {
  const counter = await sysDb
    .query("issueCounters")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  if (counter === null) throw appError("INTERNAL", "Issue counter missing");
  await sysDb.patch(counter._id, { next: counter.next + 1 });
  return counter.next;
}

async function allocateDocNumber(
  sysDb: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
): Promise<number> {
  const counter = await sysDb
    .query("docCounters")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  if (counter === null) {
    await sysDb.insert("docCounters", { workspaceId, next: 2 });
    return 1;
  }
  await sysDb.patch(counter._id, { next: counter.next + 1 });
  return counter.next;
}

/** The identity helpers on `ctx.sys` change who may read what: an agent never calls them. */
function requireMemberSys(access: Access): void {
  if (access.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
}

async function bumpAccessVersion(
  db: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  memberId: string,
): Promise<number> {
  // The raw db, not `sys.db`: `members` is a rule table the caller may not be allowed to write.
  const member = await db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== workspaceId) {
    throw appError("NOT_FOUND", "Member not found");
  }
  const accessVersion = member.accessVersion + 1;
  await db.patch(member._id, { accessVersion, rev: member.rev + 1, updatedAt: Date.now() });
  return accessVersion;
}

async function revokeAgentKeysOfMember(
  db: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  memberId: string,
): Promise<number> {
  const agents = await db
    .query("agents")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", workspaceId).eq("delegatingMemberId", memberId),
    )
    .collect();
  const now = Date.now();
  let revoked = 0;
  for (const agent of agents) {
    const keys = await db
      .query("agentKeys")
      .withIndex("by_ws_agent", (q) => q.eq("workspaceId", workspaceId).eq("agentId", agent.id))
      .collect();
    for (const key of keys) {
      if (key.revokedAt !== undefined) continue;
      await db.patch(key._id, { revokedAt: now });
      revoked += 1;
    }
  }
  return revoked;
}

async function revokeInvitationsOfMember(
  db: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  memberId: string,
  options?: { role?: "admin" },
): Promise<number> {
  const rows = await db
    .query("invitations")
    .withIndex("by_ws_accepted_revoked", (q) =>
      q.eq("workspaceId", workspaceId).eq("acceptedAt", undefined).eq("revokedAt", undefined),
    )
    .collect();
  const now = Date.now();
  let revoked = 0;
  for (const row of rows) {
    if (row.invitedBy !== memberId) continue;
    if (options?.role !== undefined && row.role !== options.role) continue;
    await db.patch(row._id, { revokedAt: now });
    revoked += 1;
  }
  return revoked;
}

// Wrappers (convex-helpers 0.1.139, `server/customFunctions.d.ts`: a `Customization` is `{ args,
// input(ctx, args, extra) => { ctx, args } }`). Each marks its function `__rumikGuard` (checked by 07b).
// Keep this check: docs/features/data-export-and-deletion.md
async function requireLiveIdentity(ctx: QueryCtx) {
  const identity = await requireVerifiedIdentity(ctx);
  if (await hasDeletionRecord(ctx.db, identity.tokenIdentifier)) {
    throw appError("UNAUTHENTICATED", "This account was deleted");
  }
  return identity;
}

const forWs = { args: { workspaceId: v.string() } }; // added to every guarded function's client args
const rawGuardedQuery = customQuery(query, {
  ...forWs,
  input: async (ctx, { workspaceId }) => {
    const guarded = await buildGuardedCtx(ctx, await requireLiveIdentity(ctx), workspaceId);
    emitMeterTag({ ws: guarded.access.workspaceId, act: "member", op: "read" });
    return { ctx: guarded, args: {} };
  },
});
const rawGuardedMutation = customMutation(mutation, {
  ...forWs,
  input: async (ctx, { workspaceId }) => {
    const guarded = await buildGuardedCtx(ctx, await requireLiveIdentity(ctx), workspaceId);
    emitMeterTag({ ws: guarded.access.workspaceId, act: "member", op: "write" });
    return { ctx: guarded, args: {} };
  },
});
/** The same guarded ctx for an internal function an action calls (`ctx.runQuery` keeps the caller's identity). */
const rawGuardedInternalQuery = customQuery(internalQuery, {
  ...forWs,
  input: async (ctx, { workspaceId }) => ({
    ctx: await buildGuardedCtx(ctx, await requireLiveIdentity(ctx), workspaceId),
    args: {},
  }),
});
const rawGuardedInternalMutation = customMutation(internalMutation, {
  ...forWs,
  input: async (ctx, { workspaceId }) => ({
    ctx: await buildGuardedCtx(ctx, await requireLiveIdentity(ctx), workspaceId),
    args: {},
  }),
});
/**
 * An action has no database: it checks that the caller is signed in with a verified email and hands
 * `workspaceId` on, and every check of who may do what runs in the guarded internal query or
 * mutation it calls (membership is resolved there, never here). Because the wrapper itself checks
 * no membership, it is stamped `"identity"`: each public action must be reviewed in
 * `PUBLIC_ALLOWLIST`, which names the guarded internal function that does check.
 */
const rawGuardedAction = customAction(action, {
  ...forWs,
  input: async (ctx, { workspaceId }) => ({
    ctx: { identity: await requireVerifiedIdentity(ctx), workspaceId },
    args: {},
  }),
});
const rawIdentityQuery = customQuery(query, {
  args: {},
  input: async (ctx) => ({
    ctx: { ...ctx, identity: await requireLiveIdentity(ctx) },
    args: {},
  }),
});
const rawIdentityMutation = customMutation(mutation, {
  args: {},
  input: async (ctx) => ({
    ctx: { ...ctx, identity: await requireLiveIdentity(ctx) },
    args: {},
  }),
});
/** Stamps the registered function with the kind of guard that built it (read by the coverage tests). */
export const markGuard = <F extends (...a: any[]) => object>(
  raw: F,
  kind: "workspace" | "identity" | "agent",
): F => ((...a: Parameters<F>) => Object.assign(raw(...a), { __rumikGuard: kind })) as F;
/** ctx `{ access, db (wrapped reader), sys: RawLookups & { db } }` */
export const guardedQuery = markGuard(rawGuardedQuery, "workspace");
/** ctx `{ access, db (wrapped writer), sys: Sys }` */
export const guardedMutation = markGuard(rawGuardedMutation, "workspace");
/** Like `guardedQuery` and `guardedMutation`, for an internal function an action calls with the caller's identity. */
export const guardedInternalQuery = markGuard(rawGuardedInternalQuery, "workspace");
export const guardedInternalMutation = markGuard(rawGuardedInternalMutation, "workspace");
/** ctx `{ identity: VerifiedIdentity, workspaceId }`, plus the `workspaceId` client arg; no `db`. */
export const guardedAction = markGuard(rawGuardedAction, "identity");
/** ctx `{ identity: VerifiedIdentity, db (raw) }`; must be allowlisted (issue 07b) */
export const identityQuery = markGuard(rawIdentityQuery, "identity");
export const identityMutation = markGuard(rawIdentityMutation, "identity");
