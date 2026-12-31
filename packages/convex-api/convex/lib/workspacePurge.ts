import { Presence } from "@convex-dev/presence";
import { components, internal } from "../_generated/api";
import type { Doc, Id, TableNames } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";
import { deleteAttachmentRow, deleteExportFile } from "./attachmentGc";
import { BATCH_ROWS, type Budget } from "./batchBudget";
import { presenceRoomId } from "./docOt";
import type { RATE_LIMIT_CONFIGS } from "./rateLimits";
import { MANIFEST_TABLES, ruleOf } from "./workspaceManifest";

const presence = new Presence(components.presence);

const EPOCHS_PER_BATCH = 50;

const WITH_CHILDREN_OR_EARLIER: TableNames[] = ["docs", "issues", "changesets", "attachments"];

/** Keep `attachments` ahead of `workspaceStorage`: docs/features/data-export-and-deletion.md. */
export const PURGE_STEPS: TableNames[] = [
  ...WITH_CHILDREN_OR_EARLIER,
  ...MANIFEST_TABLES.filter(
    (table) => ruleOf(table).kind === "indexed" && !WITH_CHILDREN_OR_EARLIER.includes(table),
  ),
];

export type Drained = { done: boolean; epoch?: number };

type Row = Doc<TableNames>;
type Deletable = { _id: Id<TableNames> };

export async function hasRows(ctx: MutationCtx, workspaceId: string): Promise<boolean> {
  for (const table of PURGE_STEPS) {
    if ((await firstRow(ctx, workspaceId, table)) !== null) return true;
  }
  return false;
}

async function firstRow(
  ctx: MutationCtx,
  workspaceId: string,
  table: TableNames,
): Promise<Row | null> {
  const rule = ruleOf(table);
  if (rule.kind !== "indexed") return null;
  const [row] = await rule.rows(ctx.db, workspaceId).take(1);
  return row ?? null;
}

async function remove(ctx: MutationCtx, budget: Budget, row: Deletable): Promise<void> {
  budget.read(row);
  await ctx.db.delete(row._id);
  budget.reread(row);
}

async function drainChildren(
  ctx: MutationCtx,
  budget: Budget,
  children: (() => Promise<Deletable | null>)[],
): Promise<boolean> {
  for (const next of children) {
    for (let row = await next(); row !== null; row = await next()) {
      if (budget.spent()) return false;
      await remove(ctx, budget, row);
    }
  }
  return true;
}

function rootChildren(ctx: MutationCtx, workspaceId: string, rootId: string) {
  return [
    () =>
      ctx.db
        .query("bodies")
        .withIndex("by_root", (q) => q.eq("rootId", rootId))
        .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
        .first(),
    () =>
      ctx.db
        .query("comments")
        .withIndex("by_root_created", (q) => q.eq("rootId", rootId))
        .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
        .first(),
  ];
}

async function cancelJob(
  ctx: MutationCtx,
  jobId: Id<"_scheduled_functions"> | undefined,
): Promise<void> {
  if (jobId === undefined) return;
  const job = await ctx.db.system.get(jobId);
  if (job?.state.kind === "pending") await ctx.scheduler.cancel(jobId);
}

async function drainDocs(
  ctx: MutationCtx,
  workspaceId: string,
  budget: Budget,
  fromEpoch: number,
): Promise<Drained> {
  let epoch = fromEpoch;
  let scheduled = 0;
  while (!budget.spent()) {
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_ws_number", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (doc === null) return { done: true };
    const drained = await drainChildren(ctx, budget, [
      () =>
        ctx.db
          .query("docRevisions")
          .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
          .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
          .first(),
      () =>
        ctx.db
          .query("docRevisionBodies")
          .withIndex("by_root", (q) => q.eq("rootId", doc.id))
          .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
          .first(),
      ...rootChildren(ctx, workspaceId, doc.id),
    ]);
    if (!drained) return { done: false };
    for (; epoch <= doc.otEpoch; epoch += 1) {
      if (scheduled >= EPOCHS_PER_BATCH) return { done: false, epoch };
      await ctx.scheduler.runAfter(0, internal.docsCollab.pruneOtEpoch, {
        docId: doc.id,
        otEpoch: epoch,
      });
      scheduled += 1;
    }
    epoch = 0;
    await cancelJob(ctx, doc.otSession?.materializeJobId);
    await presence.removeRoom(ctx, presenceRoomId(workspaceId, doc.id));
    await remove(ctx, budget, doc);
  }
  return { done: false };
}

async function drainIssues(
  ctx: MutationCtx,
  workspaceId: string,
  budget: Budget,
): Promise<Drained> {
  while (!budget.spent()) {
    const issue = await ctx.db
      .query("issues")
      .withIndex("by_ws_number", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (issue === null) return { done: true };
    if (!(await drainChildren(ctx, budget, rootChildren(ctx, workspaceId, issue.id)))) break;
    await remove(ctx, budget, issue);
  }
  return { done: false };
}

async function drainChangesets(
  ctx: MutationCtx,
  workspaceId: string,
  budget: Budget,
): Promise<Drained> {
  while (!budget.spent()) {
    const changeset = await ctx.db
      .query("changesets")
      .withIndex("by_ws_owner_status", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (changeset === null) return { done: true };
    for (;;) {
      if (budget.spent()) return { done: false };
      const version = await ctx.db
        .query("docDraftVersions")
        .withIndex("by_changeset_kind", (q) => q.eq("changesetId", changeset.id))
        .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
        .first();
      if (version === null) break;
      const drained = await drainChildren(ctx, budget, [
        () =>
          ctx.db
            .query("docDraftVersionBodies")
            .withIndex("by_version", (q) => q.eq("versionId", version.id))
            .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
            .first(),
      ]);
      if (!drained) return { done: false };
      await remove(ctx, budget, version);
    }
    await remove(ctx, budget, changeset);
  }
  return { done: false };
}

async function drainAttachments(
  ctx: MutationCtx,
  workspaceId: string,
  budget: Budget,
): Promise<Drained> {
  const keys: string[] = [];
  let done = false;
  while (!budget.spent()) {
    const row = await ctx.db
      .query("attachments")
      .withIndex("by_workspace", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (row === null) {
      done = true;
      break;
    }
    budget.read(row);
    const key = await deleteAttachmentRow(ctx, row);
    if (key !== null) keys.push(key);
  }
  if (keys.length > 0) {
    await ctx.scheduler.runAfter(0, internal.attachments.deleteR2Objects, { keys });
  }
  return { done };
}

async function drainExportFiles(
  ctx: MutationCtx,
  workspaceId: string,
  budget: Budget,
): Promise<Drained> {
  while (!budget.spent()) {
    const file = await ctx.db
      .query("workspaceExportFiles")
      .withIndex("by_ws_export", (q) => q.eq("workspaceId", workspaceId))
      .first();
    if (file === null) return { done: true };
    budget.read(file);
    await deleteExportFile(ctx, file);
  }
  return { done: false };
}

async function deleteBuckets(
  ctx: MutationCtx,
  name: keyof typeof RATE_LIMIT_CONFIGS,
  key: string,
): Promise<void> {
  const rows = await ctx.db
    .query("rateLimits")
    .withIndex("name", (q) => q.eq("name", name).eq("key", key))
    .take(BATCH_ROWS);
  for (const row of rows) await ctx.db.delete(row._id);
}

type BeforeDelete = {
  [T in TableNames]?: (ctx: MutationCtx, row: Doc<T>) => Promise<void>;
};

const BEFORE_DELETE: BeforeDelete = {
  issueLeases: async (ctx, lease) => await cancelJob(ctx, lease.expireJobId),
  members: async (ctx, member) => await deleteBuckets(ctx, "attachmentUploads", member.id),
  agentKeys: async (ctx, key) => {
    await deleteBuckets(ctx, "agentKeyWrites", key.id);
    await deleteBuckets(ctx, "agentKeyWritesSoftCap", key.id);
  },
  githubInstallations: async (ctx, installation) => {
    await deleteBuckets(ctx, "githubRepoRefresh", installation.id);
    const { installationId, workspaceId } = installation;
    const users = await ctx.db
      .query("githubInstallations")
      .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
      .collect();
    if (users.some((user) => user.workspaceId !== workspaceId && user.status !== "removed")) return;
    const tokens = await ctx.db
      .query("githubInstallationTokens")
      .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
      .collect();
    for (const token of tokens) await ctx.db.delete(token._id);
  },
};

export async function drainTable(
  ctx: MutationCtx,
  workspaceId: string,
  table: TableNames,
  budget: Budget,
  epoch: number,
): Promise<Drained> {
  if (table === "docs") return await drainDocs(ctx, workspaceId, budget, epoch);
  if (table === "issues") return await drainIssues(ctx, workspaceId, budget);
  if (table === "changesets") return await drainChangesets(ctx, workspaceId, budget);
  if (table === "attachments") return await drainAttachments(ctx, workspaceId, budget);
  if (table === "workspaceExportFiles") return await drainExportFiles(ctx, workspaceId, budget);
  const beforeDelete = BEFORE_DELETE[table] as
    | ((ctx: MutationCtx, row: Row) => Promise<void>)
    | undefined;
  while (!budget.spent()) {
    const row = await firstRow(ctx, workspaceId, table);
    if (row === null) return { done: true };
    await beforeDelete?.(ctx, row);
    await remove(ctx, budget, row);
  }
  return { done: false };
}

type BucketOwner = "workspace" | "workspacePrefix" | "deletedWithItsRow" | "notOfAWorkspace";

const BUCKET_OWNERS: Record<keyof typeof RATE_LIMIT_CONFIGS, BucketOwner> = {
  invitationCreates: "workspace",
  testEmailSends: "workspace",
  bodySaves: "workspacePrefix",
  commentCreates: "workspacePrefix",
  attachmentUploads: "deletedWithItsRow",
  agentKeyWrites: "deletedWithItsRow",
  agentKeyWritesSoftCap: "deletedWithItsRow",
  githubRepoRefresh: "deletedWithItsRow",
  workspaceCreates: "notOfAWorkspace",
  authSignUp: "notOfAWorkspace",
  authVerificationEmail: "notOfAWorkspace",
  authPasswordReset: "notOfAWorkspace",
  authSignInEmail: "notOfAWorkspace",
  authTwoFactor: "notOfAWorkspace",
  authTwoFactorPassword: "notOfAWorkspace",
  authCallbackFailures: "notOfAWorkspace",
  opsCalls: "notOfAWorkspace",
  opsAuthFailures: "notOfAWorkspace",
};

export async function deleteWorkspaceBuckets(
  ctx: MutationCtx,
  workspaceId: string,
): Promise<boolean> {
  let complete = true;
  for (const [name, owner] of Object.entries(BUCKET_OWNERS)) {
    if (owner !== "workspace" && owner !== "workspacePrefix") continue;
    const rows = await ctx.db
      .query("rateLimits")
      .withIndex("name", (q) =>
        owner === "workspace"
          ? q.eq("name", name).eq("key", workspaceId)
          : q.eq("name", name).gte("key", `${workspaceId}:`).lt("key", `${workspaceId};`),
      )
      .take(BATCH_ROWS);
    for (const row of rows) await ctx.db.delete(row._id);
    if (rows.length === BATCH_ROWS) complete = false;
  }
  return complete;
}
