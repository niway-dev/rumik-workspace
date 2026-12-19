//! The Tauri commands of local speech-to-text. They hand the webview a status and four verbs
//! (install, cancel, start, stop) and nothing else.
//!
//! What they refuse, and why:
//!
//! - **Audio.** No command takes or returns samples: dictation audio is captured and decoded in
//!   Rust (`SttService::transcribe`, called by Layer 4), so it never crosses IPC.
//! - **A path, a URL or a binary from the webview.** Arguments are a model id at most; the
//!   service resolves it against its catalog, so a compromised renderer cannot make it run or
//!   download anything else. The sidecar is spawned from Rust only, so
//!   `capabilities/default.json` grants no shell, process, fs, http or `stt` permission (a test
//!   below reads the file).
//! - **Blocking the UI.** `stt_start` waits for the model to load, which takes seconds, so it runs
//!   on the blocking pool.

use std::sync::Arc;

use tauri::State;

use super::service::{SttService, SttStatus};

/// What is installed, what the engine is doing and how far an install got.
#[tauri::command]
#[specta::specta]
pub fn stt_status(service: State<'_, Arc<SttService>>) -> SttStatus {
    service.status()
}

/// Downloads the runtime (when missing) and the model on a worker thread. Opt-in: nothing else
/// in the app downloads speech-to-text files.
#[tauri::command]
#[specta::specta]
pub fn stt_install(service: State<'_, Arc<SttService>>, model_id: String) -> Result<(), String> {
    Arc::clone(&service).install(&model_id)
}

/// Stops a running install at its next chunk.
#[tauri::command]
#[specta::specta]
pub fn stt_cancel_install(service: State<'_, Arc<SttService>>) {
    service.cancel_install();
}

/// Starts the sidecar and returns once it can decode.
#[tauri::command]
#[specta::specta]
pub async fn stt_start(
    service: State<'_, Arc<SttService>>,
    model_id: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.start(&model_id))
        .await
        .map_err(|error| error.to_string())?
}

/// Stops the sidecar (killing its process tree) and clears a failure.
#[tauri::command]
#[specta::specta]
pub async fn stt_stop(service: State<'_, Arc<SttService>>) -> Result<(), String> {
    let service = Arc::clone(&service);
    tauri::async_runtime::spawn_blocking(move || service.stop())
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_webview_is_granted_no_permission_that_could_run_a_binary_or_pick_a_path() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../../capabilities/default.json"))
                .expect("capability file");
        let permissions = capability["permissions"].as_array().expect("permissions");
        assert!(!permissions.is_empty());
        for permission in permissions.iter().filter_map(|p| p.as_str()) {
            for forbidden in [
                "shell",
                "process",
                "fs",
                "http",
                "stt",
                "global-shortcut",
                "dictation",
                "audio",
                "microphone",
            ] {
                assert!(
                    !permission.contains(forbidden),
                    "{permission:?} grants {forbidden}: the sidecar is spawned from Rust only"
                );
            }
        }
    }
}
