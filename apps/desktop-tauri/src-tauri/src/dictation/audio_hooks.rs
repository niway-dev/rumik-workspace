//! What the dictation service does around a saved recording: start it, report it, end it.
//!
//! Every report is checked against the session's generation under the state lock, the same guard
//! the transcript uses, so a recording that ends late (a slow disk, a cancelled session) never
//! changes the status or the rows of a newer session. The rows themselves are per recording: a
//! stale session only ever finishes its own.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use super::audio::ogg_opus::AudioChannels;
use super::audio::recording::{self, Hooks, RateLimit, RecordingCell, Started};
use super::capture::CaptureHandle;
use super::events::DictationNotice;
use super::meeting::SessionMode;
use super::service::{lock, Inner, Shared};
use super::settings::DictationSettings;

/// At most one "audio was skipped" notice per this long.
const GAP_NOTICE_EVERY: Duration = Duration::from_secs(10);

const MSG_NO_AUDIO_STORE: &str =
    "Audio could not be saved: saving is not available. Dictation keeps running without it.";

/// What an ended session leaves to release outside the state lock: the capture handle (dropping
/// it joins the capture thread) and the recording (closing it waits for the encoder).
pub(super) struct Teardown {
    pub generation: u64,
    pub handle: Option<Box<dyn CaptureHandle>>,
    /// The system-audio capture of a meeting.
    pub system_handle: Option<Box<dyn CaptureHandle>>,
    pub recording: Option<Arc<RecordingCell>>,
}

impl Teardown {
    /// Stops both captures first, so the last audio reaches the recorder before it is closed.
    pub fn run(self, shared: &Shared) {
        drop(self.handle);
        drop(self.system_handle);
        if let Some(cell) = self.recording {
            shared.finish_recording(self.generation, &cell);
        }
    }
}

impl Shared {
    /// Starts the recording of a session. An `Err` is the sentence for the member: dictation
    /// goes on without audio.
    pub(super) fn begin_audio(
        self: &Arc<Self>,
        generation: u64,
        session_id: &str,
        settings: &DictationSettings,
        note_id: &str,
        profile_key: &str,
        mode: SessionMode,
    ) -> Result<Started, String> {
        let Some(saving) = self.audio.as_ref() else {
            return Err(MSG_NO_AUDIO_STORE.to_string());
        };
        let failed = Arc::new(AtomicBool::new(false));
        let weak: Weak<Shared> = Arc::downgrade(self);
        let limit = RateLimit::new(GAP_NOTICE_EVERY);
        let gap_weak = weak.clone();
        let gap_session = session_id.to_string();
        let failure_session = session_id.to_string();
        let failure_flag = Arc::clone(&failed);
        let own_flag = Arc::clone(&failed);
        let hooks = Hooks {
            on_gap: Arc::new(move |_start_ms, _duration_ms| {
                if !limit.allow(Instant::now()) {
                    return;
                }
                if let Some(shared) = gap_weak.upgrade() {
                    shared.notice_for(
                        generation,
                        &gap_session,
                        "gap",
                        "The disk could not keep up: a stretch of the saved audio is silent. \
                         The transcript is not affected.",
                    );
                }
            }),
            on_failure: Arc::new(move |why| {
                failure_flag.store(true, Ordering::SeqCst);
                if let Some(shared) = weak.upgrade() {
                    shared.recorder_failed(generation, &failure_session, &why, Some(&own_flag));
                }
            }),
            failed,
        };
        recording::begin(
            saving,
            settings.retention,
            profile_key,
            note_id,
            match mode {
                SessionMode::Dictation => AudioChannels::Mono,
                SessionMode::Meeting => AudioChannels::Stereo,
            },
            hooks,
        )
        .map_err(|error| {
            format!("Audio could not be saved: {error}. Dictation keeps running without it.")
        })
    }

    /// Publishes a notice for `generation`, unless that session is over.
    fn notice_for(&self, generation: u64, session_id: &str, kind: &str, message: &str) {
        let inner = lock(&self.inner);
        self.notice_locked(&inner, generation, session_id, kind, message);
    }

    pub(super) fn notice_locked(
        &self,
        inner: &Inner,
        generation: u64,
        session_id: &str,
        kind: &str,
        message: &str,
    ) {
        if inner.generation != generation {
            return;
        }
        self.events.notice(&DictationNotice {
            session_id: session_id.to_string(),
            kind: kind.to_string(),
            message: message.to_string(),
        });
    }

    /// The encoder could not write any more: the status stops claiming that audio is saved and
    /// transcription goes on. A part that was already replaced by a retarget only raises the
    /// notice: the part being written now still saves.
    pub(super) fn recorder_failed(
        &self,
        generation: u64,
        session_id: &str,
        why: &str,
        part: Option<&Arc<AtomicBool>>,
    ) {
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return;
        }
        let replaced = match (
            part,
            inner.session.as_ref().and_then(|s| s.recording.as_ref()),
        ) {
            (Some(flag), Some(current)) => !current.has_failure_flag(flag),
            _ => false,
        };
        if inner.status.saving_audio && !replaced {
            let mut status = inner.status.clone();
            status.saving_audio = false;
            self.publish_locked(&mut inner, status);
        }
        self.notice_locked(
            &inner,
            generation,
            session_id,
            "audio",
            &format!(
                "Audio stopped saving: {why}. Dictation keeps running; what was saved so far stays."
            ),
        );
    }

    /// Ends the recording in `cell` (once: the first caller takes it) and stores its real size.
    /// Runs outside the state lock because closing the file waits for the encoder. When the
    /// session is still current, the status goes back to `saving_audio = false`.
    pub(super) fn finish_recording(&self, generation: u64, cell: &RecordingCell) {
        self.finish_part(generation, cell, true);
    }

    /// [`Self::finish_recording`] for a part a retarget replaced: the session goes on saving into
    /// the next part, so the status keeps `saving_audio` (`clear_saving` false).
    pub(super) fn finish_part(&self, generation: u64, cell: &RecordingCell, clear_saving: bool) {
        let Some(recording) = cell.take() else {
            return;
        };
        let result = recording.finish();
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return;
        }
        if clear_saving && inner.status.saving_audio {
            let mut status = inner.status.clone();
            status.saving_audio = false;
            self.publish_locked(&mut inner, status);
        }
        if let (Err(error), false) = (result, cell.failed()) {
            let session_id = inner.status.session_id.clone();
            self.notice_locked(
                &inner,
                generation,
                &session_id,
                "audio",
                &format!("The saved audio could not be finished: {error}."),
            );
        }
    }
}
