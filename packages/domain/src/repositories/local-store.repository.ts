/** One row of a synced table as the client keeps it. `data` is the full logical row. */
export type LocalRow = {
  table: string;
  id: string;
  scopeKey: string;
  rev: number;
  data: Record<string, unknown>;
};

/** What `enqueue` shows with the item: one row, or every row of an item that changes several. */
export type OptimisticRows = LocalRow | readonly LocalRow[];

export function optimisticRowList(optimistic: OptimisticRows | undefined): readonly LocalRow[] {
  if (optimistic === undefined) return [];
  return Array.isArray(optimistic) ? optimistic : [optimistic as LocalRow];
}

/** One queued mutation. `write` builds it with `attempts: 0`; the store saves it as given. */
export type OutboxItem = {
  operationId: string;
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  createdAt: number;
  attempts: number;
};

export type RejectedItem = OutboxItem & { code: string; message: string; rejectedAt: number };

export type AccessState = { accessVersion: number; scopes: string[] };

/** One row to read by `getRows`. */
export type RowKey = { table: string; id: string };

/**
 * Opaque proof of what `rows` looked like at a read: `getRows` returns it and
 * `applyBatchChecked` commits only while it is still current. Never parse or compare tokens of
 * different stores.
 */
export type RowToken = string;

export type LocalBatch = {
  upserts: LocalRow[];
  deletes: { table: string; id: string }[];
  cursor?: { scopeKey: string; seq: number };
  /** Cursors of several scopes, committed with `cursor` (if any) in the same transaction. */
  cursors?: { scopeKey: string; seq: number }[];
  /** Roots to fetch later, because an update arrived for a row this client does not hold. */
  hydrate?: { rootKind: string; rootId: string; scopeKey: string }[];
  /** Roots whose pending hydration is done (fetched, or gone). */
  hydrated?: { rootKind: string; rootId: string }[];
  /**
   * The newest head of a root's body or comments, from a `pointer` operation. `scopeKey` is the
   * operation's, so `purgeScope` can drop the head with its scope.
   */
  childHeads?: { rootId: string; child: "body" | "comments"; headRev: number; scopeKey: string }[];
  /** Root ids whose two child heads are removed (a moved issue starts over). */
  childHeadDeletes?: string[];
};

/**
 * An offline edit of a doc body (Layer 7.3). `baseBodyRev` and `baseContent` are the body the edit
 * started from and never change after the first put; `draftContent` is the latest text.
 * `baseBodyRev` is `bodies.rev`, never a scope sequence. Nothing purges a draft but the member
 * (after a reconnect merge, or an export).
 */
export type OfflineDocDraft = {
  docId: string;
  scopeKey: string;
  baseBodyRev: number;
  baseContent: unknown;
  draftContent: unknown;
  updatedAt: number;
};

/**
 * An offline edit of a note body (Quick Notes, Layer 1), the twin of {@link OfflineDocDraft}.
 * `baseBodyRev` is `noteBodies.rev` (0 for a note that was never saved) and `baseContent` the
 * body the edit started from; both are fixed by the first put. `draftContent` is the latest
 * ProseMirror JSON. `purgeScope` never deletes a draft: the app exports it first.
 */
export type OfflineNoteDraft = {
  noteId: string;
  scopeKey: string;
  baseBodyRev: number;
  baseContent: unknown;
  draftContent: unknown;
  updatedAt: number;
};

/** Message stored on an outbox item that a purge moved to the rejected list. */
export const ACCESS_LOST_MESSAGE = "You lost access to this scope.";

/**
 * The client-side replica the sync engine writes to. Web and desktop implement it over
 * different storage; the engine is the same.
 */
export interface ILocalStore {
  getAccessState(): Promise<AccessState | null>;
  setAccessState(state: AccessState): Promise<void>;
  getCursors(): Promise<Record<string, number>>;
  /** Atomic: every upsert, delete, cursor, hydrate and hydrated entry lands, or none does. */
  applyBatch(batch: LocalBatch): Promise<void>;
  /**
   * Atomic: rows, cursor, pending hydration and child heads of the scope are deleted, and the
   * outbox items of the scope move to rejected with code `ACCESS_LOST` and message
   * {@link ACCESS_LOST_MESSAGE}.
   */
  purgeScope(scopeKey: string, rejectedAt: number): Promise<void>;
  /** The newest head seen for a root's child (`"body"` or `"comments"`), `null` when none. */
  getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null>;
  /**
   * The ids of at most `limit` issues (archived ones included) that have a `body` child head and
   * no stored body, newest first: `updatedAt` DESC (a missing or non-numeric one counts as 0),
   * then `id` ASC. It is what the desktop's body prefetch fetches next.
   */
  listBodiesToPrefetch(limit: number): Promise<string[]>;
  /**
   * Atomic like {@link applyBatch}, but only while `token` (from {@link getRows}) is still
   * current: `{ committed: false }` means a write changed `rows` since that read and nothing was
   * written. A batch that changes no row never moves the token.
   */
  applyBatchChecked(batch: LocalBatch, token: RowToken): Promise<{ committed: boolean }>;
  /** `null` for a missing row. */
  getRow(table: string, id: string): Promise<LocalRow | null>;
  /**
   * The rows for `keys`, in input order (`null` for a missing one), and the token of the moment
   * they were read. A pure read: it never touches the body cache order.
   */
  getRows(keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }>;
  /** No filter: every row of the table. */
  listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]>;
  /**
   * Query words are prefixes of `data.title` words (case and diacritics folded), or the whole
   * query is a prefix of the issue's `<issuePrefix>-<number>` key (any case, taken literally;
   * the prefix is the workspace row's). A query with no letter or digit matches nothing.
   * Archived rows are excluded; `updatedAt` DESC then `id` ASC; at most 50.
   */
  searchIssues(text: string): Promise<LocalRow[]>;
  /**
   * `docs` rows by title only, through `doc_search`, with the same word prefix, archived, order
   * and limit rules as {@link searchIssues}; a doc is never matched by a key.
   */
  searchDocs(text: string): Promise<LocalRow[]>;
  /**
   * The same contract over `notes` rows and `note_search`, except that a query word may also be
   * a prefix of a word of the note's `excerpt` (and of a cached body, once one is indexed).
   */
  searchNotes(text: string): Promise<LocalRow[]>;
  /**
   * Atomic: the outbox insert and every optimistic row upsert, all or none. A sync round that sees
   * the item therefore sees its rows, so undoing a refused item is never followed by a late write.
   */
  enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void>;
  /** `createdAt` order. */
  listOutbox(): Promise<OutboxItem[]>;
  removeOutbox(operationId: string): Promise<void>;
  /** Adds 1 to `attempts` of the item and returns the new count. */
  bumpAttempts(operationId: string): Promise<number>;
  /** Moves the item from the outbox to the rejected list. */
  reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void>;
  listRejected(): Promise<RejectedItem[]>;
  /**
   * How many items {@link listOutbox} and {@link listRejected} would return, counted without
   * reading them: the engine needs only the lengths, after every pushed item.
   */
  countQueues(): Promise<{ outbox: number; rejected: number }>;
  dismissRejected(operationId: string): Promise<void>;
  listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]>;
  /**
   * Saves the member's offline edit of a doc body. The first put of a doc fixes its base; a later
   * put replaces only the draft and `updatedAt`.
   */
  putOfflineDraft(draft: OfflineDocDraft): Promise<void>;
  /**
   * Replaces only the merge base of a stored doc draft, once the text it holds was published up to
   * `baseContent`. The draft's own text is never touched; a missing draft is not an error.
   */
  rebaseOfflineDraft(docId: string, baseContent: unknown): Promise<void>;
  /** `null` when the doc has no draft. */
  getOfflineDraft(docId: string): Promise<OfflineDocDraft | null>;
  /** Every draft, or the ones of one scope; oldest first. */
  listOfflineDrafts(filter?: { scopeKey?: string }): Promise<OfflineDocDraft[]>;
  /** Removes the draft of a doc; a missing one is not an error. */
  deleteOfflineDraft(docId: string): Promise<void>;
  /**
   * Saves the member's offline edit of a note body. The first put of a note fixes its base; a
   * later put replaces only the draft and `updatedAt`.
   */
  putOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void>;
  /** The twin of {@link rebaseOfflineDraft} for a note draft. */
  rebaseOfflineNoteDraft(noteId: string, baseContent: unknown): Promise<void>;
  /** `null` when the note has no draft. */
  getOfflineNoteDraft(noteId: string): Promise<OfflineNoteDraft | null>;
  /** Every note draft, or the ones of one scope; oldest first. */
  listOfflineNoteDrafts(filter?: { scopeKey?: string }): Promise<OfflineNoteDraft[]>;
  /** Removes the draft of a note; a missing one is not an error. */
  deleteOfflineNoteDraft(noteId: string): Promise<void>;
  /** Sign-out: empties everything, outbox and rejected included. */
  clear(): Promise<void>;
}
