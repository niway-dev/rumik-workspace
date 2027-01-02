// docs/features/docs-bank.md
import type { LocalRow, OfflineDocDraft, OutboxItem } from "@rumik/domain/repositories";
import { docRowOf } from "./docs";
import {
  allDocProposalsOf,
  discardedChangesetsOf,
  handledMixedDocsOf,
  type DocProposalSource,
} from "./doc-proposals";
import { useReplicaSnapshot } from "./hooks";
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
  unreadable?: true;
};

export const UNAVAILABLE_DOC_TITLE = "Unavailable document";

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

export const originOf = (source: DocProposalSource): UnpublishedDocOrigin =>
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

export function useUnpublishedDocs(): UnpublishedDocEntry[] {
  const snapshot = useReplicaSnapshot(
    "unpublished-docs",
    readUnpublishedEntries,
    UNPUBLISHED_TABLES,
  );
  return snapshot ?? NO_ENTRIES;
}

// Keep identities stable while typing: docs/features/docs-bank.md
export function useUnpublishedDocsSummary(): UnpublishedDocsSummary {
  const snapshot = useReplicaSnapshot(
    "unpublished-docs-summary",
    async (store) =>
      summarizeUnpublishedDocs(await readUnpublishedEntries(store), { bucketMs: MINUTE_MS }),
    UNPUBLISHED_TABLES,
  );
  return snapshot ?? EMPTY_SUMMARY;
}
