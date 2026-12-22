//! The `.md` mirror's manifest (`mirror_manifest`, replica step 4, Layer 7.6): one row per
//! mirrored doc, saying which file holds it, the revision it was exported from and two hashes.
//! The manifest, not the path or the file's frontmatter, identifies a file. The filesystem side
//! lives in `crate::mirror`; this module only stores rows.

use rusqlite::params;
use serde::{Deserialize, Serialize};
use specta::Type;

use super::store::{to_int, ReplicaStore};
use super::ReplicaError;

type Result<T> = std::result::Result<T, ReplicaError>;

/// One mirrored doc. The hashes are SHA-256 hex.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MirrorEntryDto {
    pub doc_id: String,
    pub scope_key: String,
    /// `/`-separated, relative to the mirror root.
    pub rel_path: String,
    /// The `bodies.rev` the file was exported from: the base of any edit made to it.
    pub synced_body_rev: f64,
    /// Hash of the exported content (LF, no BOM). A file that still hashes to it has no edit.
    pub synced_content_hash: String,
    /// Hash of the raw bytes last written or last imported as an edit.
    pub last_file_hash: String,
    pub last_synced_at: f64,
}

const COLUMNS: &str =
    "doc_id, scope_key, rel_path, synced_body_rev, synced_content_hash, last_file_hash, last_synced_at";

fn entry_dto(r: &rusqlite::Row<'_>) -> rusqlite::Result<MirrorEntryDto> {
    Ok(MirrorEntryDto {
        doc_id: r.get(0)?,
        scope_key: r.get(1)?,
        rel_path: r.get(2)?,
        synced_body_rev: r.get::<_, i64>(3)? as f64,
        synced_content_hash: r.get(4)?,
        last_file_hash: r.get(5)?,
        last_synced_at: r.get::<_, i64>(6)? as f64,
    })
}

impl ReplicaStore {
    /// Every entry, or the ones of one scope, by path.
    pub fn list_mirror_entries(&self, scope_key: Option<&str>) -> Result<Vec<MirrorEntryDto>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM mirror_manifest
             WHERE ?1 IS NULL OR scope_key = ?1 ORDER BY rel_path"
        ))?;
        let rows = stmt.query_map([scope_key], entry_dto)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Inserts or replaces the doc's entry. The path is unique: a doc moving onto a path another
    /// doc holds is refused, so two docs can never share a file. An entry for a scope the replica
    /// no longer holds is refused too: a pass that was running when `purge_scope` removed the
    /// scope would otherwise put its manifest row (and file) back.
    pub fn put_mirror_entry(&mut self, entry: &MirrorEntryDto) -> Result<()> {
        if let Some(state) = self.get_access_state()? {
            if !state.scopes.iter().any(|scope| scope == &entry.scope_key) {
                return Err(ReplicaError::Invalid(format!(
                    "Scope is no longer warm: {}",
                    entry.scope_key
                )));
            }
        }
        let rev = to_int(entry.synced_body_rev, "syncedBodyRev")?;
        let at = to_int(entry.last_synced_at, "lastSyncedAt")?;
        self.conn.execute(
            "INSERT INTO mirror_manifest (
               doc_id, scope_key, rel_path, synced_body_rev, synced_content_hash,
               last_file_hash, last_synced_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             ON CONFLICT (doc_id) DO UPDATE SET
               scope_key = excluded.scope_key,
               rel_path = excluded.rel_path,
               synced_body_rev = excluded.synced_body_rev,
               synced_content_hash = excluded.synced_content_hash,
               last_file_hash = excluded.last_file_hash,
               last_synced_at = excluded.last_synced_at",
            params![
                entry.doc_id,
                entry.scope_key,
                entry.rel_path,
                rev,
                entry.synced_content_hash,
                entry.last_file_hash,
                at
            ],
        )?;
        Ok(())
    }

    pub fn delete_mirror_entry(&mut self, doc_id: &str) -> Result<()> {
        self.conn
            .execute("DELETE FROM mirror_manifest WHERE doc_id = ?1", [doc_id])?;
        Ok(())
    }

    /// Empties `mirror_manifest` and persists the root in one transaction, so a failed commit
    /// leaves the rows and the persisted root as they were before.
    pub(crate) fn clear_mirror_manifest_then<T>(
        &mut self,
        persist_root: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let tx = self.immediate_tx()?;
        tx.execute("DELETE FROM mirror_manifest", [])?;
        let out = persist_root()?;
        tx.commit()?;
        Ok(out)
    }
}
