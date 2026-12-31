import type { Doc } from "../_generated/dataModel";
import type { ReadCtx } from "../model/shared";
import type { Access } from "./guard";

/** Whether the caller gets this operation of one root as an `exit`: docs/features/scoped-sync.md. */
export type HiddenOp = (op: Doc<"operations">) => boolean;

export function needsAccessCheck(op: Doc<"operations">): boolean {
  if (op.kind === "pointer") return false;
  return ["issue", "doc", "view", "docGrant", "notification"].includes(op.rootKind);
}

export async function hiddenOpsOf(
  ctx: ReadCtx & { access: Access },
  { rootKind, rootId }: Doc<"operations">,
): Promise<HiddenOp> {
  const operationsOfKind = (kind: "exit" | "archive") =>
    ctx.sys.db
      .query("operations")
      .withIndex("by_ws_root_kind_rev", (q) =>
        q
          .eq("workspaceId", ctx.access.workspaceId)
          .eq("rootId", rootId)
          .eq("rootKind", rootKind)
          .eq("kind", kind),
      )
      .order("desc");

  if (rootKind === "notification") {
    const readable = await ctx.db
      .query("notifications")
      .withIndex("by_logical_id", (q) => q.eq("id", rootId))
      .first();
    return () => readable === null;
  }
  if (rootKind === "docGrant") {
    const readable = await ctx.db
      .query("docGrants")
      .withIndex("by_logical_id", (q) => q.eq("id", rootId))
      .first();
    if (readable !== null) return () => false;
    const archive = await operationsOfKind("archive").first();
    if (archive === null) return () => true;
    return (op) => op.seq < archive.seq;
  }
  const leftAt = new Map<string, number>();
  for await (const exit of operationsOfKind("exit")) {
    if (!leftAt.has(exit.scopeKey)) leftAt.set(exit.scopeKey, exit.seq);
  }
  return (op) => op.seq < (leftAt.get(op.scopeKey) ?? 0);
}
