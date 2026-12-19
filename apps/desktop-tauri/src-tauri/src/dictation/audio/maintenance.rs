//! What keeps the saved audio honest while the app is closed or crashed: the retention sweep and
//! the recovery of parts a crash left half-described.
//!
//! - **Retention.** A live row whose `expires_at` is at or before now loses its files first and is
//!   marked deleted second, so a failed delete leaves the row live and the next sweep retries it.
//!   A `manual` row (no expiry) is never touched. Deleting audio never touches note text.
//! - **Crash recovery.** A part is inserted with `duration_ms = 0` when recording starts and gets
//!   its real length when it ends. A row still at 0 whose session is over was cut short: its
//!   `bytes` become the file size and its `duration_ms` comes from the last complete Ogg page
//!   found in the last 64 KiB of the file (see [`scan_part`]). A row whose file is gone is marked
//!   deleted; a file with no complete audio page is deleted with its row.
//!
//! The sweep never touches the note that is being dictated to right now.

use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use super::catalog::{replica_key, AudioPaths};
use super::files::{delete_part_files, resolve_existing};
use super::fs::AudioFileSystem;
use super::recording::Clock;
use crate::replica::note_audio::NoteAudioRow;
use crate::replica::{ReplicaError, Replicas};

/// How much of a file's end recovery reads.
const TAIL_BYTES: u64 = 64 * 1024;
/// An Ogg page header without its segment table.
const PAGE_HEADER: usize = 27;
/// Opus counts time in 48 kHz units whatever the input rate was.
const GRANULE_RATE: u64 = 48_000;

/// What one sweep did. `failures` counts steps that will be tried again next time.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct SweepReport {
    /// Parts past their expiry whose files and row were retired.
    pub expired: u32,
    /// Interrupted parts whose length and size were restored from the file.
    pub recovered: u32,
    /// Interrupted parts retired because the file was gone or held no audio.
    pub discarded: u32,
    pub failures: u32,
}

/// The note being dictated to, so the sweep leaves its parts alone: `profile_key -> note id`.
pub type ActiveNote = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

pub struct Maintenance {
    pub replicas: Replicas,
    pub paths: AudioPaths,
    pub fs: Arc<dyn AudioFileSystem>,
    pub clock: Clock,
    pub active_note: ActiveNote,
}

/// What [`scan_part`] learned from a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PartScan {
    pub bytes: u64,
    /// `None` when no complete, valid audio page is in the tail.
    pub duration_ms: Option<u64>,
}

/// Ogg's CRC-32 (polynomial `0x04c11db7`, no reflection, zero start) over a page whose CRC field
/// is zeroed.
fn ogg_crc(page: &[u8]) -> u32 {
    let mut crc = 0u32;
    for (i, &byte) in page.iter().enumerate() {
        let byte = if (22..26).contains(&i) { 0 } else { byte };
        crc ^= u32::from(byte) << 24;
        for _ in 0..8 {
            crc = if crc & 0x8000_0000 != 0 {
                (crc << 1) ^ 0x04c1_1db7
            } else {
                crc << 1
            };
        }
    }
    crc
}

/// The granule position of the last complete page in `buf` that ends a packet, with a matching
/// CRC. A page cut off by the end of the buffer (or by the crash) is skipped.
fn last_page_granule(buf: &[u8]) -> Option<u64> {
    let mut start = buf.len().checked_sub(PAGE_HEADER)?;
    loop {
        if buf[start..].starts_with(b"OggS") && buf[start + 4] == 0 {
            let segments = usize::from(buf[start + 26]);
            let header_end = start + PAGE_HEADER + segments;
            if header_end <= buf.len() {
                let body: usize = buf[start + PAGE_HEADER..header_end]
                    .iter()
                    .map(|&b| usize::from(b))
                    .sum();
                let end = header_end + body;
                if end <= buf.len() {
                    let page = &buf[start..end];
                    let stored = u32::from_le_bytes(page[22..26].try_into().ok()?);
                    let granule = u64::from_le_bytes(page[6..14].try_into().ok()?);
                    // -1 means no packet ends on the page (it has nothing to date).
                    if stored == ogg_crc(page) && granule != u64::MAX {
                        return Some(granule);
                    }
                }
            }
        }
        start = start.checked_sub(1)?;
    }
}

/// The `pre_skip` of the `OpusHead` page at the start of the file (0 when it is not there).
fn pre_skip(head: &[u8]) -> u64 {
    // Page header (27) + one segment-table byte, then the packet: "OpusHead", version, channels,
    // then the little-endian pre-skip.
    if head.len() >= 40 && head.starts_with(b"OggS") && &head[28..36] == b"OpusHead" {
        u64::from(u16::from_le_bytes([head[38], head[39]]))
    } else {
        0
    }
}

/// The size of the file and how long its audio lasts.
///
/// The length is `(granule - pre_skip) / 48 kHz` for the last complete Ogg page in the final
/// 64 KiB. The granule is what the writer stamps on the last packet of a page, so for a page the
/// writer finished this is exact up to the millisecond rounding; a half-written last page is
/// ignored, which loses at most the last second of audio.
pub fn scan_part(path: &Path) -> io::Result<PartScan> {
    let mut file = File::open(path)?;
    let bytes = file.metadata()?.len();
    let mut head = Vec::new();
    (&mut file).take(64).read_to_end(&mut head)?;
    file.seek(SeekFrom::Start(bytes.saturating_sub(TAIL_BYTES)))?;
    let mut tail = Vec::new();
    (&mut file).take(TAIL_BYTES).read_to_end(&mut tail)?;
    let duration_ms = last_page_granule(&tail)
        .map(|granule| granule.saturating_sub(pre_skip(&head)) * 1000 / GRANULE_RATE);
    Ok(PartScan { bytes, duration_ms })
}

fn store_error(error: ReplicaError) -> String {
    error.to_string()
}

impl Maintenance {
    /// Sweeps now, by the wall clock.
    pub fn run(&self, profile_key: &str) -> SweepReport {
        self.sweep(profile_key, (self.clock)())
    }

    /// Retires what expired by `now`, then restores the parts a crash interrupted.
    pub fn sweep(&self, profile_key: &str, now: i64) -> SweepReport {
        let mut report = SweepReport::default();
        let Some(key) = replica_key(profile_key) else {
            report.failures += 1;
            return report;
        };
        self.expire(profile_key, &key, now, &mut report);
        self.recover(profile_key, &key, now, &mut report);
        report
    }

    fn skip(&self, profile_key: &str, row: &NoteAudioRow) -> bool {
        (self.active_note)(profile_key).is_some_and(|note| note == row.note_id)
    }

    fn mark_deleted(&self, key: &str, row: &NoteAudioRow, now: i64, report: &mut SweepReport) {
        if let Err(error) = self
            .replicas
            .with(key, |s| s.mark_note_audio_deleted(&row.audio_id, now))
        {
            eprintln!(
                "audio sweep: could not mark {} deleted: {error}",
                row.audio_id
            );
            report.failures += 1;
        }
    }

    fn expire(&self, profile_key: &str, key: &str, now: i64, report: &mut SweepReport) {
        let rows = match self.replicas.with(key, |s| s.list_expired_note_audio(now)) {
            Ok(rows) => rows,
            Err(error) => {
                eprintln!("audio sweep: {}", store_error(error));
                report.failures += 1;
                return;
            }
        };
        for row in rows {
            if self.skip(profile_key, &row) {
                continue;
            }
            match delete_part_files(self.fs.as_ref(), &self.paths, profile_key, &row) {
                Ok(()) => {
                    self.mark_deleted(key, &row, now, report);
                    report.expired += 1;
                }
                Err(error) => {
                    eprintln!("audio sweep: could not delete {}: {error}", row.audio_id);
                    report.failures += 1;
                }
            }
        }
    }

    fn recover(&self, profile_key: &str, key: &str, now: i64, report: &mut SweepReport) {
        let rows = match self.replicas.with(key, |s| s.list_all_note_audio()) {
            Ok(rows) => rows,
            Err(error) => {
                eprintln!("audio sweep: {}", store_error(error));
                report.failures += 1;
                return;
            }
        };
        let interrupted = rows
            .into_iter()
            .filter(|row| row.deleted_at.is_none() && row.duration_ms == 0);
        for row in interrupted {
            if self.skip(profile_key, &row) {
                continue;
            }
            let scan = match resolve_existing(&self.paths, profile_key, &row.rel_path) {
                Ok(Some(path)) => match scan_part(&path) {
                    Ok(scan) => Some(scan),
                    Err(error) => {
                        eprintln!("audio sweep: could not read {}: {error}", row.audio_id);
                        report.failures += 1;
                        continue;
                    }
                },
                Ok(None) => None,
                Err(error) => {
                    eprintln!("audio sweep: {}: {error}", row.audio_id);
                    report.failures += 1;
                    continue;
                }
            };
            match scan {
                Some(PartScan {
                    bytes,
                    duration_ms: Some(duration_ms),
                }) if duration_ms > 0 => {
                    match self.replicas.with(key, |s| {
                        s.finish_note_audio(&row.audio_id, duration_ms, bytes)
                    }) {
                        Ok(()) => report.recovered += 1,
                        Err(error) => {
                            eprintln!("audio sweep: {}: {error}", row.audio_id);
                            report.failures += 1;
                        }
                    }
                }
                // No file, or nothing playable in it: retire the row (and any leftovers).
                _ => match delete_part_files(self.fs.as_ref(), &self.paths, profile_key, &row) {
                    Ok(()) => {
                        self.mark_deleted(key, &row, now, report);
                        report.discarded += 1;
                    }
                    Err(error) => {
                        eprintln!("audio sweep: could not delete {}: {error}", row.audio_id);
                        report.failures += 1;
                    }
                },
            }
        }
    }
}

#[cfg(test)]
mod tests;
