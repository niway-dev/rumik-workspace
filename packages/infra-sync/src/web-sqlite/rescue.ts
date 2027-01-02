import type {
  ILocalStore,
  OfflineDocDraft,
  OfflineNoteDraft,
  OutboxItem,
  RejectedItem,
} from "@rumik/domain/repositories";
import { isDuplicateOutboxError } from "./protocol";
import { SqlDb, type Oo1DatabaseLike } from "./sql-db";

/** The writes and drafts a replica still holds offline: the outbox, rejected list and drafts. */
export type RescuedQueue = {
  outbox: OutboxItem[];
  rejected: RejectedItem[];
  docDrafts?: OfflineDocDraft[];
  noteDrafts?: OfflineNoteDraft[];
  unreadable?: string[];
};

type QueueRecord = {
  operation_id: string;
  fn: string;
  args: string;
  scope_key: string;
  created_at: number;
  attempts: number;
};

type RejectedRecord = QueueRecord & { code: string; message: string; rejected_at: number };

const COLUMNS = "operation_id, fn, args, scope_key, created_at, attempts";

type DocDraftRecord = {
  doc_id: string;
  scope_key: string;
  base_body_rev: number;
  base_content_json: string;
  draft_content_json: string;
  updated_at: number;
};

const DOC_DRAFT_COLUMNS =
  "doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at";

type NoteDraftRecord = {
  note_id: string;
  scope_key: string;
  base_body_rev: number;
  base_content: string;
  draft_content: string;
  updated_at: number;
};

const NOTE_DRAFT_COLUMNS =
  "note_id, scope_key, base_body_rev, base_content, draft_content, updated_at";

function itemOf(record: QueueRecord): OutboxItem {
  return {
    operationId: record.operation_id,
    fn: record.fn,
    args: JSON.parse(record.args) as Record<string, unknown>,
    scopeKey: record.scope_key,
    createdAt: Number(record.created_at),
    attempts: Number(record.attempts),
  };
}

function docDraftOf(record: DocDraftRecord): OfflineDocDraft {
  return {
    docId: record.doc_id,
    scopeKey: record.scope_key,
    baseBodyRev: Number(record.base_body_rev),
    baseContent: JSON.parse(record.base_content_json) as unknown,
    draftContent: JSON.parse(record.draft_content_json) as unknown,
    updatedAt: Number(record.updated_at),
  };
}

function noteDraftOf(record: NoteDraftRecord): OfflineNoteDraft {
  return {
    noteId: record.note_id,
    scopeKey: record.scope_key,
    baseBodyRev: Number(record.base_body_rev),
    baseContent: JSON.parse(record.base_content) as unknown,
    draftContent: JSON.parse(record.draft_content) as unknown,
    updatedAt: Number(record.updated_at),
  };
}

/** Reads every record `read` returns that parses; one bad record never costs the others. */
function readAll<T, R>(read: () => T[], map: (record: T) => R, onLoss: () => void): R[] {
  let records: T[];
  try {
    records = read();
  } catch (error) {
    if (!String(error).includes("no such table")) onLoss();
    return [];
  }
  const items: R[] = [];
  for (const record of records) {
    try {
      items.push(map(record));
    } catch {
      onLoss();
    }
  }
  return items;
}

/** Reads every rescued table from an open replica or rescue database; never closes `db`. */
export function readRescuedQueue(db: SqlDb): RescuedQueue {
  const unreadable = new Set<string>();
  // Reads one table on its own, so a missing or unreadable table never costs the others.
  const table = <T extends Record<string, unknown>, R>(
    name: string,
    columns: string,
    order: string,
    map: (record: T) => R,
  ): R[] =>
    readAll(
      () => db.all<T>(`SELECT ${columns} FROM ${name} ORDER BY ${order}`),
      map,
      () => unreadable.add(name),
    );
  const queue: RescuedQueue = {
    outbox: table("outbox", COLUMNS, "created_at, rowid", (record: QueueRecord) => itemOf(record)),
    rejected: table(
      "rejected_outbox",
      `${COLUMNS}, code, message, rejected_at`,
      "rowid",
      (record: RejectedRecord) => ({
        ...itemOf(record),
        code: record.code,
        message: record.message,
        rejectedAt: Number(record.rejected_at),
      }),
    ),
    docDrafts: table("offline_doc_drafts", DOC_DRAFT_COLUMNS, "updated_at, doc_id", docDraftOf),
    noteDrafts: table(
      "offline_note_drafts",
      NOTE_DRAFT_COLUMNS,
      "updated_at, note_id",
      noteDraftOf,
    ),
  };
  return unreadable.size === 0 ? queue : { ...queue, unreadable: [...unreadable] };
}

/**
 * Best effort: reads the outbox, the rejected list and the offline doc and note drafts out of a
 * database that failed to open as a replica (spec 5.2, `SQLITE_CORRUPT` / `SQLITE_NOTADB`), so a
 * reset does not lose writes or drafts. Each table is read on its own and any failure yields what
 * could be read. Closes the database.
 */
export function rescueQueue(database: Oo1DatabaseLike): RescuedQueue {
  const db = new SqlDb(database);
  try {
    return readRescuedQueue(db);
  } finally {
    try {
      db.close();
    } catch {
      // The file is already known to be unreadable.
    }
  }
}

async function restoreOutbox(store: ILocalStore, items: OutboxItem[]): Promise<number> {
  let restored = 0;
  const held = new Set((await store.listOutbox()).map((entry) => entry.operationId));
  for (const item of items) {
    if (held.has(item.operationId)) continue;
    try {
      await store.enqueue(item);
      held.add(item.operationId);
      restored += 1;
    } catch (error) {
      if (isDuplicateOutboxError(error)) continue;
      console.warn("A rescued write could not be restored", error);
    }
  }
  return restored;
}

async function restoreRejected(store: ILocalStore, entries: RejectedItem[]): Promise<number> {
  let restored = 0;
  const held = new Set((await store.listRejected()).map((entry) => entry.operationId));
  for (const entry of entries) {
    if (held.has(entry.operationId)) continue;
    try {
      const { code, message, rejectedAt, ...item } = entry;
      await store.reject(item, code, message, rejectedAt);
      restored += 1;
    } catch (error) {
      console.warn("A rescued rejected write could not be restored", error);
    }
  }
  return restored;
}

async function restoreDocDrafts(store: ILocalStore, drafts: OfflineDocDraft[]): Promise<number> {
  let restored = 0;
  const held = new Set((await store.listOfflineDrafts()).map((draft) => draft.docId));
  for (const draft of drafts) {
    if (held.has(draft.docId)) continue;
    try {
      await store.putOfflineDraft(draft);
      held.add(draft.docId);
      restored += 1;
    } catch (error) {
      console.warn("A rescued doc draft could not be restored", error);
    }
  }
  return restored;
}

async function restoreNoteDrafts(store: ILocalStore, drafts: OfflineNoteDraft[]): Promise<number> {
  let restored = 0;
  const held = new Set((await store.listOfflineNoteDrafts()).map((draft) => draft.noteId));
  for (const draft of drafts) {
    if (held.has(draft.noteId)) continue;
    try {
      await store.putOfflineNoteDraft(draft);
      held.add(draft.noteId);
      restored += 1;
    } catch (error) {
      console.warn("A rescued note draft could not be restored", error);
    }
  }
  return restored;
}

/**
 * Writes rescued outbox items, rejected entries and offline drafts into `store`, skipping what it
 * already holds; an existing draft is never overwritten. A rejected write has no optimistic row to
 * bring: the engine reverted it already. Returns how many items were restored; an item that fails
 * to write is skipped, since the rest are still worth keeping.
 */
export async function restoreQueue(store: ILocalStore, rescued: RescuedQueue): Promise<number> {
  let restored = 0;
  restored += await restoreOutbox(store, rescued.outbox);
  restored += await restoreRejected(store, rescued.rejected);
  restored += await restoreDocDrafts(store, rescued.docDrafts ?? []);
  restored += await restoreNoteDrafts(store, rescued.noteDrafts ?? []);
  return restored;
}
