// One list of everything a member has not published across shared docs (mirror file edits, app
// doc drafts, agent proposals and offline edits) and one hook of actions (`publish`, `review`,
// `discard` with confirmation) shared by web and desktop.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";
import {
  openProposal,
  publishDraftProposal,
  reconcileOfflineDraft,
  type OfflineConflict,
  type OfflineMergeDeps,
  type PublishDraftOutcome,
} from "@rumik/application/docs";
import type { ConflictResolver, MarkdownCodec } from "@rumik/domain/docs";
import type { LocalRow, OfflineDocDraft, OutboxItem } from "@rumik/domain/repositories";
import { copyDocBodyMarkdown, useDocMergeDeps, type DocMergeClient } from "./doc-merge-deps";
import { docRowOf } from "./docs";
import { selectDocScreenDrafts } from "./docs-screen-helpers";
import {
  CHANGED_DURING_DISCARD,
  allDocProposalsOf,
  discardedChangesetsOf,
  finishChangesetDoc,
  handledMixedDocsOf,
  useAllDocProposalsState,
  type DocProposalSource,
  type DocProposalView,
  type DraftDiscardReason,
} from "./doc-proposals";
import { useReplicaSnapshot, useSyncEngine } from "./hooks";
import {
  mergeReviewCopy,
  useOfflineDocMerge,
  type MergeReviewCopy,
  type OfflineDocMerge,
} from "./offline-doc-merge";
import { serializeOfflineDrafts, useOfflineDraftActions } from "./offline-drafts";
import type { DocPrivateDraft } from "./private-draft";
import { forgetPrivateText, hasPrivateText } from "./private-draft-mark";
import { serializeOnStore } from "./replica-draft";
import type { SyncContextValue } from "./sync-context";
import { REVIEW_WORDS, type ReviewWords, useReviewWords } from "./review-words";

export type UnpublishedDocOrigin = "file" | "app" | "agent" | "offline";
export type UnpublishedDocState = "ready" | "syncing" | "noAccess";

export type UnpublishedDocEntry = {
  docId: string;
  title: string;
  origin: UnpublishedDocOrigin;
  changesetId: string | null;
  savedAt: number;
  state: UnpublishedDocState;
  unreadable?: true;
};

export const UNAVAILABLE_DOC_TITLE = "Unavailable document";

export function unpublishedOriginCopy(
  origin: UnpublishedDocOrigin,
  words: ReviewWords = REVIEW_WORDS,
): MergeReviewCopy {
  if (origin === "offline") {
    return mergeReviewCopy({ source: "draft", conflictCount: 0, proposalMetaKeys: [] }, words);
  }
  return mergeReviewCopy(
    {
      source: "proposal",
      proposalSource: origin === "agent" ? "cli" : origin,
      conflictCount: 0,
      proposalMetaKeys: [],
    },
    words,
  );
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
  loaded: boolean;
};

const EMPTY_SUMMARY: UnpublishedDocsSummary = {
  docs: [],
  count: 0,
  countsByOrigin: { file: 0, app: 0, offline: 0, agent: 0 },
  loaded: false,
};

const MINUTE_MS = 60_000;

const STATE_PRIORITY: Record<UnpublishedDocState, number> = {
  ready: 0,
  syncing: 1,
  noAccess: 2,
};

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
    } else {
      if (STATE_PRIORITY[entry.state] < STATE_PRIORITY[existing.state]) {
        existing.title = entry.title;
        existing.origin = entry.origin;
        existing.changesetId = entry.changesetId;
        existing.state = entry.state;
        existing.canOpen = entry.unreadable !== true;
        existing.origins = [
          entry.origin,
          ...existing.origins.filter((origin) => origin !== entry.origin),
        ];
      } else if (!existing.origins.includes(entry.origin)) {
        existing.origins.push(entry.origin);
      }
      if (savedAt > existing.savedAt) existing.savedAt = savedAt;
    }
  }

  const docs = Array.from(byDoc.values());
  return { docs, count: docs.length, countsByOrigin, loaded: true };
}

export async function readUnpublishedEntries(
  store: SyncContextValue["store"],
): Promise<UnpublishedDocEntry[]> {
  const [changesets, ops, offlineDrafts] = await Promise.all([
    store.listRows("changesets"),
    store.listRows("changesetOps"),
    store.listOfflineDrafts(),
  ]);
  const hasOpenChangeset = changesets.some(
    (row) => row.data.status === "open" && row.data.archivedAt === undefined,
  );
  const hasDocUpdateOp =
    hasOpenChangeset &&
    ops.some((op) => op.data.targetKind === "doc" && op.data.opType === "update");
  if (!hasDocUpdateOp && offlineDrafts.length === 0) {
    return NO_ENTRIES;
  }
  const [docs, grants, access, cursors, outbox, rejected] = await Promise.all([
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
  workspaceId: string;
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

export function clearUnpublishedReview(filter?: {
  workspaceId?: string;
  keepDocId?: string | null;
}): void {
  if (pendingReview === null) return;
  if (filter === undefined) {
    pendingReview = null;
    return;
  }
  if (filter.workspaceId !== undefined && pendingReview.workspaceId !== filter.workspaceId) {
    pendingReview = null;
    return;
  }
  if (filter.keepDocId !== undefined && pendingReview.docId !== filter.keepDocId) {
    pendingReview = null;
  }
}

export function consumeUnpublishedReview(
  workspaceId: string,
  docId: string,
): PendingUnpublishedReview | null {
  if (
    pendingReview === null ||
    pendingReview.workspaceId !== workspaceId ||
    pendingReview.docId !== docId
  ) {
    return null;
  }
  const taken = pendingReview;
  pendingReview = null;
  return taken;
}

export function useConsumeUnpublishedReview(
  workspaceId: string,
  docId: string | null,
  onReview: (review: PendingUnpublishedReview) => void,
): void {
  const onReviewRef = useRef(onReview);
  onReviewRef.current = onReview;
  useEffect(() => {
    clearUnpublishedReview({ workspaceId });
  }, [workspaceId]);
  useEffect(() => {
    if (docId === null) return;
    const check = () => {
      if (pendingReview !== null && pendingReview.workspaceId !== workspaceId) {
        pendingReview = null;
        return;
      }
      const taken = consumeUnpublishedReview(workspaceId, docId);
      if (taken !== null) onReviewRef.current(taken);
    };
    check();
    reviewListeners.add(check);
    return () => {
      reviewListeners.delete(check);
    };
  }, [workspaceId, docId]);
}

export function useUnpublishedReviewGuard(input: {
  workspaceId: string;
  locationKey: string;
  activeDocId: string | null;
}): void {
  const { workspaceId, locationKey, activeDocId } = input;
  const prevWorkspaceRef = useRef(workspaceId);
  const prevLocationRef = useRef(locationKey);
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceId) {
      prevWorkspaceRef.current = workspaceId;
      clearUnpublishedReview({ workspaceId });
    }
    if (prevLocationRef.current !== locationKey) {
      prevLocationRef.current = locationKey;
      clearUnpublishedReview({ workspaceId, keepDocId: activeDocId });
    }
  }, [workspaceId, locationKey, activeDocId]);
}

let mergeScreenDepth = 0;
const mergeScreenListeners = new Set<() => void>();

function notifyMergeScreen() {
  for (const listener of mergeScreenListeners) listener();
}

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
  discardChangeset(
    changesetId: string,
    expectedSavedAt?: number,
    reason?: DraftDiscardReason,
  ): Promise<void>;
  onOpenReview(draft: DocProposalView, conflict: OfflineConflict): void;
  onPublished?(rev: number): void;
};

export type DocDraftActions = {
  publish(
    draft: DocProposalView,
    callOptions?: { onPublished?(rev: number): void },
  ): Promise<PublishDraftOutcome>;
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

export async function discardOfflineDraftChecked(input: {
  store: SyncContextValue["store"];
  reader: SyncContextValue["reader"];
  docId: string;
  expectedUpdatedAt?: number;
  /** Runs right after the delete, before any queued save of the same draft. */
  onDeleted?: () => void;
}): Promise<
  | { discarded: true; stale?: false }
  | { discarded: false; stale?: false }
  | { discarded: false; stale: true; latestUpdatedAt: number }
> {
  const discardNow = async () => {
    const current = await input.store.getOfflineDraft(input.docId);
    if (current === null) return { discarded: false as const };
    if (input.expectedUpdatedAt !== undefined && current.updatedAt !== input.expectedUpdatedAt) {
      return {
        discarded: false as const,
        stale: true as const,
        latestUpdatedAt: current.updatedAt,
      };
    }
    await input.store.deleteOfflineDraft(input.docId);
    input.onDeleted?.();
    input.reader.touch(["$offlineDrafts"]);
    return { discarded: true as const };
  };
  // The outer queue waits for a publish of this draft that is already under way.
  return serializeOnStore(input.store, () => serializeOfflineDrafts(input.store, discardNow));
}

export function useDocDraftActions(options: UseDocDraftActionsOptions): DocDraftActions {
  const words = useReviewWords();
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
    (
      draft: DocProposalView,
      callOptions?: { onPublished?(rev: number): void },
    ): Promise<PublishDraftOutcome> =>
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
          if (current.metaKeys.length > 0) {
            const conflict = await openProposal(optionsRef.current.deps, {
              docId: current.docId,
              scopeKey: current.scopeKey,
              baseRev: current.baseRev,
              baseContent: current.baseContent,
              content: current.content,
            });
            optionsRef.current.onOpenReview(current, conflict);
            return { status: "conflict", conflict };
          }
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
          if (callOptions?.onPublished !== undefined) {
            callOptions.onPublished(outcome.rev);
          } else {
            optionsRef.current.onPublished?.(outcome.rev);
          }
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
              savedAt: current.savedAt,
              reason: "published",
              discardChangeset: (id, savedAt, reason) =>
                optionsRef.current.discardChangeset(id, savedAt, reason),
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
          const message = failure instanceof Error ? failure.message : words.failures.publishDraft;
          setKeyError(key, message);
          throw failure;
        } finally {
          setBusyKey((current) => (current === key ? null : current));
        }
      }),
    [store, reader, engine, ensureChangesetSynced, clearError, setKeyError, words],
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
          const message = failure instanceof Error ? failure.message : words.failures.openDraft;
          setKeyError(key, message);
          throw failure;
        } finally {
          setBusyKey((current) => (current === key ? null : current));
        }
      }),
    [store, clearError, setKeyError, words],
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
          savedAt: target.savedAt,
          discardChangeset: (id, savedAt) => optionsRef.current.discardChangeset(id, savedAt),
        });
        if (result.stale === true) {
          const refreshed = await latestProposalOf(store, target.changesetId, target.docId);
          if (refreshed !== undefined) setPendingDiscard(refreshed);
          throw new Error(CHANGED_DURING_DISCARD);
        }
        setPendingDiscard(null);
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : words.failures.discardDraft;
        setKeyError(key, message);
        throw failure;
      } finally {
        setBusyKey((current) => (current === key ? null : current));
      }
    });
  }, [
    pendingDiscard,
    store,
    reader,
    engine,
    ensureChangesetSynced,
    clearError,
    setKeyError,
    words,
  ]);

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
  workspaceId: string;
  online: boolean;
  deps: Omit<OfflineMergeDeps, "store">;
  discardChangeset(
    changesetId: string,
    expectedSavedAt?: number,
    reason?: DraftDiscardReason,
  ): Promise<void>;
  onOpenDoc(docId: string): boolean | void | Promise<boolean | void>;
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
  const words = useReviewWords();
  const { store, reader, replicaOwner } = useSyncEngine();
  const offlineActions = useOfflineDraftActions();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [offlineBusyDocId, setOfflineBusyDocId] = useState<string | null>(null);
  const [pendingOfflineDiscard, setPendingOfflineDiscard] = useState<{
    docId: string;
    updatedAt: number | null;
  } | null>(null);
  const [offlineErrors, setOfflineErrors] = useState<Record<string, string>>({});

  const clearOfflineError = useCallback((docId: string) => {
    setOfflineErrors((current) => {
      if (!(docId in current)) return current;
      const { [docId]: _drop, ...rest } = current;
      return rest;
    });
  }, []);

  const openForReview = useCallback((review: PendingUnpublishedReview) => {
    queueUnpublishedReview(review);
    try {
      const result = optionsRef.current.onOpenDoc(review.docId);
      if (result === false) {
        clearUnpublishedReview();
        return;
      }
      if (result !== undefined && typeof (result as Promise<unknown>).then === "function") {
        void Promise.resolve(result).then(
          (navigated) => {
            if (navigated === false) clearUnpublishedReview();
          },
          () => clearUnpublishedReview(),
        );
      }
    } catch {
      clearUnpublishedReview();
    }
  }, []);

  const draftActions = useDocDraftActions({
    online: options.online,
    deps: options.deps,
    discardChangeset: options.discardChangeset,
    onOpenReview: (draft, conflict) => {
      openForReview({
        workspaceId: optionsRef.current.workspaceId,
        docId: draft.docId,
        origin: originOf(draft.source),
        changesetId: draft.changesetId,
        draft,
        conflict,
      });
    },
  });

  const publish = useCallback(
    async (item: UnpublishedDocSummary) => {
      clearOfflineError(item.docId);
      // Newer text than any server draft may sit here: the doc takes it there before a publish.
      if (
        (item.changesetId === null || item.origin === "app") &&
        hasPrivateText(replicaOwner, optionsRef.current.workspaceId, item.docId) &&
        (await serializeOfflineDrafts(store, () => store.getOfflineDraft(item.docId))) !== null
      ) {
        await optionsRef.current.onOpenDoc(item.docId);
        return;
      }
      if (item.changesetId !== null) {
        const proposal = await latestProposalOf(store, item.changesetId, item.docId);
        if (proposal === undefined) return;
        try {
          await draftActions.publish(proposal, {
            onPublished: (rev) => optionsRef.current.onPublished?.(item.docId, rev),
          });
        } catch (failure) {
          const message = failure instanceof Error ? failure.message : words.failures.publishDraft;
          setOfflineErrors((current) => ({ ...current, [item.docId]: message }));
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
            {
              store,
              serializeDrafts: (task) => serializeOfflineDrafts(store, task),
              ...optionsRef.current.deps,
            },
            item.docId,
            { publish: true },
          );
          if (outcome.status === "conflict") {
            openForReview({
              workspaceId: optionsRef.current.workspaceId,
              docId: item.docId,
              origin: "offline",
              changesetId: null,
              conflict: outcome.conflict,
            });
            return;
          }
          offlineActions.refresh();
          if (outcome.status === "published") {
            optionsRef.current.onPublished?.(item.docId, outcome.rev);
          }
        } catch (failure) {
          const message =
            failure instanceof Error ? failure.message : words.failures.publishOffline;
          setOfflineErrors((current) => ({ ...current, [item.docId]: message }));
        } finally {
          setOfflineBusyDocId((current) => (current === item.docId ? null : current));
        }
      });
    },
    [store, replicaOwner, draftActions, offlineActions, clearOfflineError, openForReview, words],
  );

  const review = useCallback(
    (item: UnpublishedDocSummary) => {
      openForReview({
        workspaceId: optionsRef.current.workspaceId,
        docId: item.docId,
        origin: item.origin,
        changesetId: item.changesetId,
      });
    },
    [openForReview],
  );

  const discard = useCallback(
    async (item: UnpublishedDocSummary) => {
      clearOfflineError(item.docId);
      if (item.changesetId !== null) {
        setPendingOfflineDiscard(null);
        const proposal = await latestProposalOf(store, item.changesetId, item.docId);
        if (proposal !== undefined) draftActions.discard(proposal);
        return;
      }
      draftActions.cancelDiscard();
      const draft = await serializeOfflineDrafts(store, () => store.getOfflineDraft(item.docId));
      setPendingOfflineDiscard({ docId: item.docId, updatedAt: draft?.updatedAt ?? null });
    },
    [store, draftActions, clearOfflineError],
  );

  const cancelDiscard = useCallback(() => {
    setPendingOfflineDiscard(null);
    draftActions.cancelDiscard();
  }, [draftActions]);

  const confirmDiscard = useCallback(async () => {
    if (pendingOfflineDiscard !== null) {
      const target = pendingOfflineDiscard;
      setOfflineBusyDocId(target.docId);
      clearOfflineError(target.docId);
      try {
        const result = await discardOfflineDraftChecked({
          store,
          reader,
          docId: target.docId,
          ...(target.updatedAt === null ? {} : { expectedUpdatedAt: target.updatedAt }),
        });
        if (result.stale === true) {
          setPendingOfflineDiscard({ docId: target.docId, updatedAt: result.latestUpdatedAt });
          setOfflineErrors((current) => ({
            ...current,
            [target.docId]: CHANGED_DURING_DISCARD,
          }));
          return;
        }
        forgetPrivateText(replicaOwner, optionsRef.current.workspaceId, target.docId);
        setPendingOfflineDiscard(null);
      } catch (failure) {
        const message = failure instanceof Error ? failure.message : words.failures.discardOffline;
        setOfflineErrors((current) => ({ ...current, [target.docId]: message }));
      } finally {
        setOfflineBusyDocId((current) => (current === target.docId ? null : current));
      }
      return;
    }
    const targetDocId = draftActions.pendingDiscard?.docId ?? null;
    try {
      await draftActions.confirmDiscard();
    } catch (failure) {
      if (targetDocId !== null) {
        const message = failure instanceof Error ? failure.message : words.failures.discardDraft;
        setOfflineErrors((current) => ({ ...current, [targetDocId]: message }));
      }
    }
  }, [pendingOfflineDiscard, store, reader, replicaOwner, draftActions, clearOfflineError, words]);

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
  const pendingDiscardDocId =
    pendingOfflineDiscard?.docId ?? draftActions.pendingDiscard?.docId ?? null;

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

export type UnpublishedReminderSectionItem = {
  docId: string;
  title: string;
  origin: UnpublishedDocOrigin;
  origins: readonly UnpublishedDocOrigin[];
  originLabel: string;
  savedAt: number;
  state: UnpublishedDocState;
  canOpen: boolean;
  discardConfirmMessage: string;
  discardConfirmLabel: string;
};

export type UnpublishedReminderSectionProps = {
  items: UnpublishedReminderSectionItem[];
  online: boolean;
  busyDocId: string | null;
  confirmingDocId: string | null;
  errorFor(docId: string): string | undefined;
  onOpen(docId: string): void;
  onReview(docId: string): void;
  onPublish(docId: string): void;
  onDiscard(docId: string): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
  onCopyText(docId: string): void;
};

export function toUnpublishedReminderItems(
  docs: readonly UnpublishedDocSummary[],
  words: ReviewWords = REVIEW_WORDS,
): UnpublishedReminderSectionItem[] {
  return docs.map((entry) => {
    const copy = unpublishedOriginCopy(entry.origin, words);
    const originLabel =
      entry.origins.length <= 1
        ? copy.originLabel
        : entry.origins
            .map((origin) => unpublishedOriginCopy(origin, words).originLabel)
            .join(" · ");
    const kept = entry.origins
      .filter((origin) => origin !== entry.origin)
      .map((origin) => unpublishedOriginCopy(origin, words).originLabel);
    return {
      docId: entry.docId,
      title:
        entry.title === UNAVAILABLE_DOC_TITLE
          ? words.unavailableTitle
          : entry.title === "Untitled"
            ? words.untitled
            : entry.title,
      origin: entry.origin,
      origins: entry.origins,
      originLabel,
      savedAt: entry.savedAt,
      state: entry.state,
      canOpen: entry.canOpen,
      discardConfirmMessage:
        kept.length === 0
          ? copy.discardConfirmMessage
          : `${copy.discardConfirmMessage} ${words.banner.keeps({ changes: kept.join(", ") })}`,
      discardConfirmLabel: copy.discardLabel,
    };
  });
}

export function useUnpublishedReminderSection(options: {
  client: DocMergeClient;
  workspaceId: string;
  online: boolean;
  onOpenDoc(docId: string): boolean | void | Promise<boolean | void>;
  onPublished?(docId: string, rev: number): void;
}): {
  summary: UnpublishedDocsSummary;
  sectionProps: UnpublishedReminderSectionProps;
} {
  const words = useReviewWords();
  const summary = useUnpublishedDocsSummary();
  const { deps, discardChangeset } = useDocMergeDeps(options.client, options.workspaceId);
  const onOpenRef = useRef(options.onOpenDoc);
  onOpenRef.current = options.onOpenDoc;
  const actions = useUnpublishedDocActions({
    workspaceId: options.workspaceId,
    online: options.online,
    deps,
    discardChangeset,
    onOpenDoc: (docId) => onOpenRef.current(docId),
    ...(options.onPublished === undefined ? {} : { onPublished: options.onPublished }),
    onCopyContent: copyDocBodyMarkdown,
  });

  const items = useMemo(
    () => toUnpublishedReminderItems(summary.docs, words),
    [summary.docs, words],
  );
  const byId = useMemo(
    () => new Map(summary.docs.map((entry) => [entry.docId, entry])),
    [summary.docs],
  );

  const sectionProps: UnpublishedReminderSectionProps = {
    items,
    online: options.online,
    busyDocId: actions.busyDocId,
    confirmingDocId: actions.pendingDiscardDocId,
    errorFor: actions.errorFor,
    onOpen: (docId) => {
      void onOpenRef.current(docId);
    },
    onReview: (docId) => {
      const entry = byId.get(docId);
      if (entry !== undefined) actions.review(entry);
    },
    onPublish: (docId) => {
      const entry = byId.get(docId);
      if (entry !== undefined) void actions.publish(entry);
    },
    onDiscard: (docId) => {
      const entry = byId.get(docId);
      if (entry !== undefined) void actions.discard(entry);
    },
    onConfirmDiscard: () => void actions.confirmDiscard(),
    onCancelDiscard: actions.cancelDiscard,
    onCopyText: (docId) => {
      const entry = byId.get(docId);
      if (entry !== undefined) void actions.copyText(entry);
    },
  };

  return { summary, sectionProps };
}

export type DocUnpublishedBannerProps =
  | {
      errorOnly: true;
      error?: string;
      canRetry?: boolean;
      onRetry?(): void;
    }
  | {
      errorOnly?: false;
      origin: UnpublishedDocOrigin;
      state: UnpublishedDocState;
      archived?: boolean;
      online: boolean;
      busy?: boolean;
      merging?: boolean;
      confirmingDiscard?: boolean;
      detail: string;
      confirmMessage: string;
      confirmLabel: string;
      error?: string;
      canRetry?: boolean;
      onRetry?(): void;
      onPublish?(): void;
      onReview?(): void;
      onDiscard?(): void;
      onConfirmDiscard?(): void;
      onCancelDiscard?(): void;
      onCopyText?(): void;
      secondaryAction?: {
        text: string;
        label: string;
        disabled?: boolean;
        onAction(): void;
      };
    };

export type DocUnpublishedNoAccessBannerProps = {
  items: { key: string; title: string }[];
  online: boolean;
  busy: boolean;
  confirmingKey: string | null;
  error: string | undefined;
  onCopyText(key: string): void;
  onDiscard(key: string): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
};

function bannerDetailOf(input: {
  origin: UnpublishedDocOrigin;
  state: UnpublishedDocState;
  archived: boolean;
  online: boolean;
  merging: boolean;
  originLabel: string;
  readyDetail: string;
  words: ReviewWords;
}): string {
  const banner = input.words.banner;
  if (input.archived) return banner.archived;
  if (input.state === "noAccess") return banner.noAccess;
  if (input.state === "syncing") {
    return input.origin === "file" ? `${input.originLabel}. ${banner.syncing}` : banner.syncing;
  }
  if (input.merging) return banner.merging;
  if (!input.online) {
    return input.origin === "offline"
      ? `${input.originLabel}. ${banner.offlineKept}`
      : `${input.originLabel}. ${banner.offlineNeeds}`;
  }
  return input.readyDetail;
}

export type UseDocUnpublishedBannerOptions = {
  client: DocMergeClient;
  workspaceId: string;
  docId: string | null;
  doc: { id: string; access: "write" | "edit" | "view"; archivedAt?: number } | null | undefined;
  replicaDraft: OfflineDocDraft | null | undefined;
  online: boolean;
  inEditorTab: boolean;
  codec: MarkdownCodec;
  resolver?: ConflictResolver;
  onPublished(rev: number, source: "draft" | "proposal"): void;
  onMergeEpoch(): void;
  /** The open doc's private draft. While it holds text, the banner is about it. */
  privateDraft?: DocPrivateDraft;
  /** The revision of the published body, to say when a draft is behind it. */
  publishedRev?: number;
};

export type DocUnpublishedBannerState = {
  merge: OfflineDocMerge;
  review: MergeReviewCopy | null;
  showConflicts: boolean;
  setConflictsOpen(open: boolean): void;
  discardTokenRef: RefObject<number>;
  onDiscardMergeView(): void;
  banner: DocUnpublishedBannerProps | null;
  noAccessBanner: DocUnpublishedNoAccessBannerProps;
};

export function useDocUnpublishedBanner(
  options: UseDocUnpublishedBannerOptions,
): DocUnpublishedBannerState {
  const words = useReviewWords();
  const { client, workspaceId, docId, doc, replicaDraft, online, inEditorTab, codec, resolver } =
    options;
  const { privateDraft, publishedRev } = options;
  const isPrivate = privateDraft?.active === true;
  const { store, reader, engine } = useSyncEngine();
  const optionsRef = useRef(options);
  optionsRef.current = options;

  // Incremented inside the serialized offline discard so a mounted editor's blur/unmount save
  // cannot re-create the deleted draft.
  const discardTokenRef = useRef(0);
  const [conflictsFor, setConflictsFor] = useState<string | null>(null);
  const [pendingOfflineDiscard, setPendingOfflineDiscard] = useState<{
    docId: string;
    updatedAt: number | null;
  } | null>(null);
  const [offlineDiscardError, setOfflineDiscardError] = useState<string | undefined>(undefined);
  const [offlineDiscarding, setOfflineDiscarding] = useState(false);
  const [confirmingPrivate, setConfirmingPrivate] = useState<string | null>(null);

  const conflictsOpen = conflictsFor !== null && conflictsFor === docId;
  const setConflictsOpen = useCallback(
    (open: boolean) => setConflictsFor(open ? docId : null),
    [docId],
  );

  const { proposals: allProposals, loaded: proposalsLoaded } = useAllDocProposalsState();
  const docProposals = useMemo(
    () => (docId === null ? [] : allProposals.filter((entry) => entry.docId === docId)),
    [allProposals, docId],
  );
  const unpublishedDocs = useUnpublishedDocs();
  const { agentProposal, ownDraft, ownDraftState, noAccessDrafts } = useMemo(
    () => selectDocScreenDrafts(docId, docProposals, allProposals, unpublishedDocs),
    [docId, docProposals, allProposals, unpublishedDocs],
  );
  const { deps: mergeDeps, discardChangeset } = useDocMergeDeps(client, workspaceId);

  const mergeSourceRef = useRef<"draft" | "proposal">("draft");
  const merge = useOfflineDocMerge({
    proposal: agentProposal,
    proposalsLoaded,
    // A published or rejected proposal is spent: discard its changeset once its last doc is done.
    onDiscardProposal: (changesetId, opId, savedAt, reason) =>
      serializeOnStore(store, () =>
        finishChangesetDoc({
          store,
          reader,
          engine,
          changesetId,
          docId: docId ?? "",
          ...(opId === undefined ? {} : { opId }),
          ...(savedAt === undefined ? {} : { savedAt }),
          ...(reason === undefined ? {} : { reason }),
          discardChangeset,
        }),
      ),
    docId: docId ?? "",
    online,
    codec,
    ...(resolver === undefined ? {} : { resolver }),
    onPublished: (next) => {
      optionsRef.current.onPublished(next, mergeSourceRef.current);
    },
    deps: mergeDeps,
    // A private draft is published by a person, never by a reconnect.
    autoMerge: !isPrivate,
  });
  mergeSourceRef.current = merge.source === "proposal" ? "proposal" : "draft";

  const draftActions = useDocDraftActions({
    online,
    deps: mergeDeps,
    discardChangeset,
    onOpenReview: (draft, conflict) => {
      merge.openReview(draft, conflict);
      setConflictsOpen(true);
    },
    onPublished: (next) => {
      optionsRef.current.onPublished(next, "proposal");
    },
  });

  const [autoOpenReview, setAutoOpenReview] = useState<{
    docId: string;
    changesetId: string | null;
    origin: UnpublishedDocOrigin;
  } | null>(null);

  useEffect(() => {
    setPendingOfflineDiscard(null);
    setOfflineDiscardError(undefined);
    setAutoOpenReview(null);
    setConfirmingPrivate(null);
  }, [docId]);

  useConsumeUnpublishedReview(workspaceId, docId, (handoff) => {
    if (handoff.conflict !== undefined) {
      merge.openReview(handoff.draft ?? null, handoff.conflict);
      setConflictsOpen(true);
      return;
    }
    setAutoOpenReview({
      docId: handoff.docId,
      changesetId: handoff.changesetId,
      origin: handoff.origin,
    });
  });

  useEffect(() => {
    if (autoOpenReview === null || autoOpenReview.docId !== docId) return;
    if (autoOpenReview.origin === "offline") {
      // The draft is gone, or only a person publishes it: forget the request, or a later conflict
      // would open by itself.
      if (replicaDraft === null || isPrivate) {
        setAutoOpenReview(null);
        return;
      }
      if (online && merge.reviewing && merge.source === "draft") {
        setConflictsOpen(true);
        setAutoOpenReview(null);
      }
      return;
    }
    const target =
      autoOpenReview.changesetId === null
        ? null
        : (docProposals.find((entry) => entry.changesetId === autoOpenReview.changesetId) ?? null);
    if (target === null) {
      if (proposalsLoaded) setAutoOpenReview(null);
      return;
    }
    if (!online) return;
    setAutoOpenReview(null);
    if (
      merge.reviewing &&
      merge.source === "proposal" &&
      merge.proposalChangesetId === target.changesetId
    ) {
      setConflictsOpen(true);
      return;
    }
    const open =
      privateDraft?.active === true && privateDraft.serverDraft?.changesetId === target.changesetId
        ? privateDraft.withServerDraft(draftActions.review)
        : draftActions.review(target);
    void open.catch(() => {});
  }, [
    autoOpenReview,
    isPrivate,
    privateDraft,
    docId,
    online,
    replicaDraft,
    proposalsLoaded,
    merge.reviewing,
    merge.source,
    merge.proposalChangesetId,
    docProposals,
    draftActions,
    setConflictsOpen,
  ]);

  const review = merge.reviewing ? mergeReviewCopy(merge, words) : null;
  const showConflicts = conflictsOpen && merge.reviewing && inEditorTab;
  useReportMergeScreen(showConflicts && review !== null);

  const onDiscardMergeView = useCallback(() => {
    setConflictsOpen(false);
    if (merge.source === "draft") {
      discardTokenRef.current += 1;
    }
    void merge
      .discardDraft()
      .then(() => optionsRef.current.onMergeEpoch())
      .catch(() => {});
  }, [merge, setConflictsOpen]);

  const pendingDiscardKey =
    draftActions.pendingDiscard === null
      ? null
      : `${draftActions.pendingDiscard.changesetId}:${draftActions.pendingDiscard.docId}`;
  const ownDraftKey = ownDraft === null ? null : `${ownDraft.changesetId}:${ownDraft.docId}`;
  const agentProposalKey =
    agentProposal === null ? null : `${agentProposal.changesetId}:${agentProposal.docId}`;
  const agentProposalState =
    agentProposal === null
      ? "ready"
      : (unpublishedDocs.find(
          (entry) =>
            entry.docId === agentProposal.docId && entry.changesetId === agentProposal.changesetId,
        )?.state ?? "ready");

  const noAccessBanner: DocUnpublishedNoAccessBannerProps = {
    items: noAccessDrafts.map((item) => ({ key: item.key, title: item.title })),
    online,
    busy:
      draftActions.busyKey !== null &&
      noAccessDrafts.some((item) => item.key === draftActions.busyKey),
    confirmingKey: pendingDiscardKey,
    error: noAccessDrafts
      .map((item) => draftActions.errorFor(item.key))
      .find((message) => message !== undefined),
    onCopyText: (key) => {
      const found = noAccessDrafts.find((item) => item.key === key);
      if (found !== undefined) copyDocBodyMarkdown(found.proposal.content);
    },
    onDiscard: (key) => {
      const found = noAccessDrafts.find((item) => item.key === key);
      if (found !== undefined) draftActions.discard(found.proposal);
    },
    onConfirmDiscard: () => void draftActions.confirmDiscard().catch(() => {}),
    onCancelDiscard: draftActions.cancelDiscard,
  };

  let banner: DocUnpublishedBannerProps | null = null;
  if (doc !== null && doc !== undefined) {
    const archived = doc.archivedAt !== undefined;
    const mergeError = online ? (merge.publishError ?? merge.reconcileError) : undefined;
    const reviewingOffline = merge.reviewing && merge.source === "draft";
    const reviewingOwnDraft =
      ownDraft !== null &&
      merge.reviewing &&
      merge.source === "proposal" &&
      merge.proposalChangesetId === ownDraft.changesetId;
    const reviewingAgentProposal =
      agentProposal !== null &&
      merge.reviewing &&
      merge.source === "proposal" &&
      merge.proposalChangesetId === agentProposal.changesetId;
    const agentSecondaryAction =
      agentProposal === null
        ? undefined
        : {
            text: words.banner.alsoAgent,
            label: words.banner.reviewAgent,
            disabled:
              !online ||
              draftActions.busy ||
              agentProposalState === "syncing" ||
              (merge.hasDraft && !reviewingOffline && mergeError === undefined),
            onAction: () => {
              if (reviewingAgentProposal) setConflictsOpen(true);
              else void draftActions.review(agentProposal).catch(() => {});
            },
          };

    const heldDraft =
      privateDraft !== undefined &&
      privateDraft.active &&
      (privateDraft.device != null || privateDraft.serverDraft !== null)
        ? privateDraft
        : null;

    if (heldDraft !== null) {
      const { device, serverDraft } = heldDraft;
      const originCopy = unpublishedOriginCopy("app", words);
      const state: UnpublishedDocState = doc.access === "view" ? "noAccess" : "ready";
      const key = serverDraft === null ? null : `${serverDraft.changesetId}:${serverDraft.docId}`;
      const reviewing =
        merge.reviewing &&
        merge.source === "proposal" &&
        merge.proposalChangesetId === serverDraft?.changesetId;
      const baseRev = device?.baseBodyRev ?? serverDraft?.baseRev;
      const behind =
        baseRev !== undefined &&
        baseRev !== null &&
        publishedRev !== undefined &&
        baseRev < publishedRev;
      const displayedError =
        heldDraft.error ?? draftActions.errorFor(key) ?? (reviewing ? mergeError : undefined);
      banner = {
        origin: "app",
        state,
        archived,
        online,
        busy: heldDraft.publishing || draftActions.busy,
        confirmingDiscard: confirmingPrivate === doc.id,
        detail:
          behind && state === "ready" && !archived
            ? words.banner.newerVersion
            : bannerDetailOf({
                words,
                origin: "app",
                state,
                archived,
                online,
                merging: false,
                originLabel: originCopy.originLabel,
                readyDetail:
                  reviewing && review !== null ? review.banner : `${originCopy.originLabel}.`,
              }),
        confirmMessage: originCopy.discardConfirmMessage,
        confirmLabel: originCopy.discardLabel,
        ...(displayedError === undefined ? {} : { error: displayedError }),
        onPublish: () => void heldDraft.withServerDraft(draftActions.publish).catch(() => {}),
        onReview: () => void heldDraft.withServerDraft(draftActions.review).catch(() => {}),
        onDiscard: () => setConfirmingPrivate(doc.id),
        onConfirmDiscard: () =>
          void heldDraft
            .discard()
            .then(() => setConfirmingPrivate(null))
            .catch(() => {}),
        onCancelDiscard: () => setConfirmingPrivate(null),
        onCopyText: () =>
          copyDocBodyMarkdown(device != null ? device.draftContent : serverDraft?.content),
        ...(agentProposal === null
          ? {}
          : {
              secondaryAction: {
                text: words.banner.alsoAgent,
                label: words.banner.reviewAgent,
                disabled:
                  !online ||
                  draftActions.busy ||
                  heldDraft.publishing ||
                  agentProposalState === "syncing",
                onAction: () => {
                  if (reviewingAgentProposal) setConflictsOpen(true);
                  else void draftActions.review(agentProposal).catch(() => {});
                },
              },
            }),
      };
    } else if (merge.hasDraft && !isPrivate) {
      const offlineCopy =
        reviewingOffline && review !== null ? review : unpublishedOriginCopy("offline", words);
      const merging = online && !reviewingOffline && mergeError === undefined;
      const confirmingOffline =
        pendingOfflineDiscard !== null && pendingOfflineDiscard.docId === doc.id;
      const state: UnpublishedDocState = doc.access === "view" ? "noAccess" : "ready";
      const displayedError = offlineDiscardError ?? mergeError;
      const retryable =
        offlineDiscardError === undefined && mergeError !== undefined && merge.canRetry;
      banner = {
        origin: "offline",
        state,
        archived,
        online,
        busy: offlineDiscarding,
        merging,
        confirmingDiscard: confirmingOffline,
        detail: bannerDetailOf({
          words,
          origin: "offline",
          state,
          archived,
          online,
          merging,
          originLabel: offlineCopy.originLabel,
          readyDetail:
            reviewingOffline && review !== null ? review.banner : `${offlineCopy.originLabel}.`,
        }),
        confirmMessage: offlineCopy.discardConfirmMessage,
        confirmLabel: offlineCopy.discardLabel,
        ...(displayedError === undefined ? {} : { error: displayedError }),
        canRetry: retryable,
        ...(retryable ? { onRetry: () => void merge.reconcile() } : {}),
        onPublish: reviewingOffline ? () => setConflictsOpen(true) : () => void merge.reconcile(),
        ...(reviewingOffline ? { onReview: () => setConflictsOpen(true) } : {}),
        onDiscard: () => {
          setOfflineDiscardError(undefined);
          setPendingOfflineDiscard({
            docId: doc.id,
            updatedAt: replicaDraft?.updatedAt ?? null,
          });
        },
        onConfirmDiscard: () => {
          const target = pendingOfflineDiscard;
          if (target === null || target.docId !== doc.id) return;
          setOfflineDiscarding(true);
          setOfflineDiscardError(undefined);
          void discardOfflineDraftChecked({
            store,
            reader,
            docId: doc.id,
            ...(target.updatedAt === null ? {} : { expectedUpdatedAt: target.updatedAt }),
            onDeleted: () => {
              discardTokenRef.current += 1;
            },
          })
            .then((result) => {
              if (result.stale === true) {
                setPendingOfflineDiscard({ docId: doc.id, updatedAt: result.latestUpdatedAt });
                setOfflineDiscardError(CHANGED_DURING_DISCARD);
                return;
              }
              setPendingOfflineDiscard(null);
              optionsRef.current.onMergeEpoch();
            })
            .catch((failure: unknown) => {
              setOfflineDiscardError(
                failure instanceof Error ? failure.message : words.failures.discardOffline,
              );
            })
            .finally(() => setOfflineDiscarding(false));
        },
        onCancelDiscard: () => {
          setPendingOfflineDiscard(null);
          setOfflineDiscardError(undefined);
        },
        ...(replicaDraft != null
          ? { onCopyText: () => copyDocBodyMarkdown(replicaDraft.draftContent) }
          : {}),
        ...(agentSecondaryAction === undefined ? {} : { secondaryAction: agentSecondaryAction }),
      };
    } else if (ownDraft !== null) {
      const origin: UnpublishedDocOrigin = ownDraft.source === "file" ? "file" : "app";
      const originCopy = unpublishedOriginCopy(origin, words);
      const state: UnpublishedDocState = doc.access === "view" ? "noAccess" : ownDraftState;
      const ownError = draftActions.errorFor(ownDraftKey);
      const displayedError = ownError ?? (reviewingOwnDraft ? mergeError : undefined);
      const retryable =
        ownError === undefined && reviewingOwnDraft && mergeError !== undefined && merge.canRetry;
      banner = {
        origin,
        state,
        archived,
        online,
        busy: draftActions.busyKey === ownDraftKey,
        confirmingDiscard: pendingDiscardKey !== null && pendingDiscardKey === ownDraftKey,
        detail: bannerDetailOf({
          words,
          origin,
          state,
          archived,
          online,
          merging: false,
          originLabel: originCopy.originLabel,
          readyDetail:
            reviewingOwnDraft && review !== null ? review.banner : `${originCopy.originLabel}.`,
        }),
        confirmMessage: originCopy.discardConfirmMessage,
        confirmLabel: originCopy.discardLabel,
        ...(displayedError === undefined ? {} : { error: displayedError }),
        canRetry: retryable,
        ...(retryable ? { onRetry: () => void merge.reconcile() } : {}),
        onPublish: () => void draftActions.publish(ownDraft).catch(() => {}),
        onReview: reviewingOwnDraft
          ? () => setConflictsOpen(true)
          : () => void draftActions.review(ownDraft).catch(() => {}),
        onDiscard: () => draftActions.discard(ownDraft),
        onConfirmDiscard: () => void draftActions.confirmDiscard().catch(() => {}),
        onCancelDiscard: draftActions.cancelDiscard,
        onCopyText: () => copyDocBodyMarkdown(ownDraft.content),
        ...(agentSecondaryAction === undefined ? {} : { secondaryAction: agentSecondaryAction }),
      };
    } else if (agentProposal !== null) {
      const agentCopy =
        reviewingAgentProposal && review !== null
          ? review
          : mergeReviewCopy(
              {
                source: "proposal",
                proposalSource: agentProposal.source,
                proposalName: agentProposal.name,
                proposalMetaKeys: agentProposal.metaKeys,
                conflictCount: reviewingAgentProposal ? merge.conflictCount : 0,
              },
              words,
            );
      const state: UnpublishedDocState = doc.access === "view" ? "noAccess" : agentProposalState;
      const agentError = draftActions.errorFor(agentProposalKey);
      const displayedError = agentError ?? mergeError;
      const retryable = agentError === undefined && mergeError !== undefined && merge.canRetry;
      banner = {
        origin: "agent",
        state,
        archived,
        online,
        busy: draftActions.busyKey === agentProposalKey,
        confirmingDiscard: pendingDiscardKey !== null && pendingDiscardKey === agentProposalKey,
        detail: bannerDetailOf({
          words,
          origin: "agent",
          state,
          archived,
          online,
          merging: false,
          originLabel: agentCopy.originLabel,
          readyDetail: agentCopy.banner,
        }),
        confirmMessage: agentCopy.discardConfirmMessage,
        confirmLabel: agentCopy.discardLabel,
        ...(displayedError === undefined ? {} : { error: displayedError }),
        canRetry: retryable,
        ...(retryable ? { onRetry: () => void merge.reconcile() } : {}),
        onPublish:
          reviewingAgentProposal && (merge.conflictCount > 0 || agentProposal.metaKeys.length > 0)
            ? () => setConflictsOpen(true)
            : () => void draftActions.publish(agentProposal).catch(() => {}),
        onReview: reviewingAgentProposal
          ? () => setConflictsOpen(true)
          : () => void draftActions.review(agentProposal).catch(() => {}),
        onDiscard: () => draftActions.discard(agentProposal),
        onConfirmDiscard: () => void draftActions.confirmDiscard().catch(() => {}),
        onCancelDiscard: draftActions.cancelDiscard,
        onCopyText: () => copyDocBodyMarkdown(agentProposal.content),
      };
    } else if (mergeError !== undefined) {
      banner = {
        errorOnly: true,
        error: mergeError,
        canRetry: merge.canRetry,
        ...(merge.canRetry ? { onRetry: () => void merge.reconcile() } : {}),
      };
    }
  }

  return {
    merge,
    review,
    showConflicts,
    setConflictsOpen,
    discardTokenRef,
    onDiscardMergeView,
    banner,
    noAccessBanner,
  };
}
