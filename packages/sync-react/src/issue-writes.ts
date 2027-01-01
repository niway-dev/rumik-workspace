import type { SyncEngine } from "@rumik/application/sync";
import { TransportError } from "@rumik/domain/repositories";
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
  parentIssueId?: string | null;
  descriptionJson: string | null;
};

export type IssueWriteTarget = {
  id: string;
  teamId: string;
  unsynced?: boolean;
};

export type TakeIssueServerResult = { taken: true } | { taken: false; assigneeMemberId: string };

/** What a Take call answers: it took it, someone else has it, offline, or the call failed. */
export type TakeIssueResult =
  | { kind: "taken" }
  | { kind: "lost"; assigneeMemberId: string }
  | { kind: "offline" }
  | { kind: "failed"; error: unknown };

export type IssueWriteServer = {
  moveIssue(args: {
    workspaceId: string;
    operationId: string;
    issueId: string;
    toTeamId: string;
  }): Promise<unknown>;
  /** Online only, never the outbox: the server decides the race and the Take moment. */
  takeIssue(args: {
    workspaceId: string;
    operationId: string;
    issueId: string;
    sprintId?: string;
  }): Promise<TakeIssueServerResult>;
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
  /** A live mutation waits for the connection, so Take asks first and reports `offline`. */
  isOnline?: () => boolean;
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
  takeIssue(issue: IssueWriteTarget, sprintId?: string | null): Promise<TakeIssueResult>;
} & IssueTrashWrites &
  IssueBulkWrites;

export type IssueTrashFailure = { id: string } & Exclude<IssueWriteResult, { ok: true }>;

/** Where each id of a delete or restore ended up. Nothing is all-or-nothing across outbox items. */
export type IssueTrashResult = {
  /** An outbox item holds it. */
  queued: string[];
  /** It was already where the call would put it. */
  skipped: string[];
  /** No outbox item holds it. */
  failed: IssueTrashFailure[];
};

/** A one-issue delete or restore read like any other write: its failure, or ok. */
export function firstTrashFailure(result: IssueTrashResult): IssueWriteResult {
  return result.failed[0] ?? { ok: true };
}

export type IssueTrashWrites = {
  /** Moves the issues to the Trash. */
  deleteIssues(issueIds: readonly string[]): Promise<IssueTrashResult>;
  /** Brings the issues back from the Trash or the archive, parents before their sub-issues. */
  restoreIssues(issueIds: readonly string[]): Promise<IssueTrashResult>;
};

export type BulkIssuePatch = {
  statusId?: string;
  priority?: number;
  assigneeMemberId?: string | null;
  addLabelIds?: string[];
  removeLabelIds?: string[];
};

export type IssueBulkWrites = {
  updateIssues(issueIds: readonly string[], patch: BulkIssuePatch): Promise<IssueTrashResult>;
  archiveIssues(issueIds: readonly string[]): Promise<IssueTrashResult>;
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
    ...(values.parentIssueId == null ? {} : { parentIssueId: values.parentIssueId }),
    ...(values.descriptionJson === null ? {} : { descriptionJson: values.descriptionJson }),
  };
}

/**
 * Parents before their sub-issues, then by scope. The server drops the parent link of an issue
 * restored while its parent is still in the Trash, so a parent must go in the same or an earlier
 * outbox item.
 */
function parentsFirst(rows: readonly LocalRow[]): LocalRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const parentOf = (row: LocalRow) =>
    typeof row.data.parentIssueId === "string" ? byId.get(row.data.parentIssueId) : undefined;
  const depthOf = (row: LocalRow) => {
    const seen = new Set([row.id]);
    for (let parent = parentOf(row); parent && !seen.has(parent.id); parent = parentOf(parent)) {
      seen.add(parent.id);
    }
    return seen.size;
  };
  return [...rows].sort((a, b) => depthOf(a) - depthOf(b) || a.scopeKey.localeCompare(b.scopeKey));
}

type BatchDeps = {
  engine: Pick<SyncEngine, "write">;
  store: Pick<ILocalStore, "getRow">;
  workspaceId: string | null;
  newId: () => string;
  now: () => number;
};

type BatchPlan = {
  fn:
    | "issues:updateIssues"
    | "issues:archiveIssues"
    | "issues:deleteIssues"
    | "issues:restoreIssues";
  args?: Record<string, unknown>;
  order(rows: LocalRow[]): LocalRow[];
  isDone(row: LocalRow): boolean;
  optimistic(row: LocalRow, timestamp: number): LocalRow | null;
};

const byScope = (rows: LocalRow[]) =>
  [...rows].sort((a, b) => a.scopeKey.localeCompare(b.scopeKey));

async function runBatch(
  deps: BatchDeps,
  plan: BatchPlan,
  issueIds: readonly string[],
): Promise<IssueTrashResult> {
  const { engine, store, workspaceId, newId, now } = deps;
  const ids = [...new Set(issueIds)];
  const result: IssueTrashResult = { queued: [], skipped: [], failed: [] };
  if (workspaceId === null) {
    result.failed = ids.map((id) => ({ id, ok: false, reason: "no-workspace" }));
    return result;
  }
  const readRows = (wanted: readonly string[]) =>
    Promise.all(wanted.map((id) => store.getRow("issues", id)));
  try {
    const found = (await readRows(ids)).filter((row) => row !== null);
    const known = new Set(found.map((row) => row.id));
    let rest = [...ids.filter((id) => !known.has(id)), ...plan.order(found).map((row) => row.id)];
    while (rest.length > 0) {
      // Read again right before each write: the earlier ones awaited, and rows change.
      const wanted = rest.slice(0, MAX_TRASH_BATCH);
      const rows = await readRows(wanted);
      const chunk: LocalRow[] = [];
      let used = 0;
      for (const [index, row] of rows.entries()) {
        const id = wanted[index]!;
        if (row === null) result.failed.push({ id, ok: false, reason: "missing-issue" });
        else if (plan.isDone(row)) result.skipped.push(id);
        else if (chunk.length > 0 && row.scopeKey !== chunk[0]!.scopeKey) break;
        else chunk.push(row);
        used += 1;
      }
      rest = rest.slice(used);
      if (chunk.length === 0) continue;
      const timestamp = now();
      const chunkIds = chunk.map((row) => row.id);
      await engine.write({
        fn: plan.fn,
        args: { workspaceId, issueIds: chunkIds, ...plan.args },
        scopeKey: chunk[0]!.scopeKey,
        operationId: newId(),
        optimisticRows: chunk.flatMap((row) => plan.optimistic(row, timestamp) ?? []),
      });
      result.queued.push(...chunkIds);
    }
  } catch (error) {
    // Stop at the first failure, so a sub-issue is never queued without its parent.
    const decided = new Set([
      ...result.queued,
      ...result.skipped,
      ...result.failed.map((failure) => failure.id),
    ]);
    for (const id of ids) {
      if (!decided.has(id)) result.failed.push({ id, ok: false, reason: "failed", error });
    }
  }
  return result;
}

/**
 * Delete and restore of any number of issues: one outbox item per run of one scope and per
 * `MAX_TRASH_BATCH` issues, each changing all of its rows at once. They need no team context, so
 * the Trash uses them directly.
 */
export function createIssueTrashWrites(deps: CreateIssueTrashWritesInput): IssueTrashWrites {
  const { engine, store, workspaceId, newId = newLogicalId, now = Date.now } = deps;
  const batch: BatchDeps = { engine, store, workspaceId, newId, now };

  return {
    deleteIssues: (issueIds) =>
      runBatch(
        batch,
        {
          fn: "issues:deleteIssues",
          order: byScope,
          isDone: (row) => row.data.deletedAt !== undefined,
          optimistic: (row, timestamp) =>
            buildUpdateIssueRow(
              row,
              { archivedAt: row.data.archivedAt ?? timestamp, deletedAt: timestamp },
              timestamp,
            ),
        },
        issueIds,
      ),
    restoreIssues: (issueIds) =>
      runBatch(
        batch,
        {
          fn: "issues:restoreIssues",
          order: parentsFirst,
          isDone: (row) => row.data.deletedAt === undefined && isLive(row),
          optimistic: (row, timestamp) =>
            buildUpdateIssueRow(row, { archivedAt: null, deletedAt: null }, timestamp),
        },
        issueIds,
      ),
  };
}

const labelIdsOf = (row: LocalRow): string[] =>
  Array.isArray(row.data.labelIds) ? (row.data.labelIds as string[]) : [];

function bulkRowPatch(row: LocalRow, patch: BulkIssuePatch): Record<string, unknown> {
  const { addLabelIds = [], removeLabelIds = [], ...fields } = patch;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined && value !== (row.data[key] ?? null)) next[key] = value;
  }
  const current = labelIdsOf(row);
  const labels = new Set([...current, ...addLabelIds]);
  for (const id of removeLabelIds) labels.delete(id);
  if (labels.size !== current.length || current.some((id) => !labels.has(id))) {
    next.labelIds = [...labels];
  }
  return next;
}

function createIssueBulkWrites(deps: BatchDeps, statusRows: readonly LocalRow[]): IssueBulkWrites {
  return {
    updateIssues: (issueIds, patch) =>
      runBatch(
        deps,
        {
          fn: "issues:updateIssues",
          args: { patch },
          order: byScope,
          isDone: (row) => !isLive(row),
          optimistic: (row, timestamp) => {
            const changes = bulkRowPatch(row, patch);
            if (Object.keys(changes).length === 0) return null;
            const categoryOf = categoryOfScope(statusRows, row.scopeKey);
            return buildUpdateIssueRow(row, changes, timestamp, categoryOf);
          },
        },
        issueIds,
      ),
    archiveIssues: (issueIds) =>
      runBatch(
        deps,
        {
          fn: "issues:archiveIssues",
          order: byScope,
          isDone: (row) => !isLive(row),
          optimistic: (row, timestamp) =>
            buildUpdateIssueRow(row, { archivedAt: timestamp }, timestamp),
        },
        issueIds,
      ),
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
    isOnline,
    newId = newLogicalId,
    now = Date.now,
  } = deps;

  return {
    ...createIssueTrashWrites({ engine, store, workspaceId, newId, now }),
    ...createIssueBulkWrites({ engine, store, workspaceId, newId, now }, statusRows),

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

    async takeIssue(issue, sprintId) {
      if (workspaceId === null) {
        return { kind: "failed", error: new Error("No workspace on this device") };
      }
      if (isOnline !== undefined && !isOnline()) return { kind: "offline" };
      try {
        const result = await server.takeIssue({
          workspaceId,
          operationId: newId(),
          issueId: issue.id,
          ...(sprintId == null ? {} : { sprintId }),
        });
        return result.taken
          ? { kind: "taken" }
          : { kind: "lost", assigneeMemberId: result.assigneeMemberId };
      } catch (error) {
        if (error instanceof TransportError && error.code === "OFFLINE") {
          return { kind: "offline" };
        }
        return { kind: "failed", error };
      }
    },
  };
}
