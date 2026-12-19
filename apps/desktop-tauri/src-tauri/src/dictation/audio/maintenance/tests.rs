//! The sweep and the crash recovery, over a real replica and real files in a temp folder.

use std::io;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use super::*;
use crate::dictation::audio::files::part_file_names;
use crate::dictation::audio::fs::{AudioFileSystem, AudioSink, StdAudioFs};
use crate::dictation::audio::ogg_opus::{OggOpusWriter, WriterStats};
use crate::dictation::audio::test_support::{part_row, temp_dir};

const PROFILE: &str = "0123456789abcdef0123456789abcdef";

/// The real file system, except that removing a file can be made to fail.
#[derive(Default)]
struct FlakyRemove {
    fail: Arc<AtomicBool>,
}

impl AudioFileSystem for FlakyRemove {
    fn create_dir_all(&self, dir: &Path) -> io::Result<()> {
        StdAudioFs.create_dir_all(dir)
    }
    fn create_new(&self, path: &Path) -> io::Result<Box<dyn AudioSink>> {
        StdAudioFs.create_new(path)
    }
    fn write_synced(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        StdAudioFs.write_synced(path, bytes)
    }
    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        StdAudioFs.rename(from, to)
    }
    fn sync_dir(&self, dir: &Path) -> io::Result<()> {
        StdAudioFs.sync_dir(dir)
    }
    fn remove_file(&self, path: &Path) -> io::Result<()> {
        if self.fail.load(Ordering::SeqCst) {
            return Err(io::Error::other("injected delete failure"));
        }
        StdAudioFs.remove_file(path)
    }
}

struct Rig {
    maintenance: Maintenance,
    root: std::path::PathBuf,
    key: String,
    active: Arc<Mutex<Option<String>>>,
    fail_remove: Arc<AtomicBool>,
    now: Arc<Mutex<i64>>,
}

impl Rig {
    fn new() -> Self {
        let root = temp_dir("maintenance");
        let key = format!("{PROFILE}.db");
        let replicas = Replicas::default();
        replicas
            .open(&key, &root.join("replicas").join(&key))
            .unwrap();
        let active = Arc::new(Mutex::new(None));
        let now = Arc::new(Mutex::new(1_000));
        let fs = FlakyRemove::default();
        let fail_remove = Arc::clone(&fs.fail);
        let (active_for_note, clock_now) = (Arc::clone(&active), Arc::clone(&now));
        let maintenance = Maintenance {
            replicas,
            paths: AudioPaths::new(root.join("note-audio")),
            fs: Arc::new(fs),
            clock: Arc::new(move || *clock_now.lock().unwrap()),
            active_note: Arc::new(move |_| active_for_note.lock().unwrap().clone()),
        };
        Self {
            maintenance,
            root,
            key,
            active,
            fail_remove,
            now,
        }
    }

    fn insert(&self, row: &NoteAudioRow) {
        self.maintenance
            .replicas
            .with(&self.key, |s| s.insert_note_audio(row))
            .unwrap();
    }

    fn live(&self, audio_id: &str) -> Option<NoteAudioRow> {
        self.maintenance
            .replicas
            .with(&self.key, |s| s.get_note_audio(audio_id))
            .unwrap()
    }

    fn file(&self, rel: &str) -> std::path::PathBuf {
        self.root.join("note-audio").join(PROFILE).join(rel)
    }

    fn write(&self, rel: &str, bytes: &[u8]) {
        let path = self.file(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, bytes).unwrap();
    }

    /// A finished part: row and the three files.
    fn finished_part(&self, note: &str, index: u32, expires_at: Option<i64>) -> NoteAudioRow {
        let mut row = part_row(note, index);
        row.expires_at = expires_at;
        self.insert(&row);
        for name in part_file_names(&row) {
            self.write(&name, b"x");
        }
        row
    }

    /// A part a crash left at duration 0, with a real Ogg file of `bytes`.
    fn interrupted_part(&self, note: &str, index: u32, bytes: &[u8]) -> NoteAudioRow {
        let mut row = part_row(note, index);
        row.duration_ms = 0;
        row.bytes = 0;
        self.insert(&row);
        self.write(&row.rel_path, bytes);
        row
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

/// `seconds` of noise (a tone would encode to almost nothing), as a finished Ogg Opus file.
fn ogg_file(seconds: f32) -> (Vec<u8>, WriterStats) {
    let mut seed = 0x2545_f491_4f6c_dd1du64;
    let samples: Vec<f32> = (0..(seconds * 16_000.0) as usize)
        .map(|_| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            ((seed % 2_000) as f32 / 1_000.0 - 1.0) * 0.3
        })
        .collect();
    let mut writer = OggOpusWriter::new(Vec::new()).unwrap();
    writer.write(&samples).unwrap();
    let (stats, bytes) = writer.finish_into().unwrap();
    (bytes, stats)
}

#[test]
fn a_part_expires_exactly_at_its_expiry_and_a_manual_part_never_does() {
    let rig = Rig::new();
    let due = rig.finished_part("n1", 0, Some(100));
    let later = rig.finished_part("n1", 1, Some(101));
    let manual = rig.finished_part("n1", 2, None);

    let report = rig.maintenance.sweep(PROFILE, 100);

    assert_eq!(
        report,
        SweepReport {
            expired: 1,
            ..SweepReport::default()
        }
    );
    assert!(rig.live(&due.audio_id).is_none());
    for name in part_file_names(&due) {
        assert!(!rig.file(&name).exists(), "{name} is deleted");
    }
    for kept in [&later, &manual] {
        assert!(rig.live(&kept.audio_id).is_some());
        assert!(rig.file(&kept.rel_path).exists());
    }
    // The row stays as a soft delete: its part number is never reused.
    let index = rig
        .maintenance
        .replicas
        .with(&rig.key, |s| s.next_note_audio_part_index("n1"))
        .unwrap();
    assert_eq!(index, 3);
    // Later, the next one goes too; the manual one still stays.
    assert_eq!(rig.maintenance.sweep(PROFILE, 10_000_000).expired, 1);
    assert!(rig.live(&manual.audio_id).is_some());
}

#[test]
fn a_failed_delete_leaves_the_row_live_and_the_next_sweep_retries_it() {
    let rig = Rig::new();
    let row = rig.finished_part("n1", 0, Some(5));
    rig.fail_remove.store(true, Ordering::SeqCst);

    let report = rig.maintenance.sweep(PROFILE, 10);

    assert_eq!(
        report,
        SweepReport {
            failures: 1,
            ..SweepReport::default()
        }
    );
    assert!(
        rig.live(&row.audio_id).is_some(),
        "the row waits for the retry"
    );
    rig.fail_remove.store(false, Ordering::SeqCst);
    let retry = rig.maintenance.sweep(PROFILE, 11);
    assert_eq!(
        retry,
        SweepReport {
            expired: 1,
            ..SweepReport::default()
        }
    );
    assert!(rig.live(&row.audio_id).is_none());
    assert!(!rig.file(&row.rel_path).exists());
}

#[test]
fn a_part_whose_files_are_already_gone_still_expires() {
    let rig = Rig::new();
    let mut row = part_row("n1", 0);
    row.expires_at = Some(1);
    rig.insert(&row);
    let report = rig.maintenance.sweep(PROFILE, 2);
    assert_eq!(report.expired, 1);
    assert!(rig.live(&row.audio_id).is_none());
}

#[test]
fn deleting_audio_never_touches_note_text() {
    let rig = Rig::new();
    rig.finished_part("n1", 0, Some(1));
    let before = rig
        .maintenance
        .replicas
        .with(&rig.key, |s| s.list_offline_note_drafts(None))
        .unwrap();
    rig.maintenance.sweep(PROFILE, 2);
    let after = rig
        .maintenance
        .replicas
        .with(&rig.key, |s| s.list_offline_note_drafts(None))
        .unwrap();
    assert_eq!(before, after);
}

#[test]
fn a_truncated_but_valid_ogg_is_recovered_up_to_its_last_complete_page() {
    let rig = Rig::new();
    let (bytes, stats) = ogg_file(3.5);
    // Cut inside the end-of-stream page, as a crash in the middle of a write would.
    let truncated = &bytes[..bytes.len() - 7];
    let row = rig.interrupted_part("n1", 0, truncated);

    let report = rig.maintenance.sweep(PROFILE, 5_000);

    assert_eq!(
        report,
        SweepReport {
            recovered: 1,
            ..SweepReport::default()
        }
    );
    let stored = rig.live(&row.audio_id).unwrap();
    assert_eq!(stored.bytes, truncated.len() as u64);
    assert!(
        (2_000..=stats.duration_ms).contains(&stored.duration_ms),
        "{} ms of {} ms",
        stored.duration_ms,
        stats.duration_ms
    );
    assert!(rig.file(&row.rel_path).exists(), "recovery keeps the audio");
}

#[test]
fn a_complete_file_is_recovered_to_the_length_the_writer_reported() {
    let rig = Rig::new();
    // Longer than the 64 KiB window, so only the tail is read.
    let (bytes, stats) = ogg_file(30.0);
    assert!(bytes.len() > 64 * 1024, "{} bytes", bytes.len());
    let row = rig.interrupted_part("n1", 0, &bytes);
    rig.maintenance.sweep(PROFILE, 5_000);
    let stored = rig.live(&row.audio_id).unwrap();
    assert_eq!(stored.bytes, bytes.len() as u64);
    assert_eq!(stored.duration_ms, stats.duration_ms);
}

#[test]
fn a_damaged_last_page_falls_back_to_the_page_before_it() {
    let rig = Rig::new();
    let (mut bytes, stats) = ogg_file(3.5);
    let last = bytes.len() - 3;
    bytes[last] ^= 0xff; // the checksum no longer matches
    let row = rig.interrupted_part("n1", 0, &bytes);
    rig.maintenance.sweep(PROFILE, 5_000);
    let stored = rig.live(&row.audio_id).unwrap();
    assert!((1_000..stats.duration_ms).contains(&stored.duration_ms));
}

#[test]
fn the_part_of_the_running_session_is_not_recovered() {
    let rig = Rig::new();
    let (bytes, _) = ogg_file(2.0);
    let live = rig.interrupted_part("n_live", 0, &bytes);
    let crashed = rig.interrupted_part("n_old", 0, &bytes);
    *rig.active.lock().unwrap() = Some("n_live".to_string());

    let report = rig.maintenance.sweep(PROFILE, 5_000);

    assert_eq!(report.recovered, 1);
    assert_eq!(
        rig.live(&live.audio_id).unwrap().duration_ms,
        0,
        "still being written"
    );
    assert!(rig.live(&crashed.audio_id).unwrap().duration_ms > 0);
    *rig.active.lock().unwrap() = None;
    assert_eq!(
        rig.maintenance.sweep(PROFILE, 5_001).recovered,
        1,
        "once the session ends"
    );
}

#[test]
fn an_expired_part_of_the_running_session_waits_for_it_to_end() {
    let rig = Rig::new();
    let row = rig.finished_part("n_live", 0, Some(1));
    *rig.active.lock().unwrap() = Some("n_live".to_string());
    assert_eq!(rig.maintenance.sweep(PROFILE, 2), SweepReport::default());
    assert!(rig.live(&row.audio_id).is_some());
}

#[test]
fn a_row_whose_file_is_gone_is_marked_deleted_and_so_is_one_with_no_audio() {
    let rig = Rig::new();
    let mut gone = part_row("n1", 0);
    gone.duration_ms = 0;
    rig.insert(&gone);
    let empty = rig.interrupted_part("n1", 1, b"");
    let garbage = rig.interrupted_part("n1", 2, &[7u8; 4_000]);
    rig.write("n1/part-2.peaks.bin", b"left over");

    let report = rig.maintenance.sweep(PROFILE, 5_000);

    assert_eq!(
        report,
        SweepReport {
            discarded: 3,
            ..SweepReport::default()
        }
    );
    for row in [&gone, &empty, &garbage] {
        assert!(rig.live(&row.audio_id).is_none());
        assert!(!rig.file(&row.rel_path).exists());
    }
    assert!(!rig.file("n1/part-2.peaks.bin").exists());
}

#[test]
fn a_part_without_a_peaks_file_is_recovered_all_the_same() {
    let rig = Rig::new();
    let (bytes, _) = ogg_file(2.0);
    let row = rig.interrupted_part("n1", 0, &bytes);
    assert!(!rig.file("n1/part-0.peaks.bin").exists());
    assert_eq!(rig.maintenance.sweep(PROFILE, 1).recovered, 1);
    assert!(rig.live(&row.audio_id).unwrap().duration_ms > 0);
}

#[test]
fn sweeping_twice_changes_nothing_the_second_time() {
    let rig = Rig::new();
    let (bytes, _) = ogg_file(2.0);
    rig.finished_part("n1", 0, Some(1));
    rig.interrupted_part("n2", 0, &bytes);
    let first = rig.maintenance.sweep(PROFILE, 10);
    assert_eq!((first.expired, first.recovered), (1, 1));
    assert_eq!(rig.maintenance.sweep(PROFILE, 10), SweepReport::default());
}

#[test]
fn run_reads_the_clock_and_a_closed_or_bad_profile_is_a_failure_not_a_panic() {
    let rig = Rig::new();
    let row = rig.finished_part("n1", 0, Some(500));
    *rig.now.lock().unwrap() = 499;
    assert_eq!(rig.maintenance.run(PROFILE).expired, 0);
    *rig.now.lock().unwrap() = 500;
    assert_eq!(rig.maintenance.run(PROFILE).expired, 1);
    assert!(rig.live(&row.audio_id).is_none());

    rig.maintenance.replicas.close(&rig.key);
    assert_eq!(rig.maintenance.sweep(PROFILE, 1).failures, 2);
    assert_eq!(rig.maintenance.sweep("../x", 1).failures, 1);
}
