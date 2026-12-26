import {
  ACCESS_LOST_MESSAGE,
  optimisticRowList,
  type OptimisticRows,
  type AccessState,
  type ILocalStore,
  type LocalBatch,
  type LocalRow,
  type OfflineDocDraft,
  type OfflineNoteDraft,
  type OutboxItem,
  type RejectedItem,
  type RowKey,
  type RowToken,
} from "@rumik/domain/repositories";
import { plainTextOf, titleWords } from "@rumik/domain/sync";

const SEARCH_LIMIT = 50;

function copy<T>(value: T): T {
  return structuredClone(value);
}

function childHeadKey(rootId: string, child: string): string {
  return `${rootId}:${child}`;
}

function hydrationKey(rootKind: string, rootId: string): string {
  return `${rootKind}:${rootId}`;
}

function assertRow(row: LocalRow): void {
  if (!row.table || !row.id) throw new Error("A row needs a table and an id");
  if (row.table === "bodies" && typeof row.data.rootId === "string" && row.data.rootId !== row.id) {
    throw new Error("A body row's rootId must match its id");
  }
}

/** An in-memory `ILocalStore`: the test double and the web's fallback when OPFS is unavailable. */
export class MemoryLocalStore implements ILocalStore {
  private access: AccessState | null = null;
  private cursors = new Map<string, number>();
  private tables = new Map<string, Map<string, LocalRow>>();
  protected outbox: OutboxItem[] = [];
  protected rejected: RejectedItem[] = [];
  private pending = new Map<string, { rootKind: string; rootId: string; scopeKey: string }>();
  private childHeads = new Map<string, { headRev: number; scopeKey: string }>();
  private offlineDrafts = new Map<string, OfflineDocDraft>();
  private offlineNoteDrafts = new Map<string, OfflineNoteDraft>();
  /** Names this store, so a token of another store (or an earlier session) never matches. */
  private readonly instanceId = crypto.randomUUID();
  /** Bumped after every write that changes `rows`; half of the token `getRows` hands out. */
  private rowVersion = 0;

  private currentToken(): RowToken {
    return `${this.instanceId}:${this.rowVersion}`;
  }

  async getAccessState(): Promise<AccessState | null> {
    return this.access === null ? null : copy(this.access);
  }

  async setAccessState(state: AccessState): Promise<void> {
    this.access = copy(state);
  }

  async getCursors(): Promise<Record<string, number>> {
    return Object.fromEntries(this.cursors);
  }

  async applyBatch(batch: LocalBatch): Promise<void> {
    this.write(batch);
  }

  async applyBatchChecked(batch: LocalBatch, token: RowToken): Promise<{ committed: boolean }> {
    if (token !== this.currentToken()) return { committed: false };
    this.write(batch);
    return { committed: true };
  }

  async getRows(keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }> {
    const rows = keys.map(({ table, id }) => {
      const row = this.tables.get(table)?.get(id);
      return row === undefined ? null : copy(row);
    });
    return { rows, token: this.currentToken() };
  }

  /** Synchronous, so a batch is atomic: it is validated whole before the first change. */
  private write(batch: LocalBatch): void {
    const cursors = [
      ...(batch.cursors ?? []),
      ...(batch.cursor === undefined ? [] : [batch.cursor]),
    ];
    for (const cursor of cursors) {
      if (!Number.isInteger(cursor.seq) || cursor.seq < 0) {
        throw new Error("A cursor seq must be an integer of 0 or more");
      }
    }
    for (const row of batch.upserts) assertRow(row);
    for (const head of batch.childHeads ?? []) {
      if (!Number.isInteger(head.headRev) || head.headRev < 0) {
        throw new Error("A child head must be an integer of 0 or more");
      }
    }
    for (const row of batch.upserts) this.putRow(copy(row));
    for (const { table, id } of batch.deletes) this.tables.get(table)?.delete(id);
    if (batch.upserts.length > 0 || batch.deletes.length > 0) this.rowVersion += 1;
    for (const { scopeKey, seq } of cursors) this.cursors.set(scopeKey, seq);
    for (const rootId of batch.childHeadDeletes ?? []) {
      this.childHeads.delete(childHeadKey(rootId, "body"));
      this.childHeads.delete(childHeadKey(rootId, "comments"));
    }
    for (const head of batch.childHeads ?? []) {
      this.childHeads.set(childHeadKey(head.rootId, head.child), {
        headRev: head.headRev,
        scopeKey: head.scopeKey,
      });
    }
    for (const entry of batch.hydrate ?? []) {
      this.pending.set(hydrationKey(entry.rootKind, entry.rootId), { ...entry });
    }
    for (const entry of batch.hydrated ?? []) {
      this.pending.delete(hydrationKey(entry.rootKind, entry.rootId));
    }
  }

  async purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    this.rowVersion += 1;
    for (const rows of this.tables.values()) {
      for (const [id, row] of rows) if (row.scopeKey === scopeKey) rows.delete(id);
    }
    this.cursors.delete(scopeKey);
    for (const [key, entry] of this.pending)
      if (entry.scopeKey === scopeKey) this.pending.delete(key);
    for (const [key, head] of this.childHeads)
      if (head.scopeKey === scopeKey) this.childHeads.delete(key);
    const keep: OutboxItem[] = [];
    for (const item of this.outbox) {
      if (item.scopeKey === scopeKey) {
        this.rejected.push({
          ...item,
          code: "ACCESS_LOST",
          message: ACCESS_LOST_MESSAGE,
          rejectedAt,
        });
      } else keep.push(item);
    }
    this.outbox = keep;
    if (this.access !== null) {
      this.access.scopes = this.access.scopes.filter((scope) => scope !== scopeKey);
    }
  }

  async getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null> {
    return this.childHeads.get(childHeadKey(rootId, child))?.headRev ?? null;
  }

  async listBodiesToPrefetch(limit: number): Promise<string[]> {
    const bodies = this.tables.get("bodies");
    const missing: { id: string; updatedAt: number }[] = [];
    for (const issue of this.tables.get("issues")?.values() ?? []) {
      if (!this.childHeads.has(childHeadKey(issue.id, "body")) || bodies?.has(issue.id)) continue;
      const { updatedAt } = issue.data;
      missing.push({ id: issue.id, updatedAt: typeof updatedAt === "number" ? updatedAt : 0 });
    }
    missing.sort((a, b) => b.updatedAt - a.updatedAt || (a.id < b.id ? -1 : 1));
    return missing.slice(0, limit).map((issue) => issue.id);
  }

  async getRow(table: string, id: string): Promise<LocalRow | null> {
    const row = this.tables.get(table)?.get(id);
    return row === undefined ? null : copy(row);
  }

  async listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]> {
    const rows = [...(this.tables.get(table)?.values() ?? [])];
    const scopeKey = filter?.scopeKey;
    return rows.filter((row) => scopeKey === undefined || row.scopeKey === scopeKey).map(copy);
  }

  async searchIssues(text: string): Promise<LocalRow[]> {
    const key = text.trim().toLowerCase();
    const workspaces = [...(this.tables.get("workspaces")?.values() ?? [])];
    const prefix = workspaces.find((row) => row.scopeKey === "ws")?.data.issuePrefix;
    return this.searchTitles("issues", text, ({ data: { number } }) => {
      if (typeof prefix !== "string" || prefix === "" || typeof number !== "number") return false;
      return `${prefix}-${Math.trunc(number)}`.toLowerCase().startsWith(key);
    });
  }

  async searchDocs(text: string): Promise<LocalRow[]> {
    return this.searchTitles("docs", text);
  }

  async searchNotes(text: string): Promise<LocalRow[]> {
    const query = titleWords(text);
    if (query.length === 0) return [];
    const bodies = this.tables.get("bodies");
    const matches = [...(this.tables.get("notes")?.values() ?? [])].filter((row) => {
      const { archivedAt } = row.data;
      if (archivedAt !== undefined && archivedAt !== null) return false;
      const body = bodies?.get(row.id)?.data.content;
      const words = [
        titleWords(typeof row.data.title === "string" ? row.data.title : ""),
        titleWords(typeof row.data.excerpt === "string" ? row.data.excerpt : ""),
        titleWords(plainTextOf(body)),
      ].flat();
      return query.every((q) => words.some((word) => word.startsWith(q)));
    });
    const updatedAt = (row: LocalRow) =>
      typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0;
    matches.sort((a, b) => updatedAt(b) - updatedAt(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return matches.slice(0, SEARCH_LIMIT).map(copy);
  }

  /** `alsoMatches` adds rows the title does not match. */
  private searchTitles(
    table: string,
    text: string,
    alsoMatches: (row: LocalRow) => boolean = () => false,
  ): LocalRow[] {
    const query = titleWords(text);
    if (query.length === 0) return [];
    const matches = [...(this.tables.get(table)?.values() ?? [])].filter((row) => {
      const { archivedAt } = row.data;
      if (archivedAt !== undefined && archivedAt !== null) return false;
      const { title } = row.data;
      const words = typeof title === "string" ? titleWords(title) : [];
      return alsoMatches(row) || query.every((q) => words.some((word) => word.startsWith(q)));
    });
    const updatedAt = (row: LocalRow) =>
      typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0;
    matches.sort((a, b) => updatedAt(b) - updatedAt(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return matches.slice(0, SEARCH_LIMIT).map(copy);
  }

  async enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void> {
    if (this.outbox.some((queued) => queued.operationId === item.operationId)) {
      throw new Error(`Outbox already holds operation ${item.operationId}`);
    }
    const rows = optimisticRowList(optimistic);
    for (const row of rows) assertRow(row);
    this.outbox.push(copy(item));
    for (const row of rows) this.putRow(copy(row));
    if (rows.length > 0) this.rowVersion += 1;
  }

  async listOutbox(): Promise<OutboxItem[]> {
    // Stable sort: items with the same createdAt keep their insertion order.
    return this.outbox.map(copy).sort((a, b) => a.createdAt - b.createdAt);
  }

  async removeOutbox(operationId: string): Promise<void> {
    this.outbox = this.outbox.filter((item) => item.operationId !== operationId);
  }

  async bumpAttempts(operationId: string): Promise<number> {
    const item = this.outbox.find((queued) => queued.operationId === operationId);
    if (item === undefined) throw new Error(`No outbox item ${operationId}`);
    item.attempts += 1;
    return item.attempts;
  }

  async reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void> {
    this.outbox = this.outbox.filter((queued) => queued.operationId !== item.operationId);
    this.rejected.push({ ...copy(item), code, message, rejectedAt });
  }

  async listRejected(): Promise<RejectedItem[]> {
    return this.rejected.map(copy);
  }

  async countQueues(): Promise<{ outbox: number; rejected: number }> {
    return { outbox: this.outbox.length, rejected: this.rejected.length };
  }

  async dismissRejected(operationId: string): Promise<void> {
    this.rejected = this.rejected.filter((item) => item.operationId !== operationId);
  }

  async listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]> {
    return [...this.pending.values()].map(({ rootKind, rootId }) => ({ rootKind, rootId }));
  }

  async putOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    const existing = this.offlineDrafts.get(draft.docId);
    const next = copy(draft);
    if (existing !== undefined) {
      next.scopeKey = existing.scopeKey;
      next.baseBodyRev = existing.baseBodyRev;
      next.baseContent = copy(existing.baseContent);
    }
    this.offlineDrafts.set(draft.docId, next);
  }

  async rebaseOfflineDraft(id: string, baseContent: unknown): Promise<void> {
    const existing = this.offlineDrafts.get(id);
    if (existing !== undefined) this.offlineDrafts.set(id, copy({ ...existing, baseContent }));
  }

  async getOfflineDraft(docId: string): Promise<OfflineDocDraft | null> {
    const draft = this.offlineDrafts.get(docId);
    return draft === undefined ? null : copy(draft);
  }

  async listOfflineDrafts(filter?: { scopeKey?: string }): Promise<OfflineDocDraft[]> {
    return [...this.offlineDrafts.values()]
      .filter((draft) => filter?.scopeKey === undefined || draft.scopeKey === filter.scopeKey)
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .map(copy);
  }

  async deleteOfflineDraft(docId: string): Promise<void> {
    this.offlineDrafts.delete(docId);
  }

  async putOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    const existing = this.offlineNoteDrafts.get(draft.noteId);
    const next = copy(draft);
    if (existing !== undefined) {
      next.scopeKey = existing.scopeKey;
      next.baseBodyRev = existing.baseBodyRev;
      next.baseContent = copy(existing.baseContent);
    }
    this.offlineNoteDrafts.set(draft.noteId, next);
  }

  async rebaseOfflineNoteDraft(id: string, baseContent: unknown): Promise<void> {
    const existing = this.offlineNoteDrafts.get(id);
    if (existing !== undefined) this.offlineNoteDrafts.set(id, copy({ ...existing, baseContent }));
  }

  async getOfflineNoteDraft(noteId: string): Promise<OfflineNoteDraft | null> {
    const draft = this.offlineNoteDrafts.get(noteId);
    return draft === undefined ? null : copy(draft);
  }

  async listOfflineNoteDrafts(filter?: { scopeKey?: string }): Promise<OfflineNoteDraft[]> {
    return [...this.offlineNoteDrafts.values()]
      .filter((draft) => filter?.scopeKey === undefined || draft.scopeKey === filter.scopeKey)
      .sort((a, b) => a.updatedAt - b.updatedAt)
      .map(copy);
  }

  async deleteOfflineNoteDraft(noteId: string): Promise<void> {
    this.offlineNoteDrafts.delete(noteId);
  }

  async clear(): Promise<void> {
    this.rowVersion += 1;
    this.access = null;
    this.cursors.clear();
    this.tables.clear();
    this.outbox = [];
    this.rejected = [];
    this.pending.clear();
    this.childHeads.clear();
    this.offlineDrafts.clear();
    this.offlineNoteDrafts.clear();
  }

  protected putRow(row: LocalRow): void {
    let rows = this.tables.get(row.table);
    if (rows === undefined) {
      rows = new Map();
      this.tables.set(row.table, rows);
    }
    rows.set(row.id, row);
  }
}
