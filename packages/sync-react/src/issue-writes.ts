import type { SyncEngine } from "@rumik/application/sync";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { MAX_TRASH_BATCH, newLogicalId } from "@rumik/domain/scope";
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
} & IssueTrashWrites;

export type IssueTrashWrites = {
  /** Moves the issues to the Trash. */
  deleteIssues(issueIds: readonly string[]): Promise<IssueWriteResult>;
  /** Brings the issues back from the Trash or the archive. */
  restoreIssues(issueIds: readonly string[]): Promise<IssueWriteResult>;
};

export type CreateIssueTrashWritesInput = Pick<
  CreateIssueWritesInput,
  "engine" | "workspaceId" | "newId" | "now"
> & { store: Pick<ILocalStore, "getRow"> };

const isStatusCategory = (value: unknown): value is StatusCategory =>
  (STATUS_CATEGORIES as readonly unknown[]).includes(value);

/** An archived row is gone from every screen. */
export const isLive = (row: LocalRow): boolean => row.data.archivedAt === undefined;

function categoryOfScope(statusRows: readonly LocalRow[], targetScopeKey: string): CategoryOf {
  const categories = new Map<string, string>();
  for (const row of statusRows) {
    if (row.scopeKey !== targetScopeKey || !isLive(row)) continue;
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

/**
 * Delete and restore of any number of issues: one outbox item per scope and per
 * `MAX_TRASH_BATCH` issues, each changing all of its rows at once. They need no team context, so
 * the Trash uses them directly.
 */
export function createIssueTrashWrites(deps: CreateIssueTrashWritesInput): IssueTrashWrites {
  const { engine, store, workspaceId, newId = newLogicalId, now = Date.now } = deps;

  async function run(
    fn: "issues:deleteIssues" | "issues:restoreIssues",
    issueIds: readonly string[],
  ): Promise<IssueWriteResult> {
    if (workspaceId === null) return { ok: false, reason: "no-workspace" };
    const deleting = fn === "issues:deleteIssues";
    try {
      const read = await Promise.all(
        [...new Set(issueIds)].map((id) => store.getRow("issues", id)),
      );
      const rows = read.filter((row) => row !== null);
      if (rows.length === 0) return { ok: false, reason: "missing-issue" };
      const byScope = new Map<string, LocalRow[]>();
      for (const row of rows) {
        // Already where the call would put it: queueing it would only change the local clock.
        const done = deleting
          ? row.data.deletedAt !== undefined
          : row.data.deletedAt === undefined && isLive(row);
        if (done) continue;
        const scoped = byScope.get(row.scopeKey);
        if (scoped === undefined) byScope.set(row.scopeKey, [row]);
        else scoped.push(row);
      }
      const timestamp = now();
      for (const [scopeKey, scoped] of byScope) {
        for (let start = 0; start < scoped.length; start += MAX_TRASH_BATCH) {
          const chunk = scoped.slice(start, start + MAX_TRASH_BATCH);
          await engine.write({
            fn,
            args: { workspaceId, issueIds: chunk.map((row) => row.id) },
            scopeKey,
            operationId: newId(),
            optimisticRows: chunk.map((row) =>
              buildUpdateIssueRow(
                row,
                deleting
                  ? { archivedAt: row.data.archivedAt ?? timestamp, deletedAt: timestamp }
                  : { archivedAt: null, deletedAt: null },
                timestamp,
              ),
            ),
          });
        }
      }
      return { ok: true };
    } catch (error) {
      return { ok: false, reason: "failed", error };
    }
  }

  return {
    deleteIssues: (issueIds) => run("issues:deleteIssues", issueIds),
    restoreIssues: (issueIds) => run("issues:restoreIssues", issueIds),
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
    ...createIssueTrashWrites({ engine, store, workspaceId, newId, now }),

    async create(values) {
      if (workspaceId === null) return { ok: false, reason: "no-workspace" };
      if (requireMemberId && memberId === "") return { ok: false, reason: "no-member" };
      const input = toCreateIssueInput(teamId, values);
      try {
        const existingIssues = (await store.listRows("issues", { scopeKey })).filter(isLive);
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
