//! The commands the renderer calls. None returns a key: `ai_key_set` only accepts one, and every
//! view says `hasKey` and nothing more. The answer comes back as `AiStreamChunk` events, never as
//! the command's return value.

use std::sync::Arc;

use tauri::{AppHandle, State};
use tauri_specta::Event;

use super::provider::{ProviderConfig, ProviderView};
use super::service::{AiService, AiSink, AiStreamChunk, StartRequest};

/// Publishes chunks to every window as the `ai-stream-chunk` event.
pub struct TauriSink {
    app: AppHandle,
}

impl AiSink for TauriSink {
    fn chunk(&self, chunk: AiStreamChunk) {
        if let Err(error) = chunk.emit(&self.app) {
            eprintln!("could not emit an AI stream chunk: {error}");
        }
    }
}

/// Keychain and disk calls can block, so each command runs on the blocking pool.
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, super::error::AiError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub async fn ai_providers_list(
    service: State<'_, Arc<AiService>>,
) -> Result<Vec<ProviderView>, String> {
    let service = Arc::clone(&service);
    blocking(move || Ok(service.views())).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_provider_save(
    service: State<'_, Arc<AiService>>,
    config: ProviderConfig,
) -> Result<ProviderView, String> {
    let service = Arc::clone(&service);
    blocking(move || service.save_provider(&config)).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_provider_remove(
    service: State<'_, Arc<AiService>>,
    provider_id: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    blocking(move || service.remove_provider(&provider_id)).await
}

/// Stores a key in the keychain. The renderer sends it once, from a password field it clears
/// afterwards; nothing ever sends it back.
#[tauri::command]
#[specta::specta]
pub async fn ai_key_set(
    service: State<'_, Arc<AiService>>,
    provider_id: String,
    key: String,
) -> Result<ProviderView, String> {
    let service = Arc::clone(&service);
    blocking(move || service.set_key(&provider_id, &key)).await
}

#[tauri::command]
#[specta::specta]
pub async fn ai_key_clear(
    service: State<'_, Arc<AiService>>,
    provider_id: String,
) -> Result<ProviderView, String> {
    let service = Arc::clone(&service);
    blocking(move || service.clear_key(&provider_id)).await
}

/// Starts a streamed request. It returns as soon as the request is accepted; chunks follow as
/// events and end with exactly one `done`, `error` or `cancelled`.
#[tauri::command]
#[specta::specta]
pub async fn ai_stream_start(
    app: AppHandle,
    service: State<'_, Arc<AiService>>,
    request_id: String,
    provider_id: String,
    prompt: String,
) -> Result<(), String> {
    let service = Arc::clone(&service);
    let sink: Arc<dyn AiSink> = Arc::new(TauriSink { app });
    blocking(move || {
        service.start(
            StartRequest {
                request_id,
                provider_id,
                prompt,
            },
            sink,
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub fn ai_stream_cancel(service: State<'_, Arc<AiService>>, request_id: String) -> bool {
    service.cancel(&request_id)
}
