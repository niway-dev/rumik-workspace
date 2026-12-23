//! The Tauri commands of native dictation: settings, status, the session verbs and meeting mode.
//!
//! What they refuse, and why:
//!
//! - **Audio and paths.** No command takes or returns samples or a path. The microphone is opened
//!   and read in Rust and only text events reach the webview, so `capabilities/default.json`
//!   grants no audio permission (the test in `stt::commands` reads the file).
//! - **Recording by default.** `dictation_start` refuses until the member turned dictation on and
//!   installed the model.
//! - **Blocking the UI.** `dictation_start` opens the device, which can take seconds, so it runs
//!   on the blocking pool.

use std::sync::Arc;

use tauri::{AppHandle, EventTarget, State};
use tauri_specta::Event;

use crate::dictation::events::{
    DictationEvents, DictationLevels, DictationNotice, DictationStateChanged, SttTranscriptPartial,
    SttTranscriptSegment,
};
use crate::dictation::meeting::SystemAudioSupport;
use crate::dictation::service::DictationService;
use crate::dictation::settings::{DictationSettings, DictationSettingsPatch};

/// Publishes the dictation events to every window.
pub struct TauriEvents {
    app: AppHandle,
}

impl TauriEvents {
    pub fn new(app: AppHandle) -> Self {
        Self { app }
    }
}

impl DictationEvents for TauriEvents {
    fn state(&self, event: &DictationStateChanged) {
        // The service lock is held while this runs. The tray stores a copy and
        // schedules its own render; it never calls back into the service or blocks
        // on the main thread.
        crate::tray::sync_dictation(&self.app, event);
        if let Err(error) = event.emit(&self.app) {
            eprintln!("could not emit the dictation state: {error}");
        }
    }

    fn segment(&self, event: &SttTranscriptSegment) {
        if let Err(error) = event.emit(&self.app) {
            eprintln!("could not emit a dictation phrase: {error}");
        }
    }

    fn partial(&self, event: &SttTranscriptPartial) {
        if let Err(error) = event.emit(&self.app) {
            eprintln!("could not emit a dictation preview: {error}");
        }
    }

    fn notice(&self, event: &DictationNotice) {
        match event.kind.as_str() {
            "silenceWarning" => crate::tray::sync_silence_warning(&self.app, true),
            "silenceCleared" => crate::tray::sync_silence_warning(&self.app, false),
            _ => {}
        }
        if let Err(error) = event.emit(&self.app) {
            eprintln!("could not emit a dictation notice: {error}");
        }
    }

    fn levels(&self, event: &DictationLevels) {
        // Fired several times a second: a failure is not worth a log line each time. The hidden
        // recorder panel gets none of them; it listens again once it opens.
        let _ = event.emit_to(&self.app, EventTarget::labeled(crate::window::MAIN_WINDOW));
        if crate::recorder_panel::is_open(&self.app) {
            let _ = event.emit_to(
                &self.app,
                EventTarget::labeled(crate::recorder_panel::PANEL_WINDOW),
            );
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn dictation_get_settings(service: State<'_, Arc<DictationService>>) -> DictationSettings {
    service.settings()
}

/// Turning dictation off, or changing the model, ends a running session. Off the main thread: the
/// write is flushed to disk and ending a session waits for the capture and the recorder.
#[tauri::command]
#[specta::specta]
pub async fn dictation_set_settings(
    service: State<'_, Arc<DictationService>>,
    patch: DictationSettingsPatch,
) -> Result<DictationSettings, String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.update_settings(patch))
        .await
        .map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub fn dictation_status(service: State<'_, Arc<DictationService>>) -> DictationStateChanged {
    service.status()
}

/// Opens the microphone for a note and returns once it records (or why it does not).
#[tauri::command]
#[specta::specta]
pub async fn dictation_start(
    service: State<'_, Arc<DictationService>>,
    note_id: String,
    profile_key: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.start(&note_id, &profile_key))
        .await
        .map_err(|error| error.to_string())?
}

/// Opens the microphone and the system audio for a note (meeting mode) and returns once both
/// capture (or why they do not). Refused until the member turned meeting mode on after accepting
/// the participant consent; the system audio is read in Rust and never reaches the webview.
#[tauri::command]
#[specta::specta]
pub async fn meeting_start(
    service: State<'_, Arc<DictationService>>,
    note_id: String,
    profile_key: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.start_meeting(&note_id, &profile_key))
        .await
        .map_err(|error| error.to_string())?
}

/// Whether this machine can capture system audio, and why not when it cannot. Opens no device
/// that stays open; on the blocking pool because it talks to the sound server.
#[tauri::command]
#[specta::specta]
pub async fn meeting_support(
    service: State<'_, Arc<DictationService>>,
) -> Result<SystemAudioSupport, String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.meeting_support())
        .await
        .map_err(|error| error.to_string())
}

/// Moves the running session to another note (a continuation note) without closing the
/// microphone. Finishing and opening the saved audio parts touches the disk, so it runs on the
/// blocking pool.
#[tauri::command]
#[specta::specta]
pub async fn dictation_retarget(
    service: State<'_, Arc<DictationService>>,
    note_id: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.retarget(&note_id))
        .await
        .map_err(|error| error.to_string())?
}

/// Ends the capture and still delivers the last phrases; the phase goes `draining`, then `idle`.
#[tauri::command]
#[specta::specta]
pub async fn dictation_stop(service: State<'_, Arc<DictationService>>) -> Result<(), String> {
    let service = Arc::clone(&service);
    // Dropping the capture handle can wait up to a second for the audio thread.
    tauri::async_runtime::spawn_blocking(move || service.stop())
        .await
        .map_err(|error| error.to_string())?
}

/// Moves the running session to a paused state: drops the microphone (and system audio in a
/// meeting), flushes the open phrase, freezes the elapsed clock and keeps the session alive.
#[tauri::command]
#[specta::specta]
pub async fn dictation_pause(service: State<'_, Arc<DictationService>>) -> Result<(), String> {
    let service = Arc::clone(&service);
    // Dropping the capture handles can wait up to a second for the audio thread.
    tauri::async_runtime::spawn_blocking(move || service.pause())
        .await
        .map_err(|error| error.to_string())?
}

/// Reopens the capture for the paused session and resumes it on the same recording block.
#[tauri::command]
#[specta::specta]
pub async fn dictation_resume(service: State<'_, Arc<DictationService>>) -> Result<(), String> {
    let service = Arc::clone(&service);
    // Opening a device can take seconds; callers run this off the UI thread.
    tauri::async_runtime::spawn_blocking(move || service.resume())
        .await
        .map_err(|error| error.to_string())?
}

/// Discards the session and anything not yet delivered.
#[tauri::command]
#[specta::specta]
pub async fn dictation_cancel(service: State<'_, Arc<DictationService>>) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.cancel())
        .await
        .map_err(|error| error.to_string())
}

/// Closes (`true`) or reopens (`false`) the microphone of a meeting while the call audio keeps
/// recording. Meeting only, and only while listening.
#[tauri::command]
#[specta::specta]
pub async fn dictation_set_mic_muted(
    service: State<'_, Arc<DictationService>>,
    muted: bool,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    // Closing the microphone can wait up to a second for the audio thread, and reopening it can
    // take seconds.
    tauri::async_runtime::spawn_blocking(move || service.set_mic_muted(muted))
        .await
        .map_err(|error| error.to_string())?
}

/// The member chose to keep recording: restarts the silence count and clears a standing warning.
#[tauri::command]
#[specta::specta]
pub fn dictation_keep_recording(service: State<'_, Arc<DictationService>>) -> Result<(), String> {
    service.keep_recording()
}
