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
import { wrapDatabaseReader, wrapDatabaseWriter } from "convex-helpers/server/rowLevelSecurity";
import type { DataModel, Doc } from "../_generated/dataModel";
import type { DatabaseReader, MutationCtx, QueryCtx } from "../_generated/server";
import { appError } from "./errors";
import type { VerifiedIdentity } from "./identity";
import { policy, serverOnlyRules, toRules } from "./policy";

/** `ctx.access` in a guarded function (`ctx.auth` stays Convex's own). */
export type Access = {
  workspaceId: string;
  member: Doc<"members">;
  /** `{ kind: "member", id: member.id }` */
  actor: Actor;
  accessVersion: number;
  /** `ws`, `user:<memberId>`, `team:<id>` for the caller's own teams, and every team for an admin. */
  readableScopes: ReadonlySet<string>;
  /** `ws`, `user:<memberId>` and `team:<id>` for the caller's own teams only. */
  writableScopes: ReadonlySet<string>;
  /** Memberships only: an admin's `teamIds` hold just the teams they belong to. */
  teamIds: ReadonlySet<string>;
  leadTeamIds: ReadonlySet<string>;
  /** True for owners too. */
  isOwner: boolean;
  isAdmin: boolean;
};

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
  const workspace = await db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");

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
  if (member.status === "suspended") throw appError("MEMBER_REVOKED", "Membership is suspended");

  const memberships = (
    await db
      .query("teamMembers")
      .withIndex("by_ws_member", (q) => q.eq("workspaceId", workspaceId).eq("memberId", member.id))
      .collect()
  ).filter((row) => row.archivedAt === undefined);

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
    isOwner: member.role === "owner",
    isAdmin,
  };
}

/** `ctx.sys` of a guarded mutation: the server-owned tables and the bookkeeping that must not go through `ctx.db`. */
export type Sys = {
  /** Wrapped: only the `serverOnly` tables are allowed, everything else is denied. */
  db: GenericDatabaseWriter<DataModel>;
  appendOperation(
    op: Omit<OperationEnvelope, "actor" | "operationId" | "source"> & {
      operationId?: string;
      source?: OperationSource;
      rootRev?: number;
    },
  ): Promise<{ seq: number }>;
  /** Returns the workspace's next issue number and advances the counter; no counter row is `INTERNAL`. */
  allocateIssueNumber(): Promise<number>;
  /**
   * Patches `accessVersion + 1`, `rev + 1` and `updatedAt` on a member through the raw db and
   * returns the new `accessVersion`. It writes no operation: the caller appends the `member update`.
   */
  bumpAccessVersion(memberId: string): Promise<number>;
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
  sys: { db: GenericDatabaseReader<DataModel> };
}>;
export async function buildGuardedCtx(
  ctx: QueryCtx | MutationCtx,
  identity: VerifiedIdentity,
  workspaceId: string,
): Promise<{ access: Access; db: GenericDatabaseReader<DataModel>; sys: object }> {
  const access = await computeAuth(ctx.db, identity, workspaceId);
  if ("insert" in ctx.db) {
    const db = ctx.db;
    const sysDb = wrapDatabaseWriter(access, db, serverOnlyRules(policy), deny);
    return {
      access,
      db: wrapDatabaseWriter(access, db, toRules(policy), deny),
      sys: {
        db: sysDb,
        appendOperation: (op) => appendOperation(sysDb, access, op),
        allocateIssueNumber: () => allocateIssueNumber(sysDb, access.workspaceId),
        bumpAccessVersion: (memberId) => bumpAccessVersion(db, access.workspaceId, memberId),
      } satisfies Sys,
    };
  }
  return {
    access,
    db: wrapDatabaseReader(access, ctx.db, toRules(policy), deny),
    sys: { db: wrapDatabaseReader(access, ctx.db, serverOnlyRules(policy), deny) },
  };
}

function checkedScopeKey(value: string): string {
  try {
    parseScopeKey(value);
  } catch (error) {
    if (error instanceof ScopeKeyError) throw appError("VALIDATION", error.message);
    throw error;
  }
  return value;
}

async function appendOperation(
  sysDb: GenericDatabaseWriter<DataModel>,
  access: Access,
  op: Parameters<Sys["appendOperation"]>[0],
): Promise<{ seq: number }> {
  const { rootRev, ...envelope } = op;
  checkedScopeKey(envelope.scopeKey);
  if (envelope.fromScopeKey !== undefined) checkedScopeKey(envelope.fromScopeKey);

  const operationId = envelope.operationId ?? newLogicalId();
  const duplicate = await sysDb
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  if (duplicate !== null) throw appError("CONFLICT", "Operation already exists", { operationId });

  const { workspaceId } = access;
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
    ...(rootRev === undefined ? {} : { rootRev }),
    actor: access.actor,
    source: envelope.source ?? "app",
    createdAt: Date.now(),
  });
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
