use rusqlite::Connection;

use super::ReplicaError;

/// Ordered schema steps of a replica file. Step `n` runs once, when `PRAGMA user_version`
/// is below `n + 1`, and the pragma is bumped in the same transaction. Append new
/// steps; never edit a shipped one.
///
/// Every synced table lands in the one generic `rows` table (a JSON document per row),
/// so a new synced field or table needs no migration. The other tables are the sync
/// engine's own state, and `issue_search` is the title and body full-text index.
pub(crate) const REPLICA_MIGRATIONS: &[&str] = &[
    // 1 — the replica
    "CREATE TABLE rows (tbl TEXT NOT NULL, id TEXT NOT NULL, scope_key TEXT NOT NULL,
        rev INTEGER NOT NULL, data TEXT NOT NULL CHECK (json_valid(data)),
        PRIMARY KEY (tbl, id));
    CREATE INDEX rows_scope ON rows (scope_key, tbl);
    CREATE TABLE sync_cursors (scope_key TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
    CREATE TABLE access_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        access_version INTEGER NOT NULL, scopes TEXT NOT NULL);
    CREATE TABLE outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
        scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE rejected_outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
        scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
        code TEXT NOT NULL, message TEXT NOT NULL, rejected_at INTEGER NOT NULL);
    CREATE TABLE pending_hydration (root_kind TEXT NOT NULL, root_id TEXT NOT NULL,
        scope_key TEXT NOT NULL, PRIMARY KEY (root_kind, root_id));
    CREATE TABLE child_heads (root_id TEXT NOT NULL, child TEXT NOT NULL,
        head_rev INTEGER NOT NULL, scope_key TEXT NOT NULL, PRIMARY KEY (root_id, child));
    CREATE VIRTUAL TABLE issue_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, body,
        tokenize = 'unicode61 remove_diacritics 2');
    -- FTS5 has no index on an UNINDEXED column, so finding a search row by issue id would scan
    -- the whole index on every upsert. This table gives each issue id a rowid, and the search
    -- row is stored under that rowid.
    CREATE TABLE issue_search_ids (id TEXT PRIMARY KEY);",
];

/// Refuses a file written by a newer build. It runs before any pragma changes the file
/// (switching the journal mode rewrites its header), and the migration loop below would
/// otherwise accept such a file silently.
pub(crate) fn refuse_newer(conn: &Connection) -> Result<(), ReplicaError> {
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if current > REPLICA_MIGRATIONS.len() as i64 {
        return Err(ReplicaError::NewerSchema);
    }
    Ok(())
}

/// Bring a replica file up to date, one transaction per step.
pub(crate) fn migrate(conn: &mut Connection) -> Result<(), ReplicaError> {
    refuse_newer(conn)?;
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in REPLICA_MIGRATIONS.iter().enumerate() {
        let version = index as i64 + 1;
        if version <= current {
            continue;
        }
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}
