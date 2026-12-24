// One list of everything a member has not published across shared docs (mirror file edits, app
// doc drafts, agent proposals and offline edits) and one hook of actions (`publish`, `review`,
// `discard` with confirmation) shared by web and desktop.
import { useCallback, useRef, useState } from "react";
import {
  openProposal,
  publishDraftProposal,
  type OfflineConflict,
  type OfflineMergeDeps,
  type PublishDraftOutcome,
} from "@rumik/application/docs";
import type { LocalRow, OfflineDocDraft, OutboxItem } from "@rumik/domain/repositories";
import { docRowOf } from "./docs";
import {
  allDocProposalsOf,
  finishChangesetDoc,
  handledMixedDocsOf,
  type DocProposalSource,
  type DocProposalView,
} from "./doc-proposals";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import { serializeOnStore } from "./replica-draft";

export type UnpublishedDocOrigin = "file" | "app" | "agent" | "offline";
export type UnpublishedDocState = "ready" | "syncing" | "noAccess";

export type UnpublishedDocEntry = {
  docId: string;
  title: string;
  origin: UnpublishedDocOrigin;
  changesetId: string | null;
  savedAt: number;
  state: UnpublishedDocState;
};

const UNPUBLISHED_TABLES = [
  "changesets",
  "changesetOps",
  "docs",
  "docGrants",
  "$access",
  "$cursors",
  "$outbox",
  "$rejected",
  "$offlineDrafts",
] as const;

const originOf = (source: DocProposalSource): UnpublishedDocOrigin =>
  source === "cli" || source === "mcp" ? "agent" : source;

const pendingOpOf = (row: LocalRow): string | null =>
  typeof row.data.pendingOperationId === "string" ? row.data.pendingOperationId : null;

export type BuildUnpublishedDocsInput = {
  changesets: readonly LocalRow[];
  ops: readonly LocalRow[];
  offlineDrafts: readonly OfflineDocDraft[];
  docs: readonly LocalRow[];
  grants: readonly LocalRow[];
  access: { scopes: readonly string[] } | null;
  cursors: Record<string, number>;
  outbox: readonly OutboxItem[];
  rejected: ReadonlySet<string>;
  handledMixedKeys?: ReadonlySet<string>;
};

function isChangesetSyncing(
  changesetId: string,
  changesetsById: ReadonlyMap<string, LocalRow>,
  opsByChangeset: ReadonlyMap<string, readonly LocalRow[]>,
  outboxOps: ReadonlySet<string>,
  outboxChangesets: ReadonlySet<string>,
): boolean {
  if (outboxChangesets.has(changesetId)) return true;
  const csRow = changesetsById.get(changesetId);
  const csPending = csRow === undefined ? null : pendingOpOf(csRow);
  if (csPending !== null && outboxOps.has(csPending)) return true;
  for (const op of opsByChangeset.get(changesetId) ?? []) {
    const opPending = pendingOpOf(op);
    if (opPending !== null && outboxOps.has(opPending)) return true;
  }
  return false;
}

export function buildUnpublishedDocs(input: BuildUnpublishedDocsInput): UnpublishedDocEntry[] {
  const docsById = new Map(input.docs.map((row) => [row.id, docRowOf(row)]));
  const grantsByDocId = new Map<string, { role: "view" | "edit"; title: string }[]>();
  for (const row of input.grants) {
    if (row.data.archivedAt !== undefined) continue;
    const docId = typeof row.data.docId === "string" ? row.data.docId : "";
    if (docId === "") continue;
    const entry = {
      role: (row.data.role === "edit" ? "edit" : "view") as "view" | "edit",
      title: typeof row.data.docTitle === "string" ? row.data.docTitle : "",
    };
    const list = grantsByDocId.get(docId);
    if (list === undefined) grantsByDocId.set(docId, [entry]);
    else list.push(entry);
  }
  const warmScopes = input.access === null ? null : new Set(input.access.scopes);
  const outboxOps = new Set(input.outbox.map((item) => item.operationId));
  const outboxChangesets = new Set<string>();
  for (const item of input.outbox) {
    if (item.fn === "changesets:createChangeset" || item.fn === "changesets:appendChangesetOp") {
      const id = (item.args as { changesetId?: unknown } | null)?.changesetId;
      if (typeof id === "string") outboxChangesets.add(id);
    }
  }
  const changesetsById = new Map(input.changesets.map((row) => [row.id, row]));
  const opsByChangeset = new Map<string, LocalRow[]>();
  for (const op of input.ops) {
    const id = typeof op.data.changesetId === "string" ? op.data.changesetId : "";
    if (id === "") continue;
    const list = opsByChangeset.get(id);
    if (list === undefined) opsByChangeset.set(id, [op]);
    else list.push(op);
  }

  const titleOf = (docId: string, fallback: string): string => {
    const doc = docsById.get(docId);
    if (doc !== undefined) return doc.title || "Untitled";
    const grant = grantsByDocId.get(docId)?.[0];
    if (grant !== undefined) return grant.title || "Untitled";
    return fallback || docId;
  };

  const hasWriteAccess = (docId: string, scopeKey: string): boolean => {
    const doc = docsById.get(docId);
    if (doc !== undefined) {
      if (doc.archivedAt !== undefined) return false;
      return warmScopes === null || warmScopes.has(doc.scopeKey);
    }
    const grants = grantsByDocId.get(docId);
    if (grants !== undefined && grants.length > 0) {
      return grants.some((grant) => grant.role === "edit");
    }
    if (warmScopes === null) return true;
    if (!warmScopes.has(scopeKey)) return false;
    // The scope finished bootstrapping and the doc is absent: moved away or no longer accessible.
    return input.cursors[scopeKey] === undefined;
  };

  const entries: UnpublishedDocEntry[] = [];
  for (const proposal of allDocProposalsOf(
    input.changesets,
    input.ops,
    input.rejected,
    input.handledMixedKeys,
  )) {
    const liveDoc = docsById.get(proposal.docId);
    if (proposal.scopeKey.startsWith("user:") || liveDoc?.scopeKey.startsWith("user:") === true) {
      continue;
    }
    const writable = hasWriteAccess(proposal.docId, proposal.scopeKey);
    const syncing = isChangesetSyncing(
      proposal.changesetId,
      changesetsById,
      opsByChangeset,
      outboxOps,
      outboxChangesets,
    );
    entries.push({
      docId: proposal.docId,
      title: titleOf(proposal.docId, proposal.name),
      origin: originOf(proposal.source),
      changesetId: proposal.changesetId,
      savedAt: proposal.savedAt,
      state: !writable ? "noAccess" : syncing ? "syncing" : "ready",
    });
  }

  for (const draft of input.offlineDrafts) {
    const liveDoc = docsById.get(draft.docId);
    if (draft.scopeKey.startsWith("user:") || liveDoc?.scopeKey.startsWith("user:") === true) {
      continue;
    }
    entries.push({
      docId: draft.docId,
      title: titleOf(draft.docId, draft.docId),
      origin: "offline",
      changesetId: null,
      savedAt: draft.updatedAt,
      state: hasWriteAccess(draft.docId, draft.scopeKey) ? "ready" : "noAccess",
    });
  }

  entries.sort((a, b) => b.savedAt - a.savedAt);
  const seen = new Set<string>();
  const deduped: UnpublishedDocEntry[] = [];
  for (const entry of entries) {
    const key = `${entry.docId}|${entry.origin}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(entry);
  }
  return deduped;
}

const NO_ENTRIES: UnpublishedDocEntry[] = [];

/** One entry per document and origin (`file`, `app`, `agent`, `offline`), newest first. */
export function useUnpublishedDocs(): UnpublishedDocEntry[] {
  const snapshot = useReplicaSnapshot(
    "unpublished-docs",
    async (store) => {
      const [changesets, ops, offlineDrafts, docs, grants, access, cursors, outbox, rejected] =
        await Promise.all([
          store.listRows("changesets"),
          store.listRows("changesetOps"),
          store.listOfflineDrafts(),
          store.listRows("docs"),
          store.listRows("docGrants"),
          store.getAccessState(),
          store.getCursors(),
          store.listOutbox(),
          store.listRejected(),
        ]);
      return buildUnpublishedDocs({
        changesets,
        ops,
        offlineDrafts,
        docs,
        grants,
        access,
        cursors,
        outbox,
        rejected: new Set(rejected.map((item) => item.operationId)),
        handledMixedKeys: handledMixedDocsOf(store),
      });
    },
    UNPUBLISHED_TABLES,
  );
  return snapshot ?? NO_ENTRIES;
}

export type UseDocDraftActionsOptions = {
  online: boolean;
  deps: Omit<OfflineMergeDeps, "store">;
  discardChangeset(changesetId: string): Promise<void>;
  onOpenReview(draft: DocProposalView, conflict: OfflineConflict): void;
  onPublished?(rev: number): void;
};

export type DocDraftActions = {
  publish(draft: DocProposalView): Promise<PublishDraftOutcome>;
  review(draft: DocProposalView): Promise<void>;
  /** Asks first: sets `pendingDiscard` without calling the server until `confirmDiscard()`. */
  discard(draft: DocProposalView): void;
  pendingDiscard: DocProposalView | null;
  confirmDiscard(): Promise<void>;
  cancelDiscard(): void;
  busy: boolean;
  error: string | undefined;
  clearError(): void;
};

export function useDocDraftActions(options: UseDocDraftActionsOptions): DocDraftActions {
  const { store, reader, engine } = useSyncEngine();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [pendingDiscard, setPendingDiscard] = useState<DocProposalView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  const ensureChangesetSynced = useCallback(
    async (changesetId: string) => {
      const outbox = await store.listOutbox();
      const pending = outbox.some(
        (item) =>
          (item.fn === "changesets:createChangeset" ||
            item.fn === "changesets:appendChangesetOp") &&
          (item.args as { changesetId?: unknown } | null)?.changesetId === changesetId,
      );
      if (pending) {
        throw new Error("Your draft is still syncing. Try again in a moment.");
      }
    },
    [store],
  );

  const publish = useCallback(
    (draft: DocProposalView): Promise<PublishDraftOutcome> =>
      serializeOnStore(store, async () => {
        setBusy(true);
        setError(undefined);
        try {
          if (!optionsRef.current.online) {
            throw new Error("You're offline. Publish and Discard need a connection.");
          }
          await ensureChangesetSynced(draft.changesetId);
          const outcome = await publishDraftProposal(optionsRef.current.deps, {
            docId: draft.docId,
            scopeKey: draft.scopeKey,
            baseRev: draft.baseRev,
            baseContent: draft.baseContent,
            content: draft.content,
          });
          if (outcome.status === "conflict") {
            optionsRef.current.onOpenReview(draft, outcome.conflict);
            return outcome;
          }
          optionsRef.current.onPublished?.(outcome.rev);
          // Never discard before the save succeeded; a failed discard keeps the draft listed so
          // retrying changes nothing on the server and retries the discard.
          try {
            await finishChangesetDoc({
              store,
              reader,
              engine,
              changesetId: draft.changesetId,
              docId: draft.docId,
              discardChangeset: (id) => optionsRef.current.discardChangeset(id),
            });
          } catch (discardError) {
            const message = `The draft was published, but it could not be discarded: ${
              discardError instanceof Error ? discardError.message : "unknown error"
            }`;
            setError(message);
            throw new Error(message);
          }
          return outcome;
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : "Could not publish the draft.";
          setError(message);
          throw failure;
        } finally {
          setBusy(false);
        }
      }),
    [store, reader, engine, ensureChangesetSynced],
  );

  const review = useCallback(async (draft: DocProposalView) => {
    setBusy(true);
    setError(undefined);
    try {
      if (!optionsRef.current.online) {
        throw new Error("You're offline. Review needs a connection.");
      }
      const conflict = await openProposal(optionsRef.current.deps, {
        docId: draft.docId,
        scopeKey: draft.scopeKey,
        baseRev: draft.baseRev,
        baseContent: draft.baseContent,
        content: draft.content,
      });
      optionsRef.current.onOpenReview(draft, conflict);
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Could not open the draft.";
      setError(message);
      throw failure;
    } finally {
      setBusy(false);
    }
  }, []);

  const discard = useCallback((draft: DocProposalView) => {
    setError(undefined);
    setPendingDiscard(draft);
  }, []);

  const cancelDiscard = useCallback(() => {
    setPendingDiscard(null);
  }, []);

  const confirmDiscard = useCallback(async () => {
    const target = pendingDiscard;
    if (target === null) return;
    await serializeOnStore(store, async () => {
      setBusy(true);
      setError(undefined);
      try {
        if (!optionsRef.current.online) {
          throw new Error("You're offline. Publish and Discard need a connection.");
        }
        await ensureChangesetSynced(target.changesetId);
        await finishChangesetDoc({
          store,
          reader,
          engine,
          changesetId: target.changesetId,
          docId: target.docId,
          discardChangeset: (id) => optionsRef.current.discardChangeset(id),
        });
        setPendingDiscard(null);
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : "Could not discard the draft.";
        setError(message);
        throw failure;
      } finally {
        setBusy(false);
      }
    });
  }, [pendingDiscard, store, reader, engine, ensureChangesetSynced]);

  const clearError = useCallback(() => setError(undefined), []);

  return {
    publish,
    review,
    discard,
    pendingDiscard,
    confirmDiscard,
    cancelDiscard,
    busy,
    error,
    clearError,
  };
}
