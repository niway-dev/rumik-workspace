use rusqlite::Connection;

use super::store::begin_immediate;
use super::ReplicaError;

/// Ordered schema steps of a replica file. Step `n` runs once, when `PRAGMA user_version`
/// is below `n + 1`, and the pragma is bumped in the same transaction. Append new
/// steps; never edit a shipped one.
///
/// Step 1 is `packages/domain/src/sync/replica-v1.sql`, shared with the web; its header says
/// what the tables are; steps 2 to 5 are `replica-v2.sql` to `replica-v5.sql`. A step added here must also reach the web
/// store, which reads the same `user_version`.
pub(crate) const REPLICA_MIGRATIONS: &[&str] = &[
    // 1 — the replica. One file shared with the web local store
    // (`@rumik/infra-sync/web-sqlite`), so the two can never drift.
    include_str!("../../../../../packages/domain/src/sync/replica-v1.sql"),
    // 2 — the doc title index (`doc_search`, Layer 7.2), shared with the web the same way.
    include_str!("../../../../../packages/domain/src/sync/replica-v2.sql"),
    // 3 — offline doc drafts (`offline_doc_drafts`, Layer 7.3), shared with the web the same way.
    include_str!("../../../../../packages/domain/src/sync/replica-v3.sql"),
    // 4 — the `.md` mirror manifest (`mirror_manifest`, Layer 7.6). The web runs it too, so both
    // keep one `user_version`; only the desktop writes rows.
    include_str!("../../../../../packages/domain/src/sync/replica-v4.sql"),
    // 5 — the member-only notes (`note_search`, `offline_note_drafts`, `local_note_audio`, Quick
    // Notes Layer 1). The web runs it too, so both keep one `user_version`; only the desktop ever
    // writes a `local_note_audio` row.
    include_str!("../../../../../packages/domain/src/sync/replica-v5.sql"),
    // 6 — note search over cached bodies (`note_search.body`, rebuilt and backfilled). Shared
    // with the web the same way.
    include_str!("../../../../../packages/domain/src/sync/replica-v6.sql"),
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

/// Bring a replica file up to date, one `BEGIN IMMEDIATE` transaction per step.
pub(crate) fn migrate(conn: &mut Connection) -> Result<(), ReplicaError> {
    refuse_newer(conn)?;
    let current: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    for (index, sql) in REPLICA_MIGRATIONS.iter().enumerate() {
        let version = index as i64 + 1;
        if version <= current {
            continue;
        }
        let tx = begin_immediate(conn)?;
        // A concurrent writer may have advanced the file past this build while we waited.
        refuse_newer(&tx)?;
        // Another connection may have run the step between the check and the lock.
        let current: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version <= current {
            continue;
        }
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", version)?;
        tx.commit()?;
    }
    Ok(())
}
