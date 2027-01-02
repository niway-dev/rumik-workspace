import { newLogicalId } from "@rumik/domain/scope";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id, TableNames } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type DatabaseReader,
} from "./_generated/server";
import { deleteExportFile } from "./lib/attachmentGc";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import { BATCH_ROWS } from "./lib/batchBudget";
import { appError } from "./lib/errors";
import { erasureOverlaps } from "./lib/personRedaction";
import { loadPayloadRevision } from "./lib/policy";
import { MANIFEST_TABLES, ruleOf, type ExportMode } from "./lib/workspaceManifest";
import { assertConfirmation } from "./workspaceDeletion";

const EXPORT_PAGE = { numItems: 50, maximumBytesRead: 4 * 1024 * 1024 };
const PRIVATE_SCOPE_PREFIX = "user:";

export const OMITTED_FIELDS: Partial<Record<TableNames, readonly string[]>> = {
  members: ["userId"],
  workspaceQuotas: ["note"],
  docs: ["otSession"],
  invitations: ["tokenHash"],
  agentKeys: ["keyHash"],
  issueLeases: ["tokenHash", "expireJobId"],
};

type ExportRow = Record<string, unknown> & {
  workspaceId?: string;
  scopeKey?: string;
  rootKind?: "doc" | "issue";
  rootId?: string;
  state?: string;
  revisionId?: string;
};

async function isShared(
  db: DatabaseReader,
  workspaceId: string,
  kind: "doc" | "issue",
  rootId: string,
): Promise<boolean> {
  const root = await db
    .query(kind === "doc" ? "docs" : "issues")
    .withIndex("by_logical_id", (q) => q.eq("id", rootId))
    .first();
  return (
    root !== null &&
    root.workspaceId === workspaceId &&
    !root.scopeKey.startsWith(PRIVATE_SCOPE_PREFIX)
  );
}

async function isExported(
  db: DatabaseReader,
  mode: ExportMode,
  workspaceId: string,
  row: ExportRow,
): Promise<boolean> {
  if (row.workspaceId !== workspaceId) return false;
  if (mode === "teamScopes") return !row.scopeKey?.startsWith(PRIVATE_SCOPE_PREFIX);
  if (mode === "ofExportedRoot") {
    const place: ExportRow | null =
      row.revisionId === undefined ? row : await loadPayloadRevision(db, row.revisionId);
    if (place === null || row.state === "pending") return false;
    if (place.rootKind === undefined || place.rootId === undefined) return false;
    return await isShared(db, workspaceId, place.rootKind, place.rootId);
  }
  return mode === "all";
}

export function toLine(table: TableNames, row: ExportRow): string {
  const omitted = new Set(["_id", "_creationTime", ...(OMITTED_FIELDS[table] ?? [])]);
  return JSON.stringify(
    Object.fromEntries(Object.entries(row).filter(([key]) => !omitted.has(key))),
  );
}

export const exportPage = internalQuery({
  args: { workspaceId: v.string(), table: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, args): Promise<{ lines: string[]; cursor: string; isDone: boolean }> => {
    const table = args.table as TableNames;
    const rule = ruleOf(table);
    if (!("rows" in rule)) return { lines: [], cursor: "", isDone: true };
    const result = await rule
      .rows(ctx.db, args.workspaceId)
      .paginate({ ...EXPORT_PAGE, cursor: args.cursor });
    const lines: string[] = [];
    for (const row of result.page as unknown as ExportRow[]) {
      if (await isExported(ctx.db, rule.exported, args.workspaceId, row)) {
        lines.push(toLine(table, row));
      }
    }
    return { lines, cursor: result.continueCursor, isDone: result.isDone };
  },
});

export const recordFile = internalMutation({
  args: {
    workspaceId: v.string(),
    exportId: v.string(),
    storageId: v.id("_storage"),
    table: v.string(),
    page: v.number(),
    rows: v.number(),
    startedAt: v.number(),
  },
  handler: async (ctx, { startedAt, ...file }): Promise<boolean> => {
    if (await erasureOverlaps(ctx.db, file.workspaceId, startedAt)) {
      await ctx.storage.delete(file.storageId);
      return false;
    }
    await ctx.db.insert("workspaceExportFiles", { ...file, createdAt: Date.now() });
    return true;
  },
});

export const recordExported = internalMutation({
  args: { workspaceId: v.string(), operatorEmail: v.optional(v.string()) },
  handler: async (ctx, { workspaceId, operatorEmail }): Promise<null> => {
    await writeAuditEvent(ctx.db, {
      workspaceId,
      action: "workspace.exported",
      actor: await operatorAuditActor(operatorEmail),
      target: { kind: "workspace", id: workspaceId },
      outcome: "success",
    });
    return null;
  },
});

async function findExportable(ctx: ActionCtx, slug: string, confirmSlug: string | undefined) {
  assertConfirmation(slug, confirmSlug);
  const found: {
    workspaceId: string;
    deletion: Doc<"workspaces">["deletion"] | null;
  } = await ctx.runQuery(internal.workspaceDeletion.findBySlug, { slug });
  return found;
}

type ExportedFile = { table: string; page: number; rows: number; storageId: Id<"_storage"> };
type ExportResult = {
  workspaceId: string;
  dryRun: boolean;
  counts: Record<string, number>;
  excluded: { tables: string[]; scopes: string };
  exportId?: string;
  files?: ExportedFile[];
};

export const exportWorkspace = internalAction({
  args: {
    slug: v.string(),
    confirmSlug: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, { slug, confirmSlug, operatorEmail }): Promise<ExportResult> => {
    const { workspaceId, deletion } = await findExportable(ctx, slug, confirmSlug);
    if (deletion?.purgingAt !== undefined) {
      throw appError("CONFLICT", "The purge has started, so an export would be incomplete");
    }
    const dryRun = confirmSlug === undefined;
    const exportId = newLogicalId();
    const startedAt = Date.now();
    const counts: Record<string, number> = {};
    const excluded: string[] = [];
    const files: ExportedFile[] = [];

    for (const table of MANIFEST_TABLES) {
      if (ruleOf(table).exported === "none") {
        excluded.push(table);
        continue;
      }
      let cursor: string | null = null;
      let page = 0;
      counts[table] = 0;
      for (;;) {
        const result: { lines: string[]; cursor: string; isDone: boolean } = await ctx.runQuery(
          internal.workspaceExport.exportPage,
          { workspaceId, table, cursor },
        );
        const rows = result.lines.length;
        counts[table] += rows;
        if (rows > 0 && !dryRun) {
          const storageId = await ctx.storage.store(
            new Blob([`${result.lines.join("\n")}\n`], { type: "application/x-ndjson" }),
          );
          const file = { table, page, rows, storageId };
          const recorded: boolean = await ctx.runMutation(internal.workspaceExport.recordFile, {
            workspaceId,
            exportId,
            startedAt,
            ...file,
          });
          if (!recorded) {
            throw appError(
              "CONFLICT",
              "An account is being deleted, so run the export again later",
            );
          }
          files.push(file);
          page += 1;
        }
        cursor = result.cursor;
        if (result.isDone) break;
      }
    }

    const result = {
      workspaceId,
      dryRun,
      counts,
      excluded: { tables: excluded, scopes: PRIVATE_SCOPE_PREFIX },
    };
    if (dryRun) return result;
    await ctx.runMutation(internal.workspaceExport.recordExported, { workspaceId, operatorEmail });
    return { ...result, exportId, files };
  },
});

type ExportFileRef = { exportId: string; createdAt: number };

export const exportFilesPage = internalQuery({
  args: {
    workspaceId: v.string(),
    exportId: v.optional(v.string()),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (
    ctx,
    { workspaceId, exportId, cursor },
  ): Promise<{ files: ExportFileRef[]; cursor: string; isDone: boolean }> => {
    const result = await ctx.db
      .query("workspaceExportFiles")
      .withIndex("by_ws_export", (q) => {
        const ofWorkspace = q.eq("workspaceId", workspaceId);
        return exportId === undefined ? ofWorkspace : ofWorkspace.eq("exportId", exportId);
      })
      .paginate({ numItems: BATCH_ROWS, cursor });
    return {
      files: result.page.map((file) => ({ exportId: file.exportId, createdAt: file.createdAt })),
      cursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});

async function findExportFiles(
  ctx: ActionCtx,
  workspaceId: string,
  exportId?: string,
): Promise<ExportFileRef[]> {
  const files: ExportFileRef[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page: { files: ExportFileRef[]; cursor: string; isDone: boolean } = await ctx.runQuery(
      internal.workspaceExport.exportFilesPage,
      { workspaceId, cursor, ...(exportId === undefined ? {} : { exportId }) },
    );
    files.push(...page.files);
    cursor = page.cursor;
    if (page.isDone) return files;
  }
}

export const listExports = internalAction({
  args: { slug: v.string() },
  handler: async (
    ctx,
    { slug },
  ): Promise<{ exportId: string; files: number; createdAt: number }[]> => {
    const { workspaceId } = await findExportable(ctx, slug, undefined);
    const exports = new Map<string, { exportId: string; files: number; createdAt: number }>();
    for (const { exportId, createdAt } of await findExportFiles(ctx, workspaceId)) {
      const entry = exports.get(exportId) ?? { exportId, files: 0, createdAt };
      entry.files += 1;
      entry.createdAt = Math.min(entry.createdAt, createdAt);
      exports.set(exportId, entry);
    }
    return [...exports.values()].sort((a, b) => a.createdAt - b.createdAt);
  },
});

export const deleteExportBatch = internalMutation({
  args: { workspaceId: v.string(), exportId: v.string() },
  handler: async (ctx, { workspaceId, exportId }): Promise<number> => {
    const files = await ctx.db
      .query("workspaceExportFiles")
      .withIndex("by_ws_export", (q) => q.eq("workspaceId", workspaceId).eq("exportId", exportId))
      .take(BATCH_ROWS);
    for (const file of files) await deleteExportFile(ctx, file);
    return files.length;
  },
});

export const deleteExport = internalAction({
  args: { slug: v.string(), exportId: v.string(), confirmSlug: v.optional(v.string()) },
  handler: async (
    ctx,
    { slug, exportId, confirmSlug },
  ): Promise<{ dryRun: boolean; files: number }> => {
    const { workspaceId } = await findExportable(ctx, slug, confirmSlug);
    const dryRun = confirmSlug === undefined;
    let files = 0;
    if (dryRun) {
      files = (await findExportFiles(ctx, workspaceId, exportId)).length;
    } else {
      for (;;) {
        const batch: number = await ctx.runMutation(internal.workspaceExport.deleteExportBatch, {
          workspaceId,
          exportId,
        });
        files += batch;
        if (batch < BATCH_ROWS) break;
      }
    }
    if (files === 0) throw appError("NOT_FOUND", "Export not found");
    return { dryRun, files };
  },
});
