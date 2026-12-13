import type { ILocalStore, OutboxItem, RejectedItem } from "@rumik/domain/repositories";
import { enqueueOnce } from "./protocol";
import { SqlDb, type Oo1DatabaseLike } from "./sql-db";

/** The writes a replica still owes the server: the outbox and the rejected list. */
export type RescuedQueue = { outbox: OutboxItem[]; rejected: RejectedItem[] };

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

/** Reads every record `read` returns that parses; one bad record never costs the others. */
function readAll<T, R>(read: () => T[], map: (record: T) => R): R[] {
  let records: T[];
  try {
    records = read();
  } catch {
    return [];
  }
  const items: R[] = [];
  for (const record of records) {
    try {
      items.push(map(record));
    } catch {
      // A record that does not parse is lost; the rest are still worth keeping.
    }
  }
  return items;
}

/**
 * Best effort: reads the outbox and the rejected list out of a database that failed to open as a
 * replica (spec 5.2, `SQLITE_CORRUPT` / `SQLITE_NOTADB`), so a reset does not lose queued writes.
 * Each table is read on its own and any failure yields what could be read. Closes the database.
 */
export function rescueQueue(database: Oo1DatabaseLike): RescuedQueue {
  const db = new SqlDb(database);
  try {
    return {
      outbox: readAll(
        () => db.all<QueueRecord>(`SELECT ${COLUMNS} FROM outbox ORDER BY created_at, rowid`),
        itemOf,
      ),
      rejected: readAll(
        () =>
          db.all<RejectedRecord>(
            `SELECT ${COLUMNS}, code, message, rejected_at FROM rejected_outbox ORDER BY rowid`,
          ),
        (record) => ({
          ...itemOf(record),
          code: record.code,
          message: record.message,
          rejectedAt: Number(record.rejected_at),
        }),
      ),
    };
  } finally {
    try {
      db.close();
    } catch {
      // The file is already known to be unreadable.
    }
  }
}

/**
 * Writes rescued items into `store`, skipping what it already holds. A rejected write has no
 * optimistic row to bring: the engine reverted it already. Returns how many items were restored;
 * an item that fails to write is skipped, since the rest are still worth keeping.
 */
export async function restoreQueue(store: ILocalStore, rescued: RescuedQueue): Promise<number> {
  let restored = 0;
  for (const item of rescued.outbox) {
    try {
      const before = (await store.listOutbox()).length;
      await enqueueOnce(store, item);
      if ((await store.listOutbox()).length > before) restored += 1;
    } catch (error) {
      console.warn("A rescued write could not be restored", error);
    }
  }
  const held = new Set((await store.listRejected()).map((entry) => entry.operationId));
  for (const entry of rescued.rejected) {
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
