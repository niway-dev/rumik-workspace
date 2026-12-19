//! The rows of `local_note_audio` (replica step 5): the audio parts dictation recorded on this
//! device, one row per Ogg Opus file under `<app data>/note-audio/<profile>/`.
//!
//! Desktop-only and never synced. The store only keeps rows: the files are written and removed by
//! `crate::dictation::audio`. A row's `rel_path` is relative to the profile's audio folder
//! (`<noteId>/part-<n>.ogg`) and is checked here, so a bad value can never reach a file operation.
//! `purge_scope` leaves these rows alone; the audio layer retires them with their files.

use rusqlite::{params, OptionalExtension};

use super::store::ReplicaStore;
use super::ReplicaError;

type Result<T> = std::result::Result<T, ReplicaError>;

/// One recorded part. Times are milliseconds since the Unix epoch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteAudioRow {
    pub audio_id: String,
    pub note_id: String,
    pub part_index: u32,
    pub rel_path: String,
    pub channel_mode: String,
    pub duration_ms: u64,
    pub bytes: u64,
    pub peaks_rel_path: Option<String>,
    pub created_at: i64,
    /// `None` for the `manual` retention: the part is kept until the member deletes it.
    pub expires_at: Option<i64>,
    pub deleted_at: Option<i64>,
}

/// `<noteId>/part-<n>.ogg`: where a part lives under its profile's audio folder.
pub fn note_audio_rel_path(note_id: &str, part_index: u32) -> String {
    format!("{note_id}/part-{part_index}.ogg")
}

/// Accepts only a plain relative path of `/`-separated names. Refuses an absolute path, a drive
/// prefix, a backslash, a NUL, `.` or `..` segments and empty segments.
fn check_rel_path(path: &str) -> Result<()> {
    let unsafe_path = || ReplicaError::UnsafePath(format!("{path:?} is not a safe audio path"));
    if path.is_empty() || path.contains(['\\', '\0']) || path.starts_with('/') {
        return Err(unsafe_path());
    }
    let bytes = path.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return Err(unsafe_path());
    }
    if path
        .split('/')
        .any(|segment| segment.is_empty() || segment == "." || segment == "..")
    {
        return Err(unsafe_path());
    }
    Ok(())
}

const COLUMNS: &str = "audio_id, note_id, part_index, rel_path, channel_mode, duration_ms, bytes, \
                       peaks_rel_path, created_at, expires_at, deleted_at";

/// SQLite integers are signed; a negative one (a hand-edited file) reads as 0.
fn from_db(value: i64) -> u64 {
    u64::try_from(value).unwrap_or(0)
}

fn to_db(value: u64, what: &str) -> Result<i64> {
    i64::try_from(value).map_err(|_| ReplicaError::Invalid(format!("{what} is too large")))
}

fn audio_row(r: &rusqlite::Row<'_>) -> rusqlite::Result<NoteAudioRow> {
    Ok(NoteAudioRow {
        audio_id: r.get(0)?,
        note_id: r.get(1)?,
        part_index: r.get(2)?,
        rel_path: r.get(3)?,
        channel_mode: r.get(4)?,
        duration_ms: from_db(r.get(5)?),
        bytes: from_db(r.get(6)?),
        peaks_rel_path: r.get(7)?,
        created_at: r.get(8)?,
        expires_at: r.get(9)?,
        deleted_at: r.get(10)?,
    })
}

impl ReplicaStore {
    /// Adds a row. Refuses a path that is not a plain relative one; the table refuses a repeated
    /// id or path.
    pub fn insert_note_audio(&mut self, row: &NoteAudioRow) -> Result<()> {
        check_rel_path(&row.rel_path)?;
        if let Some(peaks) = &row.peaks_rel_path {
            check_rel_path(peaks)?;
        }
        let duration_ms = to_db(row.duration_ms, "durationMs")?;
        let bytes = to_db(row.bytes, "bytes")?;
        self.conn.execute(
            &format!(
                "INSERT INTO local_note_audio ({COLUMNS}) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)"
            ),
            params![
                row.audio_id,
                row.note_id,
                row.part_index,
                row.rel_path,
                row.channel_mode,
                duration_ms,
                bytes,
                row.peaks_rel_path,
                row.created_at,
                row.expires_at,
                row.deleted_at
            ],
        )?;
        Ok(())
    }

    /// Records what the finished file really holds.
    pub fn finish_note_audio(
        &mut self,
        audio_id: &str,
        duration_ms: u64,
        bytes: u64,
    ) -> Result<()> {
        let duration_ms = to_db(duration_ms, "durationMs")?;
        let bytes = to_db(bytes, "bytes")?;
        self.conn.execute(
            "UPDATE local_note_audio SET duration_ms = ?2, bytes = ?3 WHERE audio_id = ?1",
            params![audio_id, duration_ms, bytes],
        )?;
        Ok(())
    }

    /// One more than the highest part number the note ever had, deleted parts included, so a file
    /// name is never reused.
    pub fn next_note_audio_part_index(&self, note_id: &str) -> Result<u32> {
        Ok(self.conn.query_row(
            "SELECT COALESCE(MAX(part_index) + 1, 0) FROM local_note_audio WHERE note_id = ?1",
            [note_id],
            |r| r.get(0),
        )?)
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    /// A live (not deleted) row.
    pub fn get_note_audio(&self, audio_id: &str) -> Result<Option<NoteAudioRow>> {
        Ok(self
            .conn
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM local_note_audio
                     WHERE audio_id = ?1 AND deleted_at IS NULL"
                ),
                [audio_id],
                audio_row,
            )
            .optional()?)
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    /// The note's live parts, in recording order.
    pub fn list_note_audio(&self, note_id: &str) -> Result<Vec<NoteAudioRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM local_note_audio
             WHERE note_id = ?1 AND deleted_at IS NULL ORDER BY part_index"
        ))?;
        let rows = stmt.query_map([note_id], audio_row)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    /// Live parts whose expiry is at or before `now`, oldest expiry first. Parts with no expiry
    /// (`manual` retention) never appear.
    pub fn list_expired_note_audio(&self, now: i64) -> Result<Vec<NoteAudioRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM local_note_audio
             WHERE deleted_at IS NULL AND expires_at IS NOT NULL AND expires_at <= ?1
             ORDER BY expires_at, part_index, audio_id"
        ))?;
        let rows = stmt.query_map([now], audio_row)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    /// Soft-deletes a part: the row stays (it keeps its part number) and the first time wins.
    pub fn mark_note_audio_deleted(&mut self, audio_id: &str, now: i64) -> Result<()> {
        self.conn.execute(
            "UPDATE local_note_audio SET deleted_at = ?2
             WHERE audio_id = ?1 AND deleted_at IS NULL",
            params![audio_id, now],
        )?;
        Ok(())
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    /// Every row, deleted ones included, for the sweep that reconciles rows with files.
    pub fn list_all_note_audio(&self) -> Result<Vec<NoteAudioRow>> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM local_note_audio ORDER BY note_id, part_index"
        ))?;
        let rows = stmt.query_map([], audio_row)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    #[allow(dead_code)] // 4.6: the retention sweep and the audio commands read these rows
    pub fn delete_all_note_audio(&mut self) -> Result<()> {
        self.conn.execute("DELETE FROM local_note_audio", [])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
