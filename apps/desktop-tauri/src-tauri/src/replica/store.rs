use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension, ToSql, Transaction, TransactionBehavior};
use unicode_normalization::{char::is_combining_mark, UnicodeNormalization};

use super::dto::*;
use super::note_audio::scope_purge_removes_audio;
use super::schema::{migrate, refuse_newer};
use super::ReplicaError;

type Result<T> = std::result::Result<T, ReplicaError>;

const SEARCH_LIMIT: i64 = 50;
/// Adds to a search the issues whose `<issuePrefix>-<number>` key starts with `?3`, a
/// lowercased query; no workspace row or no prefix adds none. `instr`, not `LIKE`, so `%`
/// and `_` are plain text, and the cast keeps a `12.0` number as `12`. The web store runs
/// the same statement.
const ISSUE_KEY_IDS_SQL: &str = " UNION ALL
    SELECT i.id FROM rows w CROSS JOIN rows i
    WHERE w.tbl = 'workspaces' AND w.scope_key = 'ws'
      AND json_extract(w.data, '$.issuePrefix') <> ''
      AND i.tbl = 'issues' AND json_type(i.data, '$.number') IN ('integer', 'real')
      AND instr(lower(json_extract(w.data, '$.issuePrefix') || '-' ||
                      CAST(json_extract(i.data, '$.number') AS INTEGER)), ?3) = 1";
/// How long a statement waits for another connection's lock before it fails as busy.
const BUSY_TIMEOUT: Duration = Duration::from_millis(5_000);
const ACCESS_LOST_MESSAGE: &str = "You lost access to this scope.";
/// The largest integer a TypeScript `number` holds exactly.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A whole number of 0 or more, from the `f64` an IPC number arrives as.
pub(crate) fn to_int(value: f64, what: &str) -> Result<i64> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= MAX_SAFE_INTEGER {
        Ok(value as i64)
    } else {
        Err(ReplicaError::Invalid(format!(
            "{what} must be an integer of 0 or more"
        )))
    }
}

/// The Rust twin of `titleWords` in `@rumik/application/sync`: strip diacritics,
/// lowercase, split into runs of letters and digits. Both sides assert the same
/// fixture. Latin scripts only.
pub(crate) fn fold_title(text: &str) -> Vec<String> {
    let folded: String = text
        .nfd()
        .filter(|c| !is_combining_mark(*c))
        .flat_map(char::to_lowercase)
        .collect();
    folded
        .split(|c: char| !(c.is_alphabetic() || c.is_numeric()))
        .filter(|word| !word.is_empty())
        .map(str::to_string)
        .collect()
}

/// The title and each spoken line of a `recordingBlock`, with the speaker's name unless it is
/// `me` or `them`.
fn recording_words(node: &serde_json::Value, out: &mut String) {
    let mut push = |text: Option<&str>| {
        if let Some(text) = text {
            out.push_str(text);
            out.push(' ');
        }
    };
    let Some(attrs) = node.get("attrs") else {
        return;
    };
    push(attrs.get("title").and_then(serde_json::Value::as_str));
    let lines = attrs.get("lines").and_then(serde_json::Value::as_array);
    for line in lines.into_iter().flatten() {
        let speaker = line.get("speaker").and_then(serde_json::Value::as_str);
        push(speaker.filter(|name| !matches!(*name, "me" | "them")));
        push(line.get("text").and_then(serde_json::Value::as_str));
    }
}

/// The plain text of a ProseMirror document, for the search index: a depth-first walk
/// that concatenates every `text` node and adds a space after each block and each
/// `hardBreak`, then collapses whitespace. A `recordingBlock` keeps its words in its
/// attributes: see `recording_words`.
pub(crate) fn plain_text(node: &serde_json::Value) -> String {
    fn walk(node: &serde_json::Value, out: &mut String) {
        let kind = node.get("type").and_then(serde_json::Value::as_str);
        if kind == Some("text") {
            if let Some(text) = node.get("text").and_then(serde_json::Value::as_str) {
                out.push_str(text);
            }
            return;
        }
        if kind == Some("recordingBlock") {
            recording_words(node, out);
            return;
        }
        if let Some(children) = node.get("content").and_then(serde_json::Value::as_array) {
            for child in children {
                walk(child, out);
            }
            out.push(' ');
        }
        if kind == Some("hardBreak") {
            out.push(' ');
        }
    }
    let mut out = String::new();
    walk(node, &mut out);
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Makes each opened store distinct from any other, in this process or an earlier one, with no
/// new dependency: the process id, a counter and the clock.
fn new_instance_id() -> String {
    static NEXT: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_nanos());
    format!(
        "{}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed),
        nanos
    )
}

/// Starts a write transaction that takes the lock before its first statement, so a concurrent
/// writer waits on `busy_timeout` instead of failing with `SQLITE_BUSY_SNAPSHOT` on a read-then-
/// write upgrade. Every replica write transaction goes through here (SC2).
pub(crate) fn begin_immediate(conn: &mut Connection) -> Result<Transaction<'_>> {
    Ok(conn.transaction_with_behavior(TransactionBehavior::Immediate)?)
}

/// Scoped `list_rows`: uses `rows_scope (scope_key, tbl)` and needs no ORDER BY, so SQLite
/// never builds a temp B-tree.
pub(super) const LIST_ROWS_SCOPED_SQL: &str =
    "SELECT tbl, id, scope_key, rev, data FROM rows WHERE tbl = ?1 AND scope_key = ?2";
/// Unscoped `list_rows`: uses the `(tbl, id)` primary key and needs no ORDER BY.
pub(super) const LIST_ROWS_UNSCOPED_SQL: &str =
    "SELECT tbl, id, scope_key, rev, data FROM rows WHERE tbl = ?1";

/// One profile's replica file.
pub struct ReplicaStore {
    pub(crate) conn: Connection,
    /// Names this open store, so a token from an earlier session never matches.
    instance_id: String,
    /// Bumped after every committed write that changes `rows`; with `instance_id` it is the
    /// token `get_rows` hands out and `apply_batch_checked` compares. In memory on purpose: the
    /// `Replicas` mutex and the single-instance plugin make this process the only writer.
    row_version: u64,
    /// True whenever the connection may still be at `synchronous = FULL` after a durable write
    /// and its restore to `NORMAL` was not confirmed. The next ordinary `immediate_tx` restores
    /// `NORMAL` before it begins, so no ordinary write is served at `FULL`, even after an unwind.
    pub(crate) needs_normal_sync: bool,
    /// Test seam: makes the next restore to `synchronous = NORMAL` fail once.
    #[cfg(test)]
    pub(crate) fail_sync_restore: bool,
}

fn restore_normal_sync(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "synchronous", "NORMAL")
}

/// Restores `synchronous = NORMAL` when a durable write ends, on every exit path (Ok, Err or
/// unwind). The pending flag stays set when the restore fails, so the next write retries it.
struct SyncFullGuard<'a> {
    conn: &'a mut Connection,
    needs_normal_sync: &'a mut bool,
    #[cfg(test)]
    fail_sync_restore: &'a mut bool,
    armed: bool,
}

impl SyncFullGuard<'_> {
    fn restore(&mut self) -> rusqlite::Result<()> {
        #[cfg(test)]
        if std::mem::take(&mut *self.fail_sync_restore) {
            return Err(rusqlite::Error::InvalidQuery);
        }
        let result = restore_normal_sync(self.conn);
        if result.is_ok() {
            *self.needs_normal_sync = false;
        }
        result
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for SyncFullGuard<'_> {
    fn drop(&mut self) {
        if !self.armed {
            return;
        }
        if let Err(error) = self.restore() {
            eprintln!(
                "replica: could not restore synchronous = NORMAL after a durable write: {error}"
            );
        }
    }
}

impl ReplicaStore {
    /// Opens or creates the file and brings it up to date. Needs no Tauri runtime.
    pub fn open(path: &Path) -> Result<Self> {
        let mut conn = Connection::open(path)?;
        // The hot upsert, search and read statements exceed rusqlite's default 16-entry cache,
        // so keep them prepared across rows and batches.
        conn.set_prepared_statement_cache_capacity(64);
        // Another connection (a second window, a backup tool) may hold the write lock: wait for
        // it up to this long instead of failing with SQLITE_BUSY. This pins rusqlite's own 5 s
        // default explicitly, so the wait does not depend on the crate's default. Set first, so
        // the journal-mode switch below is covered too.
        conn.busy_timeout(BUSY_TIMEOUT)?;
        refuse_newer(&conn)?;
        // WAL keeps reads from blocking on writes; foreign_keys is off by default.
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        // An explicit downgrade from SQLite's FULL default: ordinary sync commits skip the full
        // fsync, and vital offline writes raise it back (see `with_durable_tx`).
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        migrate(&mut conn)?;
        Ok(Self {
            conn,
            instance_id: new_instance_id(),
            row_version: 0,
            needs_normal_sync: false,
            #[cfg(test)]
            fail_sync_restore: false,
        })
    }

    /// A write transaction that takes the lock before its first statement, so a concurrent writer
    /// waits on `busy_timeout` instead of failing with `SQLITE_BUSY_SNAPSHOT`.
    pub(crate) fn immediate_tx(&mut self) -> Result<Transaction<'_>> {
        if self.needs_normal_sync {
            #[cfg(test)]
            if std::mem::take(&mut self.fail_sync_restore) {
                return Err(rusqlite::Error::InvalidQuery.into());
            }
            restore_normal_sync(&self.conn)?;
            self.needs_normal_sync = false;
        }
        begin_immediate(&mut self.conn)
    }

    /// Runs `f` in one `IMMEDIATE` transaction with `synchronous = FULL`, restoring `NORMAL`
    /// on every exit path, including errors and unwinds, so only vital offline writes pay the
    /// extra fsync. Once `tx.commit()` succeeds the write is durable and reported as `Ok` even
    /// if restoring `NORMAL` failed: `needs_normal_sync` stays set so the next ordinary write
    /// retries the restore before it begins.
    pub(crate) fn with_durable_tx<T>(
        &mut self,
        f: impl FnOnce(&Transaction<'_>) -> Result<T>,
    ) -> Result<T> {
        self.needs_normal_sync = true;
        self.conn.pragma_update(None, "synchronous", "FULL")?;
        let mut guard = SyncFullGuard {
            conn: &mut self.conn,
            needs_normal_sync: &mut self.needs_normal_sync,
            #[cfg(test)]
            fail_sync_restore: &mut self.fail_sync_restore,
            armed: true,
        };
        let outcome = (|| -> Result<T> {
            let tx = begin_immediate(guard.conn)?;
            let out = f(&tx)?;
            tx.commit()?;
            Ok(out)
        })();
        guard.disarm();
        let restored = guard.restore();
        match outcome {
            Ok(out) => {
                if let Err(error) = restored {
                    eprintln!(
                        "replica: failed to restore synchronous=NORMAL after durable commit: {error}"
                    );
                }
                Ok(out)
            }
            Err(error) => {
                if let Err(restore_error) = restored {
                    eprintln!(
                        "replica: failed to restore synchronous=NORMAL after a failed durable write: {restore_error}"
                    );
                }
                Err(error)
            }
        }
    }

    pub fn get_access_state(&self) -> Result<Option<AccessStateDto>> {
        let state = self
            .conn
            .query_row(
                "SELECT access_version, scopes FROM access_state WHERE singleton = 1",
                [],
                |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?;
        match state {
            None => Ok(None),
            Some((version, scopes)) => Ok(Some(AccessStateDto {
                access_version: version as f64,
                scopes: serde_json::from_str(&scopes)?,
            })),
        }
    }

    pub fn set_access_state(&mut self, state: &AccessStateDto) -> Result<()> {
        let version = to_int(state.access_version, "accessVersion")?;
        let scopes = serde_json::to_string(&state.scopes)?;
        self.conn.execute(
            "INSERT OR REPLACE INTO access_state (singleton, access_version, scopes)
             VALUES (1, ?1, ?2)",
            params![version, scopes],
        )?;
        Ok(())
    }

    pub fn get_cursors(&self) -> Result<Vec<CursorDto>> {
        let mut stmt = self
            .conn
            .prepare("SELECT scope_key, last_seq FROM sync_cursors ORDER BY scope_key")?;
        let rows = stmt.query_map([], |r| {
            Ok(CursorDto {
                scope_key: r.get(0)?,
                seq: r.get::<_, i64>(1)? as f64,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The token of the rows as they are now.
    fn token(&self) -> String {
        format!("{}:{}", self.instance_id, self.row_version)
    }

    /// The rows for `keys`, in input order (`None` for a missing one), and the token of the
    /// moment they were read.
    pub fn get_rows(&self, keys: &[RowKeyDto]) -> Result<GetRowsResultDto> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT tbl, id, scope_key, rev, data FROM rows WHERE tbl = ?1 AND id = ?2",
        )?;
        let rows = keys
            .iter()
            .map(|key| {
                stmt.query_row(params![key.table, key.id], row_dto)
                    .optional()
                    .map_err(ReplicaError::from)
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(GetRowsResultDto {
            rows,
            token: self.token(),
        })
    }

    /// One transaction: every upsert, delete, cursor, hydration entry and child head
    /// lands, or none does.
    pub fn apply_batch(&mut self, batch: &LocalBatchDto) -> Result<()> {
        self.apply_now(batch)
    }

    /// {@link apply_batch}, but only while `token` (from `get_rows`) is still current: a stale
    /// token writes nothing and answers `committed: false`.
    pub fn apply_batch_checked(
        &mut self,
        batch: &LocalBatchDto,
        token: &str,
    ) -> Result<ApplyCheckResultDto> {
        if token != self.token() {
            return Ok(ApplyCheckResultDto { committed: false });
        }
        self.apply_now(batch)?;
        Ok(ApplyCheckResultDto { committed: true })
    }

    fn apply_now(&mut self, batch: &LocalBatchDto) -> Result<()> {
        // Numbers first, so a bad one never opens a transaction.
        let cursors = batch
            .cursors
            .iter()
            .chain(batch.cursor.iter())
            .map(|c| Ok((c.scope_key.as_str(), to_int(c.seq, "A cursor seq")?)))
            .collect::<Result<Vec<_>>>()?;
        let heads = batch
            .child_heads
            .iter()
            .map(|h| Ok((h, to_int(h.head_rev, "A child head")?)))
            .collect::<Result<Vec<_>>>()?;

        let tx = self.immediate_tx()?;
        // Non-bodies first, then bodies, so a cached body in one batch finds its note or issue
        // row (the web store keeps the same order).
        for row in batch.upserts.iter().filter(|row| row.table != "bodies") {
            upsert_row(&tx, row)?;
        }
        for row in batch.upserts.iter().filter(|row| row.table == "bodies") {
            upsert_row(&tx, row)?;
        }
        for key in &batch.deletes {
            delete_row(&tx, key)?;
        }
        for (scope_key, seq) in cursors {
            tx.prepare_cached(
                "INSERT INTO sync_cursors (scope_key, last_seq) VALUES (?1, ?2)
                 ON CONFLICT(scope_key) DO UPDATE SET last_seq = excluded.last_seq",
            )?
            .execute(params![scope_key, seq])?;
        }
        for root_id in &batch.child_head_deletes {
            tx.prepare_cached("DELETE FROM child_heads WHERE root_id = ?1")?
                .execute([root_id])?;
        }
        for (head, head_rev) in heads {
            tx.prepare_cached(
                "INSERT INTO child_heads (root_id, child, head_rev, scope_key)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(root_id, child) DO UPDATE SET
                   head_rev = excluded.head_rev, scope_key = excluded.scope_key",
            )?
            .execute(params![head.root_id, head.child, head_rev, head.scope_key])?;
        }
        for entry in &batch.hydrate {
            tx.prepare_cached(
                "INSERT OR REPLACE INTO pending_hydration (root_kind, root_id, scope_key)
                 VALUES (?1, ?2, ?3)",
            )?
            .execute(params![entry.root_kind, entry.root_id, entry.scope_key])?;
        }
        for entry in &batch.hydrated {
            tx.prepare_cached(
                "DELETE FROM pending_hydration WHERE root_kind = ?1 AND root_id = ?2",
            )?
            .execute(params![entry.root_kind, entry.root_id])?;
        }
        tx.commit()?;
        if !batch.upserts.is_empty() || !batch.deletes.is_empty() {
            self.row_version += 1;
        }
        Ok(())
    }

    /// One transaction: the scope's rows, search rows, cursor, pending hydration and child
    /// heads go, and its outbox items move to the rejected list as `ACCESS_LOST`. Offline doc
    /// drafts stay: the engine exports them before the purge, and the user may still need them.
    /// The scope's `mirror_manifest` rows go too; the files they name are retired by the caller
    /// (`crate::mirror`), which reads the rows first.
    pub fn purge_scope(&mut self, scope_key: &str, rejected_at: i64) -> Result<()> {
        let tx = self.immediate_tx()?;
        tx.execute(
            "INSERT OR REPLACE INTO rejected_outbox
               (operation_id, fn, args, scope_key, created_at, attempts, code, message, rejected_at)
             SELECT operation_id, fn, args, scope_key, created_at, attempts, 'ACCESS_LOST', ?2, ?3
             FROM outbox WHERE scope_key = ?1 ORDER BY created_at, rowid",
            params![scope_key, ACCESS_LOST_MESSAGE, rejected_at],
        )?;
        for sql in [
            "DELETE FROM outbox WHERE scope_key = ?1",
            "DELETE FROM rows WHERE scope_key = ?1",
            "DELETE FROM issue_search_ids WHERE rowid IN
               (SELECT rowid FROM issue_search WHERE scope_key = ?1)",
            "DELETE FROM issue_search WHERE scope_key = ?1",
            "DELETE FROM doc_search_ids WHERE rowid IN
               (SELECT rowid FROM doc_search WHERE scope_key = ?1)",
            "DELETE FROM doc_search WHERE scope_key = ?1",
            "DELETE FROM note_search_ids WHERE rowid IN
               (SELECT rowid FROM note_search WHERE scope_key = ?1)",
            "DELETE FROM note_search WHERE scope_key = ?1",
            "DELETE FROM sync_cursors WHERE scope_key = ?1",
            "DELETE FROM pending_hydration WHERE scope_key = ?1",
            "DELETE FROM child_heads WHERE scope_key = ?1",
            "DELETE FROM mirror_manifest WHERE scope_key = ?1",
            // Deliberately absent: `offline_note_drafts` (like `offline_doc_drafts`, exported
            // first). `local_note_audio` is handled below.
        ] {
            tx.execute(sql, [scope_key])?;
        }
        // Layer 4: the member's private scope takes every recorded part with it (the caller
        // removes the files under `note-audio/<profileKey>/`). This deliberately changes the old
        // "a purge never deletes local_note_audio rows" contract, for audio only.
        if scope_purge_removes_audio(scope_key) {
            tx.execute("DELETE FROM local_note_audio", [])?;
        }
        // The scope is no longer warm from this commit on, not only once the engine stores the
        // new access state: `put_mirror_entry` reads it to refuse a pass that was already running.
        let scopes: Option<String> = tx
            .query_row(
                "SELECT scopes FROM access_state WHERE singleton = 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(scopes) = scopes {
            let mut list: Vec<String> = serde_json::from_str(&scopes)?;
            list.retain(|scope| scope != scope_key);
            tx.execute(
                "UPDATE access_state SET scopes = ?1 WHERE singleton = 1",
                [serde_json::to_string(&list)?],
            )?;
        }
        tx.commit()?;
        self.row_version += 1;
        Ok(())
    }

    pub fn get_row(&self, table: &str, id: &str) -> Result<Option<LocalRowDto>> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT tbl, id, scope_key, rev, data FROM rows WHERE tbl = ?1 AND id = ?2",
            )?
            .query_row(params![table, id], row_dto)
            .optional()?)
    }

    pub fn list_rows(&self, table: &str, scope_key: Option<&str>) -> Result<Vec<LocalRowDto>> {
        match scope_key {
            Some(scope_key) => {
                let mut stmt = self.conn.prepare_cached(LIST_ROWS_SCOPED_SQL)?;
                let rows = stmt.query_map(params![table, scope_key], row_dto)?;
                Ok(rows.collect::<std::result::Result<_, _>>()?)
            }
            None => {
                let mut stmt = self.conn.prepare_cached(LIST_ROWS_UNSCOPED_SQL)?;
                let rows = stmt.query_map(params![table], row_dto)?;
                Ok(rows.collect::<std::result::Result<_, _>>()?)
            }
        }
    }

    /// The ids of at most `limit` issues (archived ones included) that have a `body` child head
    /// and no stored body, ordered like the searches: `updatedAt` descending (a missing or
    /// non-numeric one counts as 0), then `id` ascending. What the body prefetch fetches next.
    pub fn list_bodies_to_prefetch(&self, limit: u32) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT r.id FROM rows r
             JOIN child_heads h ON h.root_id = r.id AND h.child = 'body'
             WHERE r.tbl = 'issues'
               AND NOT EXISTS (SELECT 1 FROM rows b WHERE b.tbl = 'bodies' AND b.id = r.id)
             ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                          THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                      r.id ASC LIMIT ?1",
        )?;
        let ids = stmt.query_map(params![limit], |r| r.get(0))?;
        Ok(ids.collect::<std::result::Result<_, _>>()?)
    }

    /// Issues whose title has every query word as a prefix of one of its words, or whose
    /// `<issuePrefix>-<number>` key starts with the whole query (any case), not archived,
    /// newest first, at most 50. The body column never matches.
    pub fn search_issues(&self, text: &str) -> Result<Vec<LocalRowDto>> {
        let key = text.trim().to_lowercase();
        self.search_fts("issues", "issue_search", "title:", Some(&key), text)
    }

    /// The title part of that query over `docs` and `doc_search`.
    pub fn search_docs(&self, text: &str) -> Result<Vec<LocalRowDto>> {
        self.search_fts("docs", "doc_search", "title:", None, text)
    }

    /// Notes whose title, excerpt or cached body has every query word as a prefix of one of its
    /// words, not archived, newest first, at most 50.
    pub fn search_notes(&self, text: &str) -> Result<Vec<LocalRowDto>> {
        self.search_fts("notes", "note_search", "", None, text)
    }

    /// `column` is `"title:"` to match one column, or empty to match every indexed column.
    /// `issue_key` is the lowercased query that also selects issues by their key.
    fn search_fts(
        &self,
        table: &str,
        search: &str,
        column: &str,
        issue_key: Option<&str>,
        text: &str,
    ) -> Result<Vec<LocalRowDto>> {
        let words = fold_title(text);
        if words.is_empty() {
            return Ok(Vec::new());
        }
        let query = words
            .iter()
            .map(|word| format!("{column}\"{}\"*", word.replace('"', "\"\"")))
            .collect::<Vec<_>>()
            .join(" AND ");
        let mut bound: Vec<&dyn ToSql> = vec![&query, &SEARCH_LIMIT];
        let key_ids = match &issue_key {
            Some(key) => {
                bound.push(key);
                ISSUE_KEY_IDS_SQL
            }
            None => "",
        };
        // `table`, `search` and `key_ids` are literals of this file, never caller input.
        let mut stmt = self.conn.prepare(&format!(
            "SELECT r.tbl, r.id, r.scope_key, r.rev, r.data FROM rows r
             WHERE r.tbl = '{table}'
               AND r.id IN (SELECT id FROM {search} WHERE {search} MATCH ?1{key_ids})
               AND json_extract(r.data, '$.archivedAt') IS NULL
             ORDER BY CASE WHEN json_type(r.data, '$.updatedAt') IN ('integer', 'real')
                          THEN json_extract(r.data, '$.updatedAt') ELSE 0 END DESC,
                      r.id ASC LIMIT ?2"
        ))?;
        let rows = stmt.query_map(bound.as_slice(), row_dto)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The outbox insert and the optimistic row upsert, both or neither.
    pub fn enqueue<'a>(
        &mut self,
        item: &OutboxItemDto,
        optimistic: impl IntoIterator<Item = &'a LocalRowDto>,
    ) -> Result<()> {
        let optimistic: Vec<&LocalRowDto> = optimistic.into_iter().collect();
        let created_at = to_int(item.created_at, "createdAt")?;
        let attempts = to_int(item.attempts, "attempts")?;
        self.with_durable_tx(|tx| {
            tx.prepare_cached(
                "INSERT INTO outbox (operation_id, fn, args, scope_key, created_at, attempts)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            )?
            .execute(params![
                item.operation_id,
                item.fn_name,
                item.args_json,
                item.scope_key,
                created_at,
                attempts
            ])?;
            for row in &optimistic {
                upsert_row(tx, row)?;
            }
            Ok(())
        })?;
        if !optimistic.is_empty() {
            self.row_version += 1;
        }
        Ok(())
    }

    pub fn list_outbox(&self) -> Result<Vec<OutboxItemDto>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT operation_id, fn, args, scope_key, created_at, attempts
             FROM outbox ORDER BY created_at, rowid",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(OutboxItemDto {
                operation_id: r.get(0)?,
                fn_name: r.get(1)?,
                args_json: r.get(2)?,
                scope_key: r.get(3)?,
                created_at: r.get::<_, i64>(4)? as f64,
                attempts: r.get::<_, i64>(5)? as f64,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn remove_outbox(&mut self, operation_id: &str) -> Result<()> {
        self.conn
            .prepare_cached("DELETE FROM outbox WHERE operation_id = ?1")?
            .execute([operation_id])?;
        Ok(())
    }

    /// Adds 1 to the item's `attempts` and returns the new count.
    pub fn bump_attempts(&mut self, operation_id: &str) -> Result<i64> {
        let tx = self.immediate_tx()?;
        let changed = tx.execute(
            "UPDATE outbox SET attempts = attempts + 1 WHERE operation_id = ?1",
            [operation_id],
        )?;
        if changed == 0 {
            return Err(ReplicaError::Invalid(format!(
                "No outbox item {operation_id}"
            )));
        }
        let attempts = tx.query_row(
            "SELECT attempts FROM outbox WHERE operation_id = ?1",
            [operation_id],
            |r| r.get(0),
        )?;
        tx.commit()?;
        Ok(attempts)
    }

    /// Moves the item from the outbox to the rejected list.
    pub fn reject(
        &mut self,
        item: &OutboxItemDto,
        code: &str,
        message: &str,
        rejected_at: i64,
    ) -> Result<()> {
        let created_at = to_int(item.created_at, "createdAt")?;
        let attempts = to_int(item.attempts, "attempts")?;
        self.with_durable_tx(|tx| {
            tx.execute(
                "DELETE FROM outbox WHERE operation_id = ?1",
                [&item.operation_id],
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO rejected_outbox
                   (operation_id, fn, args, scope_key, created_at, attempts, code, message, rejected_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    item.operation_id,
                    item.fn_name,
                    item.args_json,
                    item.scope_key,
                    created_at,
                    attempts,
                    code,
                    message,
                    rejected_at
                ],
            )?;
            Ok(())
        })
    }

    pub fn list_rejected(&self) -> Result<Vec<RejectedItemDto>> {
        let mut stmt = self.conn.prepare(
            "SELECT operation_id, fn, args, scope_key, created_at, attempts, code, message, rejected_at
             FROM rejected_outbox ORDER BY rowid",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok(RejectedItemDto {
                operation_id: r.get(0)?,
                fn_name: r.get(1)?,
                args_json: r.get(2)?,
                scope_key: r.get(3)?,
                created_at: r.get::<_, i64>(4)? as f64,
                attempts: r.get::<_, i64>(5)? as f64,
                code: r.get(6)?,
                message: r.get(7)?,
                rejected_at: r.get::<_, i64>(8)? as f64,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The lengths of `list_outbox` and `list_rejected`, counted in SQL.
    pub fn count_queues(&self) -> Result<QueueCountsDto> {
        Ok(self
            .conn
            .prepare_cached(
                "SELECT (SELECT count(*) FROM outbox), (SELECT count(*) FROM rejected_outbox)",
            )?
            .query_row([], |r| {
                Ok(QueueCountsDto {
                    outbox: r.get::<_, i64>(0)? as f64,
                    rejected: r.get::<_, i64>(1)? as f64,
                })
            })?)
    }

    pub fn dismiss_rejected(&mut self, operation_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM rejected_outbox WHERE operation_id = ?1",
            [operation_id],
        )?;
        Ok(())
    }

    pub fn list_pending_hydration(&self) -> Result<Vec<RootKeyDto>> {
        let mut stmt = self
            .conn
            .prepare("SELECT root_kind, root_id FROM pending_hydration ORDER BY rowid")?;
        let rows = stmt.query_map([], |r| {
            Ok(RootKeyDto {
                root_kind: r.get(0)?,
                root_id: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn get_child_head(&self, root_id: &str, child: &str) -> Result<Option<i64>> {
        Ok(self
            .conn
            .prepare_cached("SELECT head_rev FROM child_heads WHERE root_id = ?1 AND child = ?2")?
            .query_row(params![root_id, child], |r| r.get(0))
            .optional()?)
    }

    /// The first put of a doc fixes its scope and base; a later one only replaces the draft
    /// and its time. `purge_scope` never deletes a draft (the engine exports it first).
    pub fn put_offline_draft(&mut self, draft: &OfflineDraftDto) -> Result<()> {
        let base_body_rev = to_int(draft.base_body_rev, "baseBodyRev")?;
        let updated_at = to_int(draft.updated_at, "updatedAt")?;
        self.with_durable_tx(|tx| {
            tx.execute(
                "INSERT INTO offline_doc_drafts
                   (doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (doc_id) DO UPDATE SET
                   draft_content_json = excluded.draft_content_json, updated_at = excluded.updated_at",
                params![
                    draft.doc_id,
                    draft.scope_key,
                    base_body_rev,
                    draft.base_content_json,
                    draft.draft_content_json,
                    updated_at
                ],
            )?;
            Ok(())
        })
    }

    /// Replaces only the merge base of a stored draft; its text stays. A missing draft is not an error.
    pub fn rebase_offline_draft(&mut self, doc_id: &str, base_content_json: &str) -> Result<()> {
        self.with_durable_tx(|tx| {
            tx.execute(
                "UPDATE offline_doc_drafts SET base_content_json = ?2 WHERE doc_id = ?1",
                params![doc_id, base_content_json],
            )?;
            Ok(())
        })
    }

    pub fn get_offline_draft(&self, doc_id: &str) -> Result<Option<OfflineDraftDto>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {DRAFT_COLUMNS} FROM offline_doc_drafts WHERE doc_id = ?1"),
                [doc_id],
                draft_dto,
            )
            .optional()?)
    }

    /// Every draft, or the ones of one scope; oldest first.
    pub fn list_offline_drafts(&self, scope_key: Option<&str>) -> Result<Vec<OfflineDraftDto>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {DRAFT_COLUMNS} FROM offline_doc_drafts
             WHERE ?1 IS NULL OR scope_key = ?1 ORDER BY updated_at, doc_id"
        ))?;
        let rows = stmt.query_map([scope_key], draft_dto)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn delete_offline_draft(&mut self, doc_id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM offline_doc_drafts WHERE doc_id = ?1", [doc_id])?;
        Ok(())
    }

    /// The twin of [`Self::put_offline_draft`] over `offline_note_drafts`: the first put of a
    /// note fixes its scope and base; a later one only replaces the draft and its time.
    /// `purge_scope` never deletes one (the engine exports it first).
    pub fn put_offline_note_draft(&mut self, draft: &OfflineNoteDraftDto) -> Result<()> {
        let base_body_rev = to_int(draft.base_body_rev, "baseBodyRev")?;
        let updated_at = to_int(draft.updated_at, "updatedAt")?;
        self.with_durable_tx(|tx| {
            tx.execute(
                "INSERT INTO offline_note_drafts
                   (note_id, scope_key, base_body_rev, base_content, draft_content, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT (note_id) DO UPDATE SET
                   draft_content = excluded.draft_content, updated_at = excluded.updated_at",
                params![
                    draft.note_id,
                    draft.scope_key,
                    base_body_rev,
                    draft.base_content_json,
                    draft.draft_content_json,
                    updated_at
                ],
            )?;
            Ok(())
        })
    }

    /// The twin of [`Self::rebase_offline_draft`] for a note draft.
    pub fn rebase_offline_note_draft(
        &mut self,
        note_id: &str,
        base_content_json: &str,
    ) -> Result<()> {
        self.with_durable_tx(|tx| {
            tx.execute(
                "UPDATE offline_note_drafts SET base_content = ?2 WHERE note_id = ?1",
                params![note_id, base_content_json],
            )?;
            Ok(())
        })
    }

    pub fn get_offline_note_draft(&self, note_id: &str) -> Result<Option<OfflineNoteDraftDto>> {
        Ok(self
            .conn
            .query_row(
                &format!("SELECT {NOTE_DRAFT_COLUMNS} FROM offline_note_drafts WHERE note_id = ?1"),
                [note_id],
                note_draft_dto,
            )
            .optional()?)
    }

    /// Every note draft, or the ones of one scope; oldest first.
    pub fn list_offline_note_drafts(
        &self,
        scope_key: Option<&str>,
    ) -> Result<Vec<OfflineNoteDraftDto>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {NOTE_DRAFT_COLUMNS} FROM offline_note_drafts
             WHERE ?1 IS NULL OR scope_key = ?1 ORDER BY updated_at, note_id"
        ))?;
        let rows = stmt.query_map([scope_key], note_draft_dto)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn delete_offline_note_draft(&mut self, note_id: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM offline_note_drafts WHERE note_id = ?1",
            [note_id],
        )?;
        Ok(())
    }

    /// Empties every table in one transaction and keeps the connection.
    pub fn clear(&mut self) -> Result<()> {
        let tx = self.immediate_tx()?;
        for table in [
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
        ] {
            tx.execute(&format!("DELETE FROM {table}"), [])?;
        }
        tx.commit()?;
        self.row_version += 1;
        Ok(())
    }
}

const DRAFT_COLUMNS: &str =
    "doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at";

fn draft_dto(r: &rusqlite::Row<'_>) -> rusqlite::Result<OfflineDraftDto> {
    Ok(OfflineDraftDto {
        doc_id: r.get(0)?,
        scope_key: r.get(1)?,
        base_body_rev: r.get::<_, i64>(2)? as f64,
        base_content_json: r.get(3)?,
        draft_content_json: r.get(4)?,
        updated_at: r.get::<_, i64>(5)? as f64,
    })
}

const NOTE_DRAFT_COLUMNS: &str =
    "note_id, scope_key, base_body_rev, base_content, draft_content, updated_at";

fn note_draft_dto(r: &rusqlite::Row<'_>) -> rusqlite::Result<OfflineNoteDraftDto> {
    Ok(OfflineNoteDraftDto {
        note_id: r.get(0)?,
        scope_key: r.get(1)?,
        base_body_rev: r.get::<_, i64>(2)? as f64,
        base_content_json: r.get(3)?,
        draft_content_json: r.get(4)?,
        updated_at: r.get::<_, i64>(5)? as f64,
    })
}

fn row_dto(r: &rusqlite::Row<'_>) -> rusqlite::Result<LocalRowDto> {
    Ok(LocalRowDto {
        table: r.get(0)?,
        id: r.get(1)?,
        scope_key: r.get(2)?,
        rev: r.get::<_, i64>(3)? as f64,
        data_json: r.get(4)?,
    })
}

/// The fields a row's JSON contributes to the search index. Non-string values stay absent, so
/// a non-string title or excerpt indexes as empty, matching the old `json_type(...) = 'text'`
/// filter without failing the batch.
#[derive(Default)]
struct SearchFields {
    title: Option<String>,
    excerpt: Option<String>,
}

impl<'de> serde::Deserialize<'de> for SearchFields {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        deserializer.deserialize_map(SearchFieldsVisitor)
    }
}

struct SearchFieldsVisitor;

impl<'de> serde::de::Visitor<'de> for SearchFieldsVisitor {
    type Value = SearchFields;

    fn expecting(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("a JSON object")
    }

    fn visit_map<M>(self, mut map: M) -> std::result::Result<SearchFields, M::Error>
    where
        M: serde::de::MapAccess<'de>,
    {
        let mut fields = SearchFields::default();
        let mut title_seen = false;
        let mut excerpt_seen = false;
        while let Some(key) = map.next_key::<String>()? {
            match key.as_str() {
                "title" if !title_seen => {
                    title_seen = true;
                    fields.title = string_field(map.next_value::<serde_json::Value>()?);
                }
                "excerpt" if !excerpt_seen => {
                    excerpt_seen = true;
                    fields.excerpt = string_field(map.next_value::<serde_json::Value>()?);
                }
                _ => {
                    map.next_value::<serde::de::IgnoredAny>()?;
                }
            }
        }
        Ok(fields)
    }
}

fn string_field(value: serde_json::Value) -> Option<String> {
    match value {
        serde_json::Value::String(text) => Some(text),
        _ => None,
    }
}

/// Reads the search fields from a row's top-level JSON object. Non-object JSON (an array,
/// string, number, bool or null) has no search fields; the map visitor keeps the first
/// occurrence of each field like SQLite's `json_extract`, ignoring duplicates.
fn search_fields(data_json: &str) -> SearchFields {
    if !data_json.trim_start().starts_with('{') {
        return SearchFields::default();
    }
    serde_json::from_str(data_json).unwrap_or_default()
}

fn folded_field(value: Option<String>) -> String {
    value
        .as_deref()
        .map(|text| fold_title(text).join(" "))
        .unwrap_or_default()
}

/// Whether a body row's top-level JSON `rootId` is a string different from its row id.
/// Streams the object without building a `Value` tree: `content` and other keys are skipped
/// with `IgnoredAny`, and only the first `rootId` is compared like SQLite's `json_extract`.
fn body_root_id_mismatch(data_json: &str, id: &str) -> bool {
    use serde::de::{DeserializeSeed, IgnoredAny, MapAccess, Visitor};
    use serde::{Deserialize, Deserializer};
    use std::borrow::Cow;
    use std::fmt;

    struct RootIdSeed<'a>(&'a str);
    struct RootIdVisitor<'a>(&'a str);
    struct BodyVisitor<'a>(&'a str);

    impl<'de> DeserializeSeed<'de> for RootIdSeed<'_> {
        type Value = bool;

        fn deserialize<D>(self, deserializer: D) -> std::result::Result<bool, D::Error>
        where
            D: Deserializer<'de>,
        {
            deserializer.deserialize_any(RootIdVisitor(self.0))
        }
    }

    impl<'de> Visitor<'de> for RootIdVisitor<'_> {
        type Value = bool;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("any JSON value")
        }

        fn visit_str<E>(self, value: &str) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(value != self.0)
        }

        fn visit_bool<E>(self, _: bool) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_i64<E>(self, _: i64) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_u64<E>(self, _: u64) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_f64<E>(self, _: f64) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_unit<E>(self) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_none<E>(self) -> std::result::Result<bool, E>
        where
            E: serde::de::Error,
        {
            Ok(false)
        }

        fn visit_some<D>(self, deserializer: D) -> std::result::Result<bool, D::Error>
        where
            D: Deserializer<'de>,
        {
            IgnoredAny::deserialize(deserializer)?;
            Ok(false)
        }

        fn visit_seq<A>(self, mut seq: A) -> std::result::Result<bool, A::Error>
        where
            A: serde::de::SeqAccess<'de>,
        {
            while seq.next_element::<IgnoredAny>()?.is_some() {}
            Ok(false)
        }

        fn visit_map<A>(self, mut map: A) -> std::result::Result<bool, A::Error>
        where
            A: MapAccess<'de>,
        {
            while map.next_entry::<IgnoredAny, IgnoredAny>()?.is_some() {}
            Ok(false)
        }
    }

    impl<'de> Visitor<'de> for BodyVisitor<'_> {
        type Value = bool;

        fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
            formatter.write_str("a JSON object")
        }

        fn visit_map<M>(self, mut map: M) -> std::result::Result<bool, M::Error>
        where
            M: MapAccess<'de>,
        {
            let mut root_id_seen = false;
            let mut mismatch = false;
            while let Some(key) = map.next_key::<Cow<'de, str>>()? {
                if key == "rootId" && !root_id_seen {
                    root_id_seen = true;
                    mismatch = map.next_value_seed(RootIdSeed(self.0))?;
                } else {
                    map.next_value::<IgnoredAny>()?;
                }
            }
            Ok(mismatch)
        }
    }

    let mut deserializer = serde_json::Deserializer::from_str(data_json);
    deserializer
        .deserialize_map(BodyVisitor(id))
        .unwrap_or(false)
}

/// Writes one `rows` row and keeps the search index in step. The `json_valid` CHECK on
/// `rows.data` rejects bad JSON inside SQL, before anything else reads it.
fn upsert_row(tx: &Transaction<'_>, row: &LocalRowDto) -> Result<()> {
    if row.table.is_empty() || row.id.is_empty() {
        return Err(ReplicaError::Invalid(
            "A row needs a table and an id".to_string(),
        ));
    }
    let rev = to_int(row.rev, "rev")?;
    if row.table == "bodies" && body_root_id_mismatch(&row.data_json, &row.id) {
        return Err(ReplicaError::Invalid(
            "A body row's rootId must match its id".to_string(),
        ));
    }
    tx.prepare_cached(
        "INSERT INTO rows (tbl, id, scope_key, rev, data) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(tbl, id) DO UPDATE SET
           scope_key = excluded.scope_key, rev = excluded.rev, data = excluded.data",
    )?
    .execute(params![
        row.table,
        row.id,
        row.scope_key,
        rev,
        row.data_json
    ])?;
    match row.table.as_str() {
        "issues" => {
            let title = folded_field(search_fields(&row.data_json).title);
            put_title_search(tx, "issue_search", &row.id, &row.scope_key, &title)?;
        }
        "docs" => {
            let title = folded_field(search_fields(&row.data_json).title);
            put_title_search(tx, "doc_search", &row.id, &row.scope_key, &title)?;
        }
        "notes" => {
            let fields = search_fields(&row.data_json);
            let title = folded_field(fields.title);
            let excerpt = folded_field(fields.excerpt);
            put_note_search(
                tx,
                &row.id,
                &row.scope_key,
                Some(&title),
                Some(&excerpt),
                None,
            )?;
        }
        "bodies" => {
            // Only a cached note body feeds FTS. Check before parsing the JSON: issue and doc
            // bodies have never been indexed on the web and keep `issue_search.body` empty.
            let is_note: bool = tx
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM rows WHERE tbl = 'notes' AND id = ?1)",
                )?
                .query_row([&row.id], |r| r.get(0))?;
            if !is_note {
                return Ok(());
            }
            let data: serde_json::Value = serde_json::from_str(&row.data_json)?;
            let text = plain_text(data.get("content").unwrap_or(&serde_json::Value::Null));
            put_note_search(
                tx,
                &row.id,
                &row.scope_key,
                None,
                None,
                Some(&fold_title(&text).join(" ")),
            )?;
        }
        _ => {}
    }
    Ok(())
}

fn delete_row(tx: &Transaction<'_>, key: &RowKeyDto) -> Result<()> {
    tx.prepare_cached("DELETE FROM rows WHERE tbl = ?1 AND id = ?2")?
        .execute(params![key.table, key.id])?;
    match key.table.as_str() {
        "issues" => {
            drop_title_search(tx, "issue_search", &key.id)?;
        }
        "docs" => {
            drop_title_search(tx, "doc_search", &key.id)?;
        }
        "notes" => {
            drop_note_search(tx, &key.id)?;
        }
        "bodies" => {
            // A note body clears only the note's search body, keeping its title and excerpt.
            if let Some((_, _, scope_key)) = find_note_search(tx, &key.id)? {
                put_note_search(tx, &key.id, &scope_key, None, None, Some(""))?;
            } else {
                // An upgraded v6 file may still carry legacy `issue_search.body` text written
                // by an earlier build whose body deletes could leave it behind. Clear it: keep
                // a titled row's title and drop an empty-title orphan from both tables.
                let legacy: Option<(i64, String, String, String)> = tx
                    .prepare_cached(
                        "SELECT s.rowid, s.title, s.body, s.scope_key
                         FROM issue_search_ids m JOIN issue_search s ON s.rowid = m.rowid
                         WHERE m.id = ?1",
                    )?
                    .query_row([&key.id], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                    })
                    .optional()?;
                if let Some((_, title, body, scope_key)) = legacy {
                    if !body.is_empty() {
                        if title.is_empty() {
                            drop_title_search(tx, "issue_search", &key.id)?;
                        } else {
                            put_title_search(tx, "issue_search", &key.id, &scope_key, &title)?;
                        }
                    }
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// A title-only search row (issues and docs): its folded title and scope, with an empty body.
/// Stored under the rowid the matching `*_search_ids` table gives the row, since FTS5 has no
/// update in place.
fn put_title_search(
    tx: &Transaction<'_>,
    search_table: &str,
    id: &str,
    scope_key: &str,
    title: &str,
) -> Result<()> {
    let (insert_id, select_id, delete_row, insert_row) = match search_table {
        "issue_search" => (
            "INSERT OR IGNORE INTO issue_search_ids (id) VALUES (?1)",
            "SELECT rowid FROM issue_search_ids WHERE id = ?1",
            "DELETE FROM issue_search WHERE rowid = ?1",
            "INSERT INTO issue_search (rowid, id, scope_key, title, body) VALUES (?1, ?2, ?3, ?4, '')",
        ),
        "doc_search" => (
            "INSERT OR IGNORE INTO doc_search_ids (id) VALUES (?1)",
            "SELECT rowid FROM doc_search_ids WHERE id = ?1",
            "DELETE FROM doc_search WHERE rowid = ?1",
            "INSERT INTO doc_search (rowid, id, scope_key, title, body) VALUES (?1, ?2, ?3, ?4, '')",
        ),
        _ => unreachable!("search_table is one of the two static search tables"),
    };
    tx.prepare_cached(insert_id)?.execute([id])?;
    let rowid: i64 = tx
        .prepare_cached(select_id)?
        .query_row([id], |r| r.get(0))?;
    tx.prepare_cached(delete_row)?.execute([rowid])?;
    tx.prepare_cached(insert_row)?
        .execute(params![rowid, id, scope_key, title])?;
    Ok(())
}

fn drop_title_search(tx: &Transaction<'_>, search_table: &str, id: &str) -> Result<()> {
    match search_table {
        "issue_search" => drop_search(tx, id),
        "doc_search" => drop_doc_search(tx, id),
        _ => unreachable!("search_table is one of the two static search tables"),
    }
}

fn drop_doc_search(tx: &Transaction<'_>, id: &str) -> Result<()> {
    let rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM doc_search_ids WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    if let Some(rowid) = rowid {
        tx.prepare_cached("DELETE FROM doc_search WHERE rowid = ?1")?
            .execute([rowid])?;
    }
    tx.prepare_cached("DELETE FROM doc_search_ids WHERE id = ?1")?
        .execute([id])?;
    Ok(())
}

/// A note's search row is its folded title, excerpt and cached body text and its scope. Columns
/// given as `Some` replace the stored value; `None` keeps it, so a metadata update never wipes
/// the body and a body update never wipes the title or excerpt. Stored under the rowid
/// `note_search_ids` gives the note, since FTS5 has no update in place.
fn put_note_search(
    tx: &Transaction<'_>,
    id: &str,
    scope_key: &str,
    title: Option<&str>,
    excerpt: Option<&str>,
    body: Option<&str>,
) -> Result<()> {
    tx.prepare_cached("INSERT OR IGNORE INTO note_search_ids (id) VALUES (?1)")?
        .execute([id])?;
    let rowid: i64 = tx
        .prepare_cached("SELECT rowid FROM note_search_ids WHERE id = ?1")?
        .query_row([id], |r| r.get(0))?;
    let existing = tx
        .prepare_cached("SELECT title, excerpt, body FROM note_search WHERE rowid = ?1")?
        .query_row([rowid], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
            ))
        })
        .optional()?;
    let (old_title, old_excerpt, old_body) = match existing {
        Some((title, excerpt, body)) => {
            tx.prepare_cached("DELETE FROM note_search WHERE rowid = ?1")?
                .execute([rowid])?;
            (title, excerpt, body)
        }
        None => (String::new(), String::new(), String::new()),
    };
    tx.prepare_cached(
        "INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?
    .execute(params![
        rowid,
        id,
        scope_key,
        title.unwrap_or(&old_title),
        excerpt.unwrap_or(&old_excerpt),
        body.unwrap_or(&old_body)
    ])?;
    Ok(())
}

fn find_note_search(tx: &Transaction<'_>, id: &str) -> Result<Option<(i64, String, String)>> {
    Ok(tx
        .prepare_cached(
            "SELECT s.rowid, s.title, s.scope_key
             FROM note_search_ids m JOIN note_search s ON s.rowid = m.rowid WHERE m.id = ?1",
        )?
        .query_row([id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
        .optional()?)
}

fn drop_note_search(tx: &Transaction<'_>, id: &str) -> Result<()> {
    let rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM note_search_ids WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    if let Some(rowid) = rowid {
        tx.prepare_cached("DELETE FROM note_search WHERE rowid = ?1")?
            .execute([rowid])?;
    }
    tx.prepare_cached("DELETE FROM note_search_ids WHERE id = ?1")?
        .execute([id])?;
    Ok(())
}

fn drop_search(tx: &Transaction<'_>, id: &str) -> Result<()> {
    let rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM issue_search_ids WHERE id = ?1")?
        .query_row([id], |r| r.get(0))
        .optional()?;
    if let Some(rowid) = rowid {
        tx.prepare_cached("DELETE FROM issue_search WHERE rowid = ?1")?
            .execute([rowid])?;
    }
    tx.prepare_cached("DELETE FROM issue_search_ids WHERE id = ?1")?
        .execute([id])?;
    Ok(())
}
