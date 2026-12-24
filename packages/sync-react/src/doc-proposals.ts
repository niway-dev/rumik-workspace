// Document changes parked in private changesets: agent proposals (`cli`, `mcp`) and the member's
// own drafts (`file`, `app`). All ride the member's `user:<id>` scope and sync to the replica.
// Nothing here writes to the server; legacy mixed changesets track already-handled docs per store
// so a changeset is only discarded once its last document has been handled.
import { useMemo } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import type { SyncContextValue } from "./sync-context";
import { useRejected, useReplicaRows, useSyncEngine } from "./hooks";

export type DocProposalSource = "app" | "file" | "cli" | "mcp";

const SOURCES = new Set<string>(["app", "file", "cli", "mcp"]);

/** One body change parked in a changeset for a doc, as the replica holds it. */
export type DocProposalView = {
  changesetId: string;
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
const EMPTY_SET: ReadonlySet<string> = new Set();

export function handledMixedDocsOf(store: object): ReadonlySet<string> {
  return handledMixed.get(store) ?? EMPTY_SET;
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

/**
 * Finishes one document inside a changeset without ever losing another document in a legacy mixed
 * changeset: discards the changeset on the server only once its last unhandled target is done.
 */
export async function finishChangesetDoc(input: {
  store: ILocalStore;
  reader: SyncContextValue["reader"];
  engine: SyncContextValue["engine"];
  changesetId: string;
  docId: string;
  discardChangeset(changesetId: string): Promise<void>;
}): Promise<{ discarded: boolean }> {
  const { store, reader, engine, changesetId, docId, discardChangeset } = input;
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
  await discardChangeset(changesetId);
  clearHandledMixedChangeset(store, changesetId);
  await engine.syncOnce().catch(() => {});
  return { discarded: true };
}

/**
 * Every open doc `update` body entry across all open changesets (`app`, `file`, `cli`, `mcp`),
 * one entry per `(changesetId, docId)`, newest first. Rows whose queued write was refused are
 * omitted (matching `openChangesetOf`), as are docs already handled inside a legacy mixed changeset.
 */
export function allDocProposalsOf(
  changesets: readonly LocalRow[],
  ops: readonly LocalRow[],
  rejected: ReadonlySet<string> = EMPTY_SET,
  handledMixedKeys: ReadonlySet<string> = EMPTY_SET,
): DocProposalView[] {
  const alive = (row: LocalRow) => {
    const waiting = pendingOperationOf(row);
    return waiting === null || !rejected.has(waiting);
  };
  const out: DocProposalView[] = [];
  for (const row of changesets) {
    const source = row.data.source;
    if (row.data.status !== "open" || row.data.archivedAt !== undefined || !alive(row)) continue;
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
      const savedAt = typeof op.data.createdAt === "number" ? op.data.createdAt : updatedAt;
      out.push({
        changesetId: row.id,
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
): DocProposalView[] {
  return allDocProposalsOf(changesets, ops, rejected, handledMixedKeys).filter(
    (entry) => entry.docId === docId,
  );
}

/** Every open doc body draft/proposal in the replica, newest first. */
export function useAllDocProposals(): DocProposalView[] {
  const { store } = useSyncEngine();
  const changesets = useReplicaRows("changesets");
  const ops = useReplicaRows("changesetOps");
  const rejected = useRejected();
  const rejectedIds = useMemo(
    () => new Set(rejected.items.map((item) => item.operationId)),
    [rejected.items],
  );
  // Read on every render after `reader.touch(["changesets", "changesetOps"])` refreshes rows.
  const handled = handledMixedDocsOf(store);
  return useMemo(
    () =>
      changesets === undefined || ops === undefined
        ? []
        : allDocProposalsOf(changesets, ops, rejectedIds, handled),
    // `handled` is mutated in place before `reader.touch`, so `changesets`/`ops` re-run this memo
    // when mixed-doc state changes.
    [changesets, ops, rejectedIds, handled],
  );
}

/** The doc drafts and agent proposals waiting on `docId`, from the replica; empty while unsynced. */
export function useDocProposals(docId: string): DocProposalView[] {
  const all = useAllDocProposals();
  return useMemo(() => all.filter((entry) => entry.docId === docId), [all, docId]);
}
