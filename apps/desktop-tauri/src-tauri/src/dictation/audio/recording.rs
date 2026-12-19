//! One saved recording of a dictation session: the recorder, the row that lists it, and the rules
//! for starting and ending both.
//!
//! [`begin`] creates the part's file and inserts its `local_note_audio` row at once (duration 0,
//! bytes 0), so a crash leaves a row to recover. [`Recording::finish`] closes the file (bounded
//! wait) and stores its real length and size. The dictation service decides when each happens and
//! what the member sees; nothing here publishes an event.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::catalog::{AudioCatalog, AudioPaths};
use super::fs::{AudioFileSystem, StdAudioFs};
use super::ogg_opus::AudioChannels;
use super::recorder::{
    AudioRecorder, FailureCallback, GapCallback, RecorderConfig, RecorderPusher,
};
use crate::dictation::settings::Retention;
use crate::dictation::{DictationError, DictationResult};
use crate::replica::note_audio::{note_audio_rel_path, NoteAudioRow};

const DAY_MS: i64 = 86_400_000;

/// Milliseconds since the Unix epoch; injectable so a test fixes `created_at`.
pub type Clock = Arc<dyn Fn() -> i64 + Send + Sync>;

/// The wall clock in milliseconds since the Unix epoch.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

/// Everything the service needs to save audio. Without it `saveAudio` cannot do anything and
/// dictation says so instead of pretending to record.
pub struct AudioSaving {
    pub catalog: Arc<dyn AudioCatalog>,
    pub paths: AudioPaths,
    pub fs: Arc<dyn AudioFileSystem>,
    pub clock: Clock,
    /// Samples the recorder queue may hold; the recorder's default (five seconds) when `None`.
    pub queue_samples: Option<usize>,
    /// How long ending a recording waits for the encoder.
    pub finish_timeout: Duration,
}

impl AudioSaving {
    /// The real file system and the wall clock.
    pub fn system(catalog: Arc<dyn AudioCatalog>, paths: AudioPaths) -> Self {
        Self {
            catalog,
            paths,
            fs: Arc::new(StdAudioFs),
            clock: Arc::new(now_ms),
            queue_samples: None,
            finish_timeout: RecorderConfig::default().finish_timeout,
        }
    }
}

/// A part that is being written.
pub struct Recording {
    recorder: AudioRecorder,
    audio_id: String,
    profile_key: String,
    catalog: Arc<dyn AudioCatalog>,
}

impl Recording {
    /// Closes the file and stores its real length and size in the row. When the file could not be
    /// closed cleanly the row keeps the zeros it was created with.
    pub fn finish(self) -> DictationResult<()> {
        let part = self.recorder.finish()?;
        self.catalog.finish_part(
            &self.profile_key,
            &self.audio_id,
            part.duration_ms,
            part.bytes,
        )
    }
}

/// Holds the recording until whoever ends the session takes it: taking is what makes ending
/// idempotent, so the worker, `cancel` and a capture error never finish one part twice.
pub struct RecordingCell {
    slot: Mutex<Option<Recording>>,
    /// Set when the encoder reported a write failure: the member was already told.
    failed: Arc<AtomicBool>,
}

impl RecordingCell {
    pub fn take(&self) -> Option<Recording> {
        self.slot.lock().unwrap_or_else(|e| e.into_inner()).take()
    }

    /// Whether `flag` is the failure flag of this recording's hooks.
    pub fn has_failure_flag(&self, flag: &Arc<AtomicBool>) -> bool {
        Arc::ptr_eq(&self.failed, flag)
    }

    pub fn failed(&self) -> bool {
        self.failed.load(Ordering::SeqCst)
    }
}

/// A recording that started: the cell the session keeps and the handle the worker pushes into.
pub struct Started {
    pub cell: Arc<RecordingCell>,
    pub pusher: RecorderPusher,
}

pub struct Hooks {
    pub on_gap: GapCallback,
    pub on_failure: FailureCallback,
    /// The flag `on_failure` sets, shared with the cell.
    pub failed: Arc<AtomicBool>,
}

fn new_audio_id(now_ms: i64) -> String {
    let random = RandomState::new().build_hasher().finish() as u32;
    format!("au-{now_ms:x}-{random:08x}")
}

/// How many stray part files `begin` steps over before it gives up.
const MAX_STRAY_PARTS: u32 = 16;

/// Creates `<part dir>/part-<n>.ogg` and its row, mono or stereo (`channels`). When the row cannot be stored the file is
/// closed and removed again, so no recorder or file is left without a row.
pub fn begin(
    saving: &AudioSaving,
    retention: Retention,
    profile_key: &str,
    note_id: &str,
    channels: AudioChannels,
    hooks: Hooks,
) -> DictationResult<Started> {
    let dir = saving.paths.part_dir(profile_key, note_id)?;
    let mut part_index = saving.catalog.next_part_index(profile_key, note_id)?;
    let defaults = RecorderConfig::default();
    // A crash between creating a part's file and storing its row leaves a file no row knows about,
    // and `create_new` refuses to overwrite it: skip to the next free index instead of failing
    // for good. The stray file is removed with the note's folder.
    let mut taken = 0u32;
    let recorder = loop {
        let started = AudioRecorder::start_with(
            Arc::clone(&saving.fs),
            dir.clone(),
            part_index,
            RecorderConfig {
                queue_samples: saving.queue_samples.unwrap_or(defaults.queue_samples),
                channels,
                finish_timeout: saving.finish_timeout,
                serial: None,
                on_gap: Some(Arc::clone(&hooks.on_gap)),
                on_failure: Some(Arc::clone(&hooks.on_failure)),
            },
        );
        match started {
            Ok(recorder) => break recorder,
            Err(DictationError::Io(error))
                if error.kind() == std::io::ErrorKind::AlreadyExists && taken < MAX_STRAY_PARTS =>
            {
                taken += 1;
                part_index += 1;
            }
            Err(error) => return Err(error),
        }
    };
    let created_at = (saving.clock)();
    let row = NoteAudioRow {
        audio_id: new_audio_id(created_at),
        note_id: note_id.to_string(),
        part_index,
        rel_path: note_audio_rel_path(note_id, part_index),
        channel_mode: match channels {
            AudioChannels::Mono => "mono",
            AudioChannels::Stereo => "stereo",
        }
        .to_string(),
        duration_ms: 0,
        bytes: 0,
        peaks_rel_path: Some(format!("{note_id}/part-{part_index}.peaks.bin")),
        created_at,
        expires_at: retention
            .days()
            .map(|days| created_at.saturating_add(i64::from(days) * DAY_MS)),
        deleted_at: None,
    };
    if let Err(error) = saving.catalog.insert_part(profile_key, &row) {
        let _ = recorder.finish();
        for name in [
            format!("part-{part_index}.ogg"),
            format!("part-{part_index}.peaks.bin"),
            format!("part-{part_index}.gaps.json"),
        ] {
            let _ = saving.fs.remove_file(&dir.join(name));
        }
        return Err(error);
    }
    let pusher = recorder.pusher();
    let cell = Arc::new(RecordingCell {
        slot: Mutex::new(Some(Recording {
            recorder,
            audio_id: row.audio_id,
            profile_key: profile_key.to_string(),
            catalog: Arc::clone(&saving.catalog),
        })),
        failed: hooks.failed,
    });
    Ok(Started { cell, pusher })
}

/// Lets one event through per interval; the rest are dropped (a gap notice per dropped chunk
/// would bury the member in them).
pub struct RateLimit {
    interval: Duration,
    last: Mutex<Option<Instant>>,
}

impl RateLimit {
    pub fn new(interval: Duration) -> Self {
        Self {
            interval,
            last: Mutex::new(None),
        }
    }

    pub fn allow(&self, now: Instant) -> bool {
        let mut last = self.last.lock().unwrap_or_else(|e| e.into_inner());
        match *last {
            Some(previous) if now.saturating_duration_since(previous) < self.interval => false,
            _ => {
                *last = Some(now);
                true
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_rate_limit_lets_one_event_through_per_interval() {
        let limit = RateLimit::new(Duration::from_secs(10));
        let t0 = Instant::now();
        assert!(limit.allow(t0));
        assert!(!limit.allow(t0 + Duration::from_secs(9)));
        assert!(limit.allow(t0 + Duration::from_secs(10)));
        assert!(!limit.allow(t0 + Duration::from_secs(11)));
    }
}
