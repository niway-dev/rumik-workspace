// Document changes parked in private changesets: agent proposals (`cli`, `mcp`) and the member's
// own drafts (`file`, `app`). All ride the member's `user:<id>` scope and sync to the replica.
// Legacy mixed changesets track already-handled docs per store so a changeset is only discarded
// once its last document has been handled.
import { useMemo } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import type { SyncContextValue } from "./sync-context";
import { useReplicaSnapshot } from "./hooks";

export type DocProposalSource = "app" | "file" | "cli" | "mcp";

const SOURCES = new Set<string>(["app", "file", "cli", "mcp"]);

/** One body change parked in a changeset for a doc, as the replica holds it. */
export type DocProposalView = {
  changesetId: string;
  opId: string;
  /** The changeset's name, e.g. `DOC-12 Launch plan` or `docs push: DOC-4 Search design`. */
  name: string;
  source: DocProposalSource;
  docId: string;
  /** The scope the doc lives in. */
  scopeKey: string;
  /** The body revision the change was written from; `null` when unknown (`unknownBase`). */
  baseRev: number | null;
  /** The proposed or drafted body. */
  content: unknown;
  /** The text it was written from; `null` when the op did not carry it. */
  baseContent: unknown;
  /** Property edits (title, tags, icon, status) the op also carries; a merge screen does not apply them. */
  metaKeys: string[];
  /** When the latest op for this doc was saved (falls back to the changeset's `updatedAt`). */
  savedAt: number;
  updatedAt: number;
};

const META_KEYS = ["title", "tags", "icon", "status"] as const;

export const isAgentProposal = (proposal: Pick<DocProposalView, "source">): boolean =>
  proposal.source === "cli" || proposal.source === "mcp";

const pendingOperationOf = (row: LocalRow): string | null =>
  typeof row.data.pendingOperationId === "string" ? row.data.pendingOperationId : null;

function parseJson(text: unknown): unknown | undefined {
  if (typeof text !== "string") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const mixedKey = (changesetId: string, docId: string) => `${changesetId}:${docId}`;
const handledMixed = new WeakMap<object, Set<string>>();
const discardedChangesets = new WeakMap<object, Set<string>>();
const EMPTY_SET: ReadonlySet<string> = new Set();

export function handledMixedDocsOf(store: object): ReadonlySet<string> {
  return handledMixed.get(store) ?? EMPTY_SET;
}

export function discardedChangesetsOf(store: object): ReadonlySet<string> {
  return discardedChangesets.get(store) ?? EMPTY_SET;
}

function markChangesetDiscarded(store: object, changesetId: string): void {
  let set = discardedChangesets.get(store);
  if (set === undefined) {
    set = new Set();
    discardedChangesets.set(store, set);
  }
  set.add(changesetId);
}

function markMixedDocHandled(store: object, changesetId: string, docId: string): void {
  let set = handledMixed.get(store);
  if (set === undefined) {
    set = new Set();
    handledMixed.set(store, set);
  }
  set.add(mixedKey(changesetId, docId));
}

function clearHandledMixedChangeset(store: object, changesetId: string): void {
  const set = handledMixed.get(store);
  if (set === undefined) return;
  const prefix = `${changesetId}:`;
  for (const key of set) {
    if (key.startsWith(prefix)) set.delete(key);
  }
}

export const CHANGED_DURING_DISCARD =
  "This draft changed after you asked to discard it. Confirm again to discard the newer edits.";

/**
 * Why a draft's changeset is discarded. `published`: its text reached the doc, so the server does not
 * list it among the drafts the member threw away. Absent for a discard the member asked for.
 */
export type DraftDiscardReason = "published";

/**
 * Finishes one document inside a changeset without ever losing another document in a legacy mixed
 * changeset or a newer op appended while this doc was being published/reviewed: discards the
 * changeset on the server only once its last unhandled target is done and no newer live op exists.
 */
export async function finishChangesetDoc(input: {
  store: ILocalStore;
  reader: SyncContextValue["reader"];
  engine: SyncContextValue["engine"];
  changesetId: string;
  docId: string;
  opId?: string;
  /** The `savedAt` of the text the caller handled: a draft rewritten since is kept. */
  savedAt?: number;
  reason?: DraftDiscardReason;
  discardChangeset(
    changesetId: string,
    expectedSavedAt?: number,
    reason?: DraftDiscardReason,
  ): Promise<void>;
}): Promise<{ discarded: boolean; stale?: boolean }> {
  const { store, reader, engine, changesetId, docId, opId, savedAt, discardChangeset } = input;
  const [opRows, rejectedItems] = await Promise.all([
    store.listRows("changesetOps"),
    store.listRejected(),
  ]);
  const rejected = new Set(rejectedItems.map((item) => item.operationId));
  const handled = handledMixedDocsOf(store);
  const alive = (row: LocalRow) => {
    const waiting = pendingOperationOf(row);
    return waiting === null || !rejected.has(waiting);
  };
  if (opId !== undefined) {
    const docOps = opRows.filter((op) => {
      if (
        op.data.changesetId !== changesetId ||
        !alive(op) ||
        op.data.targetKind !== "doc" ||
        op.data.opType !== "update" ||
        String(op.data.targetId ?? "") !== docId
      ) {
        return false;
      }
      const patch = (op.data.patch ?? {}) as Record<string, unknown>;
      return parseJson(patch.contentJson) !== undefined;
    });
    docOps.sort((a, b) => Number(b.data.seq ?? 0) - Number(a.data.seq ?? 0));
    const latest = docOps[0];
    if (latest !== undefined && latest.id !== opId) {
      return { discarded: false, stale: true };
    }
  }
  const remainingOthers = new Set<string>();
  for (const op of opRows) {
    if (op.data.changesetId !== changesetId || !alive(op)) continue;
    const targetKind = String(op.data.targetKind ?? "");
    const targetId = String(op.data.targetId ?? "");
    if (targetKind === "doc" && targetId === docId) continue;
    if (targetKind === "doc" && handled.has(mixedKey(changesetId, targetId))) continue;
    remainingOthers.add(`${targetKind}:${targetId}`);
  }
  if (remainingOthers.size > 0) {
    markMixedDocHandled(store, changesetId, docId);
    reader.touch(["changesets", "changesetOps"]);
    return { discarded: false };
  }
  try {
    await discardChangeset(changesetId, savedAt, input.reason);
  } catch (error) {
    if ((error as { data?: { reason?: string } }).data?.reason !== "DRAFT_MOVED") throw error;
    await engine.syncOnce().catch(() => {});
    return { discarded: false, stale: true };
  }
  markChangesetDiscarded(store, changesetId);
  clearHandledMixedChangeset(store, changesetId);
  reader.touch(["changesets", "changesetOps"]);
  await engine.syncOnce().catch(() => {});
  return { discarded: true };
}

/**
 * Every open doc `update` body entry across all open changesets (`app`, `file`, `cli`, `mcp`),
 * one entry per `(changesetId, docId)`, newest first. Rows whose queued write was refused are
 * omitted (matching `openChangesetOf`), as are docs already handled inside a legacy mixed changeset
 * or changesets already discarded on the server while awaiting the next sync pull.
 */
export function allDocProposalsOf(
  changesets: readonly LocalRow[],
  ops: readonly LocalRow[],
  rejected: ReadonlySet<string> = EMPTY_SET,
  handledMixedKeys: ReadonlySet<string> = EMPTY_SET,
  discardedIds: ReadonlySet<string> = EMPTY_SET,
): DocProposalView[] {
  const alive = (row: LocalRow) => {
    const waiting = pendingOperationOf(row);
    return waiting === null || !rejected.has(waiting);
  };
  const out: DocProposalView[] = [];
  for (const row of changesets) {
    const source = row.data.source;
    if (
      row.data.status !== "open" ||
      row.data.archivedAt !== undefined ||
      discardedIds.has(row.id) ||
      !alive(row)
    ) {
      continue;
    }
    if (typeof source !== "string" || !SOURCES.has(source)) continue;
    const byDoc = new Map<string, LocalRow[]>();
    for (const op of ops) {
      if (
        op.data.changesetId !== row.id ||
        !alive(op) ||
        op.data.targetKind !== "doc" ||
        op.data.opType !== "update"
      ) {
        continue;
      }
      const targetId = String(op.data.targetId ?? "");
      if (targetId === "" || handledMixedKeys.has(mixedKey(row.id, targetId))) continue;
      const list = byDoc.get(targetId);
      if (list === undefined) byDoc.set(targetId, [op]);
      else list.push(op);
    }
    const updatedAt = typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0;
    for (const [docId, docOps] of byDoc) {
      docOps.sort((a, b) => Number(b.data.seq ?? 0) - Number(a.data.seq ?? 0));
      const op = docOps[0];
      if (op === undefined) continue;
      const patch = (op.data.patch ?? {}) as Record<string, unknown>;
      const content = parseJson(patch.contentJson);
      if (content === undefined) continue;
      const baseContent = parseJson(patch.baseContentJson);
      // A draft saved again keeps its `createdAt`: `savedAt` is when its text was last written.
      const stamp = op.data.savedAt ?? op.data.createdAt;
      const savedAt = typeof stamp === "number" ? stamp : updatedAt;
      out.push({
        changesetId: row.id,
        opId: op.id,
        name: typeof row.data.name === "string" ? row.data.name : "",
        source: source as DocProposalSource,
        docId,
        scopeKey: String(op.data.targetScopeKey ?? ""),
        baseRev: typeof op.data.baseRev === "number" ? op.data.baseRev : null,
        content,
        baseContent: baseContent ?? null,
        metaKeys: META_KEYS.filter((key) => patch[key] !== undefined),
        savedAt,
        updatedAt,
      });
    }
  }
  return out.sort((a, b) => b.savedAt - a.savedAt || b.updatedAt - a.updatedAt);
}

/**
 * The open changesets that hold a body edit for `docId` (`app`, `file`, `cli`, `mcp`), newest
 * first. Within one changeset the last op for the doc wins.
 */
export function docProposalsOf(
  changesets: readonly LocalRow[],
  ops: readonly LocalRow[],
  docId: string,
  rejected: ReadonlySet<string> = EMPTY_SET,
  handledMixedKeys: ReadonlySet<string> = EMPTY_SET,
  discardedIds: ReadonlySet<string> = EMPTY_SET,
): DocProposalView[] {
  return allDocProposalsOf(changesets, ops, rejected, handledMixedKeys, discardedIds).filter(
    (entry) => entry.docId === docId,
  );
}

const PROPOSALS_TABLES = ["changesets", "changesetOps", "$rejected"] as const;
const NO_PROPOSALS: DocProposalView[] = [];

export function useAllDocProposalsState(): { proposals: DocProposalView[]; loaded: boolean } {
  const snapshot = useReplicaSnapshot(
    "all-doc-proposals",
    async (store) => {
      const [changesets, ops, rejected] = await Promise.all([
        store.listRows("changesets"),
        store.listRows("changesetOps"),
        store.listRejected(),
      ]);
      return allDocProposalsOf(
        changesets,
        ops,
        new Set(rejected.map((item) => item.operationId)),
        handledMixedDocsOf(store),
        discardedChangesetsOf(store),
      );
    },
    PROPOSALS_TABLES,
  );
  return useMemo(
    () => ({ proposals: snapshot ?? NO_PROPOSALS, loaded: snapshot !== undefined }),
    [snapshot],
  );
}

/** Every open doc body draft/proposal in the replica, newest first. */
export function useAllDocProposals(): DocProposalView[] {
  return useAllDocProposalsState().proposals;
}

/** The doc drafts and agent proposals waiting on `docId`, from the replica; empty while unsynced. */
export function useDocProposals(docId: string): DocProposalView[] {
  const all = useAllDocProposals();
  return useMemo(() => all.filter((entry) => entry.docId === docId), [all, docId]);
}
