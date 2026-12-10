import {
  scopeKey,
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
  allocateIssueNumber(): Promise<number>;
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
    return {
      access,
      db: wrapDatabaseWriter(access, db, toRules(policy), deny),
      sys: {
        db: wrapDatabaseWriter(access, db, serverOnlyRules(policy), deny),
        appendOperation: notImplemented,
        allocateIssueNumber: notImplemented,
        bumpAccessVersion: notImplemented,
      } satisfies Sys,
    };
  }
  return {
    access,
    db: wrapDatabaseReader(access, ctx.db, toRules(policy), deny),
    sys: { db: wrapDatabaseReader(access, ctx.db, serverOnlyRules(policy), deny) },
  };
}

function notImplemented(): never {
  throw new Error("not implemented");
}
