import { parseScopeKey, type Actor, type OperationEnvelope } from "@rumik/domain/scope";
import { ConvexError, getDocumentSize, v, type Value } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import { appError } from "./lib/errors";
import { hiddenOpsOf, needsAccessCheck, type HiddenOp } from "./lib/feedAccess";
import { guardedQuery } from "./lib/guard";
import { BOOTSTRAP_TABLES, ROOT_KINDS, isRootKind, toLogicalRow } from "./lib/rootKinds";
import { warmScopes } from "./model/sync";

/** Operations per scope and rows per bootstrap page in one call. */
const PAGE_SIZE = 200;
/** A `changesetOps` row can be near 1 MiB, and one query reads at most 16 MiB. */
export const CHANGESET_OPS_BOOTSTRAP_PAGE_SIZE = 8;
/** The bytes of operations one `syncPull` reads over all scopes, well under the 16 MiB limit. */
export const MAX_PULL_BYTES = 4 * 1024 * 1024;
/** The roots one `syncPull` looks up over all scopes: docs/features/scoped-sync.md. */
export const MAX_PULL_ROOTS = 500;

export type FeedOp = {
  seq: number;
  operationId: string;
  kind: OperationEnvelope["kind"];
  scopeKey: string;
  fromScopeKey?: string;
  rootKind: string;
  rootId: string;
  entityKind: string;
  entityId: string;
  patch: Record<string, unknown>;
  rootRev: number;
  actor: Actor;
  createdAt: number;
};

/** What a client may see of a stored operation. The strip list applies to patches too. */
function toFeedOp(op: Doc<"operations">): FeedOp {
  if (op.rootRev === undefined) throw appError("INTERNAL", "Operation without rootRev");
  // `entityKind` is a root kind (`issueLease`) or a child kind; the strip rules key on the table.
  const table =
    op.entityKind === "member"
      ? "members"
      : isRootKind(op.entityKind)
        ? ROOT_KINDS[op.entityKind].table
        : op.entityKind;
  const patch = toLogicalRow(table, op.patch as Record<string, unknown>);
  return {
    seq: op.seq,
    operationId: op.operationId,
    kind: op.kind as OperationEnvelope["kind"],
    scopeKey: op.scopeKey,
    ...(op.fromScopeKey === undefined ? {} : { fromScopeKey: op.fromScopeKey }),
    rootKind: op.rootKind,
    rootId: op.rootId,
    entityKind: op.entityKind,
    entityId: op.entityId,
    patch,
    rootRev: op.rootRev,
    actor: op.actor,
    createdAt: op.createdAt,
  };
}

function toExitOp(op: FeedOp): FeedOp {
  return {
    ...op,
    kind: "exit",
    fromScopeKey: op.scopeKey,
    entityKind: op.rootKind,
    entityId: op.rootId,
    patch: {},
  };
}

/** `operations` and `scopeSequences` are `serverOnly`: only `ctx.sys.db` reads them. */
async function currentSeq(
  sysDb: { query: (table: "scopeSequences") => any },
  workspaceId: string,
  scope: string,
): Promise<number> {
  const row = await sysDb
    .query("scopeSequences")
    .withIndex("by_ws_scope", (q: any) => q.eq("workspaceId", workspaceId).eq("scopeKey", scope))
    .first();
  return (row as Doc<"scopeSequences"> | null)?.lastSeq ?? 0;
}

/**
 * A row being purged has already left every replica with its `exit` (`trashRetention.ts`), so
 * neither a bootstrap nor a hydration may bring it back while its parts are deleted.
 */
const isPurging = (row: object): boolean => (row as { purgingAt?: number }).purgingAt !== undefined;

export const syncHeads = guardedQuery({
  args: {},
  handler: async (ctx) => {
    const heads: Record<string, number> = {};
    for (const scope of warmScopes(ctx.access)) {
      heads[scope] = await currentSeq(ctx.sys.db, ctx.access.workspaceId, scope);
    }
    return { accessVersion: ctx.access.accessVersion, heads };
  },
});

export const syncPull = guardedQuery({
  args: { clientAccessVersion: v.number(), cursors: v.record(v.string(), v.number()) },
  handler: async (ctx, args) => {
    const warm = warmScopes(ctx.access);
    const keys = Object.keys(args.cursors);
    // Reconcile first: a stale access version, or a cursor for a scope that is not warm, means
    // the client's idea of its scopes is wrong, so no operation is returned until it re-reads them.
    if (
      args.clientAccessVersion !== ctx.access.accessVersion ||
      keys.some((key) => !warm.includes(key))
    ) {
      return {
        kind: "reconcile" as const,
        accessVersion: ctx.access.accessVersion,
        scopes: warm,
      };
    }
    for (const key of keys) {
      const cursor = args.cursors[key]!;
      if (!Number.isInteger(cursor) || cursor < 0) {
        throw appError("VALIDATION", "A cursor must be an integer of 0 or more", { field: key });
      }
    }

    const scopes: {
      scopeKey: string;
      ops: FeedOp[];
      hasMore: boolean;
      needsBootstrap?: true;
    }[] = [];
    let readBytes = 0;
    let returned = 0;
    let rootsSpent = false;
    const roots = new Map<string, HiddenOp>();
    for (const scope of warm) {
      if (!keys.includes(scope)) {
        scopes.push({ scopeKey: scope, ops: [], hasMore: false, needsBootstrap: true });
        continue;
      }
      const cursor = args.cursors[scope]!;
      // Budget spent: the scope's sequence says whether it has more, without reading an operation.
      if (returned > 0 && (rootsSpent || readBytes >= MAX_PULL_BYTES)) {
        const head = await currentSeq(ctx.sys.db, ctx.access.workspaceId, scope);
        scopes.push({ scopeKey: scope, ops: [], hasMore: head > cursor });
        continue;
      }
      const ops: FeedOp[] = [];
      let hasMore = false;
      for await (const row of ctx.sys.db
        .query("operations")
        .withIndex("by_ws_scope_seq", (q) =>
          q.eq("workspaceId", ctx.access.workspaceId).eq("scopeKey", scope).gt("seq", cursor),
        )) {
        readBytes += getDocumentSize(row);
        // The first operation of a call is returned whatever its size, so a cursor always moves.
        if (ops.length === PAGE_SIZE || (returned > 0 && readBytes > MAX_PULL_BYTES)) {
          hasMore = true;
          break;
        }
        let hidden = false;
        if (needsAccessCheck(row)) {
          const root = `${row.rootKind}:${row.rootId}`;
          let isHidden = roots.get(root);
          if (isHidden === undefined) {
            if (roots.size === MAX_PULL_ROOTS) {
              rootsSpent = true;
              hasMore = true;
              break;
            }
            isHidden = await hiddenOpsOf(ctx, row);
            roots.set(root, isHidden);
          }
          hidden = isHidden(row);
        }
        ops.push(hidden ? toExitOp(toFeedOp(row)) : toFeedOp(row));
        returned += 1;
      }
      scopes.push({ scopeKey: scope, ops, hasMore });
    }
    return { kind: "ok" as const, accessVersion: ctx.access.accessVersion, scopes };
  },
});

type BootstrapPage = { tableIndex: number; cursor: string | null };

/**
 * Where a bootstrap goes after one page of `tables[page.tableIndex]`; `null` after the last table.
 * A `SplitRequired` page stopped early, so the table is not left. `continueCursor` is the end of the
 * rows it returned; `splitCursor` is their midpoint, for a client that fetches that page again.
 */
export function nextBootstrapPage(
  result: {
    isDone: boolean;
    continueCursor: string;
    pageStatus?: "SplitRecommended" | "SplitRequired" | null;
  },
  page: BootstrapPage,
  tableCount: number,
): BootstrapPage | null {
  if (!result.isDone || result.pageStatus === "SplitRequired") {
    return { tableIndex: page.tableIndex, cursor: result.continueCursor };
  }
  const tableIndex = page.tableIndex + 1;
  return tableIndex < tableCount ? { tableIndex, cursor: null } : null;
}

export const bootstrapScope = guardedQuery({
  args: {
    scopeKey: v.string(),
    page: v.optional(v.object({ tableIndex: v.number(), cursor: v.union(v.string(), v.null()) })),
  },
  handler: async (ctx, args) => {
    // Not warm (unknown, malformed or someone else's scope) is one answer that names no target.
    if (!warmScopes(ctx.access).includes(args.scopeKey)) {
      throw appError("ACCESS_LOST", "This scope is not available to you");
    }
    const tables = BOOTSTRAP_TABLES[parseScopeKey(args.scopeKey).kind];
    const page = args.page ?? { tableIndex: 0, cursor: null };
    if (
      !Number.isInteger(page.tableIndex) ||
      page.tableIndex < 0 ||
      page.tableIndex >= tables.length
    ) {
      throw appError("VALIDATION", "Unknown tableIndex", { field: "page" });
    }
    if (page.cursor === "") {
      throw appError("VALIDATION", "Invalid cursor", { field: "page" });
    }
    const startSeq = await currentSeq(ctx.sys.db, ctx.access.workspaceId, args.scopeKey);

    const table = tables[page.tableIndex]!;
    let result;
    try {
      result = await ctx.db
        .query(table)
        .withIndex("by_ws_scope", (q: any) =>
          q.eq("workspaceId", ctx.access.workspaceId).eq("scopeKey", args.scopeKey),
        )
        .paginate({
          numItems: table === "changesetOps" ? CHANGESET_OPS_BOOTSTRAP_PAGE_SIZE : PAGE_SIZE,
          cursor: page.cursor,
        });
    } catch (error) {
      // Convex rejects a cursor it did not issue with a plain Error.
      if (page.cursor !== null && !(error instanceof ConvexError)) {
        throw appError("VALIDATION", "Invalid cursor", { field: "page" });
      }
      throw error;
    }
    const rows = result.page
      .filter((row) => !isPurging(row))
      .map((row) => ({
        table: table as string,
        row: toLogicalRow(table, row as Record<string, unknown>) as Record<string, Value>,
      }));
    return { startSeq, rows, next: nextBootstrapPage(result, page, tables.length) };
  },
});

export const fetchRoot = guardedQuery({
  args: { rootKind: v.string(), rootId: v.string() },
  handler: async (ctx, args) => {
    if (!isRootKind(args.rootKind)) {
      throw appError("VALIDATION", "Unknown rootKind", { field: "rootKind" });
    }
    const table = ROOT_KINDS[args.rootKind].table;
    // The guarded reader drops a row of another workspace or of a scope the caller cannot read.
    const row = await ctx.db
      .query(table)
      .withIndex("by_logical_id", (q: any) => q.eq("id", args.rootId))
      .first();
    if (row === null || isPurging(row)) return { kind: "gone" as const };
    const asOfSeq = await currentSeq(ctx.sys.db, ctx.access.workspaceId, row.scopeKey);
    return {
      kind: "ok" as const,
      asOfSeq,
      row: toLogicalRow(table, row as Record<string, unknown>) as Record<string, Value>,
    };
  },
});
