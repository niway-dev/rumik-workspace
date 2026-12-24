import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { newLogicalId } from "@rumik/domain/scope";
import {
  buildCreateIssueRow,
  buildUpdateIssueRow,
  lastSortKey,
  type CategoryOf,
  type CreateIssueInput,
} from "@rumik/infra-sync";
import type { ReplicaDraft } from "./replica-draft";

export type IssueWriteNotQueuedReason = "no-workspace" | "no-member" | "missing-issue" | "unsynced";

export const ISSUE_WRITE_REASON_COPY: Record<IssueWriteNotQueuedReason, string> = {
  "no-workspace": "This workspace is not on this device.",
  "no-member": "Still loading your account. Try again in a moment.",
  "missing-issue": "This issue is not on this device.",
  unsynced: "This issue is still syncing. Try again shortly.",
};

export type IssueWriteCallbacks = {
  onNotQueued?: (reason: IssueWriteNotQueuedReason) => void;
  onError?: (error: unknown) => void;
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
  onNotQueued?: (reason: IssueWriteNotQueuedReason) => void;
  onError?: (error: unknown) => void;
};

export type IssueWrites = {
  create(values: IssueCreateValues, callbacks?: IssueWriteCallbacks): Promise<boolean>;
  createDraft(values: IssueCreateValues, callbacks?: IssueWriteCallbacks): Promise<boolean>;
  update(
    issue: IssueWriteTarget,
    patch: Record<string, unknown>,
    callbacks?: IssueWriteCallbacks,
  ): Promise<boolean>;
  updateDraft(
    issue: IssueWriteTarget,
    patch: Record<string, unknown>,
    callbacks?: IssueWriteCallbacks,
  ): Promise<boolean>;
  archive(issue: IssueWriteTarget, callbacks?: IssueWriteCallbacks): Promise<boolean>;
  move(
    issue: IssueWriteTarget,
    toTeamId: string,
    callbacks?: IssueWriteCallbacks,
  ): Promise<boolean>;
};

const STATUS_CATEGORIES = new Set([
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
]);

function isLiveRow(row: LocalRow): boolean {
  return row.data.archivedAt === undefined;
}

function categoryOfScope(statusRows: readonly LocalRow[], targetScopeKey: string): CategoryOf {
  const categories = new Map<string, string>();
  for (const row of statusRows) {
    if (row.scopeKey !== targetScopeKey || !isLiveRow(row)) continue;
    const raw = row.data.category;
    categories.set(row.id, typeof raw === "string" && STATUS_CATEGORIES.has(raw) ? raw : "backlog");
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

  const notQueued = (reason: IssueWriteNotQueuedReason, callbacks?: IssueWriteCallbacks): false => {
    const handler =
      callbacks !== undefined && "onNotQueued" in callbacks
        ? callbacks.onNotQueued
        : deps.onNotQueued;
    handler?.(reason);
    return false;
  };

  const fail = (error: unknown, callbacks?: IssueWriteCallbacks): false => {
    const handler =
      callbacks !== undefined && "onError" in callbacks ? callbacks.onError : deps.onError;
    handler?.(error);
    return false;
  };

  return {
    async create(values, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      if (requireMemberId && memberId === "") return notQueued("no-member", callbacks);
      const input = toCreateIssueInput(teamId, values);
      try {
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
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },

    async createDraft(values, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      try {
        await draft.appendCreate({
          operationId: values.operationId,
          issueId: values.issueId,
          teamId,
          patch: toCreateIssueInput(teamId, values),
        });
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },

    async update(issue, patch, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return notQueued("missing-issue", callbacks);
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
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },

    async updateDraft(issue, patch, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return notQueued("missing-issue", callbacks);
        if (issue.unsynced === true) return notQueued("unsynced", callbacks);
        await draft.appendUpdate({
          issueId: issue.id,
          teamId: issue.teamId,
          baseRev: existing.rev,
          patch,
        });
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },

    async archive(issue, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      try {
        const existing = await store.getRow("issues", issue.id);
        if (existing === null) return notQueued("missing-issue", callbacks);
        const timestamp = now();
        await engine.write({
          fn: "issues:archiveIssue",
          args: { workspaceId, issueId: issue.id },
          scopeKey: existing.scopeKey,
          optimistic: buildUpdateIssueRow(existing, { archivedAt: timestamp }, timestamp),
        });
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },

    async move(issue, toTeamId, callbacks) {
      if (workspaceId === null) return notQueued("no-workspace", callbacks);
      try {
        await server.moveIssue({
          workspaceId,
          operationId: newId(),
          issueId: issue.id,
          toTeamId,
        });
        return true;
      } catch (error) {
        return fail(error, callbacks);
      }
    },
  };
}
