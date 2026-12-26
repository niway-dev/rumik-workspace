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
import { BODY_LRU_SQL, migrate, readUserVersion, refuseNewer } from "./migrations";
import { readRescuedQueue, type RescuedQueue } from "./rescue";
import { isSqliteFull, SqlDb, type Oo1DatabaseLike, type SqlValue } from "./sql-db";

const SEARCH_LIMIT = 50;
/**
 * Adds to a search the issues whose `<issuePrefix>-<number>` key starts with the bound,
 * lowercased query; no workspace row or no prefix adds none. `instr`, not `LIKE`, so `%` and
 * `_` are plain text, and the cast keeps a `12.0` number as `12`. The desktop store runs the
 * same statement.
 */
const ISSUE_KEY_IDS_SQL = `UNION ALL
  SELECT i.id FROM rows w CROSS JOIN rows i
  WHERE w.tbl = 'workspaces' AND w.scope_key = 'ws'
    AND json_extract(w.data, '$.issuePrefix') <> ''
    AND i.tbl = 'issues' AND json_type(i.data, '$.number') IN ('integer', 'real')
    AND instr(lower(json_extract(w.data, '$.issuePrefix') || '-' ||
                    CAST(json_extract(i.data, '$.number') AS INTEGER)), ?) = 1`;
const MAX_SAFE_INTEGER = Number.MAX_SAFE_INTEGER;

/** Default cap on cached bodies: how many, and their JSON size together. */
export const DEFAULT_MAX_BODIES = 100;
export const DEFAULT_MAX_BODY_BYTES = 20 * 1024 * 1024;

export type SqliteReplicaCoreOptions = {
  /** Clock for `body_lru` timestamps. Default `Date.now`. */
  now?: () => number;
  /** Most cached bodies kept. Default {@link DEFAULT_MAX_BODIES}. */
  maxBodies?: number;
  /** Most JSON bytes of cached bodies kept. Default {@link DEFAULT_MAX_BODY_BYTES}. */
  maxBodyBytes?: number;
};

/** What the durability pragmas read back as; Layer 1 measured these on OPFS. */
export type ReplicaPragmas = {
  journalMode: string;
  synchronous: number;
  autoVacuum: number;
  userVersion: number;
};

type RowRecord = {
  tbl: string;
  id: string;
  scope_key: string;
  rev: number;
  data: string;
};

type OutboxRecord = {
  operation_id: string;
  fn: string;
  args: string;
  scope_key: string;
  created_at: number;
  attempts: number;
};

type RejectedRecord = OutboxRecord & { code: string; message: string; rejected_at: number };

/** The FTS table that indexes the titles of a synced table that is searchable. */
function searchTableOf(table: "issues" | "docs"): "issue_search" | "doc_search" {
  return table === "issues" ? "issue_search" : "doc_search";
}

function requireInt(value: number, what: string): number {
  if (!Number.isInteger(value) || value < 0 || value > MAX_SAFE_INTEGER) {
    throw new Error(`${what} must be an integer of 0 or more`);
  }
  return value;
}

function toRow(record: RowRecord): LocalRow {
  return {
    table: record.tbl,
    id: record.id,
    scopeKey: record.scope_key,
    rev: Number(record.rev),
    data: JSON.parse(record.data) as Record<string, unknown>,
  };
}

function toOutboxItem(record: OutboxRecord): OutboxItem {
  return {
    operationId: record.operation_id,
    fn: record.fn,
    args: JSON.parse(record.args) as Record<string, unknown>,
    scopeKey: record.scope_key,
    createdAt: Number(record.created_at),
    attempts: Number(record.attempts),
  };
}

type DraftRecord = {
  doc_id: string;
  scope_key: string;
  base_body_rev: number;
  base_content_json: string;
  draft_content_json: string;
  updated_at: number;
};

const DRAFT_COLUMNS =
  "doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at";

function toDraft(record: DraftRecord): OfflineDocDraft {
  return {
    docId: record.doc_id,
    scopeKey: record.scope_key,
    baseBodyRev: Number(record.base_body_rev),
    baseContent: JSON.parse(record.base_content_json) as unknown,
    draftContent: JSON.parse(record.draft_content_json) as unknown,
    updatedAt: Number(record.updated_at),
  };
}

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

function toNoteDraft(record: NoteDraftRecord): OfflineNoteDraft {
  return {
    noteId: record.note_id,
    scopeKey: record.scope_key,
    baseBodyRev: Number(record.base_body_rev),
    baseContent: JSON.parse(record.base_content) as unknown,
    draftContent: JSON.parse(record.draft_content) as unknown,
    updatedAt: Number(record.updated_at),
  };
}

/** Validates and serializes the columns the doc and note draft tables share. */
function prepareDraft(draft: OfflineDocDraft | OfflineNoteDraft): {
  updatedAt: number;
  baseBodyRev: number;
  baseContent: string;
  draftContent: string;
} {
  return {
    updatedAt: requireInt(draft.updatedAt, "updatedAt"),
    baseBodyRev: requireInt(draft.baseBodyRev, "baseBodyRev"),
    baseContent: JSON.stringify(draft.baseContent),
    draftContent: JSON.stringify(draft.draftContent),
  };
}

const ROW_COLUMNS = "tbl, id, scope_key, rev, data";
/** Keys per `getRows` statement, far under SQLite's bound-variable limit. */
const GET_ROWS_CHUNK = 200;

function rowKey(table: string, id: string): string {
  return `${table}\u0000${id}`;
}
const OUTBOX_COLUMNS = "operation_id, fn, args, scope_key, created_at, attempts";

/**
 * The web's `ILocalStore` over an open SQLite database (`@sqlite.org/sqlite-wasm`: the OPFS pool
 * in a worker, `:memory:` in a test). It runs the shared replica v1 DDL, so the desktop's
 * `ReplicaStore` and this class keep one schema.
 *
 * Every method is one synchronous transaction behind a promise, so calls never interleave.
 * Bodies are cached under a bounded LRU: see {@link SqliteReplicaCore.evictBodies}.
 */
export class SqliteReplicaCore implements ILocalStore {
  private readonly now: () => number;
  private readonly maxBodies: number;
  private readonly maxBodyBytes: number;
  /**
   * Bodies read since the last write, by last-read time. `getRow` only fills this map: a write
   * (or an emitted change) inside a read would make a hook that reads a body loop forever. The
   * times reach `body_lru` inside the next write transaction.
   */
  private readonly touched = new Map<string, number>();
  /** Names this open store, so a token of an earlier session or another tab's store never matches. */
  private readonly instanceId = crypto.randomUUID();
  /**
   * Bumped after every committed write that changes `rows`. `getRows` hands it out as a token and
   * `applyBatchChecked` commits only while it is unchanged. In memory on purpose: one worker owns
   * the connection, and a new one starts under a new `instanceId`.
   */
  private rowVersion = 0;

  private constructor(
    private readonly db: SqlDb,
    options: SqliteReplicaCoreOptions,
  ) {
    this.now = options.now ?? Date.now;
    this.maxBodies = options.maxBodies ?? DEFAULT_MAX_BODIES;
    this.maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  }

  /**
   * Opens the store on `database`: refuses a newer file before touching anything, sets the
   * durability pragmas, then migrates. A {@link NewerSchemaError} closes the database and leaves
   * the file as it was; a file that is not a database throws {@link CorruptReplicaError}.
   */
  static open(
    database: Oo1DatabaseLike,
    options: SqliteReplicaCoreOptions = {},
  ): SqliteReplicaCore {
    const db = new SqlDb(database);
    try {
      refuseNewer(db);
      // `auto_vacuum` only takes effect before the first table exists, so it comes first. Freed
      // pages (dropped bodies) can then be given back with `incremental_vacuum` without a 2x copy.
      db.exec("PRAGMA auto_vacuum = INCREMENTAL");
      db.exec("PRAGMA journal_mode = TRUNCATE");
      db.exec("PRAGMA synchronous = FULL");
      db.exec("PRAGMA foreign_keys = ON");
      migrate(db);
      db.exec(BODY_LRU_SQL);
    } catch (error) {
      try {
        db.close();
      } catch {
        // Closing a database that failed to open can fail too; the first error is the one to report.
      }
      throw error;
    }
    return new SqliteReplicaCore(db, options);
  }

  /** The durability pragmas as the database reports them. */
  pragmas(): ReplicaPragmas {
    return {
      journalMode: String(
        this.db.one<{ journal_mode: string }>("PRAGMA journal_mode")?.journal_mode,
      ),
      synchronous: Number(this.db.one<{ synchronous: number }>("PRAGMA synchronous")?.synchronous),
      autoVacuum: Number(this.db.one<{ auto_vacuum: number }>("PRAGMA auto_vacuum")?.auto_vacuum),
      userVersion: readUserVersion(this.db),
    };
  }

  /** Closes the database. */
  close(): void {
    this.db.close();
  }

  /** Reads the outbox, rejected list and drafts without closing the open database. */
  rescueQueue(): RescuedQueue {
    return readRescuedQueue(this.db);
  }

  async getAccessState(): Promise<AccessState | null> {
    const record = this.db.one<{ access_version: number; scopes: string }>(
      "SELECT access_version, scopes FROM access_state WHERE singleton = 1",
    );
    if (record === undefined) return null;
    return {
      accessVersion: Number(record.access_version),
      scopes: JSON.parse(record.scopes) as string[],
    };
  }

  async setAccessState(state: AccessState): Promise<void> {
    const accessVersion = requireInt(state.accessVersion, "accessVersion");
    this.writeWithBodyRelief(() => {
      this.db.run(
        "INSERT OR REPLACE INTO access_state (singleton, access_version, scopes) VALUES (1, ?, ?)",
        [accessVersion, JSON.stringify(state.scopes)],
      );
    });
  }

  async getCursors(): Promise<Record<string, number>> {
    const cursors: Record<string, number> = {};
    for (const record of this.db.all<{ scope_key: string; last_seq: number }>(
      "SELECT scope_key, last_seq FROM sync_cursors ORDER BY scope_key",
    )) {
      cursors[record.scope_key] = Number(record.last_seq);
    }
    return cursors;
  }

  async applyBatch(batch: LocalBatch): Promise<void> {
    this.applyNow(batch);
  }

  async applyBatchChecked(batch: LocalBatch, token: RowToken): Promise<{ committed: boolean }> {
    // Checked once, before the write: a `SQLITE_FULL` retry inside it drops bodies and moves the
    // version, and must not fail the token of its own batch. Calls never interleave, so nothing
    // can change `rows` between this check and the commit.
    if (token !== this.currentToken()) return { committed: false };
    this.applyNow(batch);
    return { committed: true };
  }

  async getRows(keys: RowKey[]): Promise<{ rows: (LocalRow | null)[]; token: RowToken }> {
    const found = new Map<string, LocalRow>();
    for (let start = 0; start < keys.length; start += GET_ROWS_CHUNK) {
      const chunk = keys.slice(start, start + GET_ROWS_CHUNK);
      const records = this.db.all<RowRecord>(
        `SELECT ${ROW_COLUMNS} FROM rows WHERE (tbl, id) IN (VALUES ${chunk.map(() => "(?, ?)").join(", ")})`,
        chunk.flatMap(({ table, id }) => [table, id]),
      );
      for (const record of records) found.set(rowKey(record.tbl, record.id), toRow(record));
    }
    // A pure read: unlike `getRow` it does not note a body read, because the engine reads rows to
    // fold feed operations, not because a person opened them.
    return {
      rows: keys.map(({ table, id }) => found.get(rowKey(table, id)) ?? null),
      token: this.currentToken(),
    };
  }

  private currentToken(): RowToken {
    return `${this.instanceId}:${this.rowVersion}`;
  }

  private applyNow(batch: LocalBatch): void {
    // Validate everything first, so a bad batch never opens a transaction.
    const cursors = [
      ...(batch.cursors ?? []),
      ...(batch.cursor === undefined ? [] : [batch.cursor]),
    ].map((cursor) => ({ scopeKey: cursor.scopeKey, seq: requireInt(cursor.seq, "A cursor seq") }));
    for (const row of batch.upserts) this.validateRow(row);
    const heads = (batch.childHeads ?? []).map((head) => ({
      head,
      headRev: requireInt(head.headRev, "A child head"),
    }));

    this.writeWithBodyRelief(() => {
      const protectedBodies = new Set<string>();
      const bodyRows = [];
      // Notes are written before bodies so a body cached in the same batch finds its note row.
      for (const row of batch.upserts) {
        if (row.table === "bodies") bodyRows.push(row);
        else this.upsertRow(row);
      }
      for (const row of bodyRows) {
        this.upsertRow(row);
        protectedBodies.add(row.id);
      }
      for (const { table, id } of batch.deletes) this.deleteRow(table, id);
      for (const { scopeKey, seq } of cursors) {
        this.db.run(
          `INSERT INTO sync_cursors (scope_key, last_seq) VALUES (?, ?)
           ON CONFLICT(scope_key) DO UPDATE SET last_seq = excluded.last_seq`,
          [scopeKey, seq],
        );
      }
      for (const rootId of batch.childHeadDeletes ?? []) {
        this.db.run("DELETE FROM child_heads WHERE root_id = ?", [rootId]);
      }
      for (const { head, headRev } of heads) {
        this.db.run(
          `INSERT INTO child_heads (root_id, child, head_rev, scope_key) VALUES (?, ?, ?, ?)
           ON CONFLICT(root_id, child) DO UPDATE SET
             head_rev = excluded.head_rev, scope_key = excluded.scope_key`,
          [head.rootId, head.child, headRev, head.scopeKey],
        );
      }
      for (const entry of batch.hydrate ?? []) {
        this.db.run(
          "INSERT OR REPLACE INTO pending_hydration (root_kind, root_id, scope_key) VALUES (?, ?, ?)",
          [entry.rootKind, entry.rootId, entry.scopeKey],
        );
      }
      for (const entry of batch.hydrated ?? []) {
        this.db.run("DELETE FROM pending_hydration WHERE root_kind = ? AND root_id = ?", [
          entry.rootKind,
          entry.rootId,
        ]);
      }
      if (protectedBodies.size > 0) this.evictBodies(protectedBodies);
    });
    if (batch.upserts.length > 0 || batch.deletes.length > 0) this.rowVersion += 1;
  }

  async purgeScope(scopeKey: string, rejectedAt: number): Promise<void> {
    requireInt(rejectedAt, "rejectedAt");
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT OR REPLACE INTO rejected_outbox
           (operation_id, fn, args, scope_key, created_at, attempts, code, message, rejected_at)
         SELECT operation_id, fn, args, scope_key, created_at, attempts, 'ACCESS_LOST', ?, ?
         FROM outbox WHERE scope_key = ? ORDER BY created_at, rowid`,
        [ACCESS_LOST_MESSAGE, rejectedAt, scopeKey],
      );
      for (const sql of [
        "DELETE FROM outbox WHERE scope_key = ?",
        "DELETE FROM rows WHERE scope_key = ?",
        `DELETE FROM issue_search_ids WHERE rowid IN
           (SELECT rowid FROM issue_search WHERE scope_key = ?)`,
        "DELETE FROM issue_search WHERE scope_key = ?",
        `DELETE FROM doc_search_ids WHERE rowid IN
           (SELECT rowid FROM doc_search WHERE scope_key = ?)`,
        "DELETE FROM doc_search WHERE scope_key = ?",
        `DELETE FROM note_search_ids WHERE rowid IN
           (SELECT rowid FROM note_search WHERE scope_key = ?)`,
        "DELETE FROM note_search WHERE scope_key = ?",
        "DELETE FROM sync_cursors WHERE scope_key = ?",
        "DELETE FROM pending_hydration WHERE scope_key = ?",
        "DELETE FROM child_heads WHERE scope_key = ?",
        "DELETE FROM body_lru WHERE scope_key = ?",
        "DELETE FROM mirror_manifest WHERE scope_key = ?",
        // Deliberately absent: `offline_note_drafts` (like `offline_doc_drafts`, the app exports a
        // draft first and only then deletes it) and `local_note_audio` (Desktop-only; the audio
        // layer retires its rows with the files under `note-audio/<profileKey>/`).
      ]) {
        this.db.run(sql, [scopeKey]);
      }
      const access = this.db.one<{ scopes: string }>(
        "SELECT scopes FROM access_state WHERE singleton = 1",
      );
      if (access !== undefined) {
        const scopes = (JSON.parse(access.scopes) as string[]).filter(
          (scope) => scope !== scopeKey,
        );
        this.db.run("UPDATE access_state SET scopes = ? WHERE singleton = 1", [
          JSON.stringify(scopes),
        ]);
      }
    });
    this.rowVersion += 1;
  }

  async getChildHead(rootId: string, child: "body" | "comments"): Promise<number | null> {
    const record = this.db.one<{ head_rev: number }>(
      "SELECT head_rev FROM child_heads WHERE root_id = ? AND child = ?",
      [rootId, child],
    );
    return record === undefined ? null : Number(record.head_rev);
  }

  /**
   * Issues with a `body` child head and no `bodies` row, in the order of {@link searchIssues}
   * (archived ones included), for the body prefetch.
   */
  async listBodiesToPrefetch(limit: number): Promise<string[]> {
    return this.db
      .all<{ id: string }>(
        `SELECT r.id FROM rows r
         JOIN child_heads h ON h.root_id = r.id AND h.child = 'body'
         WHERE r.tbl = 'issues'
           AND NOT EXISTS (SELECT 1 FROM rows b WHERE b.tbl = 'bodies' AND b.id = r.id)
         ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                       THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                  r.id ASC LIMIT ?`,
        [limit],
      )
      .map((record) => record.id);
  }

  /**
   * A read. It never writes and never emits a change: a body hit only notes the time in memory
   * (see `touched`), because a hook that reads a body would otherwise loop on its own write.
   */
  async getRow(table: string, id: string): Promise<LocalRow | null> {
    const record = this.db.one<RowRecord>(
      `SELECT ${ROW_COLUMNS} FROM rows WHERE tbl = ? AND id = ?`,
      [table, id],
    );
    if (record === undefined) return null;
    if (table === "bodies") this.touched.set(id, this.now());
    return toRow(record);
  }

  async listRows(table: string, filter?: { scopeKey?: string }): Promise<LocalRow[]> {
    const scopeKey = filter?.scopeKey;
    const records =
      scopeKey === undefined
        ? this.db.all<RowRecord>(`SELECT ${ROW_COLUMNS} FROM rows WHERE tbl = ?`, [table])
        : this.db.all<RowRecord>(
            `SELECT ${ROW_COLUMNS} FROM rows WHERE tbl = ? AND scope_key = ?`,
            [table, scopeKey],
          );
    return records.map(toRow);
  }

  /**
   * Issues whose title has every query word as a prefix of one of its words, or whose
   * `<issuePrefix>-<number>` key starts with the whole query (any case), not archived, newest
   * first, at most 50. The same query as the desktop; the body column is never indexed on the
   * web, so it never matches.
   */
  async searchIssues(text: string): Promise<LocalRow[]> {
    const words = titleWords(text);
    if (words.length === 0) return [];
    const query = words.map((word) => `title:"${word.replaceAll('"', '""')}"*`).join(" AND ");
    const key = text.trim().toLowerCase();
    return this.db
      .all<RowRecord>(
        `SELECT r.tbl, r.id, r.scope_key, r.rev, r.data FROM rows r
         WHERE r.tbl = 'issues'
           AND r.id IN (SELECT id FROM issue_search WHERE issue_search MATCH ? ${ISSUE_KEY_IDS_SQL})
           AND json_extract(r.data, '$.archivedAt') IS NULL
         ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                       THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                  r.id ASC LIMIT ?`,
        [query, key, SEARCH_LIMIT],
      )
      .map(toRow);
  }

  /**
   * Docs whose title has every query word as a prefix of one of its words, not archived,
   * newest first, at most 50. Same query shape as {@link searchIssues}, over `doc_search`.
   */
  async searchDocs(text: string): Promise<LocalRow[]> {
    const words = titleWords(text);
    if (words.length === 0) return [];
    const query = words.map((word) => `title:"${word.replaceAll('"', '""')}"*`).join(" AND ");
    return this.db
      .all<RowRecord>(
        `SELECT r.tbl, r.id, r.scope_key, r.rev, r.data FROM rows r
         WHERE r.tbl = 'docs'
           AND r.id IN (SELECT id FROM doc_search WHERE doc_search MATCH ?)
           AND json_extract(r.data, '$.archivedAt') IS NULL
         ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                       THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                  r.id ASC LIMIT ?`,
        [query, SEARCH_LIMIT],
      )
      .map(toRow);
  }

  /**
   * Notes whose title, excerpt or cached body has every query word as a prefix of one of its
   * words, not archived, newest first, at most 50. The `notes` twin of {@link searchDocs}; the
   * column filter is dropped because `id` and `scope_key` are UNINDEXED.
   */
  async searchNotes(text: string): Promise<LocalRow[]> {
    const words = titleWords(text);
    if (words.length === 0) return [];
    const query = words.map((word) => `"${word.replaceAll('"', '""')}"*`).join(" AND ");
    return this.db
      .all<RowRecord>(
        `SELECT r.tbl, r.id, r.scope_key, r.rev, r.data FROM rows r
         WHERE r.tbl = 'notes'
           AND r.id IN (SELECT id FROM note_search WHERE note_search MATCH ?)
           AND json_extract(r.data, '$.archivedAt') IS NULL
         ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                       THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                  r.id ASC LIMIT ?`,
        [query, SEARCH_LIMIT],
      )
      .map(toRow);
  }

  async enqueue(item: OutboxItem, optimistic?: OptimisticRows): Promise<void> {
    const createdAt = requireInt(item.createdAt, "createdAt");
    const attempts = requireInt(item.attempts, "attempts");
    const rows = optimisticRowList(optimistic);
    for (const row of rows) this.validateRow(row);
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT INTO outbox (operation_id, fn, args, scope_key, created_at, attempts)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [item.operationId, item.fn, JSON.stringify(item.args), item.scopeKey, createdAt, attempts],
      );
      for (const row of rows) this.upsertRow(row);
      const bodies = rows.filter((row) => row.table === "bodies").map((row) => row.id);
      if (bodies.length > 0) this.evictBodies(new Set(bodies));
    });
    if (rows.length > 0) this.rowVersion += 1;
  }

  async listOutbox(): Promise<OutboxItem[]> {
    return this.db
      .all<OutboxRecord>(`SELECT ${OUTBOX_COLUMNS} FROM outbox ORDER BY created_at, rowid`)
      .map(toOutboxItem);
  }

  async removeOutbox(operationId: string): Promise<void> {
    this.db.run("DELETE FROM outbox WHERE operation_id = ?", [operationId]);
  }

  async bumpAttempts(operationId: string): Promise<number> {
    return this.writeWithBodyRelief(() => {
      const record = this.db.one<{ attempts: number }>(
        "UPDATE outbox SET attempts = attempts + 1 WHERE operation_id = ? RETURNING attempts",
        [operationId],
      );
      if (record === undefined) throw new Error(`No outbox item ${operationId}`);
      return Number(record.attempts);
    });
  }

  async reject(item: OutboxItem, code: string, message: string, rejectedAt: number): Promise<void> {
    const createdAt = requireInt(item.createdAt, "createdAt");
    const attempts = requireInt(item.attempts, "attempts");
    requireInt(rejectedAt, "rejectedAt");
    this.writeWithBodyRelief(() => {
      this.db.run("DELETE FROM outbox WHERE operation_id = ?", [item.operationId]);
      this.db.run(
        `INSERT OR REPLACE INTO rejected_outbox
           (operation_id, fn, args, scope_key, created_at, attempts, code, message, rejected_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          item.operationId,
          item.fn,
          JSON.stringify(item.args),
          item.scopeKey,
          createdAt,
          attempts,
          code,
          message,
          rejectedAt,
        ],
      );
    });
  }

  async listRejected(): Promise<RejectedItem[]> {
    return this.db
      .all<RejectedRecord>(
        `SELECT ${OUTBOX_COLUMNS}, code, message, rejected_at FROM rejected_outbox ORDER BY rowid`,
      )
      .map((record) => ({
        ...toOutboxItem(record),
        code: record.code,
        message: record.message,
        rejectedAt: Number(record.rejected_at),
      }));
  }

  async countQueues(): Promise<{ outbox: number; rejected: number }> {
    const record = this.db.one<{ outbox: number; rejected: number }>(
      `SELECT (SELECT count(*) FROM outbox) AS outbox,
              (SELECT count(*) FROM rejected_outbox) AS rejected`,
    );
    return { outbox: Number(record?.outbox ?? 0), rejected: Number(record?.rejected ?? 0) };
  }

  async dismissRejected(operationId: string): Promise<void> {
    this.db.run("DELETE FROM rejected_outbox WHERE operation_id = ?", [operationId]);
  }

  async listPendingHydration(): Promise<{ rootKind: string; rootId: string }[]> {
    return this.db
      .all<{
        root_kind: string;
        root_id: string;
      }>("SELECT root_kind, root_id FROM pending_hydration ORDER BY rowid")
      .map((record) => ({ rootKind: record.root_kind, rootId: record.root_id }));
  }

  async putOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    const { updatedAt, baseBodyRev, baseContent, draftContent } = prepareDraft(draft);
    // The first put fixes scope and base; a later one only replaces the draft and its time.
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT INTO offline_doc_drafts
           (doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (doc_id) DO UPDATE SET
           draft_content_json = excluded.draft_content_json, updated_at = excluded.updated_at`,
        [draft.docId, draft.scopeKey, baseBodyRev, baseContent, draftContent, updatedAt],
      );
    });
  }

  /**
   * Replaces every column of the persisted doc draft in one atomic statement. A failed insert
   * rolls the replacement back, so the draft already stored is never deleted first.
   */
  async replaceOfflineDraft(draft: OfflineDocDraft): Promise<void> {
    const { updatedAt, baseBodyRev, baseContent, draftContent } = prepareDraft(draft);
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT OR REPLACE INTO offline_doc_drafts
           (doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [draft.docId, draft.scopeKey, baseBodyRev, baseContent, draftContent, updatedAt],
      );
    });
  }

  async rebaseOfflineDraft(docId: string, baseContent: unknown): Promise<void> {
    this.writeWithBodyRelief(() => {
      this.db.run("UPDATE offline_doc_drafts SET base_content_json = ? WHERE doc_id = ?", [
        JSON.stringify(baseContent),
        docId,
      ]);
    });
  }

  async getOfflineDraft(docId: string): Promise<OfflineDocDraft | null> {
    const record = this.db.one<DraftRecord>(
      `SELECT ${DRAFT_COLUMNS} FROM offline_doc_drafts WHERE doc_id = ?`,
      [docId],
    );
    return record === undefined ? null : toDraft(record);
  }

  async listOfflineDrafts(filter?: { scopeKey?: string }): Promise<OfflineDocDraft[]> {
    const records =
      filter?.scopeKey === undefined
        ? this.db.all<DraftRecord>(
            `SELECT ${DRAFT_COLUMNS} FROM offline_doc_drafts ORDER BY updated_at, doc_id`,
          )
        : this.db.all<DraftRecord>(
            `SELECT ${DRAFT_COLUMNS} FROM offline_doc_drafts WHERE scope_key = ?
             ORDER BY updated_at, doc_id`,
            [filter.scopeKey],
          );
    return records.map(toDraft);
  }

  async deleteOfflineDraft(docId: string): Promise<void> {
    this.write(() => this.db.run("DELETE FROM offline_doc_drafts WHERE doc_id = ?", [docId]));
  }

  async putOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    const { updatedAt, baseBodyRev, baseContent, draftContent } = prepareDraft(draft);
    // The first put fixes scope and base; a later one only replaces the draft and its time.
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT INTO offline_note_drafts
           (note_id, scope_key, base_body_rev, base_content, draft_content, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (note_id) DO UPDATE SET
           draft_content = excluded.draft_content, updated_at = excluded.updated_at`,
        [draft.noteId, draft.scopeKey, baseBodyRev, baseContent, draftContent, updatedAt],
      );
    });
  }

  /**
   * Replaces every column of the persisted note draft in one atomic statement. A failed insert
   * rolls the replacement back, so the draft already stored is never deleted first.
   */
  async replaceOfflineNoteDraft(draft: OfflineNoteDraft): Promise<void> {
    const { updatedAt, baseBodyRev, baseContent, draftContent } = prepareDraft(draft);
    this.writeWithBodyRelief(() => {
      this.db.run(
        `INSERT OR REPLACE INTO offline_note_drafts
           (note_id, scope_key, base_body_rev, base_content, draft_content, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [draft.noteId, draft.scopeKey, baseBodyRev, baseContent, draftContent, updatedAt],
      );
    });
  }

  async rebaseOfflineNoteDraft(noteId: string, baseContent: unknown): Promise<void> {
    this.writeWithBodyRelief(() => {
      this.db.run("UPDATE offline_note_drafts SET base_content = ? WHERE note_id = ?", [
        JSON.stringify(baseContent),
        noteId,
      ]);
    });
  }

  async getOfflineNoteDraft(noteId: string): Promise<OfflineNoteDraft | null> {
    const record = this.db.one<NoteDraftRecord>(
      `SELECT ${NOTE_DRAFT_COLUMNS} FROM offline_note_drafts WHERE note_id = ?`,
      [noteId],
    );
    return record === undefined ? null : toNoteDraft(record);
  }

  async listOfflineNoteDrafts(filter?: { scopeKey?: string }): Promise<OfflineNoteDraft[]> {
    const records =
      filter?.scopeKey === undefined
        ? this.db.all<NoteDraftRecord>(
            `SELECT ${NOTE_DRAFT_COLUMNS} FROM offline_note_drafts ORDER BY updated_at, note_id`,
          )
        : this.db.all<NoteDraftRecord>(
            `SELECT ${NOTE_DRAFT_COLUMNS} FROM offline_note_drafts WHERE scope_key = ?
             ORDER BY updated_at, note_id`,
            [filter.scopeKey],
          );
    return records.map(toNoteDraft);
  }

  async deleteOfflineNoteDraft(noteId: string): Promise<void> {
    this.write(() => this.db.run("DELETE FROM offline_note_drafts WHERE note_id = ?", [noteId]));
  }

  async clear(): Promise<void> {
    this.write(() => {
      for (const table of [
        "rows",
        "sync_cursors",
        "access_state",
        "outbox",
        "rejected_outbox",
        "pending_hydration",
        "child_heads",
        "issue_search",
        "issue_search_ids",
        "doc_search",
        "doc_search_ids",
        "offline_doc_drafts",
        "note_search",
        "note_search_ids",
        "offline_note_drafts",
        "local_note_audio",
        "mirror_manifest",
        "body_lru",
      ]) {
        this.db.exec(`DELETE FROM ${table}`);
      }
    });
    this.touched.clear();
    this.rowVersion += 1;
  }

  /**
   * Writes the times of the bodies read since the last write, without emitting a change. The
   * leader worker calls it when it is about to go idle or close; any write does the same on its
   * own, so this is only for a session that read bodies and then wrote nothing.
   */
  async flushBodyAccess(): Promise<void> {
    if (this.touched.size === 0) return;
    this.write(() => undefined);
  }

  /**
   * Drops every cached body and gives the freed pages back. The recovery for `SQLITE_FULL`:
   * `child_heads` stay, so `openBody` fetches a dropped body again online and fails `OFFLINE`
   * (never an empty editor) offline.
   */
  async dropCachedBodies(): Promise<void> {
    this.dropBodies();
  }

  // --- internals -----------------------------------------------------------------------------

  private validateRow(row: LocalRow): void {
    if (!row.table || !row.id) throw new Error("A row needs a table and an id");
    requireInt(row.rev, "rev");
    if (
      row.table === "bodies" &&
      typeof row.data.rootId === "string" &&
      row.data.rootId !== row.id
    ) {
      throw new Error("A body row's rootId must match its id");
    }
  }

  /** One write transaction; the cached read times join it first. */
  private write<T>(fn: () => T): T {
    const result = this.db.transaction(() => {
      this.flushTouched();
      return fn();
    });
    this.touched.clear();
    return result;
  }

  /**
   * {@link write}, and on `SQLITE_FULL` once more after the cached bodies are dropped: they are
   * the one thing the device can refetch, so they go before a write is lost.
   */
  private writeWithBodyRelief<T>(fn: () => T): T {
    try {
      return this.write(fn);
    } catch (error) {
      if (!isSqliteFull(error)) throw error;
      this.dropBodies();
      return this.write(fn);
    }
  }

  private flushTouched(): void {
    for (const [id, at] of this.touched) {
      this.db.run(
        "UPDATE body_lru SET last_accessed_at = ? WHERE id = ? AND last_accessed_at < ?",
        [at, id, at],
      );
    }
  }

  private dropBodies(): void {
    this.db.transaction(() => {
      const noteIds = this.db.all<{ id: string }>(
        `SELECT id FROM note_search WHERE body != '' ORDER BY id`,
      );
      this.db.exec("DELETE FROM rows WHERE tbl = 'bodies'");
      this.db.exec("DELETE FROM body_lru");
      for (const note of noteIds) this.clearNoteSearchBody(note.id);
    });
    this.touched.clear();
    this.rowVersion += 1;
    // Gives the freed pages back to the file (`auto_vacuum = INCREMENTAL`). Not in a transaction.
    this.db.exec("PRAGMA incremental_vacuum");
  }

  /** Writes one `rows` row and keeps the title index and `body_lru` in step. */
  private upsertRow(row: LocalRow): void {
    this.db.run(
      `INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(tbl, id) DO UPDATE SET
         scope_key = excluded.scope_key, rev = excluded.rev, data = excluded.data`,
      [row.table, row.id, row.scopeKey, row.rev, JSON.stringify(row.data)],
    );
    if (row.table === "issues" || row.table === "docs") {
      const title = typeof row.data.title === "string" ? titleWords(row.data.title).join(" ") : "";
      this.putSearchRow(searchTableOf(row.table), row.id, row.scopeKey, title);
    } else if (row.table === "notes") {
      this.putNoteSearchRow(row);
    } else if (row.table === "bodies") {
      this.db.run(
        `INSERT OR REPLACE INTO body_lru (id, scope_key, last_accessed_at, byte_size)
         SELECT id, scope_key, ?, length(CAST(data AS BLOB)) FROM rows
         WHERE tbl = 'bodies' AND id = ?`,
        [this.now(), row.id],
      );
      // A cached note body feeds `note_search` through its plain text; other bodies only
      // populate the LRU (issues index their body in the same `bodies` table via `issue_search`,
      // which the web has never indexed).
      const note = this.db.one<{ scope_key: string }>(
        "SELECT scope_key FROM rows WHERE tbl = 'notes' AND id = ?",
        [row.id],
      );
      if (note !== undefined) {
        this.putNoteSearchBody(row.id, note.scope_key, plainTextOf(row.data.content));
      }
    }
  }

  private deleteRow(table: string, id: string): void {
    this.db.run("DELETE FROM rows WHERE tbl = ? AND id = ?", [table, id]);
    if (table === "issues" || table === "docs") {
      const search = searchTableOf(table);
      const ids = this.db.one<{ rowid: number }>(`SELECT rowid FROM ${search}_ids WHERE id = ?`, [
        id,
      ]);
      if (ids !== undefined) this.db.run(`DELETE FROM ${search} WHERE rowid = ?`, [ids.rowid]);
      this.db.run(`DELETE FROM ${search}_ids WHERE id = ?`, [id]);
    } else if (table === "notes") {
      const ids = this.db.one<{ rowid: number }>("SELECT rowid FROM note_search_ids WHERE id = ?", [
        id,
      ]);
      if (ids !== undefined) this.db.run("DELETE FROM note_search WHERE rowid = ?", [ids.rowid]);
      this.db.run("DELETE FROM note_search_ids WHERE id = ?", [id]);
    } else if (table === "bodies") {
      this.clearNoteSearchBody(id);
      this.db.run("DELETE FROM body_lru WHERE id = ?", [id]);
    }
  }

  /**
   * The search row of a note: its folded title and excerpt under the rowid `note_search_ids`
   * gives it. `body` is kept as it is (empty until a body is cached and indexed), so a metadata
   * update never wipes it.
   */
  private putNoteSearchRow(row: LocalRow): void {
    const fold = (value: unknown): string =>
      typeof value === "string" ? titleWords(value).join(" ") : "";
    this.db.run("INSERT OR IGNORE INTO note_search_ids (id) VALUES (?)", [row.id]);
    const ids = this.db.one<{ rowid: number }>("SELECT rowid FROM note_search_ids WHERE id = ?", [
      row.id,
    ]);
    if (ids === undefined) throw new Error(`No search row id for ${row.id}`);
    const previous = this.db.one<{ body: string; scope_key: string }>(
      "SELECT body, scope_key FROM note_search WHERE rowid = ?",
      [ids.rowid],
    );
    this.db.run("DELETE FROM note_search WHERE rowid = ?", [ids.rowid]);
    this.db.run(
      `INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        ids.rowid,
        row.id,
        row.scopeKey,
        fold(row.data.title),
        fold(row.data.excerpt),
        previous?.body ?? "",
      ],
    );
  }

  /** Replaces only the cached body text of a note's search row, keeping title and excerpt. */
  private putNoteSearchBody(id: string, scopeKey: string, text: string): void {
    const existing = this.db.one<{
      rowid: number;
      title: string;
      excerpt: string;
      scope_key: string;
    }>(
      `SELECT s.rowid AS rowid, s.title AS title, s.excerpt AS excerpt, s.scope_key AS scope_key
       FROM note_search_ids m JOIN note_search s ON s.rowid = m.rowid WHERE m.id = ?`,
      [id],
    );
    if (existing === undefined) {
      this.db.run("INSERT OR IGNORE INTO note_search_ids (id) VALUES (?)", [id]);
      const ids = this.db.one<{ rowid: number }>("SELECT rowid FROM note_search_ids WHERE id = ?", [
        id,
      ]);
      if (ids === undefined) throw new Error(`No search row id for ${id}`);
      this.db.run(
        `INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
         VALUES (?, ?, ?, '', '', ?)`,
        [ids.rowid, id, scopeKey, titleWords(text).join(" ")],
      );
      return;
    }
    this.db.run("DELETE FROM note_search WHERE rowid = ?", [existing.rowid]);
    this.db.run(
      `INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        existing.rowid,
        id,
        existing.scope_key,
        existing.title,
        existing.excerpt,
        titleWords(text).join(" "),
      ],
    );
  }

  /** Removes the cached body text from a note's search row (body deleted or evicted). */
  private clearNoteSearchBody(id: string): void {
    const existing = this.db.one<{
      rowid: number;
      title: string;
      excerpt: string;
      scope_key: string;
      body: string;
    }>(
      `SELECT s.rowid AS rowid, s.title AS title, s.excerpt AS excerpt, s.scope_key AS scope_key,
              s.body AS body
       FROM note_search_ids m JOIN note_search s ON s.rowid = m.rowid WHERE m.id = ?`,
      [id],
    );
    if (existing === undefined || existing.body === "") return;
    this.db.run("DELETE FROM note_search WHERE rowid = ?", [existing.rowid]);
    this.db.run(
      `INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
       VALUES (?, ?, ?, ?, ?, '')`,
      [existing.rowid, id, existing.scope_key, existing.title, existing.excerpt],
    );
  }

  /**
   * FTS5 has no update in place: the old search row goes by rowid and the new one is stored under
   * the same rowid. `body` stays empty on the web (only titles are searched, as on the desktop).
   */
  private putSearchRow(
    search: "issue_search" | "doc_search",
    id: string,
    scopeKey: string,
    title: string,
  ): void {
    this.db.run(`INSERT OR IGNORE INTO ${search}_ids (id) VALUES (?)`, [id]);
    const ids = this.db.one<{ rowid: number }>(`SELECT rowid FROM ${search}_ids WHERE id = ?`, [
      id,
    ]);
    if (ids === undefined) throw new Error(`No search row id for ${id}`);
    this.db.run(`DELETE FROM ${search} WHERE rowid = ?`, [ids.rowid]);
    this.db.run(
      `INSERT INTO ${search} (rowid, id, scope_key, title, body) VALUES (?, ?, ?, ?, '')`,
      [ids.rowid, id, scopeKey, title],
    );
  }

  /**
   * Keeps at most `maxBodies` cached bodies and `maxBodyBytes` of body JSON, oldest read first
   * (`last_accessed_at`, then `id`). Bodies written in this batch go last: they leave only when
   * the batch alone is over the cap. Eviction deletes the `rows` row and its `body_lru` row and
   * never `child_heads` (see {@link dropCachedBodies}). Runs inside the write transaction.
   */
  private evictBodies(justWritten: ReadonlySet<string>): void {
    this.repairBodyLru();
    const totals = this.db.one<{ count: number; bytes: number }>(
      "SELECT COUNT(*) AS count, COALESCE(SUM(byte_size), 0) AS bytes FROM body_lru",
    );
    let count = Number(totals?.count ?? 0);
    let bytes = Number(totals?.bytes ?? 0);
    if (count <= this.maxBodies && bytes <= this.maxBodyBytes) return;

    const oldestFirst = this.db.all<{ id: string; byte_size: number }>(
      "SELECT id, byte_size FROM body_lru ORDER BY last_accessed_at ASC, id ASC",
    );
    const order = [
      ...oldestFirst.filter((entry) => !justWritten.has(entry.id)),
      ...oldestFirst.filter((entry) => justWritten.has(entry.id)),
    ];
    for (const entry of order) {
      if (count <= this.maxBodies && bytes <= this.maxBodyBytes) break;
      this.clearNoteSearchBody(entry.id);
      this.db.run("DELETE FROM rows WHERE tbl = 'bodies' AND id = ?", [entry.id]);
      this.db.run("DELETE FROM body_lru WHERE id = ?", [entry.id]);
      count -= 1;
      bytes -= Number(entry.byte_size);
    }
  }

  /**
   * `body_lru` mirrors the `bodies` rows one to one. When the two disagree (a body row written
   * outside this class, or a `body_lru` row left behind), the table is rebuilt from `rows` so a
   * body can neither escape the cap nor count against it after it is gone. Comparing both counts
   * with the matched count also catches a missing entry that is balanced by an orphaned one.
   */
  private repairBodyLru(): void {
    const counts = this.db.one<{ bodies: number; tracked: number; matched: number }>(
      `SELECT (SELECT COUNT(*) FROM rows WHERE tbl = 'bodies') AS bodies,
              (SELECT COUNT(*) FROM body_lru) AS tracked,
              (SELECT COUNT(*) FROM rows JOIN body_lru ON body_lru.id = rows.id
               WHERE rows.tbl = 'bodies') AS matched`,
    );
    const bodies = Number(counts?.bodies);
    if (bodies === Number(counts?.tracked) && bodies === Number(counts?.matched)) return;
    this.db.exec("DELETE FROM body_lru WHERE id NOT IN (SELECT id FROM rows WHERE tbl = 'bodies')");
    this.db.run(
      `INSERT OR IGNORE INTO body_lru (id, scope_key, last_accessed_at, byte_size)
       SELECT id, scope_key, ?, length(CAST(data AS BLOB)) FROM rows WHERE tbl = 'bodies'`,
      [0],
    );
  }
}

/** The name the spec and the acceptance criteria use for {@link SqliteReplicaCore}. */
export const WebSqliteLocalStore = SqliteReplicaCore;
export type WebSqliteLocalStore = SqliteReplicaCore;

export type { SqlValue };
