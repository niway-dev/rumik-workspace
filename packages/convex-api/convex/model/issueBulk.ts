import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import {
  issueOperationId,
  loadBatch,
  toResult,
  type BatchInput,
  type BatchResult,
} from "./issueBatch";
import { applyIssueArchive, applyIssueUpdate, operationMeta, type IssuePatch } from "./issues";
import type { WriteCtx } from "./shared";

export type BulkIssuePatch = {
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  addLabelIds?: string[];
  removeLabelIds?: string[];
};

function requireBulkPatch({ addLabelIds = [], removeLabelIds = [], ...fields }: BulkIssuePatch) {
  const sets = Object.values(fields).some((value) => value !== undefined);
  if (!sets && addLabelIds.length === 0 && removeLabelIds.length === 0) {
    throw appError("VALIDATION", "patch must change at least one field", { field: "patch" });
  }
  if (addLabelIds.some((id) => removeLabelIds.includes(id))) {
    throw appError("VALIDATION", "A label cannot be both added and removed", {
      field: "addLabelIds",
    });
  }
}

function patchFor(issue: Doc<"issues">, patch: BulkIssuePatch): IssuePatch {
  const { addLabelIds, removeLabelIds, ...fields } = patch;
  if (addLabelIds === undefined && removeLabelIds === undefined) return fields;
  const labelIds = new Set([...issue.labelIds, ...(addLabelIds ?? [])]);
  for (const id of removeLabelIds ?? []) labelIds.delete(id);
  return { ...fields, labelIds: [...labelIds] };
}

export async function updateIssues(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput & { patch: BulkIssuePatch },
): Promise<BatchResult> {
  requireBulkPatch(input.patch);
  const { issues, replayed } = await loadBatch(ctx, access, input, "update");
  const open = input.issueIds.filter((id) => {
    const issue = issues.get(id);
    return issue !== undefined && issue.deletedAt === undefined && issue.archivedAt === undefined;
  });
  if (replayed.size > 0) return toResult(input.issueIds, new Set([...replayed, ...open]));

  for (const issueId of open) {
    const issue = issues.get(issueId) as Doc<"issues">;
    await applyIssueUpdate(
      ctx,
      access,
      { issueId, patch: patchFor(issue, input.patch) },
      operationMeta(access, issueOperationId(input.operationId, issueId)),
    );
  }
  return toResult(input.issueIds, new Set(open));
}

export async function archiveIssues(
  ctx: WriteCtx,
  access: Access,
  input: BatchInput,
): Promise<BatchResult> {
  const { issues, replayed } = await loadBatch(ctx, access, input, "archive");
  const present = input.issueIds.filter((id) => {
    const issue = issues.get(id);
    return issue !== undefined && issue.deletedAt === undefined;
  });
  if (replayed.size > 0) return toResult(input.issueIds, new Set([...replayed, ...present]));

  for (const issueId of present) {
    await applyIssueArchive(
      ctx,
      access,
      { issueId },
      operationMeta(access, issueOperationId(input.operationId, issueId)),
    );
  }
  return toResult(input.issueIds, new Set(present));
}
