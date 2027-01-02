import { newLogicalId, type ScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canWriteLabel } from "../lib/policy";
import { requireMemberActor } from "./access";
import { loadTeam } from "./teams";
import { validateColor, validateName } from "./validation";
import {
  assertNameFree,
  findReplay,
  parseContentScope,
  requireLogicalId,
  stripSystem,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

async function scopeLabels(ctx: ReadCtx, access: Access, scope: string) {
  return await ctx.db
    .query("labels")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope))
    .collect();
}

/** Every label the caller can read: `ws` and the readable teams (the guarded reader drops the rest). */
export async function listLabels(ctx: ReadCtx, access: Access) {
  const rows = await ctx.db
    .query("labels")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", access.workspaceId))
    .collect();
  return rows.map(stripSystem);
}

/** The label of this workspace the caller can read, else `NOT_FOUND`. */
export async function loadLabel(
  ctx: ReadCtx,
  access: Access,
  labelId: string,
): Promise<Doc<"labels">> {
  const row = await ctx.db
    .query("labels")
    .withIndex("by_logical_id", (q) => q.eq("id", labelId))
    .first();
  if (row === null || row.workspaceId !== access.workspaceId) {
    throw appError("NOT_FOUND", "Label not found");
  }
  return row;
}

export async function createLabel(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; scopeKey: string; name: string; color: string },
): Promise<{ labelId: string }> {
  requireMemberActor(access);
  const scope = parseContentScope(input.scopeKey);
  if (scope.kind === "team") await loadTeam(ctx, access, scope.teamId);
  if (!canWriteLabel(access, input.scopeKey)) {
    throw appError("FORBIDDEN", "No permission to write this label");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "create",
    rootKind: "label",
    scopeKey: input.scopeKey,
  });
  if (replay !== null) return { labelId: replay.entityId };
  return await insertLabel(ctx, access, input);
}

/** The new label and its operation, for `createLabel` and `labels.create`. Checks no role: callers do. */
export async function insertLabel(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; scopeKey: string; name: string; color: string },
): Promise<{ labelId: string }> {
  requireLogicalId(input.operationId, "operationId");
  const name = validateName(input.name, "name");
  const color = validateColor(input.color);
  assertNameFree(
    (await scopeLabels(ctx, access, input.scopeKey)).map((row) => row.name),
    name,
  );

  const now = Date.now();
  const id = newLogicalId();
  const row = {
    id,
    workspaceId: access.workspaceId,
    scopeKey: input.scopeKey,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    name,
    color,
  };
  await ctx.db.insert("labels", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: input.scopeKey as ScopeKey,
    rootKind: "label",
    rootId: id,
    rootRev: 1,
    entityKind: "label",
    entityId: id,
    patch: row,
  });
  return { labelId: id };
}

export async function updateLabel(
  ctx: WriteCtx,
  access: Access,
  input: { operationId: string; labelId: string; name?: string; color?: string },
): Promise<null> {
  requireMemberActor(access);
  const label = await loadLabel(ctx, access, input.labelId);
  if (!canWriteLabel(access, label.scopeKey)) {
    throw appError("FORBIDDEN", "No permission to write this label");
  }
  const replay = await findReplay(ctx, access, input.operationId, {
    kind: "update",
    rootKind: "label",
    rootId: input.labelId,
  });
  if (replay !== null) return null;
  requireLogicalId(input.operationId, "operationId");
  const patch: { name?: string; color?: string } = {};
  if (input.name !== undefined) {
    const name = validateName(input.name, "name");
    if (name !== label.name) {
      const siblings = await scopeLabels(ctx, access, label.scopeKey);
      assertNameFree(
        siblings.filter((row) => row.id !== label.id).map((row) => row.name),
        name,
      );
      patch.name = name;
    }
  }
  if (input.color !== undefined) {
    const color = validateColor(input.color);
    if (color !== label.color) patch.color = color;
  }
  if (Object.keys(patch).length === 0) return null;

  const rev = label.rev + 1;
  await ctx.db.patch(label._id, { ...patch, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "update",
    scopeKey: label.scopeKey as ScopeKey,
    rootKind: "label",
    rootId: label.id,
    rootRev: rev,
    entityKind: "label",
    entityId: label.id,
    patch,
  });
  return null;
}
