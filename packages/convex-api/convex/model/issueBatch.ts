import { MAX_TRASH_BATCH } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { canWrite } from "../lib/policy";
import { loadIssue } from "./issues";
import { findReplay, requireLogicalId, type WriteCtx } from "./shared";

export type BatchResult = { changed: string[]; skipped: string[] };

export type BatchInput = { operationId: string; issueIds: string[] };

export const issueOperationId = (operationId: string, issueId: string) =>
  `${operationId}:${issueId}`;

export const toResult = (issueIds: string[], changed: ReadonlySet<string>): BatchResult => ({
  changed: issueIds.filter((id) => changed.has(id)),
  skipped: issueIds.filter((id) => !changed.has(id)),
});

// Keep every check before the first write, so one forbidden id refuses the whole call: docs/features/issues.md
export async function loadBatch(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
  kind: "archive" | "update" | "exit",
): Promise<{ issues: Map<string, Doc<"issues">>; replayed: Set<string> }> {
  const { operationId, issueIds } = input;
  if (issueIds.length < 1 || issueIds.length > MAX_TRASH_BATCH) {
    throw appError("VALIDATION", `issueIds must hold 1 to ${MAX_TRASH_BATCH} ids`, {
      field: "issueIds",
    });
  }
  if (new Set(issueIds).size !== issueIds.length) {
    throw appError("VALIDATION", "issueIds must not repeat an id", { field: "issueIds" });
  }
  const issues = new Map<string, Doc<"issues">>();
  for (const issueId of issueIds) {
    const found = await ctx.sys.issueScope(issueId, access.workspaceId);
    if (found.kind !== "own") continue;
    if (!canWrite(access, found.scopeKey)) {
      throw appError("FORBIDDEN", "No write access to this team");
    }
    issues.set(issueId, await loadIssue(ctx, access, issueId));
  }
  const replayed = new Set<string>();
  for (const issueId of issueIds) {
    const op = await findReplay(ctx, access, issueOperationId(operationId, issueId), {
      kind,
      rootKind: "issue",
      rootId: issueId,
    });
    if (op !== null) replayed.add(issueId);
  }
  requireLogicalId(operationId, "operationId");
  return { issues, replayed };
}
