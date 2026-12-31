import { v, type Infer } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type DatabaseReader,
  type MutationCtx,
} from "./_generated/server";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import { newBudget } from "./lib/batchBudget";
import { appError } from "./lib/errors";
import { MANIFEST_TABLES, ruleOf } from "./lib/workspaceManifest";
import { deleteWorkspaceBuckets, drainTable, hasRows, PURGE_STEPS } from "./lib/workspacePurge";

/** See docs/features/data-export-and-deletion.md. */
export const WAITING_PERIOD_MS = 14 * 24 * 60 * 60_000;

const COUNT_PAGE = { numItems: 100, maximumBytesRead: 4 * 1024 * 1024 };
const DUE_PER_RUN = 100;

export async function findWorkspaceById(db: DatabaseReader, workspaceId: string) {
  return await db
    .query("workspaces")
    .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
    .first();
}

export function assertConfirmation(slug: string, confirmSlug: string | undefined): void {
  if (confirmSlug !== undefined && confirmSlug !== slug) {
    throw appError("VALIDATION", "confirmSlug must be the workspace slug");
  }
}

export const findBySlug = internalQuery({
  args: { slug: v.string() },
  handler: async (ctx, { slug }) => {
    const workspace = await ctx.db
      .query("workspaces")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .first();
    if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
    return { workspaceId: workspace.id, deletion: workspace.deletion ?? null };
  },
});

export const countPage = internalQuery({
  args: { workspaceId: v.string(), table: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (
    ctx,
    args,
  ): Promise<{ count: number; cursor: string | null; isDone: boolean }> => {
    const table = args.table as TableNames;
    const { workspaceId } = args;
    const rule = ruleOf(table);
    if (rule.kind === "shared") {
      return { count: await rule.count(ctx.db, workspaceId), cursor: null, isDone: true };
    }
    if (!("rows" in rule)) return { count: 0, cursor: null, isDone: true };
    const result = await rule
      .rows(ctx.db, workspaceId)
      .paginate({ ...COUNT_PAGE, cursor: args.cursor });
    return { count: result.page.length, cursor: result.continueCursor, isDone: result.isDone };
  },
});

async function countRows(ctx: ActionCtx, workspaceId: string) {
  const rows: Record<string, number> = {};
  let total = 0;
  for (const table of MANIFEST_TABLES) {
    if (ruleOf(table).kind === "kept") continue;
    let cursor: string | null = null;
    let count = 0;
    for (;;) {
      const page: { count: number; cursor: string | null; isDone: boolean } = await ctx.runQuery(
        internal.workspaceDeletion.countPage,
        { workspaceId, table, cursor },
      );
      count += page.count;
      cursor = page.cursor;
      if (page.isDone) break;
    }
    rows[table] = count;
    total += count;
  }
  return { rows, total };
}

export const workspaceDeletionReport = internalAction({
  args: { workspaceId: v.string() },
  handler: async (ctx, { workspaceId }): Promise<{ rows: Record<string, number>; total: number }> =>
    await countRows(ctx, workspaceId),
});

type Found = { workspaceId: string; deletion: Doc<"workspaces">["deletion"] | null };
type OperatorResult = {
  workspaceId: string;
  dryRun: boolean;
  counts?: Record<string, number>;
  purgeAfter?: number;
};

const operatorArgs = {
  slug: v.string(),
  confirmSlug: v.optional(v.string()),
  operatorEmail: v.optional(v.string()),
};

async function findConfirmed(
  ctx: ActionCtx,
  { slug, confirmSlug }: { slug: string; confirmSlug?: string },
): Promise<Found> {
  assertConfirmation(slug, confirmSlug);
  return await ctx.runQuery(internal.workspaceDeletion.findBySlug, { slug });
}

export const requestWorkspaceDeletion = internalAction({
  args: operatorArgs,
  handler: async (ctx, args): Promise<OperatorResult> => {
    const { workspaceId } = await findConfirmed(ctx, args);
    if (args.confirmSlug === undefined) {
      return { workspaceId, dryRun: true, counts: (await countRows(ctx, workspaceId)).rows };
    }
    const purgeAfter: number = await ctx.runMutation(internal.workspaceDeletion.markRequested, {
      workspaceId,
      operatorEmail: args.operatorEmail,
    });
    return { workspaceId, dryRun: false, purgeAfter };
  },
});

export const cancelWorkspaceDeletion = internalAction({
  args: operatorArgs,
  handler: async (ctx, args): Promise<OperatorResult> => {
    const { workspaceId, deletion } = await findConfirmed(ctx, args);
    if (args.confirmSlug === undefined) {
      return { workspaceId, dryRun: true, purgeAfter: deletion?.purgeAfter };
    }
    await ctx.runMutation(internal.workspaceDeletion.markCancelled, {
      workspaceId,
      operatorEmail: args.operatorEmail,
    });
    return { workspaceId, dryRun: false };
  },
});

export const purgeWorkspace = internalAction({
  args: operatorArgs,
  handler: async (ctx, args): Promise<OperatorResult> => {
    const { workspaceId } = await findConfirmed(ctx, args);
    if (args.confirmSlug === undefined) {
      return { workspaceId, dryRun: true, counts: (await countRows(ctx, workspaceId)).rows };
    }
    await ctx.runMutation(internal.workspaceDeletion.startPurge, { workspaceId });
    return { workspaceId, dryRun: false };
  },
});

const markArgs = { workspaceId: v.string(), operatorEmail: v.optional(v.string()) };

async function requireWorkspace(ctx: MutationCtx, workspaceId: string) {
  const workspace = await findWorkspaceById(ctx.db, workspaceId);
  if (workspace === null) throw appError("NOT_FOUND", "Workspace not found");
  return workspace;
}

async function recordDeletionEvent(
  ctx: MutationCtx,
  workspaceId: string,
  action: "workspace.deletion_requested" | "workspace.deletion_cancelled",
  operatorEmail: string | undefined,
) {
  await writeAuditEvent(ctx.db, {
    workspaceId,
    action,
    actor: await operatorAuditActor(operatorEmail),
    target: { kind: "workspace", id: workspaceId },
    outcome: "success",
  });
}

export const markRequested = internalMutation({
  args: markArgs,
  handler: async (ctx, { workspaceId, operatorEmail }): Promise<number> => {
    const workspace = await requireWorkspace(ctx, workspaceId);
    if (workspace.deletion !== undefined) return workspace.deletion.purgeAfter;
    const requestedAt = Date.now();
    const purgeAfter = requestedAt + WAITING_PERIOD_MS;
    await ctx.db.patch(workspace._id, { deletion: { requestedAt, purgeAfter } });
    await recordDeletionEvent(ctx, workspaceId, "workspace.deletion_requested", operatorEmail);
    return purgeAfter;
  },
});

async function rereadInstallations(ctx: MutationCtx, workspaceId: string) {
  const installations = await ctx.db
    .query("githubInstallations")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .collect();
  for (const { installationId, status } of installations) {
    if (status === "removed") continue;
    await ctx.scheduler.runAfter(0, internal.githubActions.rereadInstallation, { installationId });
  }
}

export const markCancelled = internalMutation({
  args: markArgs,
  handler: async (ctx, { workspaceId, operatorEmail }): Promise<null> => {
    const workspace = await requireWorkspace(ctx, workspaceId);
    if (workspace.deletion === undefined) {
      throw appError("CONFLICT", "No deletion is waiting for this workspace");
    }
    if (workspace.deletion.purgingAt !== undefined) {
      throw appError("CONFLICT", "The purge has started and cannot be cancelled");
    }
    await ctx.db.patch(workspace._id, { deletion: undefined });
    await rereadInstallations(ctx, workspaceId);
    await recordDeletionEvent(ctx, workspaceId, "workspace.deletion_cancelled", operatorEmail);
    return null;
  },
});

async function isLive(ctx: MutationCtx, jobId: Id<"_scheduled_functions"> | undefined) {
  if (jobId === undefined) return false;
  const kind = (await ctx.db.system.get(jobId))?.state.kind;
  return kind === "pending" || kind === "inProgress";
}

/** See docs/features/data-export-and-deletion.md. */
async function beginPurge(ctx: MutationCtx, workspace: Doc<"workspaces">) {
  const { deletion } = workspace;
  if (deletion === undefined || (await isLive(ctx, deletion.purgeJobId))) return;
  const purgeJobId = await ctx.scheduler.runAfter(0, internal.workspaceDeletion.purgeBatch, {
    workspaceId: workspace.id,
  });
  const purgingAt = deletion.purgingAt ?? Date.now();
  await ctx.db.patch(workspace._id, { deletion: { ...deletion, purgingAt, purgeJobId } });
}

export const startPurge = internalMutation({
  args: { workspaceId: v.string() },
  handler: async (ctx, { workspaceId }): Promise<null> => {
    const workspace = await requireWorkspace(ctx, workspaceId);
    const { deletion } = workspace;
    if (deletion === undefined) {
      throw appError("CONFLICT", "No deletion is waiting for this workspace");
    }
    if (deletion.purgingAt === undefined && deletion.purgeAfter > Date.now()) {
      throw appError("CONFLICT", "The waiting period has not ended");
    }
    await beginPurge(ctx, workspace);
    return null;
  },
});

export const startDuePurges = internalMutation({
  args: {},
  handler: async (ctx): Promise<number> => {
    const due = await ctx.db
      .query("workspaces")
      .withIndex("by_purge_after", (q) =>
        q.gt("deletion.purgeAfter", 0).lte("deletion.purgeAfter", Date.now()),
      )
      .take(DUE_PER_RUN);
    for (const workspace of due) await beginPurge(ctx, workspace);
    return due.length;
  },
});

const positionValidator = v.object({
  step: v.number(),
  resume: v.optional(v.object({ docId: v.string(), epoch: v.number() })),
});
type Position = Infer<typeof positionValidator>;
type BatchResult = { status: "skipped" | "done" | "more"; next?: Position };

export const purgeBatch = internalMutation({
  args: { workspaceId: v.string(), position: v.optional(positionValidator) },
  handler: async (ctx, { workspaceId, position }): Promise<BatchResult> => {
    const workspace = await findWorkspaceById(ctx.db, workspaceId);
    const deletion = workspace?.deletion;
    if (workspace === null || deletion?.purgingAt === undefined) return { status: "skipped" };
    const at = position ?? { step: 0 };
    const goOn = async (next: Position): Promise<BatchResult> => {
      const purgeJobId = await ctx.scheduler.runAfter(0, internal.workspaceDeletion.purgeBatch, {
        workspaceId,
        position: next,
      });
      await ctx.db.patch(workspace._id, { deletion: { ...deletion, purgeJobId } });
      return { status: "more", next };
    };

    const table = PURGE_STEPS[at.step];
    if (table !== undefined) {
      const drained = await drainTable(ctx, workspaceId, table, newBudget(), at.resume);
      if (drained.done) return await goOn({ step: at.step + 1 });
      return await goOn(
        drained.resume === undefined
          ? { step: at.step }
          : { step: at.step, resume: drained.resume },
      );
    }

    if (await hasRows(ctx, workspaceId)) return await goOn({ step: 0 });
    if (!(await deleteWorkspaceBuckets(ctx, workspaceId))) return await goOn(at);
    await ctx.db.delete(workspace._id);
    await writeAuditEvent(ctx.db, {
      workspaceId,
      action: "workspace.purged",
      actor: { kind: "system", id: "system" },
      target: { kind: "workspace", id: workspaceId },
      outcome: "success",
    });
    return { status: "done" };
  },
});
