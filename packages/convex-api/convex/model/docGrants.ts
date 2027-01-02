import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { appendOperationWith, type Access } from "../lib/guard";
import { canRead, canWrite } from "../lib/policy";
import { toLogicalRow } from "../lib/rootKinds";
import { requireMemberActor } from "./access";
import { loadDoc } from "./docs";
import { operationMeta } from "./issues";
import { requireLogicalId, type ReadCtx, type WriteCtx } from "./shared";
import { loadTeam } from "./teams";

export const MAX_ACTIVE_GRANTS_PER_DOC = 20;
export const MAX_SHARED_OUT_GRANTS = 1000;
const MAX_SHARED_OUT_TEAMS = 500;

export type DocGrantView = Omit<Doc<"docGrants">, "_id" | "_creationTime">;
const toGrantView = ({ _id, _creationTime, ...rest }: Doc<"docGrants">): DocGrantView => rest;

/**
 * Shares a `team:` doc with another team, read-only (`view`) or with body and comment edits
 * (`edit`). Governance: a member of the source scope does it, never an agent. A grant never
 * moves the doc: only the minimal shell (title, slug, icon, status) syncs on `team:<grantee>`.
 * Re-granting a revoked pair revives its row (one row per workspace, doc and grantee).
 */
export async function grantToTeam(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    grantId: string;
    docId: string;
    granteeTeamId: string;
    role: "view" | "edit";
  },
): Promise<{ grantId: string; rev: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  if (!doc.scopeKey.startsWith("team:")) {
    throw appError("VALIDATION", "Only a team document can be shared with another team", {
      field: "docId",
    });
  }
  if (!canWrite(access, doc.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to the document's scope");
  }
  const sourceTeamId = doc.scopeKey.slice("team:".length);
  // A grant is a create, a role change or a revive (both `update`): any of them replays as itself.
  const scope = `team:${input.granteeTeamId}` as const;
  const existing = await ctx.sys.docGrantRows(doc.id);
  const prior = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", input.operationId))
    .first();
  if (prior !== null) {
    if (
      prior.workspaceId !== access.workspaceId ||
      prior.rootKind !== "docGrant" ||
      (prior.kind !== "create" && prior.kind !== "update") ||
      prior.scopeKey !== scope ||
      !existing.some((row) => row.id === prior.rootId)
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { grantId: prior.rootId, rev: prior.rootRev ?? 1 };
  }
  requireLogicalId(input.operationId, "operationId");
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  if (input.granteeTeamId === sourceTeamId) {
    throw appError("VALIDATION", "The grantee must be another team", { field: "granteeTeamId" });
  }
  await loadTeam(ctx, access, input.granteeTeamId);

  const active = existing.filter((row) => row.archivedAt === undefined);
  const current = existing.find((row) => row.granteeTeamId === input.granteeTeamId);
  if (current !== undefined && current.archivedAt === undefined) {
    if (current.role === input.role) return { grantId: current.id, rev: current.rev };
    // A role change is an update of the live row.
    const rev = current.rev + 1;
    const meta = operationMeta(access, input.operationId);
    await ctx.db.patch(current._id, { role: input.role, rev, updatedAt: Date.now() });
    await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
      operationId: meta.operationId,
      source: meta.source,
      onBehalfOf: meta.onBehalfOf,
      kind: "update",
      scopeKey: current.scopeKey as `team:${string}`,
      rootKind: "docGrant",
      rootId: current.id,
      rootRev: rev,
      entityKind: "docGrant",
      entityId: current.id,
      patch: { role: input.role },
    });
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "doc_grant.shared",
      ...auditActorOf(access),
      target: { kind: "doc_grant", id: current.id },
      outcome: "success",
      metadata: {
        docId: doc.id,
        granteeTeamId: input.granteeTeamId,
        grantRoleBefore: current.role,
        grantRoleAfter: input.role,
        scopeKeys: [doc.scopeKey, scope],
      },
    });
    return { grantId: current.id, rev };
  }
  if (active.length >= MAX_ACTIVE_GRANTS_PER_DOC) {
    throw appError(
      "VALIDATION",
      `A document can be shared with at most ${MAX_ACTIVE_GRANTS_PER_DOC} teams`,
      { field: "granteeTeamId", reason: "grantLimit" },
    );
  }

  const now = Date.now();
  const meta = operationMeta(access, input.operationId);
  if (current !== undefined) {
    // Revive: the scrubbed row gets its snapshot back.
    const rev = current.rev + 1;
    const revived = {
      role: input.role,
      grantedByMemberId: access.member.id,
      docNumber: doc.number,
      docTitle: doc.title,
      docSlug: doc.slug,
      docStatus: doc.status,
      sourceTeamId,
      sourceScopeKey: doc.scopeKey,
      rev,
      updatedAt: now,
    };
    await ctx.sys.reviveDocGrant(current._id, { ...revived, docIcon: doc.icon });
    const { archivedAt: _archived, ...live } = current;
    await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
      operationId: meta.operationId,
      source: meta.source,
      onBehalfOf: meta.onBehalfOf,
      kind: "update",
      scopeKey: scope,
      rootKind: "docGrant",
      rootId: current.id,
      rootRev: rev,
      entityKind: "docGrant",
      entityId: current.id,
      patch: {
        ...toLogicalRow("docGrants", {
          ...live,
          ...revived,
          ...(doc.icon === undefined ? {} : { docIcon: doc.icon }),
        }),
        archivedAt: null,
        ...(doc.icon === undefined ? { docIcon: null } : {}),
      },
    });
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "doc_grant.shared",
      ...auditActorOf(access),
      target: { kind: "doc_grant", id: current.id },
      outcome: "success",
      metadata: {
        docId: doc.id,
        granteeTeamId: input.granteeTeamId,
        grantRoleAfter: input.role,
        scopeKeys: [doc.scopeKey, scope],
      },
    });
    return { grantId: current.id, rev };
  }

  requireLogicalId(input.grantId, "grantId");
  if (await ctx.sys.docIdUsed("docGrant", input.grantId)) {
    throw appError("CONFLICT", "grantId is already used", { field: "grantId" });
  }
  const row = {
    id: input.grantId,
    workspaceId: access.workspaceId,
    scopeKey: scope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: meta.actor,
    docId: doc.id,
    sourceTeamId,
    sourceScopeKey: doc.scopeKey,
    granteeTeamId: input.granteeTeamId,
    role: input.role,
    grantedByMemberId: access.member.id,
    docNumber: doc.number,
    docTitle: doc.title,
    docSlug: doc.slug,
    docStatus: doc.status,
    ...(doc.icon === undefined ? {} : { docIcon: doc.icon }),
  };
  await ctx.db.insert("docGrants", row);
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: meta.operationId,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "create",
    scopeKey: scope,
    rootKind: "docGrant",
    rootId: row.id,
    rootRev: 1,
    entityKind: "docGrant",
    entityId: row.id,
    patch: row,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "doc_grant.shared",
    ...auditActorOf(access),
    target: { kind: "doc_grant", id: row.id },
    outcome: "success",
    metadata: {
      docId: doc.id,
      granteeTeamId: input.granteeTeamId,
      grantRoleAfter: input.role,
      scopeKeys: [doc.scopeKey, scope],
    },
  });
  return { grantId: row.id, rev: 1 };
}

/**
 * Revokes the grant for one team: its row is archived and scrubbed, and any issue of that team
 * that pointed at the doc as its spec loses the link. Governance: a member of the source scope.
 */
export async function revokeDocGrant(
  ctx: WriteCtx,
  access: Access,
  input: { docId: string; granteeTeamId: string },
): Promise<{ revoked: number }> {
  requireMemberActor(access);
  const doc = await loadDoc(ctx, access, input.docId);
  if (!canWrite(access, doc.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to the document's scope");
  }
  const active = (await ctx.sys.docGrantRows(doc.id)).find(
    (row) => row.granteeTeamId === input.granteeTeamId && row.archivedAt === undefined,
  );
  const revoked = await ctx.sys.revokeDocGrants(doc.id, input.granteeTeamId);
  if (revoked > 0) {
    await ctx.sys.clearUnreadableSpecDocLinks(doc.id, { reason: "unshared" });
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "doc_grant.revoked",
      ...auditActorOf(access),
      target: { kind: "doc_grant", id: active?.id ?? doc.id },
      outcome: "success",
      metadata: {
        docId: doc.id,
        granteeTeamId: input.granteeTeamId,
        count: revoked,
        ...(active === undefined ? {} : { grantRoleBefore: active.role }),
        scopeKeys: [doc.scopeKey, `team:${input.granteeTeamId}`],
      },
    });
  }
  return { revoked };
}

/** The doc's active grants, for the members of its scope (a grantee sees its own row only). */
export async function listDocGrants(
  ctx: ReadCtx,
  access: Access,
  input: { docId: string },
): Promise<DocGrantView[]> {
  const doc = await loadDoc(ctx, access, input.docId);
  const rows = await ctx.db
    .query("docGrants")
    .withIndex("by_ws_doc", (q) => q.eq("workspaceId", access.workspaceId).eq("docId", doc.id))
    .collect();
  return rows.filter((row) => row.archivedAt === undefined).map(toGrantView);
}

export type SharedOutView = Pick<Doc<"docGrants">, "docId" | "granteeTeamId" | "role">;

/** See `docs/features/workspace-and-teams.md` (Team overview: shared out). */
export async function listSharedOut(
  ctx: ReadCtx,
  access: Access,
  input: { teamId: string },
): Promise<SharedOutView[]> {
  const source = await loadTeam(ctx, access, input.teamId);
  const sourceScopeKey = `team:${source.id}` as const;
  if (!canRead(access, sourceScopeKey)) {
    throw appError("FORBIDDEN", "No read access to this scope");
  }
  const teams = await ctx.db
    .query("teams")
    .withIndex("by_ws_key", (q) => q.eq("workspaceId", access.workspaceId))
    .take(MAX_SHARED_OUT_TEAMS);

  const rows: Doc<"docGrants">[] = [];
  for (const grantee of teams) {
    if (grantee.id === source.id) continue;
    if (rows.length === MAX_SHARED_OUT_GRANTS) break;
    rows.push(
      ...(await ctx.db
        .query("docGrants")
        .withIndex("by_ws_scope_source_archived_docNumber", (q) =>
          q
            .eq("workspaceId", access.workspaceId)
            .eq("scopeKey", `team:${grantee.id}`)
            .eq("sourceScopeKey", sourceScopeKey)
            .eq("archivedAt", undefined),
        )
        .take(MAX_SHARED_OUT_GRANTS - rows.length)),
    );
  }

  const inScope = new Map<string, boolean>();
  for (const { docId } of rows) {
    if (inScope.has(docId)) continue;
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first();
    inScope.set(
      docId,
      doc !== null &&
        doc.workspaceId === access.workspaceId &&
        doc.scopeKey === sourceScopeKey &&
        doc.archivedAt === undefined,
    );
  }
  return rows
    .filter((row) => inScope.get(row.docId) === true)
    .map(({ docId, granteeTeamId, role }) => ({ docId, granteeTeamId, role }));
}
