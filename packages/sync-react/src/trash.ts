// The data and writes of the Trash screen: the archived and deleted issues and docs of every warm
// scope, read from the replica. The scopes are the member's own (`ws`, their `user:` scope and the
// warm teams), so nothing private to another member is ever listed.
import { useMemo } from "react";
import type { SyncEngine } from "@rumik/application/sync";
import { docKey, docPathLabel } from "@rumik/domain/docs";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import {
  MAX_TRASH_BATCH,
  newLogicalId,
  type TrashItem,
  type TrashOutcome,
} from "@rumik/domain/scope";
import { docRowOf, folderRowOf } from "./docs";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import { issueKeyOf } from "./issue-key";
import { ISSUE_WRITE_REASON_COPY, createIssueTrashWrites } from "./issue-writes";
import type { IssueTrashFailure } from "./issue-writes";

export type TrashSnapshot =
  | { state: "syncing" }
  | {
      state: "ready";
      /** Every held scope has a cursor: only then is an empty list really empty. */
      complete: boolean;
      items: TrashItem[];
    };

const TRASH_TABLES = [
  "$access",
  "$cursors",
  "workspaces",
  "members",
  "teams",
  "teamMembers",
  "issues",
  "docs",
  "docFolders",
] as const;

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** The times of a row that belongs on this screen, or `null` for a live one. */
function removedAt(row: LocalRow): { archivedAt: number; deletedAt?: number } | null {
  const { archivedAt, deletedAt } = row.data;
  if (typeof deletedAt === "number") {
    return { archivedAt: typeof archivedAt === "number" ? archivedAt : deletedAt, deletedAt };
  }
  return typeof archivedAt === "number" ? { archivedAt } : null;
}

export async function readTrash(store: ILocalStore): Promise<TrashSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return { state: "syncing" };
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  if (userScope === undefined || cursors[userScope] === undefined || cursors.ws === undefined) {
    return { state: "syncing" };
  }
  const memberId = userScope.slice("user:".length);
  const scopes = ["ws", userScope, ...access.scopes.filter((scope) => scope.startsWith("team:"))];

  const [workspaceRows, memberRows, teamRows, membershipRows] = await Promise.all([
    store.listRows("workspaces", { scopeKey: "ws" }),
    store.listRows("members", { scopeKey: "ws" }),
    store.listRows("teams", { scopeKey: "ws" }),
    store.listRows("teamMembers", { scopeKey: "ws" }),
  ]);
  const workspace = workspaceRows[0] ?? null;
  const teams = teamRows.map((row) => ({ id: row.id, name: str(row.data.name) }));
  const role = memberRows.find((row) => row.id === memberId)?.data.role;
  const admin = role === "owner" || role === "admin";
  // An admin reads every team but writes only their own.
  const writableScopes = new Set<string>(["ws", userScope]);
  for (const row of membershipRows) {
    if (row.data.archivedAt === undefined && row.data.memberId === memberId) {
      writableScopes.add(`team:${str(row.data.teamId)}`);
    }
  }

  const items: TrashItem[] = [];
  for (const scopeKey of scopes) {
    const [issueRows, docRows, folderRows] = await Promise.all([
      store.listRows("issues", { scopeKey }),
      store.listRows("docs", { scopeKey }),
      store.listRows("docFolders", { scopeKey }),
    ]);
    const shared = {
      scopeKey,
      private: scopeKey.startsWith("user:"),
      writable: writableScopes.has(scopeKey),
    };
    // Who may "Delete now": the owner of a private doc, or an admin who can write the scope.
    const mayPurge = scopeKey === userScope || (admin && shared.writable);
    for (const row of issueRows) {
      const times = removedAt(row);
      if (times === null) continue;
      items.push({
        ...shared,
        ...times,
        purgeable: mayPurge && times.deletedAt !== undefined,
        kind: "issue",
        id: row.id,
        key: issueKeyOf(row, workspace),
        title: str(row.data.title),
        where: teams.find((team) => `team:${team.id}` === scopeKey)?.name ?? "",
      });
    }
    const folders = folderRows.map(folderRowOf);
    for (const row of docRows) {
      const times = removedAt(row);
      if (times === null) continue;
      const doc = docRowOf(row);
      items.push({
        ...shared,
        ...times,
        purgeable: mayPurge && times.deletedAt !== undefined,
        kind: "doc",
        id: row.id,
        key: doc.number > 0 ? docKey(doc.number) : null,
        title: doc.title,
        where: docPathLabel(doc, teams, folders),
      });
    }
  }
  const complete = access.scopes.every((scope) => cursors[scope] !== undefined);
  return { state: "ready", complete, items };
}

/** The doc writes the Trash sends: live mutations, never outbox items. */
export type TrashDocServer = {
  deleteDoc(args: { workspaceId: string; operationId: string; docId: string }): Promise<unknown>;
  restoreDoc(args: { workspaceId: string; operationId: string; docId: string }): Promise<unknown>;
};

export type CreateTrashActionsInput = {
  engine: Pick<SyncEngine, "write" | "syncOnce">;
  store: Pick<ILocalStore, "getRow" | "getOfflineDraft">;
  docs: TrashDocServer;
  workspaceId: string;
  /** A live mutation waits for the connection instead of failing, so ask first. */
  isOnline(): boolean;
  /** The words of a refused server call. */
  describeError(error: unknown): string;
  /** The words of the refusals this device decides itself, in the member's language. */
  messages: TrashMessages;
  newId?: () => string;
  now?: () => number;
};

/** What a delete or a restore needs of an item; the open doc has this before it is in the Trash. */
export type TrashTarget = Pick<TrashItem, "kind" | "id" | "key" | "title">;

export type TrashActions = {
  restore(items: readonly TrashTarget[]): Promise<TrashOutcome>;
  delete(items: readonly TrashTarget[]): Promise<TrashOutcome>;
};

export type TrashMessages = {
  offline: string;
  offlineDraft: string;
  missingIssue: string;
  noWorkspace: string;
  untitled: string;
};

export const DEFAULT_TRASH_MESSAGES: TrashMessages = {
  offline: "Connect to the internet to restore or delete docs.",
  offlineDraft: "This device holds offline edits of it. Publish or discard them first.",
  missingIssue: ISSUE_WRITE_REASON_COPY["missing-issue"],
  noWorkspace: ISSUE_WRITE_REASON_COPY["no-workspace"],
  untitled: "Untitled",
};

export function createTrashActions(input: CreateTrashActionsInput): TrashActions {
  const { engine, store, docs, workspaceId, isOnline, describeError, messages } = input;
  const newId = input.newId ?? newLogicalId;
  const issues = createIssueTrashWrites({
    engine,
    store,
    workspaceId,
    newId,
    ...(input.now === undefined ? {} : { now: input.now }),
  });

  const issueReason = (failure: IssueTrashFailure): string => {
    if (failure.reason === "failed") return describeError(failure.error);
    if (failure.reason === "missing-issue") return messages.missingIssue;
    if (failure.reason === "no-workspace") return messages.noWorkspace;
    return ISSUE_WRITE_REASON_COPY[failure.reason];
  };

  async function run(
    action: "delete" | "restore",
    items: readonly TrashTarget[],
  ): Promise<TrashOutcome> {
    const outcome: TrashOutcome = { done: 0, failures: [] };
    const fail = (item: TrashTarget, reason: string) =>
      outcome.failures.push({
        kind: item.kind,
        id: item.id,
        label: [item.key, item.title || messages.untitled].filter(Boolean).join(" "),
        reason,
      });

    const issueItems = new Map(
      items.filter((item) => item.kind === "issue").map((item) => [item.id, item]),
    );
    if (issueItems.size > 0) {
      const ids = [...issueItems.keys()];
      const result = await (action === "delete"
        ? issues.deleteIssues(ids)
        : issues.restoreIssues(ids));
      outcome.done += result.queued.length + result.skipped.length;
      for (const failure of result.failed) fail(issueItems.get(failure.id)!, issueReason(failure));
    }

    let changedDocs = false;
    for (const item of items) {
      if (item.kind !== "doc") continue;
      try {
        // Deleting a doc with unpublished text would leave that text with nothing to publish to.
        if (action === "delete" && (await store.getOfflineDraft(item.id)) !== null) {
          fail(item, messages.offlineDraft);
          continue;
        }
        if (!isOnline()) {
          fail(item, messages.offline);
          continue;
        }
        const call = action === "delete" ? docs.deleteDoc : docs.restoreDoc;
        await call({ workspaceId, operationId: newId(), docId: item.id });
        outcome.done += 1;
        changedDocs = true;
      } catch (error) {
        fail(item, describeError(error));
      }
    }
    // The feed carries the change back; ask for it now rather than at the next round.
    if (changedDocs) await engine.syncOnce().catch(() => undefined);
    return outcome;
  }

  return {
    restore: (items) => run("restore", items),
    delete: (items) => run("delete", items),
  };
}

/**
 * "Delete now": live mutations only, never outbox items. It cannot be undone, so it must not run
 * later, on a device that has since seen the item restored.
 */
export type TrashPurgeServer = {
  purgeIssues(args: {
    workspaceId: string;
    operationId: string;
    issueIds: string[];
  }): Promise<unknown>;
  purgeDoc(args: { workspaceId: string; operationId: string; docId: string }): Promise<unknown>;
};

export type TrashPurgeMessages = {
  offline: string;
  offlineDraft: string;
  untitled: string;
};

export const DEFAULT_TRASH_PURGE_MESSAGES: TrashPurgeMessages = {
  offline: "Connect to the internet to delete permanently.",
  offlineDraft: DEFAULT_TRASH_MESSAGES.offlineDraft,
  untitled: DEFAULT_TRASH_MESSAGES.untitled,
};

export type CreateTrashPurgeInput = {
  engine: Pick<SyncEngine, "syncOnce">;
  store: Pick<ILocalStore, "getOfflineDraft">;
  server: TrashPurgeServer;
  workspaceId: string;
  isOnline(): boolean;
  describeError(error: unknown): string;
  messages: TrashPurgeMessages;
  newId?: () => string;
};

/** Deletes items in the Trash for good: issues in calls of up to 50, docs one by one. */
export function createTrashPurge(input: CreateTrashPurgeInput) {
  const { engine, store, server, workspaceId, isOnline, describeError, messages } = input;
  const newId = input.newId ?? newLogicalId;

  return async function purge(items: readonly TrashTarget[]): Promise<TrashOutcome> {
    const outcome: TrashOutcome = { done: 0, failures: [] };
    const fail = (item: TrashTarget, reason: string) =>
      outcome.failures.push({
        kind: item.kind,
        id: item.id,
        label: [item.key, item.title || messages.untitled].filter(Boolean).join(" "),
        reason,
      });

    const issues = [
      ...new Map(
        items.filter((item) => item.kind === "issue").map((item) => [item.id, item]),
      ).values(),
    ];
    for (let start = 0; start < issues.length; start += MAX_TRASH_BATCH) {
      const batch = issues.slice(start, start + MAX_TRASH_BATCH);
      if (!isOnline()) {
        for (const item of batch) fail(item, messages.offline);
        continue;
      }
      try {
        const issueIds = batch.map((item) => item.id);
        await server.purgeIssues({ workspaceId, operationId: newId(), issueIds });
        outcome.done += batch.length;
      } catch (error) {
        // The server takes or refuses a call whole.
        for (const item of batch) fail(item, describeError(error));
      }
    }

    for (const item of items) {
      if (item.kind !== "doc") continue;
      try {
        // Unpublished text on this device would be left with nothing to publish to.
        if ((await store.getOfflineDraft(item.id)) !== null) {
          fail(item, messages.offlineDraft);
          continue;
        }
        if (!isOnline()) {
          fail(item, messages.offline);
          continue;
        }
        await server.purgeDoc({ workspaceId, operationId: newId(), docId: item.id });
        outcome.done += 1;
      } catch (error) {
        fail(item, describeError(error));
      }
    }
    // The feed carries the removal back.
    if (outcome.done > 0) await engine.syncOnce().catch(() => undefined);
    return outcome;
  };
}

export function useTrashPurge(input: Omit<CreateTrashPurgeInput, "engine" | "store">) {
  const { engine, store } = useSyncEngine();
  const { server, workspaceId, isOnline, describeError, messages } = input;
  return useMemo(
    () =>
      createTrashPurge({ engine, store, server, workspaceId, isOnline, describeError, messages }),
    [engine, store, server, workspaceId, isOnline, describeError, messages],
  );
}

/** `undefined` until the first read. */
export function useTrash(): TrashSnapshot | undefined {
  return useReplicaSnapshot("trash", readTrash, TRASH_TABLES);
}

export function useTrashActions(
  input: Omit<CreateTrashActionsInput, "engine" | "store">,
): TrashActions {
  const { engine, store } = useSyncEngine();
  const { docs, workspaceId, isOnline, describeError, messages } = input;
  return useMemo(
    () =>
      createTrashActions({ engine, store, docs, workspaceId, isOnline, describeError, messages }),
    [engine, store, docs, workspaceId, isOnline, describeError, messages],
  );
}
