import { v } from "convex/values";
import { internalQuery } from "./_generated/server";
import { isMeteringLogEnabled } from "./lib/metering";

/**
 * The resting-storage census (`docs/specs/2026-12-16-convex-log-streams-metering-design.md`, 4.1):
 * Log Streams report flow metrics only, so the resting database bytes of each workspace are tallied
 * here. Read only: an internal query never writes, runs only when an operator calls it
 * (`npx convex run meteringCensus:workspaceStorageSnapshot`), and is off unless
 * `METERING_LOG_STREAMS === "true"`, like the correlation tags.
 */
export const CENSUS_TABLES = [
  "issues",
  "docs",
  "bodies",
  "docRevisionBodies",
  "comments",
  "operations",
] as const;
export type CensusTable = (typeof CENSUS_TABLES)[number];

/** Rows one call may read. Convex caps a function at 16 MiB read and 32,000 documents scanned. */
export const CENSUS_MAX_PAGE_ROWS = 200;
export const CENSUS_DEFAULT_PAGE_ROWS = 100;
/** Bytes one call may read: half of the 16 MiB limit, so a page of large bodies cannot trip it. */
export const CENSUS_MAX_PAGE_BYTES = 8 * 1024 * 1024;

const encoder = new TextEncoder();

/** Approximate stored size of a document: its JSON text in UTF-8, system fields included. */
function approximateBytes(doc: unknown): number {
  return encoder.encode(JSON.stringify(doc)).byteLength;
}

const tableValidator = v.union(
  v.literal("issues"),
  v.literal("docs"),
  v.literal("bodies"),
  v.literal("docRevisionBodies"),
  v.literal("comments"),
  v.literal("operations"),
);

/**
 * One bounded page of one table, folded into per-workspace `{ rows, bytes }`. The caller walks a
 * table with `continueCursor` until `isDone`, adds the pages up per workspace and keeps the totals
 * (the Worker's `POST /v1/census`). Only `workspaceId`, counts and sizes leave this function: no
 * row content.
 */
export const workspaceStorageSnapshot = internalQuery({
  args: {
    table: tableValidator,
    cursor: v.optional(v.union(v.string(), v.null())),
    numItems: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    if (!isMeteringLogEnabled()) {
      return {
        enabled: false as const,
        table: args.table,
        workspaces: [] as { workspaceId: string; rows: number; bytes: number }[],
        isDone: true,
        continueCursor: null as string | null,
      };
    }
    const requested = Number.isFinite(args.numItems) ? Math.floor(args.numItems!) : undefined;
    const numItems = Math.min(
      Math.max(requested ?? CENSUS_DEFAULT_PAGE_ROWS, 1),
      CENSUS_MAX_PAGE_ROWS,
    );
    const result = await ctx.db.query(args.table).paginate({
      numItems,
      cursor: args.cursor ?? null,
      maximumRowsRead: numItems,
      maximumBytesRead: CENSUS_MAX_PAGE_BYTES,
    });

    const totals = new Map<string, { rows: number; bytes: number }>();
    for (const doc of result.page) {
      const workspaceId = (doc as { workspaceId: string }).workspaceId;
      const entry = totals.get(workspaceId) ?? { rows: 0, bytes: 0 };
      entry.rows += 1;
      entry.bytes += approximateBytes(doc);
      totals.set(workspaceId, entry);
    }
    return {
      enabled: true as const,
      table: args.table,
      workspaces: [...totals].map(([workspaceId, { rows, bytes }]) => ({
        workspaceId,
        rows,
        bytes,
      })),
      isDone: result.isDone,
      continueCursor: result.continueCursor as string | null,
    };
  },
});
