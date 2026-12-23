//! The dictation service: microphone -> segmenter -> speech engine -> text events.
//!
//! One session at a time. `start` opens the capture; its sink pushes 16 kHz mono frames into a
//! bounded channel; one `dictation-worker` thread (see [`super::worker`]) cuts them into phrases
//! and transcribes them one after another, outside every lock of this service.
//!
//! Rules this file enforces:
//!
//! - **A status never lies.** `Listening` is published only after the capture backend returned
//!   `Ok`; a failed start leaves `Error` and nothing running; a dead device ends the session as
//!   `Error`.
//! - **A generation guard.** Every session has a generation number. `cancel`, `shutdown`, a
//!   capture error, a worker panic and a new `start` bump it, and a worker whose generation is no
//!   longer current delivers nothing, even when its decode finishes later.
//! - **`stop` is not `cancel`.** `stop` ends the capture (the backend flushes its resampler tail
//!   first), lets the worker flush the segmenter's open phrase and transcribe what is queued,
//!   delivers it so the last sentence is not lost, then goes `Idle`. After a 20 s deadline the
//!   rest is discarded with a notice. `cancel` discards everything at once, also during a drain.
//! - **Opt-in.** `start` refuses while `enabled` is false or the model is not installed.
//!   `start_meeting` also refuses until the member turned meeting mode on after accepting the
//!   participant consent, and while this machine cannot capture system audio.
//! - **A meeting is one session with two captures.** The microphone starts first, then the system
//!   audio; if the second fails the first is dropped and nothing runs. Either one dying ends the
//!   whole session as an error, so a status never claims a side that is not captured.
//!
//! Lock order, everywhere: `settings_serial`, then `retarget_serial`, then the audio slot, then
//! `inner`. No lock is held across a capture start, a recorder start or an event callback that
//! re-enters the service.
//!
//! Events are published with the state lock held, which keeps their order; an events
//! implementation must not call back into the service.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{sync_channel, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::audio::catalog::{profile_stem, valid_note_id};
use super::audio::recording::{self, AudioSaving, RecordingCell};
use super::audio_hooks::Teardown;
use super::capture::{CaptureBackend, CaptureHandle, ErrorSink, FrameSink};
use super::events::{
    DictationEvents, DictationPhase, DictationStateChanged, SilenceGuard, Transcriber,
};
use super::meeting::{Chunk, MeetingBackends, SessionMode, Speaker, SystemAudioSupport};
use super::segmenter::SegmenterConfig;
use super::settings::{
    DictationSettings, DictationSettingsPatch, DictationSettingsStore, MSG_CONSENT_FIRST,
};
use super::worker::{lock_slot, AudioSlot, Worker, WorkerAudio, WorkerControl, WorkerInput};
use super::DictationError;

const MSG_OFF: &str = "Dictation is off. Turn it on in Settings.";
const MSG_NO_MODEL: &str = "Install the speech model in Settings first.";
const MSG_OTHER_NOTE: &str = "Dictation is already running in another note.";
const MSG_FINISHING: &str = "Dictation is finishing the last phrase. Try again in a moment.";
const MSG_NOT_LISTENING: &str = "Dictation is not listening, so it cannot move to another note.";
const MSG_NOT_PAUSABLE: &str = "Dictation is not listening, so it cannot be paused.";
const MSG_NOT_PAUSED: &str = "Dictation is not paused, so it cannot resume.";
const MSG_PAUSED: &str = "Dictation is paused. Resume it or stop it first.";
const MSG_MUTE_MEETING_ONLY: &str =
    "Only a meeting has a microphone to mute apart from the call audio.";
const MSG_NOT_MUTABLE: &str =
    "Dictation is not listening, so the microphone cannot be muted or unmuted.";
const MSG_NOT_KEEPABLE: &str =
    "Dictation is not listening, so there is no silence warning to keep.";
const MSG_BAD_IDS: &str = "Dictation could not start for this note.";
const MSG_MEETING_OFF: &str = "Meeting mode is off. Turn it on in Settings.";
const MSG_NO_MEETING: &str = "Meeting mode is not available in this build.";
const MSG_OTHER_MODE: &str =
    "Another capture mode is already running in this note. Stop it before starting this one.";

/// Tuning of the pipeline; tests shrink it.
#[derive(Debug, Clone)]
pub struct ServiceConfig {
    pub segmenter: SegmenterConfig,
    /// Frames the capture thread may have queued for the worker (chunks, not samples).
    pub channel_chunks: usize,
    /// Phrases that may wait for the decoder; the oldest is dropped past this (about 96 s).
    pub max_queued_segments: usize,
    /// How long `stop` may keep transcribing before it discards the rest.
    pub drain_deadline: Duration,
    /// Minimum time between two live interim decodes of the same speaker.
    pub partial_interval: Duration,
    /// New samples a speaker must accumulate before another live preview decode.
    pub partial_min_new_samples: usize,
    /// Silence in a plain dictation session past which a warning is published.
    pub voice_silence_warn: Duration,
    /// Silence in a plain dictation session past which the session stops and saves.
    pub voice_silence_stop: Duration,
    /// Silence in a meeting session past which a warning is published.
    pub meeting_silence_warn: Duration,
    /// Silence in a meeting session past which the session stops and saves.
    pub meeting_silence_stop: Duration,
    /// How long a session may stay paused before it stops and saves.
    pub paused_auto_stop: Duration,
}

impl Default for ServiceConfig {
    fn default() -> Self {
        Self {
            segmenter: SegmenterConfig::default(),
            channel_chunks: 4096,
            max_queued_segments: 8,
            drain_deadline: Duration::from_secs(20),
            partial_interval: Duration::from_millis(650),
            partial_min_new_samples: 6_400,
            voice_silence_warn: Duration::from_secs(300),
            voice_silence_stop: Duration::from_secs(600),
            meeting_silence_warn: Duration::from_secs(900),
            meeting_silence_stop: Duration::from_secs(1200),
            paused_auto_stop: Duration::from_secs(3600),
        }
    }
}

/// Which profile and note a live session belongs to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionInfo {
    pub profile_key: String,
    pub note_id: String,
}

pub(super) struct Session {
    pub generation: u64,
    /// Fixed for the life of the session; a retarget keeps it.
    pub mode: SessionMode,
    pub session_id: String,
    pub note_id: String,
    /// The profile the session records for, as the webview named it.
    pub profile_key: String,
    /// The part being saved, when `saveAudio` was on and its recorder started.
    pub recording: Option<Arc<RecordingCell>>,
    /// What the worker pushes audio into; a retarget swaps its content.
    audio: Arc<AudioSlot>,
    /// Keeps the audio channel open across a pause so a resumed capture can feed the same worker.
    tx: SyncSender<Chunk>,
    /// Set when a capture sink dropped a chunk because the channel was full.
    overflowed: Arc<AtomicBool>,
    /// Wakes the worker for pause, resume or stop.
    control: Arc<WorkerControl>,
    /// Active recording milliseconds accumulated before the current listening stretch.
    elapsed_ms: f64,
    /// When the current listening stretch began; `None` while starting, paused or draining.
    resumed_at: Option<Instant>,
    handle: Option<Box<dyn CaptureHandle>>,
    /// The system-audio capture of a meeting.
    system_handle: Option<Box<dyn CaptureHandle>>,
    worker: Option<JoinHandle<()>>,
    finish: Arc<AtomicBool>,
    /// The member closed the microphone of this meeting. It survives a pause: a resume does not
    /// open the microphone while this is set.
    pub mic_muted: bool,
    /// The microphone's name, kept while it is closed so the status keeps naming it.
    mic_name: Option<String>,
    /// Bumped every time the microphone capture is closed on purpose, so an error reported by a
    /// handle that was already dropped cannot end the session.
    mic_epoch: u64,
    /// When speech was last heard, or the member chose to keep recording.
    pub last_activity: Instant,
    /// The prolonged-silence warning was published and no speech was heard since.
    pub silence_warned: bool,
    /// When the session entered `Paused`.
    paused_since: Option<Instant>,
}

impl Session {
    fn elapsed_now(&self) -> f64 {
        self.elapsed_ms
            + self
                .resumed_at
                .map_or(0.0, |at| at.elapsed().as_secs_f64() * 1000.0)
    }

    /// Stops the active clock and adds the listening stretch to the accumulated time.
    fn freeze_elapsed(&mut self) {
        if let Some(at) = self.resumed_at.take() {
            self.elapsed_ms += at.elapsed().as_secs_f64() * 1000.0;
        }
    }
}

pub(super) struct Inner {
    pub generation: u64,
    pub status: DictationStateChanged,
    pub session: Option<Session>,
    /// Workers that no longer own a session; reaped when finished.
    retired: Vec<JoinHandle<()>>,
}

pub(super) struct Shared {
    pub inner: Mutex<Inner>,
    pub events: Arc<dyn DictationEvents>,
    pub transcriber: Arc<dyn Transcriber>,
    pub config: ServiceConfig,
    settings: Arc<DictationSettingsStore>,
    backend: Arc<dyn CaptureBackend>,
    /// The system-audio capture, when the app wired meeting mode.
    meeting: Option<MeetingBackends>,
    /// What saving audio needs; `None` when the app did not wire it.
    pub audio: Option<AudioSaving>,
    live_workers: Arc<AtomicUsize>,
    /// One settings change at a time, from reading the old value to ending what it revoked.
    settings_serial: Mutex<()>,
    /// One retarget at a time: each starts a recorder outside the state lock.
    retarget_serial: Mutex<()>,
}

pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    /// Reads the auto-stop switch at the moment the guard fires, so toggling it in Settings takes
    /// effect without restarting the session.
    pub fn silence_auto_stop(&self) -> bool {
        self.settings.get().silence_auto_stop
    }

    /// The silence a meeting or a dictation may last before it stops and saves.
    pub(super) fn silence_limits(&self, mode: SessionMode) -> (Duration, Duration) {
        match mode {
            SessionMode::Dictation => (
                self.config.voice_silence_warn,
                self.config.voice_silence_stop,
            ),
            SessionMode::Meeting => (
                self.config.meeting_silence_warn,
                self.config.meeting_silence_stop,
            ),
        }
    }

    /// Refreshes everything that depends on the clock from the session for every non-error
    /// status, so stored updates, reads and publishes all report the same non-stale values: the
    /// elapsed offset, the muted flag and the remaining times of the silence and paused-timeout
    /// countdowns, as of now.
    pub(super) fn refresh_live(&self, inner: &Inner, status: &mut DictationStateChanged) {
        if status.phase == DictationPhase::Error {
            return;
        }
        let Some(session) = inner.session.as_ref() else {
            return;
        };
        status.elapsed_ms = session.elapsed_now();
        status.mic_muted = session.mic_muted;
        let auto_stop = self.silence_auto_stop();
        status.silence = None;
        status.pause_stop_in_ms = None;
        match status.phase {
            DictationPhase::Listening if session.silence_warned => {
                let (_, stop) = self.silence_limits(session.mode);
                let silent = session.last_activity.elapsed();
                status.silence = Some(SilenceGuard {
                    silent_ms: silent.as_millis().min(u128::from(u32::MAX)) as u32,
                    stop_in_ms: auto_stop.then(|| {
                        stop.saturating_sub(silent)
                            .as_millis()
                            .min(u128::from(u32::MAX)) as u32
                    }),
                });
            }
            DictationPhase::Paused if auto_stop => {
                if let Some(since) = session.paused_since {
                    status.pause_stop_in_ms = Some(
                        self.config
                            .paused_auto_stop
                            .saturating_sub(since.elapsed())
                            .as_secs_f64()
                            * 1000.0,
                    );
                }
            }
            _ => {}
        }
    }

    /// Publishes the current status again so its countdowns are measured from now.
    pub(super) fn republish_locked(&self, inner: &mut Inner) {
        let status = inner.status.clone();
        self.publish_locked(inner, status);
    }

    /// The silence warning, when `warn` has passed, is published once. Returns how long no speech
    /// was heard, or `None` when this generation is gone or not listening.
    pub fn silence_check(&self, generation: u64, warn: Duration) -> Option<Duration> {
        let mut inner = lock(&self.inner);
        if inner.generation != generation || inner.status.phase != DictationPhase::Listening {
            return None;
        }
        let session = inner.session.as_mut()?;
        let silent = session.last_activity.elapsed();
        if silent >= warn && !session.silence_warned {
            session.silence_warned = true;
            let session_id = session.session_id.clone();
            self.republish_locked(&mut inner);
            self.notice_locked(
                &inner,
                generation,
                &session_id,
                "silenceWarning",
                "No speech has been heard for a while. Check that the microphone is still \
                 picking up speech.",
            );
        }
        Some(silent)
    }

    /// Speech was heard (or the member chose to keep recording): the silence count restarts and
    /// a standing warning is cleared with `message`.
    pub fn silence_reset(&self, generation: u64, message: &str) {
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return;
        }
        let Some(session) = inner.session.as_mut() else {
            return;
        };
        session.last_activity = Instant::now();
        if !std::mem::take(&mut session.silence_warned) {
            return;
        }
        let session_id = session.session_id.clone();
        self.republish_locked(&mut inner);
        self.notice_locked(&inner, generation, &session_id, "silenceCleared", message);
    }

    /// Stores and publishes a status. Callers hold the state lock. The elapsed clock is always
    /// refreshed from the live session for every non-error status, so a caller that clones the
    /// previous status (recorder failure, turning saving off, retarget) never resets the UI clock,
    /// phrase offsets or final duration to an older offset.
    pub fn publish_locked(&self, inner: &mut Inner, mut status: DictationStateChanged) {
        self.refresh_live(inner, &mut status);
        inner.status = status;
        self.events.state(&inner.status);
    }

    fn error_status(
        mode: SessionMode,
        session_id: String,
        note_id: Option<String>,
        message: String,
    ) -> DictationStateChanged {
        DictationStateChanged {
            phase: DictationPhase::Error,
            mode,
            session_id,
            note_id,
            device: None,
            saving_audio: false,
            error: Some(message),
            elapsed_ms: 0.0,
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        }
    }

    /// Ends the session of the current generation: bumps the generation (so its worker delivers
    /// nothing more) and hands back what the caller releases outside the lock.
    fn end_session_locked(inner: &mut Inner) -> Option<Teardown> {
        inner.generation += 1;
        let mut session = inner.session.take()?;
        if let Some(worker) = session.worker.take() {
            inner.retired.push(worker);
        }
        // A paused worker is waiting on this control: wake it so it sees the generation change.
        session.control.wake();
        Some(Teardown {
            generation: session.generation,
            handle: session.handle.take(),
            system_handle: session.system_handle.take(),
            recording: session.recording.take(),
        })
    }

    /// Ends the session `generation` with an `Error` status, unless it already ended.
    /// Returns what to release outside the lock.
    pub fn fail_session(&self, generation: u64, message: String) -> Option<Teardown> {
        self.fail_session_for(generation, None, message)
    }

    /// [`Self::fail_session`] for an error reported by the microphone capture opened at
    /// `mic_epoch`: when that capture was closed on purpose since, the error is stale and the
    /// session goes on.
    fn fail_session_for(
        &self,
        generation: u64,
        mic_epoch: Option<u64>,
        message: String,
    ) -> Option<Teardown> {
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return None;
        }
        if let (Some(epoch), Some(session)) = (mic_epoch, inner.session.as_ref()) {
            if session.mic_epoch != epoch {
                return None;
            }
        }
        let ids = inner.session.as_ref().map(|s| {
            (
                s.session_id.clone(),
                s.note_id.clone(),
                s.mode,
                s.elapsed_now(),
            )
        });
        let teardown = Self::end_session_locked(&mut inner);
        let (session_id, note_id, mode, elapsed_ms) = match ids {
            Some((session_id, note_id, mode, elapsed_ms)) => {
                (session_id, Some(note_id), mode, elapsed_ms)
            }
            None => (String::new(), None, SessionMode::Dictation, 0.0),
        };
        let mut status = Self::error_status(mode, session_id, note_id, message);
        status.elapsed_ms = elapsed_ms;
        self.publish_locked(&mut inner, status);
        teardown
    }

    /// The worker of `generation` finished draining: the session is over and dictation is idle.
    pub fn finish_session(&self, generation: u64) {
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return;
        }
        if let Some(mut session) = inner.session.take() {
            session.control.wake();
            if let Some(worker) = session.worker.take() {
                inner.retired.push(worker);
            }
        }
        self.publish_locked(&mut inner, DictationStateChanged::idle());
    }

    /// Publishes `Paused` once the worker flushed the open phrases. Returns false when the
    /// session already stopped or ended, so the worker must not wait for a resume.
    pub fn mark_paused(&self, generation: u64) -> bool {
        let mut inner = lock(&self.inner);
        if inner.generation != generation || inner.status.phase != DictationPhase::Listening {
            return false;
        }
        let elapsed = inner
            .session
            .as_ref()
            .map_or(inner.status.elapsed_ms, |session| session.elapsed_ms);
        if let Some(session) = inner.session.as_mut() {
            // A standing silence warning ends with the listening stretch; resuming starts clean.
            session.silence_warned = false;
            session.paused_since = Some(Instant::now());
        }
        let mut status = inner.status.clone();
        status.phase = DictationPhase::Paused;
        status.device = None;
        status.elapsed_ms = elapsed;
        self.publish_locked(&mut inner, status);
        true
    }

    /// Starts a clean stop from the worker (prolonged silence): publishes `Draining`, hands back
    /// both capture handles to drop outside the lock, and returns the flags the worker needs to
    /// finish. Serialized with `stop`, `pause`, `resume` and `retarget`.
    pub fn worker_stop(&self, generation: u64) -> Option<WorkerStop> {
        self.worker_stop_if(generation, false)
    }

    /// [`Self::worker_stop`] for the paused-timeout guard: only stops a session that is still
    /// `Paused`, so a resume that won the race is never stopped as if it were silent.
    pub fn worker_stop_paused(&self, generation: u64) -> Option<WorkerStop> {
        self.worker_stop_if(generation, true)
    }

    fn worker_stop_if(&self, generation: u64, paused_only: bool) -> Option<WorkerStop> {
        let _serial = lock(&self.retarget_serial);
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return None;
        }
        let phase = inner.status.phase;
        let allowed = if paused_only {
            phase == DictationPhase::Paused
        } else {
            matches!(phase, DictationPhase::Listening | DictationPhase::Paused)
        };
        if !allowed {
            return None;
        }
        let session = inner.session.as_mut()?;
        let handle = session.handle.take();
        let system_handle = session.system_handle.take();
        session.freeze_elapsed();
        let elapsed = session.elapsed_ms;
        let finish = Arc::clone(&session.finish);
        let control = Arc::clone(&session.control);
        let mut status = inner.status.clone();
        status.phase = DictationPhase::Draining;
        status.device = None;
        status.elapsed_ms = elapsed;
        self.publish_locked(&mut inner, status);
        Some(WorkerStop {
            handle,
            system_handle,
            finish,
            control,
        })
    }
}

/// Handles and flags [`Shared::worker_stop`] hands to the worker for a clean self-initiated stop.
pub(super) struct WorkerStop {
    pub handle: Option<Box<dyn CaptureHandle>>,
    pub system_handle: Option<Box<dyn CaptureHandle>>,
    pub finish: Arc<AtomicBool>,
    pub control: Arc<WorkerControl>,
}

/// Counts a running worker thread; the count drops when the thread's closure is dropped.
pub(super) struct WorkerGuard(Arc<AtomicUsize>);

impl WorkerGuard {
    fn new(counter: &Arc<AtomicUsize>) -> Self {
        counter.fetch_add(1, Ordering::SeqCst);
        Self(Arc::clone(counter))
    }
}

impl Drop for WorkerGuard {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

pub struct DictationService {
    shared: Arc<Shared>,
}

/// `note_id`: 1 to 64 of `[A-Za-z0-9_-]`; `profile_key`: 32 lowercase hex digits, optionally
/// followed by `.db`. Both end up in file names, so nothing else gets through.
fn plain_ids(note_id: &str, profile_key: &str) -> bool {
    valid_note_id(note_id) && profile_stem(profile_key).is_some()
}

fn device_message(error: &DictationError) -> String {
    match error {
        DictationError::Device(message) => message.clone(),
        other => other.to_string(),
    }
}

/// Builds the capture sink feeding the worker's audio channel. A full channel drops the chunk and
/// records it, never blocking the audio thread.
fn frame_sink(tx: &SyncSender<Chunk>, speaker: Speaker, overflowed: &Arc<AtomicBool>) -> FrameSink {
    let tx = tx.clone();
    let overflow = Arc::clone(overflowed);
    Box::new(move |frames: &[f32]| {
        let chunk = Chunk {
            speaker,
            frames: frames.to_vec(),
            at: Instant::now(),
        };
        if tx.try_send(chunk).is_err() {
            overflow.store(true, Ordering::SeqCst);
        }
    })
}

/// Builds the capture error sink of one session generation.
fn error_sink(shared: &Arc<Shared>, generation: u64) -> ErrorSink {
    capture_error_sink(shared, generation, None)
}

/// The error sink of a microphone opened at `mic_epoch`.
fn mic_error_sink(shared: &Arc<Shared>, generation: u64, mic_epoch: u64) -> ErrorSink {
    capture_error_sink(shared, generation, Some(mic_epoch))
}

fn capture_error_sink(shared: &Arc<Shared>, generation: u64, mic_epoch: Option<u64>) -> ErrorSink {
    let weak: Weak<Shared> = Arc::downgrade(shared);
    Box::new(move |message: String| {
        let Some(shared) = weak.upgrade() else { return };
        if let Some(teardown) = shared.fail_session_for(generation, mic_epoch, message) {
            // This runs on a capture's own thread: the handle joins that thread when dropped (and
            // the recording waits for its encoder), so another thread must release them.
            let _ = std::thread::Builder::new()
                .name("dictation-reaper".into())
                .spawn(move || teardown.run(&shared));
        }
    })
}

impl DictationService {
    #[cfg(test)]
    pub fn new(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
    ) -> Self {
        Self::with_config(
            settings,
            backend,
            transcriber,
            events,
            ServiceConfig::default(),
        )
    }

    #[cfg(test)]
    pub fn with_config(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
        config: ServiceConfig,
    ) -> Self {
        Self::build(settings, backend, transcriber, events, config, None, None)
    }

    /// Like [`Self::with_config`], with what saving audio needs. Without it a session never
    /// records, whatever `saveAudio` says.
    #[cfg(test)]
    pub fn with_audio(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
        config: ServiceConfig,
        audio: Option<AudioSaving>,
    ) -> Self {
        Self::build(settings, backend, transcriber, events, config, audio, None)
    }

    /// The app's constructor: saved audio (when wired) and meeting mode wired: the system-audio capture and the check
    /// of whether this machine can run it.
    pub fn with_meeting(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
        config: ServiceConfig,
        audio: Option<AudioSaving>,
        meeting: MeetingBackends,
    ) -> Self {
        Self::build(
            settings,
            backend,
            transcriber,
            events,
            config,
            audio,
            Some(meeting),
        )
    }

    fn build(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
        config: ServiceConfig,
        audio: Option<AudioSaving>,
        meeting: Option<MeetingBackends>,
    ) -> Self {
        Self {
            shared: Arc::new(Shared {
                inner: Mutex::new(Inner {
                    generation: 0,
                    status: DictationStateChanged::idle(),
                    session: None,
                    retired: Vec::new(),
                }),
                events,
                transcriber,
                config,
                settings,
                backend,
                meeting,
                audio,
                live_workers: Arc::new(AtomicUsize::new(0)),
                settings_serial: Mutex::new(()),
                retarget_serial: Mutex::new(()),
            }),
        }
    }

    pub fn status(&self) -> DictationStateChanged {
        let inner = lock(&self.shared.inner);
        let mut status = inner.status.clone();
        self.shared.refresh_live(&inner, &mut status);
        status
    }

    /// True while a session is starting, listening, paused or draining; false while idle or in
    /// error. Saved-audio work below relies on this so it never races a live recorder.
    pub fn is_active(&self) -> bool {
        !matches!(
            self.status().phase,
            DictationPhase::Idle | DictationPhase::Error
        )
    }

    /// The live session's profile and note, from the moment `start` accepted it until it ends.
    /// Audio maintenance and deletion stay away from that note, and sign-out ends the session
    /// whose profile it removes.
    pub fn session_info(&self) -> Option<SessionInfo> {
        lock(&self.shared.inner)
            .session
            .as_ref()
            .map(|session| SessionInfo {
                profile_key: session.profile_key.clone(),
                note_id: session.note_id.clone(),
            })
    }

    pub fn settings(&self) -> DictationSettings {
        self.shared.settings.get()
    }

    /// Saves a settings patch. Turning dictation off, or switching the model, ends a running
    /// session (it would otherwise keep recording against a setting the member just revoked).
    pub fn update_settings(
        &self,
        patch: DictationSettingsPatch,
    ) -> Result<DictationSettings, String> {
        let _serial = lock(&self.shared.settings_serial);
        let before = self.shared.settings.get();
        let after = self.shared.settings.set(patch)?;
        let meeting_revoked = (before.meeting_enabled && !after.meeting_enabled)
            || (before.meeting_consent_accepted && !after.meeting_consent_accepted);
        if (before.enabled && !after.enabled) || before.model_id != after.model_id {
            self.cancel();
        } else if meeting_revoked && self.session_mode() == Some(SessionMode::Meeting) {
            // Withdrawing the consent (or the switch) must stop the system audio at once; a plain
            // dictation session does not depend on either, so it is left running.
            self.cancel();
        } else if before.save_audio && !after.save_audio {
            self.stop_saving_audio();
        }
        if before.silence_auto_stop != after.silence_auto_stop {
            // The countdowns a standing warning or a pause show depend on this switch.
            let mut inner = lock(&self.shared.inner);
            let counting = inner.status.phase == DictationPhase::Paused
                || (inner.status.phase == DictationPhase::Listening
                    && inner.session.as_ref().is_some_and(|s| s.silence_warned));
            if counting {
                self.shared.republish_locked(&mut inner);
            }
        }
        Ok(after)
    }

    /// Ends the recording of a running session while dictation goes on: the member turned
    /// "Save audio" off, so no further frame may reach the file. The part written so far stays.
    fn stop_saving_audio(&self) {
        let shared = &self.shared;
        // A retarget in flight may be about to install a new part: wait for it, then detach that.
        let _serial = lock(&shared.retarget_serial);
        let target = {
            let inner = lock(&shared.inner);
            inner
                .session
                .as_ref()
                .map(|session| (inner.generation, Arc::clone(&session.audio)))
        };
        let Some((generation, slot)) = target else {
            return;
        };
        let detached = lock_slot(&slot).take();
        if let Some(audio) = detached {
            shared.finish_recording(generation, &audio.cell);
        }
    }

    /// What the live session captures, from the moment `start` accepted it until it ends.
    fn session_mode(&self) -> Option<SessionMode> {
        lock(&self.shared.inner).session.as_ref().map(|s| s.mode)
    }

    /// Whether this machine can capture system audio, for the settings card and the record
    /// button. Opens no device that stays open.
    pub fn meeting_support(&self) -> SystemAudioSupport {
        match &self.shared.meeting {
            Some(meeting) => (meeting.support)(),
            None => SystemAudioSupport::no(MSG_NO_MEETING),
        }
    }

    #[cfg(test)]
    pub fn live_workers(&self) -> usize {
        self.shared.live_workers.load(Ordering::SeqCst)
    }

    /// Opens the microphone for `note_id` and returns once it is capturing (or why it is not).
    /// Blocks while the device opens, so callers run it off the UI thread.
    pub fn start(&self, note_id: &str, profile_key: &str) -> Result<(), String> {
        self.start_session(note_id, profile_key, SessionMode::Dictation)
    }

    /// Opens the microphone (`Me`) and the system audio (`Them`) for `note_id` and returns once
    /// both capture. Refused until the member turned meeting mode on after the participant
    /// consent. Blocks while the devices open, so callers run it off the UI thread.
    pub fn start_meeting(&self, note_id: &str, profile_key: &str) -> Result<(), String> {
        self.start_session(note_id, profile_key, SessionMode::Meeting)
    }

    /// The gates of a meeting, in the order the member can fix them.
    fn meeting_gate(&self, settings: &DictationSettings) -> Result<(), String> {
        if !settings.meeting_consent_accepted {
            return Err(MSG_CONSENT_FIRST.to_string());
        }
        if !settings.meeting_enabled {
            return Err(MSG_MEETING_OFF.to_string());
        }
        if self.shared.meeting.is_none() {
            return Err(MSG_NO_MEETING.to_string());
        }
        let support = self.meeting_support();
        if !support.supported {
            return Err(support.reason.unwrap_or_else(|| MSG_NO_MEETING.to_string()));
        }
        Ok(())
    }

    fn start_session(
        &self,
        note_id: &str,
        profile_key: &str,
        mode: SessionMode,
    ) -> Result<(), String> {
        let shared = &self.shared;
        let settings = shared.settings.get();
        if !settings.enabled {
            return Err(MSG_OFF.to_string());
        }
        if mode == SessionMode::Meeting {
            self.meeting_gate(&settings)?;
        }
        if !plain_ids(note_id, profile_key) {
            return Err(MSG_BAD_IDS.to_string());
        }
        if !shared.transcriber.model_installed(&settings.model_id) {
            return Err(MSG_NO_MODEL.to_string());
        }

        let (tx, rx) = sync_channel::<Chunk>(shared.config.channel_chunks.max(1));
        let overflowed = Arc::new(AtomicBool::new(false));
        let control = Arc::new(WorkerControl::new());
        let (generation, session_id, finish) = {
            let mut inner = lock(&shared.inner);
            inner.retired.retain(|worker| !worker.is_finished());
            if let Some(session) = &inner.session {
                return match inner.status.phase {
                    DictationPhase::Starting | DictationPhase::Listening
                        if session.note_id == note_id && session.mode != mode =>
                    {
                        Err(MSG_OTHER_MODE.to_string())
                    }
                    DictationPhase::Starting | DictationPhase::Listening
                        if session.note_id == note_id =>
                    {
                        Ok(())
                    }
                    DictationPhase::Paused
                        if session.note_id == note_id && session.mode != mode =>
                    {
                        Err(MSG_OTHER_MODE.to_string())
                    }
                    DictationPhase::Paused => Err(MSG_PAUSED.to_string()),
                    DictationPhase::Draining => Err(MSG_FINISHING.to_string()),
                    _ => Err(MSG_OTHER_NOTE.to_string()),
                };
            }
            // Consent is checked again under the state lock. `update_settings` stores the new
            // settings before it cancels, and cancel takes this same lock, so a start that gets
            // past this line is registered before that cancel runs and is ended by it.
            let current = shared.settings.get();
            if !current.enabled {
                return Err(MSG_OFF.to_string());
            }
            if mode == SessionMode::Meeting
                && !(current.meeting_enabled && current.meeting_consent_accepted)
            {
                return Err(MSG_CONSENT_FIRST.to_string());
            }
            inner.generation += 1;
            let generation = inner.generation;
            let millis = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |d| d.as_millis());
            let session_id = format!("dict-{millis}-{generation}");
            let finish = Arc::new(AtomicBool::new(false));
            inner.session = Some(Session {
                generation,
                mode,
                session_id: session_id.clone(),
                note_id: note_id.to_string(),
                profile_key: profile_key.to_string(),
                recording: None,
                audio: Arc::new(Mutex::new(None)),
                tx: tx.clone(),
                overflowed: Arc::clone(&overflowed),
                control: Arc::clone(&control),
                elapsed_ms: 0.0,
                resumed_at: None,
                handle: None,
                system_handle: None,
                worker: None,
                finish: Arc::clone(&finish),
                mic_muted: false,
                mic_name: None,
                mic_epoch: 0,
                last_activity: Instant::now(),
                silence_warned: false,
                paused_since: None,
            });
            let status = DictationStateChanged {
                phase: DictationPhase::Starting,
                mode,
                session_id: session_id.clone(),
                note_id: Some(note_id.to_string()),
                device: None,
                saving_audio: false,
                error: None,
                elapsed_ms: 0.0,
                mic_muted: false,
                silence: None,
                pause_stop_in_ms: None,
            };
            shared.publish_locked(&mut inner, status);
            (generation, session_id, finish)
        };

        let mic_sink = frame_sink(&tx, Speaker::Me, &overflowed);
        let system_sink =
            (mode == SessionMode::Meeting).then(|| frame_sink(&tx, Speaker::Them, &overflowed));
        // The session keeps its own sender so a pause can drop both captures and still resume
        // into this same worker; cancel and errors drop it with the session.
        drop(tx);

        // The words of a session that was ended while a device was opening.
        let cancelled_message = |inner: &Inner| {
            inner
                .status
                .error
                .clone()
                .unwrap_or_else(|| "Dictation was cancelled.".to_string())
        };
        // Ends the session (when it is still this one) and closes whatever it already opened,
        // outside the state lock: dropping a handle joins its capture thread.
        let fail_start = |message: String| {
            let teardown = {
                let mut inner = lock(&shared.inner);
                if inner.generation == generation {
                    let teardown = Shared::end_session_locked(&mut inner);
                    let status = Shared::error_status(
                        mode,
                        session_id.clone(),
                        Some(note_id.to_string()),
                        message.clone(),
                    );
                    shared.publish_locked(&mut inner, status);
                    teardown
                } else {
                    None
                }
            };
            if let Some(teardown) = teardown {
                teardown.run(shared);
            }
            message
        };
        // Hands an opened capture to the session so a cancel closes it even while the other
        // capture is still opening. A session that ended meanwhile owns nothing: the capture is
        // closed here instead.
        let register = |handle: Box<dyn CaptureHandle>, system: bool| -> Result<String, String> {
            let name = handle.device_name();
            let mut inner = lock(&shared.inner);
            if inner.generation != generation {
                let message = cancelled_message(&inner);
                drop(inner);
                drop(handle);
                return Err(message);
            }
            if let Some(session) = inner.session.as_mut() {
                if system {
                    session.system_handle = Some(handle);
                } else {
                    session.handle = Some(handle);
                }
            }
            Ok(name)
        };

        let mic_name = match shared
            .backend
            .start(mic_sink, mic_error_sink(shared, generation, 0))
        {
            Ok(handle) => register(handle, false)?,
            Err(error) => return Err(fail_start(device_message(&error))),
        };
        // The system audio opens second: when it cannot, the microphone is closed again and
        // nothing is left running. The check inside `register` also refuses to open the second
        // capture for a session that was cancelled while the first one was opening.
        let device = match (system_sink, shared.meeting.as_ref()) {
            (Some(sink), Some(meeting)) => {
                if lock(&shared.inner).generation != generation {
                    return Err(cancelled_message(&lock(&shared.inner)));
                }
                match meeting.system.start(sink, error_sink(shared, generation)) {
                    Ok(system_handle) => {
                        register(system_handle, true)?;
                        mic_name.clone()
                    }
                    Err(error) => return Err(fail_start(device_message(&error))),
                }
            }
            (Some(_), None) => return Err(fail_start(MSG_NO_MEETING.to_string())),
            (None, _) => mic_name.clone(),
        };

        // The microphone is open and its audio waits in the channel, so the part's file and row
        // are created now: a device that cannot open leaves no file behind. A failure here is a
        // notice, never the end of dictation.
        let (started, audio_error) = if settings.save_audio {
            match shared.begin_audio(
                generation,
                &session_id,
                &settings,
                note_id,
                profile_key,
                mode,
            ) {
                Ok(started) => (Some(started), None),
                Err(message) => (None, Some(message)),
            }
        } else {
            (None, None)
        };
        let finish_unused = |started: Option<recording::Started>| {
            if let Some(started) = started {
                shared.finish_recording(generation, &started.cell);
            }
        };

        let mut inner = lock(&shared.inner);
        if inner.generation != generation {
            // Cancelled (or the device died) while it was opening; whoever ended the session
            // already took both captures.
            let message = cancelled_message(&inner);
            drop(inner);
            finish_unused(started);
            return Err(message);
        }
        // "Save audio" may have been turned off while the device opened. `update_settings` stores
        // the setting before it looks for a recorder to close, and it takes this lock to do so, so
        // checking here means either this part is dropped now or that call closes it afterwards.
        let mut started = started;
        let revoked = if started.is_some() && !shared.settings.get().save_audio {
            started.take()
        } else {
            None
        };
        let audio = Arc::new(Mutex::new(started.as_ref().map(|s| WorkerAudio {
            pusher: s.pusher.clone(),
            cell: Arc::clone(&s.cell),
        })));
        let worker = Worker::new(
            Arc::clone(shared),
            generation,
            session_id.clone(),
            settings.model_id,
            mode,
            WorkerInput {
                rx,
                finish,
                overflowed,
                audio: Arc::clone(&audio),
                control: Arc::clone(&control),
            },
        );
        let guard = WorkerGuard::new(&shared.live_workers);
        let spawned = std::thread::Builder::new()
            .name("dictation-worker".into())
            .spawn(move || worker.run(guard));
        let join = match spawned {
            Ok(join) => join,
            Err(error) => {
                let teardown = Shared::end_session_locked(&mut inner);
                let message = format!("Dictation could not start: {error}");
                let status = Shared::error_status(
                    mode,
                    session_id,
                    Some(note_id.to_string()),
                    message.clone(),
                );
                shared.publish_locked(&mut inner, status);
                drop(inner);
                if let Some(teardown) = teardown {
                    teardown.run(shared);
                }
                finish_unused(started);
                return Err(message);
            }
        };
        if let Some(session) = inner.session.as_mut() {
            session.worker = Some(join);
            session.recording = started.as_ref().map(|s| Arc::clone(&s.cell));
            session.audio = audio;
            session.elapsed_ms = 0.0;
            session.resumed_at = Some(Instant::now());
            session.mic_name = Some(mic_name);
            session.last_activity = Instant::now();
        }
        // `saving_audio` is true only now that the recorder runs. The live clock starts at this
        // `Listening` event; `publish_locked` refreshes the offset from the live session.
        let status = DictationStateChanged {
            phase: DictationPhase::Listening,
            mode,
            session_id: session_id.clone(),
            note_id: Some(note_id.to_string()),
            device: Some(device),
            saving_audio: started.is_some(),
            error: None,
            elapsed_ms: 0.0,
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        };
        shared.publish_locked(&mut inner, status);
        if let Some(message) = audio_error {
            shared.notice_locked(&inner, generation, &session_id, "audio", &message);
        }
        drop(inner);
        finish_unused(revoked);
        Ok(())
    }

    /// Moves the running session to `note_id` (a continuation note the webview just created)
    /// without closing the microphone: phrases delivered from now on, including ones already
    /// queued or being decoded, carry the new note and keep counting `seq`. When the session
    /// saves audio, the current part is finished and a new one starts in the new note's folder;
    /// frames that arrive in between go to the new part. Blocks while the files are closed and
    /// opened, so callers run it off the UI thread.
    pub fn retarget(&self, note_id: &str) -> Result<(), String> {
        let shared = &self.shared;
        if !valid_note_id(note_id) {
            return Err(MSG_BAD_IDS.to_string());
        }
        let _serial = lock(&shared.retarget_serial);
        let (generation, session_id, profile_key, saving, slot, mode) = {
            let inner = lock(&shared.inner);
            let Some(session) = inner.session.as_ref() else {
                return Err(MSG_NOT_LISTENING.to_string());
            };
            if inner.status.phase != DictationPhase::Listening {
                return Err(MSG_NOT_LISTENING.to_string());
            }
            if session.note_id == note_id {
                return Ok(());
            }
            (
                inner.generation,
                session.session_id.clone(),
                session.profile_key.clone(),
                inner.status.saving_audio,
                Arc::clone(&session.audio),
                session.mode,
            )
        };

        // The new part is created before the old one ends, outside the lock: the worker keeps
        // feeding the old part until the swap below, and the new one from then on.
        let next = saving.then(|| {
            let settings = shared.settings.get();
            shared.begin_audio(
                generation,
                &session_id,
                &settings,
                note_id,
                &profile_key,
                mode,
            )
        });
        let (started, audio_error) = match next {
            Some(Ok(started)) => (Some(started), None),
            Some(Err(message)) => (None, Some(message)),
            None => (None, None),
        };

        // Lock order: the audio slot first, then `inner`. The worker holds the slot while a push
        // may report a gap, and that report takes `inner`, so the reverse order could deadlock.
        let mut slot_guard = lock_slot(&slot);
        let mut inner = lock(&shared.inner);
        let current = inner.generation == generation
            && inner.status.phase == DictationPhase::Listening
            && inner
                .session
                .as_ref()
                .is_some_and(|s| Arc::ptr_eq(&s.audio, &slot));
        if !current {
            // Cancelled, stopped or failed while the new part was opening: nothing moves.
            drop(inner);
            drop(slot_guard);
            if let Some(started) = started {
                shared.finish_recording(generation, &started.cell);
            }
            return Err(MSG_NOT_LISTENING.to_string());
        }
        let new_cell = started.as_ref().map(|s| Arc::clone(&s.cell));
        let old_cell = {
            let Some(session) = inner.session.as_mut() else {
                return Err(MSG_NOT_LISTENING.to_string());
            };
            session.note_id = note_id.to_string();
            std::mem::replace(&mut session.recording, new_cell)
        };
        // From this swap on, the worker's frames go to the new part.
        *slot_guard = started.map(|s| WorkerAudio {
            pusher: s.pusher,
            cell: s.cell,
        });
        let mut status = inner.status.clone();
        status.note_id = Some(note_id.to_string());
        status.saving_audio = slot_guard.is_some();
        status.elapsed_ms = inner
            .session
            .as_ref()
            .map_or(status.elapsed_ms, |session| session.elapsed_now());
        shared.publish_locked(&mut inner, status);
        if let Some(message) = audio_error {
            shared.notice_locked(&inner, generation, &session_id, "audio", &message);
        }
        drop(inner);
        drop(slot_guard);
        if let Some(cell) = old_cell {
            shared.finish_part(generation, &cell, false);
        }
        Ok(())
    }

    /// Hardware pause: drops both capture handles (stopping the microphone and, in a meeting, the
    /// system audio) and lets the worker flush the open phrase and settle into `Paused`. Elapsed
    /// time freezes at this moment and no frame is recorded until `resume`. Serialized with
    /// `stop`, `resume` and `retarget`.
    pub fn pause(&self) -> Result<(), String> {
        let shared = &self.shared;
        let _serial = lock(&shared.retarget_serial);
        let (generation, handles, control) = {
            let mut inner = lock(&shared.inner);
            if inner.status.phase != DictationPhase::Listening {
                return Err(MSG_NOT_PAUSABLE.to_string());
            }
            let generation = inner.generation;
            let Some(session) = inner.session.as_mut() else {
                return Err(MSG_NOT_PAUSABLE.to_string());
            };
            session.freeze_elapsed();
            session.mic_epoch += 1;
            let handles = (session.handle.take(), session.system_handle.take());
            (generation, handles, Arc::clone(&session.control))
        };
        // Dropping the handles stops both captures and delivers their resampler tails to the
        // worker's channel, so the pause flush includes the last spoken words.
        drop(handles);
        {
            let inner = lock(&shared.inner);
            if inner.generation != generation || inner.status.phase != DictationPhase::Listening {
                return Err(MSG_NOT_PAUSABLE.to_string());
            }
        }
        control.request_pause();
        Ok(())
    }

    /// Reopens the microphone (and the system audio in a meeting) for the paused session and
    /// resumes into the same `sessionId`, `noteId` and recording block. If capture cannot reopen
    /// the session ends cleanly in `Error`. Serialized with `pause`, `stop` and `retarget`.
    pub fn resume(&self) -> Result<(), String> {
        let shared = &self.shared;
        let _serial = lock(&shared.retarget_serial);
        let (generation, mode, tx, overflowed, control, muted, mic_epoch) = {
            let inner = lock(&shared.inner);
            if inner.status.phase != DictationPhase::Paused {
                return Err(MSG_NOT_PAUSED.to_string());
            }
            let Some(session) = inner.session.as_ref() else {
                return Err(MSG_NOT_PAUSED.to_string());
            };
            (
                inner.generation,
                session.mode,
                session.tx.clone(),
                Arc::clone(&session.overflowed),
                Arc::clone(&session.control),
                session.mic_muted,
                session.mic_epoch,
            )
        };
        let fail_resume = |message: String| -> Result<(), String> {
            let teardown = shared.fail_session(generation, message.clone());
            if let Some(teardown) = teardown {
                teardown.run(shared);
            }
            Err(message)
        };
        // Rechecked before opening, after the microphone opens (before system capture starts)
        // and after the system capture opens: a cancel, consent withdrawal or setting change
        // while a device opens must never leave a half-open capture or a second device.
        let check_open = || -> Result<(), String> {
            let inner = lock(&shared.inner);
            if inner.generation != generation || inner.status.phase != DictationPhase::Paused {
                return Err(inner
                    .status
                    .error
                    .clone()
                    .unwrap_or_else(|| "Dictation was cancelled.".to_string()));
            }
            let current = shared.settings.get();
            if !current.enabled {
                return Err(MSG_OFF.to_string());
            }
            if mode == SessionMode::Meeting {
                if !(current.meeting_enabled && current.meeting_consent_accepted) {
                    return Err(MSG_CONSENT_FIRST.to_string());
                }
                if shared.meeting.is_none() {
                    return Err(MSG_NO_MEETING.to_string());
                }
            }
            Ok(())
        };
        if let Err(message) = check_open() {
            return fail_resume(message);
        }
        // A muted meeting resumes with the microphone still closed: the member's choice holds.
        let mic = if muted {
            None
        } else {
            match shared.backend.start(
                frame_sink(&tx, Speaker::Me, &overflowed),
                mic_error_sink(shared, generation, mic_epoch),
            ) {
                Ok(handle) => Some(handle),
                Err(error) => return fail_resume(device_message(&error)),
            }
        };
        if let Err(message) = check_open() {
            drop(mic);
            return fail_resume(message);
        }
        let system = if mode == SessionMode::Meeting {
            let Some(meeting) = shared.meeting.as_ref() else {
                drop(mic);
                return fail_resume(MSG_NO_MEETING.to_string());
            };
            match meeting.system.start(
                frame_sink(&tx, Speaker::Them, &overflowed),
                error_sink(shared, generation),
            ) {
                Ok(handle) => Some(handle),
                Err(error) => {
                    drop(mic);
                    return fail_resume(device_message(&error));
                }
            }
        } else {
            None
        };
        if let Err(message) = check_open() {
            drop(mic);
            drop(system);
            return fail_resume(message);
        }
        let mut inner = lock(&shared.inner);
        if inner.generation != generation || inner.status.phase != DictationPhase::Paused {
            let message = inner
                .status
                .error
                .clone()
                .unwrap_or_else(|| "Dictation was cancelled.".to_string());
            drop(inner);
            drop(mic);
            drop(system);
            return Err(message);
        }
        let Some(session) = inner.session.as_mut() else {
            drop(inner);
            drop(mic);
            drop(system);
            return Err(MSG_NOT_PAUSED.to_string());
        };
        if let Some(name) = mic.as_ref().map(|mic| mic.device_name()) {
            session.mic_name = Some(name);
        }
        let device = session.mic_name.clone();
        session.handle = mic;
        session.system_handle = system;
        session.resumed_at = Some(Instant::now());
        session.paused_since = None;
        session.last_activity = Instant::now();
        let mut status = inner.status.clone();
        status.phase = DictationPhase::Listening;
        status.device = device;
        status.error = None;
        shared.publish_locked(&mut inner, status);
        control.request_resume();
        Ok(())
    }

    /// Closes (`muted`) or reopens the microphone of a meeting while the system audio, the clock
    /// and the recording keep going: the `Me` side is silence on the shared clock for as long as
    /// it is closed. Meeting only, and only while `Listening`; idempotent. Muting delivers the
    /// microphone's last audio, then the worker flushes the open `Me` phrase. Unmuting reopens the
    /// microphone into the same session; when that fails the session stays muted and the error
    /// is returned. Serialized with `pause`, `resume`, `stop` and `retarget`.
    pub fn set_mic_muted(&self, muted: bool) -> Result<(), String> {
        let shared = &self.shared;
        let _serial = lock(&shared.retarget_serial);
        let (generation, tx, overflowed, epoch) = {
            let mut inner = lock(&shared.inner);
            let listening = inner.status.phase == DictationPhase::Listening;
            let generation = inner.generation;
            let Some(session) = inner.session.as_mut() else {
                return Err(MSG_NOT_MUTABLE.to_string());
            };
            if session.mode != SessionMode::Meeting {
                return Err(MSG_MUTE_MEETING_ONLY.to_string());
            }
            if !listening {
                return Err(MSG_NOT_MUTABLE.to_string());
            }
            if session.mic_muted == muted {
                return Ok(());
            }
            if muted {
                // Only a closed microphone may read as muted: the handle is dropped (which takes a
                // moment on a real device) before the state says so. `retarget_serial` keeps a
                // pause, a stop or an unmute from acting on the half-muted session meanwhile.
                session.mic_epoch += 1;
                let handle = session.handle.take();
                let control = Arc::clone(&session.control);
                drop(inner);
                // Dropping the handle stops the microphone and delivers its resampler tail to the
                // worker's channel; only then is the worker told to close the `Me` side.
                drop(handle);
                let mut inner = lock(&shared.inner);
                if inner.generation != generation || inner.status.phase != DictationPhase::Listening
                {
                    // Cancelled or failed while the device closed: that session is over.
                    return Err(MSG_NOT_MUTABLE.to_string());
                }
                let Some(session) = inner.session.as_mut() else {
                    return Err(MSG_NOT_MUTABLE.to_string());
                };
                session.mic_muted = true;
                shared.republish_locked(&mut inner);
                drop(inner);
                control.request_mic_close();
                return Ok(());
            }
            (
                generation,
                session.tx.clone(),
                Arc::clone(&session.overflowed),
                session.mic_epoch,
            )
        };
        let consented = || {
            let current = shared.settings.get();
            current.enabled && current.meeting_enabled && current.meeting_consent_accepted
        };
        if !consented() {
            return Err(MSG_CONSENT_FIRST.to_string());
        }
        let handle = shared
            .backend
            .start(
                frame_sink(&tx, Speaker::Me, &overflowed),
                mic_error_sink(shared, generation, epoch),
            )
            .map_err(|error| device_message(&error))?;
        let mut inner = lock(&shared.inner);
        let still_current = inner.generation == generation
            && inner.status.phase == DictationPhase::Listening
            && inner
                .session
                .as_ref()
                .is_some_and(|s| s.mic_muted && s.mic_epoch == epoch);
        if !still_current || !consented() {
            drop(inner);
            drop(handle);
            return Err(MSG_NOT_MUTABLE.to_string());
        }
        if let Some(session) = inner.session.as_mut() {
            session.mic_name = Some(handle.device_name());
            session.mic_muted = false;
            session.handle = Some(handle);
        }
        let device = inner.session.as_ref().and_then(|s| s.mic_name.clone());
        let mut status = inner.status.clone();
        status.device = device;
        shared.publish_locked(&mut inner, status);
        Ok(())
    }

    /// The member chose to keep recording through the silence: the count restarts and a standing
    /// warning is cleared (and announced, as speech does). Refused when nothing is listening.
    pub fn keep_recording(&self) -> Result<(), String> {
        let shared = &self.shared;
        let generation = {
            let inner = lock(&shared.inner);
            if inner.status.phase != DictationPhase::Listening {
                return Err(MSG_NOT_KEEPABLE.to_string());
            }
            inner.generation
        };
        shared.silence_reset(generation, "The silence warning was cleared.");
        Ok(())
    }

    /// Ends the capture and lets the worker finish what was already said: the open phrase is
    /// flushed, the queue is transcribed and delivered, then the phase becomes `Idle`. Returns
    /// without waiting for that. A stop while the device is still opening cancels instead; a stop
    /// while `Paused` finalizes the saved audio and goes `Idle` without reopening a device.
    pub fn stop(&self) -> Result<(), String> {
        let shared = &self.shared;
        let _serial = lock(&shared.retarget_serial);
        let (handles, finish, control) = {
            let mut inner = lock(&shared.inner);
            match inner.status.phase {
                DictationPhase::Listening | DictationPhase::Paused => {
                    let Some(session) = inner.session.as_mut() else {
                        return Ok(());
                    };
                    let handles = (session.handle.take(), session.system_handle.take());
                    session.freeze_elapsed();
                    let elapsed = session.elapsed_ms;
                    let finish = Arc::clone(&session.finish);
                    let control = Arc::clone(&session.control);
                    let mut status = inner.status.clone();
                    status.phase = DictationPhase::Draining;
                    status.device = None;
                    status.elapsed_ms = elapsed;
                    shared.publish_locked(&mut inner, status);
                    (handles, finish, control)
                }
                DictationPhase::Starting => {
                    drop(inner);
                    self.cancel();
                    return Ok(());
                }
                _ => return Ok(()),
            }
        };
        // Dropping the handles stops the captures and delivers their resampler tails to the
        // sinks; only then is the worker told the input is complete.
        drop(handles);
        finish.store(true, Ordering::SeqCst);
        control.wake();
        Ok(())
    }

    /// Discards the session at once: nothing more is delivered, even by a decode in flight. The
    /// saved audio is closed (bounded wait) and kept. Also clears an `Error` status.
    pub fn cancel(&self) {
        let teardown = {
            let mut inner = lock(&self.shared.inner);
            if inner.session.is_none() && inner.status.phase == DictationPhase::Idle {
                return;
            }
            let teardown = Shared::end_session_locked(&mut inner);
            self.shared
                .publish_locked(&mut inner, DictationStateChanged::idle());
            teardown
        };
        if let Some(teardown) = teardown {
            teardown.run(&self.shared);
        }
    }

    /// `cancel`, then waits (up to two seconds) for the worker threads. Called once at exit.
    pub fn shutdown(&self) {
        self.cancel();
        let deadline = Instant::now() + Duration::from_secs(2);
        let workers = std::mem::take(&mut lock(&self.shared.inner).retired);
        for worker in workers {
            while !worker.is_finished() && Instant::now() < deadline {
                std::thread::sleep(Duration::from_millis(5));
            }
            if worker.is_finished() {
                let _ = worker.join();
            }
            // A decode that is still running is left to die with the process.
        }
    }
}

#[cfg(test)]
mod tests;
