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
//!
//! Events are published with the state lock held, which keeps their order; an events
//! implementation must not call back into the service.

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::sync_channel;
use std::sync::{Arc, Mutex, MutexGuard, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::audio::catalog::{profile_stem, valid_note_id};
use super::audio::recording::{self, AudioSaving, RecordingCell};
use super::audio_hooks::Teardown;
use super::capture::{CaptureBackend, CaptureHandle};
use super::events::{DictationEvents, DictationPhase, DictationStateChanged, Transcriber};
use super::segmenter::SegmenterConfig;
use super::settings::{DictationSettings, DictationSettingsPatch, DictationSettingsStore};
use super::worker::{Worker, WorkerAudio, WorkerInput};
use super::DictationError;

const MSG_OFF: &str = "Dictation is off. Turn it on in Settings.";
const MSG_NO_MODEL: &str = "Install the speech model in Settings first.";
const MSG_OTHER_NOTE: &str = "Dictation is already running in another note.";
const MSG_FINISHING: &str = "Dictation is finishing the last phrase. Try again in a moment.";
const MSG_BAD_IDS: &str = "Dictation could not start for this note.";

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
}

impl Default for ServiceConfig {
    fn default() -> Self {
        Self {
            segmenter: SegmenterConfig::default(),
            channel_chunks: 4096,
            max_queued_segments: 8,
            drain_deadline: Duration::from_secs(20),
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
    pub session_id: String,
    pub note_id: String,
    /// The profile the session records for, as the webview named it.
    pub profile_key: String,
    /// The part being saved, when `saveAudio` was on and its recorder started.
    recording: Option<Arc<RecordingCell>>,
    handle: Option<Box<dyn CaptureHandle>>,
    worker: Option<JoinHandle<()>>,
    finish: Arc<AtomicBool>,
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
    /// What saving audio needs; `None` when the app did not wire it.
    pub audio: Option<AudioSaving>,
    live_workers: Arc<AtomicUsize>,
}

pub(super) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    /// Stores and publishes a status. Callers hold the state lock.
    pub fn publish_locked(&self, inner: &mut Inner, status: DictationStateChanged) {
        inner.status = status;
        self.events.state(&inner.status);
    }

    fn error_status(
        session_id: String,
        note_id: Option<String>,
        message: String,
    ) -> DictationStateChanged {
        DictationStateChanged {
            phase: DictationPhase::Error,
            session_id,
            note_id,
            device: None,
            saving_audio: false,
            error: Some(message),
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
        Some(Teardown {
            generation: session.generation,
            handle: session.handle.take(),
            recording: session.recording.take(),
        })
    }

    /// Ends the session `generation` with an `Error` status, unless it already ended.
    /// Returns what to release outside the lock.
    pub fn fail_session(&self, generation: u64, message: String) -> Option<Teardown> {
        let mut inner = lock(&self.inner);
        if inner.generation != generation {
            return None;
        }
        let ids = inner
            .session
            .as_ref()
            .map(|s| (s.session_id.clone(), s.note_id.clone()));
        let teardown = Self::end_session_locked(&mut inner);
        let (session_id, note_id) = ids.unzip();
        let status = Self::error_status(session_id.unwrap_or_default(), note_id, message);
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
            if let Some(worker) = session.worker.take() {
                inner.retired.push(worker);
            }
        }
        self.publish_locked(&mut inner, DictationStateChanged::idle());
    }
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
        Self::with_audio(settings, backend, transcriber, events, config, None)
    }

    /// Like [`Self::with_config`], with what saving audio needs. Without it a session never
    /// records, whatever `saveAudio` says.
    pub fn with_audio(
        settings: Arc<DictationSettingsStore>,
        backend: Arc<dyn CaptureBackend>,
        transcriber: Arc<dyn Transcriber>,
        events: Arc<dyn DictationEvents>,
        config: ServiceConfig,
        audio: Option<AudioSaving>,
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
                audio,
                live_workers: Arc::new(AtomicUsize::new(0)),
            }),
        }
    }

    pub fn status(&self) -> DictationStateChanged {
        lock(&self.shared.inner).status.clone()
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
        let before = self.shared.settings.get();
        let after = self.shared.settings.set(patch)?;
        if (before.enabled && !after.enabled) || before.model_id != after.model_id {
            self.cancel();
        }
        Ok(after)
    }

    #[cfg(test)]
    pub fn live_workers(&self) -> usize {
        self.shared.live_workers.load(Ordering::SeqCst)
    }

    /// Opens the microphone for `note_id` and returns once it is capturing (or why it is not).
    /// Blocks while the device opens, so callers run it off the UI thread.
    pub fn start(&self, note_id: &str, profile_key: &str) -> Result<(), String> {
        let shared = &self.shared;
        let settings = shared.settings.get();
        if !settings.enabled {
            return Err(MSG_OFF.to_string());
        }
        if !plain_ids(note_id, profile_key) {
            return Err(MSG_BAD_IDS.to_string());
        }
        if !shared.transcriber.model_installed(&settings.model_id) {
            return Err(MSG_NO_MODEL.to_string());
        }

        let (generation, session_id, finish) = {
            let mut inner = lock(&shared.inner);
            inner.retired.retain(|worker| !worker.is_finished());
            if let Some(session) = &inner.session {
                return match inner.status.phase {
                    DictationPhase::Starting | DictationPhase::Listening
                        if session.note_id == note_id =>
                    {
                        Ok(())
                    }
                    DictationPhase::Draining => Err(MSG_FINISHING.to_string()),
                    _ => Err(MSG_OTHER_NOTE.to_string()),
                };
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
                session_id: session_id.clone(),
                note_id: note_id.to_string(),
                profile_key: profile_key.to_string(),
                recording: None,
                handle: None,
                worker: None,
                finish: Arc::clone(&finish),
            });
            let status = DictationStateChanged {
                phase: DictationPhase::Starting,
                session_id: session_id.clone(),
                note_id: Some(note_id.to_string()),
                device: None,
                saving_audio: false,
                error: None,
            };
            shared.publish_locked(&mut inner, status);
            (generation, session_id, finish)
        };

        let (tx, rx) = sync_channel::<Vec<f32>>(shared.config.channel_chunks.max(1));
        let overflowed = Arc::new(AtomicBool::new(false));
        let sink_overflow = Arc::clone(&overflowed);
        let sink = Box::new(move |frames: &[f32]| {
            // Never block the audio thread: a full channel drops the chunk and says so.
            if tx.try_send(frames.to_vec()).is_err() {
                sink_overflow.store(true, Ordering::SeqCst);
            }
        });
        let weak: Weak<Shared> = Arc::downgrade(shared);
        let on_error = Box::new(move |message: String| {
            let Some(shared) = weak.upgrade() else { return };
            if let Some(teardown) = shared.fail_session(generation, message) {
                // This runs on the capture's own thread: the handle joins that thread when
                // dropped (and the recording waits for its encoder), so another thread must
                // release them.
                let _ = std::thread::Builder::new()
                    .name("dictation-reaper".into())
                    .spawn(move || teardown.run(&shared));
            }
        });

        let started = shared.backend.start(sink, on_error);
        let handle = match started {
            Ok(handle) => handle,
            Err(error) => {
                let message = device_message(&error);
                let mut inner = lock(&shared.inner);
                if inner.generation == generation {
                    let _ = Shared::end_session_locked(&mut inner);
                    let status = Shared::error_status(
                        session_id,
                        Some(note_id.to_string()),
                        message.clone(),
                    );
                    shared.publish_locked(&mut inner, status);
                }
                return Err(message);
            }
        };

        // The microphone is open and its audio waits in the channel, so the part's file and row
        // are created now: a device that cannot open leaves no file behind. A failure here is a
        // notice, never the end of dictation.
        let (started, audio_error) = if settings.save_audio {
            match shared.begin_audio(generation, &session_id, &settings, note_id, profile_key) {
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
            // Cancelled (or the device died) while it was opening.
            let message = inner
                .status
                .error
                .clone()
                .unwrap_or_else(|| "Dictation was cancelled.".to_string());
            drop(inner);
            drop(handle);
            finish_unused(started);
            return Err(message);
        }
        let device = handle.device_name();
        let audio = started.as_ref().map(|s| WorkerAudio {
            pusher: s.pusher.clone(),
            cell: Arc::clone(&s.cell),
        });
        let worker = Worker::new(
            Arc::clone(shared),
            generation,
            session_id.clone(),
            note_id.to_string(),
            settings.model_id,
            WorkerInput {
                rx,
                finish,
                overflowed,
                audio,
            },
        );
        let guard = WorkerGuard::new(&shared.live_workers);
        let spawned = std::thread::Builder::new()
            .name("dictation-worker".into())
            .spawn(move || worker.run(guard));
        let join = match spawned {
            Ok(join) => join,
            Err(error) => {
                let _ = Shared::end_session_locked(&mut inner);
                let message = format!("Dictation could not start: {error}");
                let status =
                    Shared::error_status(session_id, Some(note_id.to_string()), message.clone());
                shared.publish_locked(&mut inner, status);
                drop(inner);
                drop(handle);
                finish_unused(started);
                return Err(message);
            }
        };
        if let Some(session) = inner.session.as_mut() {
            session.handle = Some(handle);
            session.worker = Some(join);
            session.recording = started.as_ref().map(|s| Arc::clone(&s.cell));
        }
        // `saving_audio` is true only now that the recorder runs.
        let status = DictationStateChanged {
            phase: DictationPhase::Listening,
            session_id: session_id.clone(),
            note_id: Some(note_id.to_string()),
            device: Some(device),
            saving_audio: started.is_some(),
            error: None,
        };
        shared.publish_locked(&mut inner, status);
        if let Some(message) = audio_error {
            shared.notice_locked(&inner, generation, &session_id, "audio", &message);
        }
        Ok(())
    }

    /// Ends the capture and lets the worker finish what was already said: the open phrase is
    /// flushed, the queue is transcribed and delivered, then the phase becomes `Idle`. Returns
    /// without waiting for that. A stop while the device is still opening cancels instead.
    pub fn stop(&self) -> Result<(), String> {
        let (handle, finish) = {
            let mut inner = lock(&self.shared.inner);
            match inner.status.phase {
                DictationPhase::Listening => {
                    let Some(session) = inner.session.as_mut() else {
                        return Ok(());
                    };
                    let handle = session.handle.take();
                    let finish = Arc::clone(&session.finish);
                    let mut status = inner.status.clone();
                    status.phase = DictationPhase::Draining;
                    status.device = None;
                    self.shared.publish_locked(&mut inner, status);
                    (handle, finish)
                }
                DictationPhase::Starting => {
                    drop(inner);
                    self.cancel();
                    return Ok(());
                }
                _ => return Ok(()),
            }
        };
        // Dropping the handle stops the capture and delivers the resampler tail to the sink;
        // only then is the worker told the input is complete.
        drop(handle);
        finish.store(true, Ordering::SeqCst);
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
