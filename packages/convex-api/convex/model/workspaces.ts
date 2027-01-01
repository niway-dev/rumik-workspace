import { suggestUsername } from "@rumik/domain/people";
import { newLogicalId, scopeKey, type Actor } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { appendOperationWith, type Access } from "../lib/guard";
import type { VerifiedIdentity } from "../lib/identity";
import { toLogicalRow } from "../lib/rootKinds";
import { rateLimit } from "../lib/rateLimits";
import { requireTrialWorkspaceQuota } from "../lib/trialQuotas";
import { requireAdmin, requireMemberActor } from "./access";
import { createTeamRows } from "./teams";
import {
  validateBranchNameTemplate,
  validateDescription,
  validateName,
  validateSlug,
  validateTimezone,
  validateIssuePrefix,
  validateUppercaseKey,
} from "./validation";
import { isWorkspaceActive } from "../lib/workspaceState";

export type CreateWorkspaceInput = {
  name: string;
  slug: string;
  issuePrefix: string;
  timezone: string;
  displayName: string;
  firstTeam: { name: string; key: string };
};

/**
 * Runs before the caller is a member, so `ctx.db` is the raw writer: it reads and writes every table
 * itself (`issueCounters` and `operations` are `serverOnly` through the guarded ctx). Inserts the
 * workspace, its counter, the owner member, the first team and the owner's lead row, and writes the
 * member, team and teamMember `create` operations; the workspace row writes none.
 */
export async function createWorkspace(
  ctx: { db: GenericDatabaseWriter<DataModel> },
  identity: VerifiedIdentity,
  input: CreateWorkspaceInput,
): Promise<{ workspaceId: string; slug: string }> {
  const name = validateName(input.name, "name");
  const slug = validateSlug(input.slug);
  const issuePrefix = validateIssuePrefix(input.issuePrefix, "issuePrefix");
  const timezone = validateTimezone(input.timezone);
  const displayName = validateName(input.displayName, "displayName");
  const teamName = validateName(input.firstTeam.name, "firstTeam.name");
  const teamKey = validateUppercaseKey(input.firstTeam.key, "firstTeam.key");

  const taken = await ctx.db
    .query("workspaces")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .first();
  if (taken !== null) throw appError("CONFLICT", "Slug is already taken", { field: "slug" });

  await requireTrialWorkspaceQuota(ctx.db, identity.tokenIdentifier);

  const now = Date.now();
  // Last before writes so validation, slug conflicts and trial caps never spend a token.
  const limit = await rateLimit(ctx, {
    name: "workspaceCreates",
    key: identity.tokenIdentifier,
    throws: false,
  });
  if (!limit.ok) {
    throw appError("RATE_LIMITED", "Too many workspaces created in a short time; try again later", {
      retryAfterMs: Math.max(0, (limit.retryAt ?? now) - now),
    });
  }

  const workspaceId = newLogicalId();
  const memberId = newLogicalId();
  const actor: Actor = { kind: "member", id: memberId };

  await ctx.db.insert("workspaces", {
    id: workspaceId,
    workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    name,
    slug,
    issuePrefix,
    previousPrefixes: [],
    timezone,
  });
  await ctx.db.insert("issueCounters", { workspaceId, next: 1 });

  const member = {
    id: memberId,
    workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: actor,
    userId: identity.tokenIdentifier,
    email: identity.email.toLowerCase(),
    role: "owner" as const,
    status: "active" as const,
    accessVersion: 1,
    displayName,
    username: suggestUsername(displayName),
  };
  await ctx.db.insert("members", member);
  await appendOperationWith(ctx.db, workspaceId, actor, {
    kind: "create",
    scopeKey: member.scopeKey,
    rootKind: "member",
    rootId: memberId,
    rootRev: 1,
    entityKind: "member",
    entityId: memberId,
    // Member privacy: the feed reaches every reader of `ws`, so `email` and `userId` stay out.
    patch: toLogicalRow("members", member),
  });

  await createTeamRows({ rows: ctx.db, ops: ctx.db }, workspaceId, actor, {
    name: teamName,
    key: teamKey,
    leadMemberId: memberId,
  });
  await writeAuditEvent(ctx.db, {
    workspaceId,
    action: "workspace.created",
    actor,
    target: { kind: "workspace", id: workspaceId },
    outcome: "success",
    metadata: { scopeKeys: ["ws"] },
  });

  return { workspaceId, slug };
}

/** Active memberships of the caller, across workspaces, by name then id. Reads through the raw `ctx.db`. */
export async function listMyWorkspaces(
  ctx: { db: GenericDatabaseReader<DataModel> },
  identity: VerifiedIdentity,
): Promise<
  { workspaceId: string; name: string; slug: string; role: "owner" | "admin" | "member" }[]
> {
  const memberships = await ctx.db
    .query("members")
    .withIndex("by_user", (q) => q.eq("userId", identity.tokenIdentifier))
    .collect();
  const result = [];
  for (const membership of memberships) {
    if (membership.status !== "active") continue;
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", membership.workspaceId))
      .first();
    if (!isWorkspaceActive(workspace)) continue;
    result.push({
      workspaceId: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      role: membership.role,
    });
  }
  return result.sort(
    (a, b) => a.name.localeCompare(b.name) || a.workspaceId.localeCompare(b.workspaceId),
  );
}

async function loadWorkspace(ctx: { db: GenericDatabaseReader<DataModel> }, workspaceId: string) {
  const workspace = await ctx.db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
  return workspace;
}

export async function getWorkspace(ctx: { db: GenericDatabaseReader<DataModel> }, access: Access) {
  const workspace = await loadWorkspace(ctx, access.workspaceId);
  return {
    workspaceId: workspace.id,
    name: workspace.name,
    slug: workspace.slug,
    issuePrefix: workspace.issuePrefix,
    timezone: workspace.timezone,
    /** `null` while the workspace uses the default template. */
    branchNameTemplate: workspace.branchNameTemplate ?? null,
    me: {
      memberId: access.member.id,
      role: access.member.role,
      accessVersion: access.accessVersion,
      displayName: access.member.displayName,
    },
  };
}

/** Admin only. Changes nothing, and writes no operation, when every given value equals the stored one. */
export async function updateWorkspace(
  ctx: {
    db: GenericDatabaseWriter<DataModel>;
    sys: {
      db: GenericDatabaseWriter<DataModel>;
      appendOperation: (op: Parameters<typeof appendOperationWith>[3]) => Promise<unknown>;
    };
  },
  access: Access,
  input: {
    name?: string;
    timezone?: string;
    branchNameTemplate?: string | null;
    description?: string;
  },
): Promise<null> {
  requireMemberActor(access);
  requireAdmin(access);
  const workspace = await loadWorkspace(ctx, access.workspaceId);

  const patch: {
    name?: string;
    timezone?: string;
    branchNameTemplate?: string | null;
    description?: string | null;
  } = {};
  if (input.name !== undefined) {
    const name = validateName(input.name, "name");
    if (name !== workspace.name) patch.name = name;
  }
  if (input.timezone !== undefined) {
    const timezone = validateTimezone(input.timezone);
    if (timezone !== workspace.timezone) patch.timezone = timezone;
  }
  if (input.branchNameTemplate !== undefined) {
    // `null` goes back to the default; it reaches clients as an explicit `null`.
    const template =
      input.branchNameTemplate === null
        ? null
        : validateBranchNameTemplate(input.branchNameTemplate);
    if (template !== (workspace.branchNameTemplate ?? null)) patch.branchNameTemplate = template;
  }
  if (input.description !== undefined) {
    const description = validateDescription(input.description);
    if (description !== (workspace.description ?? null)) patch.description = description;
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = workspace.rev + 1;
  await ctx.db.patch(workspace._id, {
    ...patch,
    // A `null` template removes the stored field (patching with `undefined` unsets it).
    ...(patch.branchNameTemplate === null ? { branchNameTemplate: undefined } : {}),
    ...(patch.description === null ? { description: undefined } : {}),
    rev,
    updatedAt: Date.now(),
  } as Parameters<typeof ctx.db.patch<"workspaces">>[1]);
  await ctx.sys.appendOperation({
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "workspace",
    rootId: workspace.id,
    rootRev: rev,
    entityKind: "workspace",
    entityId: workspace.id,
    patch,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "workspace.settings_updated",
    ...auditActorOf(access),
    target: { kind: "workspace", id: workspace.id },
    outcome: "success",
    metadata: { count: Object.keys(patch).length, scopeKeys: ["ws"] },
  });
  return null;
}
