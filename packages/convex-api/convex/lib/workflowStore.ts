import { newLogicalId, scopeKey, type ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter, Scheduler } from "convex/server";
import { internal } from "../_generated/api";
import type { DataModel, Doc } from "../_generated/dataModel";
import type { StatusCategory } from "../model/defaultStatuses";
import type { Access, AppendOperationInput } from "./guard";

type StatusWriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: {
    appendOperation: (op: AppendOperationInput) => Promise<{ seq: number }>;
  };
};

type RuleWriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  scheduler: Scheduler;
};

export async function insertStatusRow(
  ctx: StatusWriteCtx,
  access: Access,
  input: {
    id: string;
    teamId: string;
    name: string;
    category: StatusCategory;
    position: number;
    operationId: string;
  },
): Promise<void> {
  const now = Date.now();
  const row = {
    id: input.id,
    workspaceId: access.workspaceId,
    scopeKey: scopeKey.team(input.teamId),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    teamId: input.teamId,
    name: input.name,
    category: input.category,
    position: input.position,
  };
  await ctx.db.insert("statuses", row);
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: row.scopeKey,
    rootKind: "status",
    rootId: row.id,
    rootRev: 1,
    entityKind: "status",
    entityId: row.id,
    patch: row,
  });
}

export async function patchStatusRow(
  ctx: StatusWriteCtx,
  status: Doc<"statuses">,
  patch: { name?: string; position?: number },
  operationId: string,
): Promise<void> {
  const rev = status.rev + 1;
  await ctx.db.patch(status._id, { ...patch, rev, updatedAt: Date.now() });
  await ctx.sys.appendOperation({
    operationId,
    kind: "update",
    scopeKey: status.scopeKey as ScopeKey,
    rootKind: "status",
    rootId: status.id,
    rootRev: rev,
    entityKind: "status",
    entityId: status.id,
    patch,
  });
}

export async function insertRuleRow(
  ctx: Pick<RuleWriteCtx, "db">,
  access: Access,
  input: {
    teamId: string;
    trigger: Doc<"automationRules">["trigger"];
    action: Doc<"automationRules">["action"];
    repoLinkId?: string;
    targetBranchGlob?: string;
    allowBackward?: boolean;
    enabled: boolean;
    position: number;
  },
): Promise<{ ruleId: string }> {
  const now = Date.now();
  const id = newLogicalId();
  await ctx.db.insert("automationRules", {
    id,
    workspaceId: access.workspaceId,
    teamId: input.teamId,
    provider: "github",
    trigger: input.trigger,
    action: input.action,
    ...(input.repoLinkId === undefined ? {} : { repoLinkId: input.repoLinkId }),
    ...(input.targetBranchGlob === undefined ? {} : { targetBranchGlob: input.targetBranchGlob }),
    ...(input.allowBackward === true ? { allowBackward: true } : {}),
    position: input.position,
    enabled: input.enabled,
    createdBy: access.actor,
    createdAt: now,
    updatedAt: now,
  });
  return { ruleId: id };
}

export async function patchRuleAndForget(
  ctx: RuleWriteCtx,
  access: Access,
  rule: Doc<"automationRules">,
  fields: Partial<Doc<"automationRules">>,
): Promise<void> {
  await ctx.db.patch(rule._id, { ...fields, stateVersion: (rule.stateVersion ?? 0) + 1 });
  await ctx.scheduler.runAfter(0, internal.githubInternal.pruneStaleRuleState, {
    workspaceId: access.workspaceId,
    ruleId: rule.id,
    cursor: null,
  });
}

export async function patchRulePosition(
  ctx: Pick<RuleWriteCtx, "db">,
  rule: Doc<"automationRules">,
  position: number,
): Promise<void> {
  await ctx.db.patch(rule._id, { position, updatedAt: Date.now() });
}
