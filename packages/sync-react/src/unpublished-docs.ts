// One list of everything a member has not published across shared docs (mirror file edits, app
// doc drafts, agent proposals and offline edits) and one hook of actions (`publish`, `review`,
// `discard` with confirmation) shared by web and desktop.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  openProposal,
  publishDraftProposal,
  reconcileOfflineDraft,
  type OfflineConflict,
  type OfflineMergeDeps,
  type PublishDraftOutcome,
} from "@rumik/application/docs";
import type { LocalRow, OfflineDocDraft, OutboxItem } from "@rumik/domain/repositories";
import { docRowOf } from "./docs";
import {
  allDocProposalsOf,
  discardedChangesetsOf,
  finishChangesetDoc,
  handledMixedDocsOf,
  type DocProposalSource,
  type DocProposalView,
} from "./doc-proposals";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import { mergeReviewCopy, type MergeReviewCopy } from "./offline-doc-merge";
import { useOfflineDraftActions } from "./offline-drafts";
import { serializeOnStore } from "./replica-draft";
import type { SyncContextValue } from "./sync-context";

export type UnpublishedDocOrigin = "file" | "app" | "agent" | "offline";
export type UnpublishedDocState = "ready" | "syncing" | "noAccess";

export type UnpublishedDocEntry = {
  docId: string;
  title: string;
  origin: UnpublishedDocOrigin;
  changesetId: string | null;
  savedAt: number;
  state: UnpublishedDocState;
  /** Set only when the member has neither write nor read access to the doc in the replica. */
  unreadable?: true;
};

export const UNAVAILABLE_DOC_TITLE = "Unavailable document";

export function unpublishedOriginCopy(origin: UnpublishedDocOrigin): MergeReviewCopy {
  if (origin === "offline") {
    return mergeReviewCopy({ source: "draft", conflictCount: 0, proposalMetaKeys: [] });
  }
  return mergeReviewCopy({
    source: "proposal",
    proposalSource: origin === "agent" ? "cli" : origin,
    conflictCount: 0,
    proposalMetaKeys: [],
  });
}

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
  discardedChangesetIds?: ReadonlySet<string>;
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

  const isReadable = (docId: string): boolean =>
    docsById.has(docId) || (grantsByDocId.get(docId)?.length ?? 0) > 0;

  const titleOf = (docId: string, fallback: string, writable: boolean): string => {
    const doc = docsById.get(docId);
    if (doc !== undefined) return doc.title || "Untitled";
    const grant = grantsByDocId.get(docId)?.[0];
    if (grant !== undefined) return grant.title || "Untitled";
    if (!writable) return UNAVAILABLE_DOC_TITLE;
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
    return input.cursors[scopeKey] === undefined;
  };

  const entries: UnpublishedDocEntry[] = [];
  for (const proposal of allDocProposalsOf(
    input.changesets,
    input.ops,
    input.rejected,
    input.handledMixedKeys,
    input.discardedChangesetIds,
  )) {
    const liveDoc = docsById.get(proposal.docId);
    if (proposal.scopeKey.startsWith("user:") || liveDoc?.scopeKey.startsWith("user:") === true) {
      continue;
    }
    const writable = hasWriteAccess(proposal.docId, proposal.scopeKey);
    const readable = isReadable(proposal.docId);
    const syncing = isChangesetSyncing(
      proposal.changesetId,
      changesetsById,
      opsByChangeset,
      outboxOps,
      outboxChangesets,
    );
    entries.push({
      docId: proposal.docId,
      title: titleOf(proposal.docId, proposal.name, writable),
      origin: originOf(proposal.source),
      changesetId: proposal.changesetId,
      savedAt: proposal.savedAt,
      state: !writable ? "noAccess" : syncing ? "syncing" : "ready",
      ...(!writable && !readable ? { unreadable: true as const } : {}),
    });
  }

  for (const draft of input.offlineDrafts) {
    const liveDoc = docsById.get(draft.docId);
    if (draft.scopeKey.startsWith("user:") || liveDoc?.scopeKey.startsWith("user:") === true) {
      continue;
    }
    const writable = hasWriteAccess(draft.docId, draft.scopeKey);
    const readable = isReadable(draft.docId);
    entries.push({
      docId: draft.docId,
      title: titleOf(draft.docId, draft.docId, writable),
      origin: "offline",
      changesetId: null,
      savedAt: draft.updatedAt,
      state: writable ? "ready" : "noAccess",
      ...(!writable && !readable ? { unreadable: true as const } : {}),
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

export type UnpublishedDocSummary = {
  docId: string;
  title: string;
  origin: UnpublishedDocOrigin;
  origins: UnpublishedDocOrigin[];
  changesetId: string | null;
  savedAt: number;
  state: UnpublishedDocState;
  canOpen: boolean;
};

export type UnpublishedDocsSummary = {
  docs: UnpublishedDocSummary[];
  count: number;
  countsByOrigin: Record<UnpublishedDocOrigin, number>;
};

const EMPTY_SUMMARY: UnpublishedDocsSummary = {
  docs: [],
  count: 0,
  countsByOrigin: { file: 0, app: 0, offline: 0, agent: 0 },
};

const MINUTE_MS = 60_000;

/**
 * Collapses per-(docId, origin) entries into one row per unique document (newest first) and counts
 * entries by origin. Holds no document body text.
 */
export function summarizeUnpublishedDocs(
  entries: readonly UnpublishedDocEntry[],
  options: { bucketMs?: number } = {},
): UnpublishedDocsSummary {
  const countsByOrigin: Record<UnpublishedDocOrigin, number> = {
    file: 0,
    app: 0,
    offline: 0,
    agent: 0,
  };
  const byDoc = new Map<string, UnpublishedDocSummary>();
  const bucketMs = options.bucketMs ?? 0;

  for (const entry of entries) {
    countsByOrigin[entry.origin] += 1;
    const existing = byDoc.get(entry.docId);
    const savedAt = bucketMs > 0 ? Math.floor(entry.savedAt / bucketMs) * bucketMs : entry.savedAt;
    if (existing === undefined) {
      byDoc.set(entry.docId, {
        docId: entry.docId,
        title: entry.title,
        origin: entry.origin,
        origins: [entry.origin],
        changesetId: entry.changesetId,
        savedAt,
        state: entry.state,
        canOpen: entry.unreadable !== true,
      });
    } else if (!existing.origins.includes(entry.origin)) {
      existing.origins.push(entry.origin);
    }
  }

  const docs = Array.from(byDoc.values());
  return { docs, count: docs.length, countsByOrigin };
}

async function readUnpublishedEntries(
  store: SyncContextValue["store"],
): Promise<UnpublishedDocEntry[]> {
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
    discardedChangesetIds: discardedChangesetsOf(store),
  });
}

/** One entry per document and origin (`file`, `app`, `agent`, `offline`), newest first. */
export function useUnpublishedDocs(): UnpublishedDocEntry[] {
  const snapshot = useReplicaSnapshot(
    "unpublished-docs",
    readUnpublishedEntries,
    UNPUBLISHED_TABLES,
  );
  return snapshot ?? NO_ENTRIES;
}

/**
 * Shell-safe derived projection of unpublished documents: unique docs newest first, counts by
 * origin, no document text, and minute-bucketed timestamps so typing autosaves keep array and
 * object identity stable.
 */
export function useUnpublishedDocsSummary(): UnpublishedDocsSummary {
  const snapshot = useReplicaSnapshot(
    "unpublished-docs-summary",
    async (store) =>
      summarizeUnpublishedDocs(await readUnpublishedEntries(store), { bucketMs: MINUTE_MS }),
    UNPUBLISHED_TABLES,
  );
  return snapshot ?? EMPTY_SUMMARY;
}

export type PendingUnpublishedReview = {
  docId: string;
  origin: UnpublishedDocOrigin;
  changesetId: string | null;
  conflict?: OfflineConflict;
  draft?: DocProposalView;
};

let pendingReview: PendingUnpublishedReview | null = null;
const reviewListeners = new Set<() => void>();

export function queueUnpublishedReview(review: PendingUnpublishedReview): void {
  pendingReview = review;
  for (const listener of reviewListeners) listener();
}

export function consumeUnpublishedReview(docId: string): PendingUnpublishedReview | null {
  if (pendingReview === null || pendingReview.docId !== docId) return null;
  const taken = pendingReview;
  pendingReview = null;
  return taken;
}

export function useConsumeUnpublishedReview(
  docId: string | null,
  onReview: (review: PendingUnpublishedReview) => void,
): void {
  const onReviewRef = useRef(onReview);
  onReviewRef.current = onReview;
  useEffect(() => {
    if (docId === null) return;
    const check = () => {
      const taken = consumeUnpublishedReview(docId);
      if (taken !== null) onReviewRef.current(taken);
    };
    check();
    reviewListeners.add(check);
    return () => {
      reviewListeners.delete(check);
    };
  }, [docId]);
}

let mergeScreenDepth = 0;
const mergeScreenListeners = new Set<() => void>();

function notifyMergeScreen() {
  for (const listener of mergeScreenListeners) listener();
}

/** Reports whether the merge review screen is currently open so the bottom strip hides itself. */
export function useReportMergeScreen(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    mergeScreenDepth += 1;
    notifyMergeScreen();
    return () => {
      mergeScreenDepth = Math.max(0, mergeScreenDepth - 1);
      notifyMergeScreen();
    };
  }, [open]);
}

export function useIsMergeScreenOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      mergeScreenListeners.add(listener);
      return () => {
        mergeScreenListeners.delete(listener);
      };
    },
    () => mergeScreenDepth > 0,
    () => false,
  );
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
  busyKey: string | null;
  errorFor(key: string | null | undefined): string | undefined;
  clearError(key?: string): void;
};

const draftKeyOf = (draft: Pick<DocProposalView, "changesetId" | "docId">) =>
  `${draft.changesetId}:${draft.docId}`;

async function latestProposalOf(
  store: SyncContextValue["store"],
  changesetId: string,
  docId: string,
): Promise<DocProposalView | undefined> {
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
  ).find((entry) => entry.changesetId === changesetId && entry.docId === docId);
}

const CHANGED_DURING_DISCARD =
  "This draft changed after you asked to discard it. Confirm again to discard the newer edits.";

export function useDocDraftActions(options: UseDocDraftActionsOptions): DocDraftActions {
  const { store, reader, engine } = useSyncEngine();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [pendingDiscard, setPendingDiscard] = useState<DocProposalView | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const setKeyError = useCallback((key: string, message: string) => {
    setErrors((current) => ({ ...current, [key]: message }));
  }, []);

  const clearError = useCallback((key?: string) => {
    if (key === undefined) {
      setErrors({});
      return;
    }
    setErrors((current) => {
      if (!(key in current)) return current;
      const { [key]: _drop, ...rest } = current;
      return rest;
    });
  }, []);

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
        const key = draftKeyOf(draft);
        setBusyKey(key);
        clearError(key);
        try {
          if (!optionsRef.current.online) {
            throw new Error("You're offline. Publish and Discard need a connection.");
          }
          if (discardedChangesetsOf(store).has(draft.changesetId)) {
            throw new Error("This draft was already discarded.");
          }
          await ensureChangesetSynced(draft.changesetId);
          const current = (await latestProposalOf(store, draft.changesetId, draft.docId)) ?? draft;
          const outcome = await publishDraftProposal(optionsRef.current.deps, {
            docId: current.docId,
            scopeKey: current.scopeKey,
            baseRev: current.baseRev,
            baseContent: current.baseContent,
            content: current.content,
          });
          if (outcome.status === "conflict") {
            optionsRef.current.onOpenReview(current, outcome.conflict);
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
              changesetId: current.changesetId,
              docId: current.docId,
              opId: current.opId,
              discardChangeset: (id) => optionsRef.current.discardChangeset(id),
            });
          } catch (discardError) {
            const message = `The draft was published, but it could not be discarded: ${
              discardError instanceof Error ? discardError.message : "unknown error"
            }`;
            setKeyError(key, message);
            throw new Error(message);
          }
          return outcome;
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : "Could not publish the draft.";
          setKeyError(key, message);
          throw failure;
        } finally {
          setBusyKey((current) => (current === key ? null : current));
        }
      }),
    [store, reader, engine, ensureChangesetSynced, clearError, setKeyError],
  );

  const review = useCallback(
    (draft: DocProposalView) =>
      serializeOnStore(store, async () => {
        const key = draftKeyOf(draft);
        setBusyKey(key);
        clearError(key);
        try {
          if (!optionsRef.current.online) {
            throw new Error("You're offline. Review needs a connection.");
          }
          const current = (await latestProposalOf(store, draft.changesetId, draft.docId)) ?? draft;
          const conflict = await openProposal(optionsRef.current.deps, {
            docId: current.docId,
            scopeKey: current.scopeKey,
            baseRev: current.baseRev,
            baseContent: current.baseContent,
            content: current.content,
          });
          optionsRef.current.onOpenReview(current, conflict);
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : "Could not open the draft.";
          setKeyError(key, message);
          throw failure;
        } finally {
          setBusyKey((current) => (current === key ? null : current));
        }
      }),
    [store, clearError, setKeyError],
  );

  const discard = useCallback(
    (draft: DocProposalView) => {
      clearError(draftKeyOf(draft));
      setPendingDiscard(draft);
    },
    [clearError],
  );

  const cancelDiscard = useCallback(() => {
    setPendingDiscard((current) => {
      if (current !== null) clearError(draftKeyOf(current));
      return null;
    });
  }, [clearError]);

  const confirmDiscard = useCallback(async () => {
    const target = pendingDiscard;
    if (target === null) return;
    const key = draftKeyOf(target);
    await serializeOnStore(store, async () => {
      setBusyKey(key);
      clearError(key);
      try {
        if (!optionsRef.current.online) {
          throw new Error("You're offline. Publish and Discard need a connection.");
        }
        await ensureChangesetSynced(target.changesetId);
        const latest = await latestProposalOf(store, target.changesetId, target.docId);
        if (latest !== undefined && latest.opId !== target.opId) {
          setPendingDiscard(latest);
          throw new Error(CHANGED_DURING_DISCARD);
        }
        const result = await finishChangesetDoc({
          store,
          reader,
          engine,
          changesetId: target.changesetId,
          docId: target.docId,
          opId: target.opId,
          discardChangeset: (id) => optionsRef.current.discardChangeset(id),
        });
        if (result.stale === true) {
          const refreshed = await latestProposalOf(store, target.changesetId, target.docId);
          if (refreshed !== undefined) setPendingDiscard(refreshed);
          throw new Error(CHANGED_DURING_DISCARD);
        }
        setPendingDiscard(null);
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : "Could not discard the draft.";
        setKeyError(key, message);
        throw failure;
      } finally {
        setBusyKey((current) => (current === key ? null : current));
      }
    });
  }, [pendingDiscard, store, reader, engine, ensureChangesetSynced, clearError, setKeyError]);

  const errorFor = useCallback(
    (key: string | null | undefined) =>
      key === null || key === undefined ? undefined : errors[key],
    [errors],
  );

  return {
    publish,
    review,
    discard,
    pendingDiscard,
    confirmDiscard,
    cancelDiscard,
    busy: busyKey !== null,
    busyKey,
    errorFor,
    clearError,
  };
}

export type UseUnpublishedDocActionsOptions = {
  online: boolean;
  deps: Omit<OfflineMergeDeps, "store">;
  discardChangeset(changesetId: string): Promise<void>;
  onOpenDoc(docId: string): void;
  onPublished?(docId: string, rev: number): void;
  onCopyContent?(content: unknown): void;
};

export type UnpublishedDocActions = {
  publish(item: UnpublishedDocSummary): Promise<void>;
  review(item: UnpublishedDocSummary): void;
  discard(item: UnpublishedDocSummary): Promise<void>;
  confirmDiscard(): Promise<void>;
  cancelDiscard(): void;
  copyText(item: UnpublishedDocSummary): Promise<void>;
  busyDocId: string | null;
  pendingDiscardDocId: string | null;
  errorFor(docId: string): string | undefined;
};

/**
 * Shared publish / review / discard / copy-text actions for Home and the bottom reminder strip.
 * Reuses `useDocDraftActions` for changeset drafts (`file`, `app`, `agent`) and
 * `reconcileOfflineDraft` / `useOfflineDraftActions` for `offline` drafts.
 */
export function useUnpublishedDocActions(
  options: UseUnpublishedDocActionsOptions,
): UnpublishedDocActions {
  const { store } = useSyncEngine();
  const offlineActions = useOfflineDraftActions();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const activeDocIdRef = useRef<string | null>(null);
  const [offlineBusyDocId, setOfflineBusyDocId] = useState<string | null>(null);
  const [pendingOfflineDocId, setPendingOfflineDocId] = useState<string | null>(null);
  const [offlineErrors, setOfflineErrors] = useState<Record<string, string>>({});

  const clearOfflineError = useCallback((docId: string) => {
    setOfflineErrors((current) => {
      if (!(docId in current)) return current;
      const { [docId]: _drop, ...rest } = current;
      return rest;
    });
  }, []);

  const draftActions = useDocDraftActions({
    online: options.online,
    deps: options.deps,
    discardChangeset: options.discardChangeset,
    onOpenReview: (draft, conflict) => {
      queueUnpublishedReview({
        docId: draft.docId,
        origin: originOf(draft.source),
        changesetId: draft.changesetId,
        draft,
        conflict,
      });
      optionsRef.current.onOpenDoc(draft.docId);
    },
    onPublished: (rev) => {
      if (activeDocIdRef.current !== null) {
        optionsRef.current.onPublished?.(activeDocIdRef.current, rev);
      }
    },
  });

  const publish = useCallback(
    async (item: UnpublishedDocSummary) => {
      clearOfflineError(item.docId);
      if (item.changesetId !== null) {
        const proposal = await latestProposalOf(store, item.changesetId, item.docId);
        if (proposal === undefined) return;
        activeDocIdRef.current = item.docId;
        try {
          await draftActions.publish(proposal);
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : "Could not publish the draft.";
          setOfflineErrors((current) => ({ ...current, [item.docId]: message }));
        } finally {
          activeDocIdRef.current = null;
        }
        return;
      }
      await serializeOnStore(store, async () => {
        setOfflineBusyDocId(item.docId);
        try {
          if (!optionsRef.current.online) {
            throw new Error("You're offline. Publishing needs a connection.");
          }
          const outcome = await reconcileOfflineDraft(
            { store, ...optionsRef.current.deps },
            item.docId,
          );
          if (outcome.status === "conflict") {
            queueUnpublishedReview({
              docId: item.docId,
              origin: "offline",
              changesetId: null,
              conflict: outcome.conflict,
            });
            optionsRef.current.onOpenDoc(item.docId);
            return;
          }
          offlineActions.refresh();
          if (outcome.status === "published") {
            optionsRef.current.onPublished?.(item.docId, outcome.rev);
          }
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : "Could not publish your offline edits.";
          setOfflineErrors((current) => ({ ...current, [item.docId]: message }));
        } finally {
          setOfflineBusyDocId((current) => (current === item.docId ? null : current));
        }
      });
    },
    [store, draftActions, offlineActions, clearOfflineError],
  );

  const review = useCallback((item: UnpublishedDocSummary) => {
    queueUnpublishedReview({
      docId: item.docId,
      origin: item.origin,
      changesetId: item.changesetId,
    });
    optionsRef.current.onOpenDoc(item.docId);
  }, []);

  const discard = useCallback(
    async (item: UnpublishedDocSummary) => {
      clearOfflineError(item.docId);
      if (item.changesetId !== null) {
        setPendingOfflineDocId(null);
        const proposal = await latestProposalOf(store, item.changesetId, item.docId);
        if (proposal !== undefined) draftActions.discard(proposal);
        return;
      }
      draftActions.cancelDiscard();
      setPendingOfflineDocId(item.docId);
    },
    [store, draftActions, clearOfflineError],
  );

  const cancelDiscard = useCallback(() => {
    setPendingOfflineDocId(null);
    draftActions.cancelDiscard();
  }, [draftActions]);

  const confirmDiscard = useCallback(async () => {
    if (pendingOfflineDocId !== null) {
      const targetDocId = pendingOfflineDocId;
      setOfflineBusyDocId(targetDocId);
      clearOfflineError(targetDocId);
      try {
        await offlineActions.discard(targetDocId);
        setPendingOfflineDocId(null);
      } catch (failure) {
        const message =
          failure instanceof Error ? failure.message : "Could not discard your offline edits.";
        setOfflineErrors((current) => ({ ...current, [targetDocId]: message }));
      } finally {
        setOfflineBusyDocId((current) => (current === targetDocId ? null : current));
      }
      return;
    }
    const targetDocId = draftActions.pendingDiscard?.docId ?? null;
    try {
      await draftActions.confirmDiscard();
    } catch (failure) {
      if (targetDocId !== null) {
        const message = failure instanceof Error ? failure.message : "Could not discard the draft.";
        setOfflineErrors((current) => ({ ...current, [targetDocId]: message }));
      }
    }
  }, [pendingOfflineDocId, offlineActions, draftActions, clearOfflineError]);

  const copyText = useCallback(
    async (item: UnpublishedDocSummary) => {
      const content =
        item.changesetId !== null
          ? (await latestProposalOf(store, item.changesetId, item.docId))?.content
          : (await store.getOfflineDraft(item.docId))?.draftContent;
      if (content !== undefined) optionsRef.current.onCopyContent?.(content);
    },
    [store],
  );

  const busyDraftDocId =
    draftActions.busyKey === null ? null : (draftActions.busyKey.split(":")[1] ?? null);
  const busyDocId = offlineBusyDocId ?? busyDraftDocId;
  const pendingDiscardDocId = pendingOfflineDocId ?? draftActions.pendingDiscard?.docId ?? null;

  const errorFor = useCallback(
    (docId: string): string | undefined => {
      if (offlineErrors[docId] !== undefined) return offlineErrors[docId];
      if (draftActions.pendingDiscard?.docId === docId) {
        const key = draftKeyOf(draftActions.pendingDiscard);
        const pendingErr = draftActions.errorFor(key);
        if (pendingErr !== undefined) return pendingErr;
      }
      return undefined;
    },
    [offlineErrors, draftActions],
  );

  return {
    publish,
    review,
    discard,
    confirmDiscard,
    cancelDiscard,
    copyText,
    busyDocId,
    pendingDiscardDocId,
    errorFor,
  };
}
