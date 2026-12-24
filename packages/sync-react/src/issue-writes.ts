import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import { STATUS_CATEGORIES, type StatusCategory } from "@rumik/domain/views";
import {
  buildCreateIssueRow,
  buildUpdateIssueRow,
  lastSortKey,
  type CategoryOf,
  type CreateIssueInput,
} from "@rumik/infra-sync";
import type { ReplicaDraft } from "./replica-draft";

export type IssueWriteNotQueuedReason = "no-workspace" | "no-member" | "missing-issue" | "unsynced";

export type IssueWriteResult =
  | { ok: true }
  | { ok: false; reason: IssueWriteNotQueuedReason }
  | { ok: false; reason: "failed"; error: unknown };

export const ISSUE_WRITE_REASON_COPY: Record<IssueWriteNotQueuedReason, string> = {
  "no-workspace": "This workspace is not on this device.",
  "no-member": "Still loading your account. Try again in a moment.",
  "missing-issue": "This issue is not on this device.",
  unsynced: "This issue is still syncing. Try again shortly.",
};

export type IssueCreateValues = {
  operationId: string;
  issueId: string;
  title: string;
  statusId: string;
  priority: number;
  assigneeMemberId: string | null;
  labelIds: string[];
  projectId: string | null;
  sprintId: string | null;
  descriptionJson: string | null;
};

export type IssueWriteTarget = {
  id: string;
  teamId: string;
  unsynced?: boolean;
};

export type IssueWriteServer = {
  moveIssue(args: {
    workspaceId: string;
    operationId: string;
    issueId: string;
    toTeamId: string;
  }): Promise<unknown>;
};

export type IssueDraftWriter = Pick<ReplicaDraft, "appendCreate" | "appendUpdate">;

export type CreateIssueWritesInput = {
  engine: Pick<SyncEngine, "write">;
  store: Pick<ILocalStore, "getRow" | "listRows">;
  draft: IssueDraftWriter;
  server: IssueWriteServer;
  workspaceId: string | null;
  teamId: string;
  scopeKey: string;
  defaultStatusId: string | null;
  statusRows: readonly LocalRow[];
  memberId?: string;
  requireMemberId?: boolean;
  newId?: () => string;
  now?: () => number;
};

export type IssueWrites = {
  create(values: IssueCreateValues): Promise<IssueWriteResult>;
  createDraft(values: IssueCreateValues): Promise<IssueWriteResult>;
  update(issue: IssueWriteTarget, patch: Record<string, unknown>): Promise<IssueWriteResult>;
  updateDraft(issue: IssueWriteTarget, patch: Record<string, unknown>): Promise<IssueWriteResult>;
  archive(issue: IssueWriteTarget): Promise<IssueWriteResult>;
  move(issue: IssueWriteTarget, toTeamId: string): Promise<IssueWriteResult>;
};

const isStatusCategory = (value: unknown): value is StatusCategory =>
  (STATUS_CATEGORIES as readonly unknown[]).includes(value);

function isLiveRow(row: LocalRow): boolean {
  return row.data.archivedAt === undefined;
}

function categoryOfScope(statusRows: readonly LocalRow[], targetScopeKey: string): CategoryOf {
  const categories = new Map<string, string>();
  for (const row of statusRows) {
    if (row.scopeKey !== targetScopeKey || !isLiveRow(row)) continue;
    const raw = row.data.category;
    categories.set(row.id, isStatusCategory(raw) ? raw : "backlog");
  }
  return (statusId: string) => categories.get(statusId);
}

function toCreateIssueInput(teamId: string, values: IssueCreateValues): CreateIssueInput {
  return {
    issueId: values.issueId,
    teamId,
    title: values.title,
    statusId: values.statusId,
    priority: values.priority,
    labelIds: values.labelIds,
    ...(values.assigneeMemberId === null ? {} : { assigneeMemberId: values.assigneeMemberId }),
    ...(values.projectId === null ? {} : { projectId: values.projectId }),
    ...(values.sprintId === null ? {} : { sprintId: values.sprintId }),
    ...(values.descriptionJson === null ? {} : { descriptionJson: values.descriptionJson }),
  };
}

export function createIssueWrites(deps: CreateIssueWritesInput): IssueWrites {
  const {
    engine,
    store,
    draft,
    server,
    workspaceId,
    teamId,
    scopeKey,
    defaultStatusId,
    statusRows,
    memberId = "",
    requireMemberId = false,
    newId = newLogicalId,
    now = Date.now,
  } = deps;

  return {
    async create(values) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      if (requireMemberId && memberId === "") return { ok: false, reason: "no-member" };
      const input = toCreateIssueInput(teamId, values);
      try {
        // From the store, not the last render: two creates in a row must not share a position.
        const existingIssues = (await store.listRows("issues", { scopeKey })).filter(isLiveRow);
        const optimistic = buildCreateIssueRow(input, {
          now: now(),
          memberId,
          lastSortKey: lastSortKey(existingIssues),
          defaultStatusId,
          categoryOf: categoryOfScope(statusRows, scopeKey),
        });
        await engine.write({
          fn: "issues:createIssue",
          args: { workspaceId, ...input, sortKey: optimistic.data.sortKey },
          scopeKey,
          optimistic,
          operationId: values.operationId,
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },

    async createDraft(values) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      try {
        await draft.appendCreate({
          operationId: values.operationId,
          issueId: values.issueId,
          teamId,
          patch: toCreateIssueInput(teamId, values),
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },

    async update(issue, patch) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return { ok: false, reason: "missing-issue" };
        const targetScope = existing.scopeKey;
        await engine.write({
          fn: "issues:updateIssue",
          args: { workspaceId, issueId: issue.id, patch },
          scopeKey: targetScope,
          optimistic: buildUpdateIssueRow(
            existing,
            patch,
            now(),
            categoryOfScope(statusRows, targetScope),
          ),
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },

    async updateDraft(issue, patch) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return { ok: false, reason: "missing-issue" };
        if (issue.unsynced === true) return { ok: false, reason: "unsynced" };
        await draft.appendUpdate({
          issueId: issue.id,
          teamId: issue.teamId,
          baseRev: existing.rev,
          patch,
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },

    async archive(issue) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return { ok: false, reason: "missing-issue" };
        const timestamp = now();
        await engine.write({
          fn: "issues:archiveIssue",
          args: { workspaceId, issueId: issue.id },
          scopeKey: existing.scopeKey,
          optimistic: buildUpdateIssueRow(existing, { archivedAt: timestamp }, timestamp),
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },

    async move(issue, toTeamId) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      try {
        await server.moveIssue({
          workspaceId,
          operationId: newId(),
          issueId: issue.id,
          toTeamId,
        });
        return { ok: true };
      } catch (error) {
        return { ok: false, reason: "failed", error };
      }
    },
  };
}
