//! The service behind the AI commands: providers, keys, and one streamed request at a time per
//! `requestId`. It owns every secret. A request reads the key from the keychain on the worker
//! thread, puts it in one header, and the text that reaches the renderer is scrubbed of it.
//!
//! Every request ends with exactly one terminal chunk (`done`, `error` or `cancelled`) and nothing
//! is sent after it, so the renderer can treat the first terminal chunk as the end.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri_specta::Event;

use super::error::AiError;
use super::provider::{origin_of, validate, ProviderConfig, ProviderKind, ProviderView};
use super::store::{AiKeyStore, ProviderStore};
use super::transport::{AiTransport, Limits, TransportError};
use super::wire::{build_request, clip_message, error_message_of_body, Step, StreamDecoder};

/// The same cap the CLI run has on its prompt (`ade.rs`).
pub const MAX_PROMPT_BYTES: usize = 512 * 1024;
/// The same cap the CLI run has on its answer. A longer answer fails; it is never cut short.
pub const MAX_ANSWER_BYTES: usize = 256 * 1024;
/// Requests running at once, across every provider.
pub const MAX_ACTIVE: usize = 4;

/// What one chunk of a request carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiStreamPayload {
    /// More of the answer. Concatenate the `text` of every delta, in order.
    Delta { text: String },
    /// The provider finished the answer.
    Done,
    /// The request failed. The message is safe to show: it holds no key.
    Error { message: String },
    /// The member cancelled, and the connection was dropped.
    Cancelled,
}

impl AiStreamPayload {
    #[cfg(test)]
    pub fn is_terminal(&self) -> bool {
        !matches!(self, AiStreamPayload::Delta { .. })
    }
}

/// One event on the `ai-stream-chunk` channel.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct AiStreamChunk {
    pub request_id: String,
    /// Starts at 0 and grows by one per chunk of a request.
    pub seq: u32,
    pub payload: AiStreamPayload,
}

/// Where chunks go. The Tauri implementation emits an event; tests record them.
pub trait AiSink: Send + Sync {
    fn chunk(&self, chunk: AiStreamChunk);
}

/// What the renderer asks for. The prompt is the whole instruction plus the fenced note text, built
/// by the same function the CLI path uses.
#[derive(Debug, Clone, Deserialize)]
pub struct StartRequest {
    pub request_id: String,
    pub provider_id: String,
    pub prompt: String,
}

/// Lock order. `config` is the outermost lock: it serializes every change to a provider or a key
/// with the one read that pairs a provider with its key for a request, so a request never sends a
/// key to an address it was not typed for. It is held across the store and keychain calls, and
/// never across network I/O or an emit. `active` is taken alone, after `config` is released (or
/// before it is taken), and the stores' own locks are taken only inside `config`.
pub struct AiService {
    config: Mutex<()>,
    providers: ProviderStore,
    keys: AiKeyStore,
    transport: Arc<dyn AiTransport>,
    active: Mutex<HashMap<String, Arc<AtomicBool>>>,
}

/// Removes a request from the active set however its worker ends, a panic included.
struct ActiveGuard {
    service: Arc<AiService>,
    request_id: String,
}

impl Drop for ActiveGuard {
    fn drop(&mut self) {
        self.service
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&self.request_id);
    }
}

fn valid_request_id(id: &str) -> bool {
    (8..=64).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// Removes the key from any text that goes to the renderer: a provider may echo part of a request
/// back in its error.
pub fn redact(text: &str, key: Option<&str>) -> String {
    match key {
        Some(key) if key.len() >= MIN_KEY_FRAGMENT => text.replace(key, "[key]"),
        _ => text.to_string(),
    }
}

/// A provider's error text made safe for the renderer: the key is removed from the whole message
/// first, and only then is it cleaned and clipped, so a key of any length cannot survive the clip.
fn scrub_error(message: &str, key: Option<&str>) -> String {
    clip_message(&redact(message, key))
}

/// Shorter keys, and shorter held-back fragments, are not worth hiding: they would blank ordinary
/// words.
const MIN_KEY_FRAGMENT: usize = 4;

/// Removes the key from streamed answer text, including a key that arrives split across two
/// deltas: the end of each piece that could be the start of the key is held until the next piece
/// shows whether it is.
struct Redactor {
    key: Option<String>,
    held: String,
}

impl Redactor {
    fn new(key: Option<&str>) -> Self {
        Self {
            key: key
                .filter(|k| k.len() >= MIN_KEY_FRAGMENT)
                .map(str::to_string),
            held: String::new(),
        }
    }

    /// Text safe to send now. A held tail is sent with the next piece, or marked by `finish`.
    fn push(&mut self, text: &str) -> String {
        let Some(key) = &self.key else {
            return text.to_string();
        };
        let mut buffer = std::mem::take(&mut self.held);
        buffer.push_str(text);
        let buffer = buffer.replace(key.as_str(), "[key]");
        let mut cut = buffer.len();
        for (start, _) in buffer.char_indices() {
            let tail = &buffer[start..];
            if tail.len() >= key.len() {
                continue;
            }
            if tail.len() >= MIN_KEY_FRAGMENT && key.starts_with(tail) {
                cut = start;
                break;
            }
        }
        self.held = buffer[cut..].to_string();
        buffer[..cut].to_string()
    }

    /// What is left when the answer ends: a held start of the key is never sent as it is.
    fn finish(&mut self) -> String {
        if self.held.is_empty() {
            String::new()
        } else {
            self.held.clear();
            "[key]".to_string()
        }
    }
}

fn status_message(code: u16, body: &str, key: Option<&str>) -> String {
    let lead = match code {
        401 | 403 => "The provider rejected the API key",
        404 => "The provider does not know this model or address",
        408 | 504 => "The provider did not answer in time",
        413 => "The provider refused the request as too large",
        429 => "The provider's rate limit or quota was reached",
        300..=399 => "The provider redirected the request; Rumik does not follow redirects",
        400..=499 => "The provider refused the request",
        _ => "The provider had an error",
    };
    match error_message_of_body(body) {
        Some(detail) => format!("{lead} (HTTP {code}): {}", scrub_error(&detail, key)),
        None => format!("{lead} (HTTP {code})."),
    }
}

impl AiService {
    pub fn new(
        providers: ProviderStore,
        keys: AiKeyStore,
        transport: Arc<dyn AiTransport>,
    ) -> Self {
        Self {
            config: Mutex::new(()),
            providers,
            keys,
            transport,
            active: Mutex::new(HashMap::new()),
        }
    }

    // ---- providers and keys -------------------------------------------------------------------

    fn view(&self, config: ProviderConfig) -> ProviderView {
        let (host, local) = origin_of(config.kind, &config.base_url)
            .map(|o| (o.host, o.local))
            .unwrap_or_default();
        let has_key = !self.providers.is_key_unbound(&config.id)
            && self.keys.has(&config.id).unwrap_or(false);
        ProviderView {
            id: config.id,
            kind: config.kind,
            label: config.label,
            base_url: config.base_url,
            model: config.model,
            has_key,
            host,
            local,
        }
    }

    pub fn views(&self) -> Vec<ProviderView> {
        self.providers
            .list()
            .into_iter()
            .map(|config| self.view(config))
            .collect()
    }

    /// Saves a provider. When the kind or the address (scheme, host, port) of an existing provider
    /// changes, its key is deleted first: a key is bound to the server the member typed it for, so
    /// a renderer that could only re-point a provider cannot make the core send the key elsewhere.
    /// A new id gets the same treatment: an item already under it was typed for another server.
    /// If the keychain refuses that delete, the provider is saved without reading the item.
    pub fn save_provider(&self, config: &ProviderConfig) -> Result<ProviderView, AiError> {
        let config = validate(config)?;
        let _config = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let unbound = self.providers.is_key_unbound(&config.id);
        let key_unbound = match self.providers.get(&config.id) {
            None => self.keys.delete(&config.id).is_err(),
            Some(previous) => {
                let before = origin_of(previous.kind, &previous.base_url)?.identity;
                let after = origin_of(config.kind, &config.base_url)?.identity;
                if previous.kind == config.kind && before == after {
                    unbound
                } else {
                    match self.keys.delete(&config.id) {
                        Ok(()) => false,
                        // Already unread, so re-pointing it cannot send the item anywhere.
                        Err(_) if unbound => true,
                        Err(error) => return Err(error),
                    }
                }
            }
        };
        let (saved, _) = self.providers.upsert(&config, key_unbound)?;
        Ok(self.view(saved))
    }

    pub fn remove_provider(&self, id: &str) -> Result<(), AiError> {
        let _config = self.config.lock().unwrap_or_else(|e| e.into_inner());
        // The key goes first: if the keychain refuses, the provider stays and the member can retry.
        self.keys.delete(id)?;
        self.providers.remove(id)?;
        Ok(())
    }

    pub fn set_key(&self, provider_id: &str, key: &str) -> Result<ProviderView, AiError> {
        let _config = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let config = self
            .providers
            .get(provider_id)
            .ok_or_else(|| AiError::UnknownProvider(provider_id.to_string()))?;
        self.keys.set(provider_id, key)?;
        self.providers.bind_key(provider_id)?;
        Ok(self.view(config))
    }

    pub fn clear_key(&self, provider_id: &str) -> Result<ProviderView, AiError> {
        let _config = self.config.lock().unwrap_or_else(|e| e.into_inner());
        let config = self
            .providers
            .get(provider_id)
            .ok_or_else(|| AiError::UnknownProvider(provider_id.to_string()))?;
        self.keys.delete(provider_id)?;
        self.providers.bind_key(provider_id)?;
        Ok(self.view(config))
    }

    // ---- streaming ----------------------------------------------------------------------------

    /// Validates the request, then streams it on a worker thread. Failing here (no key, unknown
    /// provider, a bad id) returns an error and sends nothing; once it returns `Ok`, the outcome
    /// arrives as chunks on the sink, ending with exactly one terminal chunk.
    pub fn start(
        self: &Arc<Self>,
        request: StartRequest,
        sink: Arc<dyn AiSink>,
    ) -> Result<(), AiError> {
        if !valid_request_id(&request.request_id) {
            return Err(AiError::InvalidRequest(
                "The request id uses 8 to 64 letters, digits, - or _.".to_string(),
            ));
        }
        if request.prompt.trim().is_empty() {
            return Err(AiError::InvalidRequest(
                "There is nothing to send.".to_string(),
            ));
        }
        if request.prompt.len() > MAX_PROMPT_BYTES {
            return Err(AiError::InvalidRequest(
                "The text is too large for one request.".to_string(),
            ));
        }
        // One snapshot of the provider and its key, taken under the config lock: a save or a key
        // change cannot land between the two reads and pair a key with another address.
        let (config, origin, key) = {
            let _config = self.config.lock().unwrap_or_else(|e| e.into_inner());
            let config = self
                .providers
                .get(&request.provider_id)
                .ok_or_else(|| AiError::UnknownProvider(request.provider_id.clone()))?;
            // Checked again here, not only when the file was read: this is the line that sends a key.
            let config = validate(&config)?;
            let origin = origin_of(config.kind, &config.base_url)?;
            let key = if self.providers.is_key_unbound(&config.id) {
                None
            } else {
                self.keys.get(&config.id)?
            };
            if config.kind.needs_key() && key.is_none() {
                return Err(AiError::MissingKey);
            }
            (config, origin, key)
        };
        let http = build_request(
            config.kind,
            &origin.base,
            &config.model,
            key.as_deref(),
            &request.prompt,
        )?;
        let limits = if origin.local {
            Limits {
                deadline: Duration::from_secs(300),
                idle: Duration::from_secs(120),
                direct: true,
            }
        } else {
            Limits {
                deadline: Duration::from_secs(120),
                idle: Duration::from_secs(30),
                direct: false,
            }
        };
        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut active = self.active.lock().unwrap_or_else(|e| e.into_inner());
            if active.contains_key(&request.request_id) {
                return Err(AiError::InvalidRequest(
                    "This request id is already running.".to_string(),
                ));
            }
            if active.len() >= MAX_ACTIVE {
                return Err(AiError::Busy);
            }
            active.insert(request.request_id.clone(), Arc::clone(&cancel));
        }
        let guard = ActiveGuard {
            service: Arc::clone(self),
            request_id: request.request_id.clone(),
        };
        let transport = Arc::clone(&self.transport);
        let kind = config.kind;
        let request_id = request.request_id;
        let spawned = thread::Builder::new()
            .name("ai-stream-worker".into())
            .spawn(move || {
                let _guard = guard;
                run(
                    transport.as_ref(),
                    kind,
                    &http,
                    limits,
                    key.as_deref(),
                    &cancel,
                    &request_id,
                    sink.as_ref(),
                );
            });
        match spawned {
            Ok(_) => Ok(()),
            // The closure, and with it the guard, was dropped: the request is no longer active.
            Err(_) => Err(AiError::InvalidRequest(
                "Could not start the request.".to_string(),
            )),
        }
    }

    /// Asks a running request to stop. The worker drops the connection and sends `cancelled`.
    /// Returns whether the request was running.
    pub fn cancel(&self, request_id: &str) -> bool {
        match self
            .active
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(request_id)
        {
            Some(flag) => {
                flag.store(true, Ordering::SeqCst);
                true
            }
            None => false,
        }
    }

    #[cfg(test)]
    pub fn active_count(&self) -> usize {
        self.active.lock().unwrap_or_else(|e| e.into_inner()).len()
    }
}

/// The body of a worker. Pure of the Tauri runtime: the transport and the sink are traits.
#[allow(clippy::too_many_arguments)]
fn run(
    transport: &dyn AiTransport,
    kind: ProviderKind,
    http: &super::wire::HttpRequest,
    limits: Limits,
    key: Option<&str>,
    cancel: &AtomicBool,
    request_id: &str,
    sink: &dyn AiSink,
) {
    let mut seq: u32 = 0;
    let mut emit = |payload: AiStreamPayload| {
        sink.chunk(AiStreamChunk {
            request_id: request_id.to_string(),
            seq,
            payload,
        });
        seq += 1;
    };
    let mut decoder = StreamDecoder::new(kind);
    let mut redactor = Redactor::new(key);
    let mut total = 0usize;
    // The terminal chunk, once known. Nothing is emitted after it is set.
    let mut ended: Option<AiStreamPayload> = None;

    // Applies decoded steps: forwards text (one delta per block of bytes), notes the end.
    let mut apply = |steps: Vec<Step>,
                     ended: &mut Option<AiStreamPayload>,
                     emit: &mut dyn FnMut(AiStreamPayload)| {
        let mut text = String::new();
        for step in steps {
            match step {
                Step::Text(piece) => {
                    if total + text.len() + piece.len() > MAX_ANSWER_BYTES {
                        *ended = Some(AiStreamPayload::Error {
                            message: "The answer is longer than 256 KiB, so it was dropped."
                                .to_string(),
                        });
                        break;
                    }
                    text.push_str(&piece);
                }
                Step::Done => {
                    *ended = Some(AiStreamPayload::Done);
                    break;
                }
                Step::Fail(message) => {
                    *ended = Some(AiStreamPayload::Error {
                        message: scrub_error(&message, key),
                    });
                    break;
                }
            }
        }
        // Text before a failure is still sent: the renderer discards a failed answer as a whole.
        if !text.is_empty() {
            total += text.len();
            // Every delta is scrubbed, a key split across two of them included: a proxy that echoes
            // the Authorization header into the answer must not reach the webview.
            let safe = redactor.push(&text);
            if !safe.is_empty() {
                emit(AiStreamPayload::Delta { text: safe });
            }
        }
    };

    let result = {
        let cancelled = || cancel.load(Ordering::SeqCst);
        transport.post_stream(http, limits, &cancelled, &mut |bytes| {
            let steps = decoder.feed(bytes);
            apply(steps, &mut ended, &mut emit);
            ended.is_none() && !cancel.load(Ordering::SeqCst)
        })
    };

    let terminal = match result {
        Err(TransportError::Status { code, body }) => AiStreamPayload::Error {
            message: status_message(code, &body, key),
        },
        Err(TransportError::Network(message)) => AiStreamPayload::Error {
            message: scrub_error(&message, key),
        },
        Ok(()) => match ended {
            Some(done) => done,
            None if cancel.load(Ordering::SeqCst) => AiStreamPayload::Cancelled,
            None => {
                // The body ended on its own: only the provider's end marker makes it complete.
                let steps = decoder.finish();
                apply(steps, &mut ended, &mut emit);
                ended.unwrap_or(AiStreamPayload::Error {
                    message: "The answer ended before the provider finished it.".to_string(),
                })
            }
        },
    };
    if terminal == AiStreamPayload::Done {
        let tail = redactor.finish();
        if !tail.is_empty() {
            emit(AiStreamPayload::Delta { text: tail });
        }
    }
    emit(terminal);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai::store::tests::{config, temp_dir, MemoryBackend};
    use crate::ai::wire::HttpRequest;
    use crate::auth_session::{AuthSessionError, SecretBackend};
    use std::sync::Condvar;
    use std::time::Instant;

    const KEY: &str = "sk-live-secret-0123456789";

    /// What a scripted transport does.
    #[derive(Clone)]
    enum Script {
        /// Deliver each block, then end the body.
        Chunks(Vec<Vec<u8>>),
        /// Deliver the blocks, then wait (like a stalled server) until cancelled.
        ChunksThenStall(Vec<Vec<u8>>),
        Fail(TransportError),
    }

    struct FakeTransport {
        script: Script,
        seen: Mutex<Vec<(String, Vec<String>, String)>>,
    }

    impl FakeTransport {
        fn new(script: Script) -> Arc<Self> {
            Arc::new(Self {
                script,
                seen: Mutex::new(Vec::new()),
            })
        }
    }

    impl AiTransport for FakeTransport {
        fn post_stream(
            &self,
            request: &HttpRequest,
            _limits: Limits,
            cancelled: &dyn Fn() -> bool,
            on_chunk: &mut dyn FnMut(&[u8]) -> bool,
        ) -> Result<(), TransportError> {
            self.seen.lock().unwrap().push((
                request.url.clone(),
                request
                    .headers
                    .iter()
                    .map(|(n, v)| format!("{n}: {v}"))
                    .collect(),
                request.body.clone(),
            ));
            match &self.script {
                Script::Fail(error) => Err(error.clone()),
                Script::Chunks(blocks) | Script::ChunksThenStall(blocks) => {
                    for block in blocks {
                        if cancelled() {
                            return Ok(());
                        }
                        if !on_chunk(block) {
                            return Ok(());
                        }
                    }
                    if matches!(self.script, Script::ChunksThenStall(_)) {
                        let until = Instant::now() + Duration::from_secs(10);
                        while !cancelled() && Instant::now() < until {
                            thread::sleep(Duration::from_millis(10));
                        }
                    }
                    Ok(())
                }
            }
        }
    }

    #[derive(Default)]
    struct RecordingSink {
        chunks: Mutex<Vec<AiStreamChunk>>,
        changed: Condvar,
    }

    impl AiSink for RecordingSink {
        fn chunk(&self, chunk: AiStreamChunk) {
            self.chunks.lock().unwrap().push(chunk);
            self.changed.notify_all();
        }
    }

    impl RecordingSink {
        fn wait<F: Fn(&[AiStreamChunk]) -> bool>(&self, done: F) -> Vec<AiStreamChunk> {
            let mut guard = self.chunks.lock().unwrap();
            let until = Instant::now() + Duration::from_secs(5);
            while !done(&guard) {
                let left = until.saturating_duration_since(Instant::now());
                assert!(!left.is_zero(), "timed out; saw {:?}", *guard);
                guard = self.changed.wait_timeout(guard, left).unwrap().0;
            }
            guard.clone()
        }

        fn finished(&self) -> Vec<AiStreamChunk> {
            self.wait(|c| c.iter().any(|x| x.payload.is_terminal()))
        }
    }

    struct Rig {
        service: Arc<AiService>,
        transport: Arc<FakeTransport>,
        backend: Arc<MemoryBackend>,
        dir: std::path::PathBuf,
    }

    fn rig(script: Script) -> Rig {
        let dir = temp_dir("service");
        let backend = Arc::new(MemoryBackend::default());
        let transport = FakeTransport::new(script);
        let service = Arc::new(AiService::new(
            ProviderStore::load(dir.join("ai-providers.json")),
            AiKeyStore::with_backend(backend.clone()),
            transport.clone(),
        ));
        Rig {
            service,
            transport,
            backend,
            dir,
        }
    }

    fn openai_provider(rig: &Rig) {
        rig.service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        rig.service.set_key("main", KEY).unwrap();
    }

    fn start(rig: &Rig, id: &str, sink: &Arc<RecordingSink>) -> Result<(), AiError> {
        rig.service.start(
            StartRequest {
                request_id: id.to_string(),
                provider_id: "main".to_string(),
                prompt: "Summarize this note".to_string(),
            },
            sink.clone(),
        )
    }

    fn sse(parts: &[&str]) -> Vec<Vec<u8>> {
        let mut blocks: Vec<Vec<u8>> = parts
            .iter()
            .map(|p| {
                format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{p}\"}}}}]}}\n\n")
                    .into_bytes()
            })
            .collect();
        blocks.push(b"data: [DONE]\n\n".to_vec());
        blocks
    }

    fn texts(chunks: &[AiStreamChunk]) -> String {
        chunks
            .iter()
            .filter_map(|c| match &c.payload {
                AiStreamPayload::Delta { text } => Some(text.as_str()),
                _ => None,
            })
            .collect()
    }

    fn assert_one_terminal_last(chunks: &[AiStreamChunk]) {
        let terminals = chunks.iter().filter(|c| c.payload.is_terminal()).count();
        assert_eq!(terminals, 1, "{chunks:?}");
        assert!(chunks.last().unwrap().payload.is_terminal(), "{chunks:?}");
        for (n, chunk) in chunks.iter().enumerate() {
            assert_eq!(chunk.seq as usize, n);
        }
    }

    #[test]
    fn an_answer_streams_in_order_and_ends_with_one_done() {
        let rig = rig(Script::Chunks(sse(&["Hel", "lo ", "there"])));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        assert_eq!(texts(&chunks), "Hello there");
        assert_eq!(chunks.last().unwrap().payload, AiStreamPayload::Done);
        assert_one_terminal_last(&chunks);
        assert!(chunks.iter().all(|c| c.request_id == "request-0001"));
        let (url, headers, body) = rig.transport.seen.lock().unwrap()[0].clone();
        assert_eq!(url, "https://api.example.com/v1/chat/completions");
        assert!(headers.contains(&format!("authorization: Bearer {KEY}")));
        assert!(body.contains("Summarize this note"));
    }

    #[test]
    fn a_missing_key_or_provider_fails_before_anything_is_sent() {
        let rig = rig(Script::Chunks(sse(&["x"])));
        let sink = Arc::new(RecordingSink::default());
        assert!(matches!(
            start(&rig, "request-0001", &sink),
            Err(AiError::UnknownProvider(_))
        ));
        rig.service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        assert_eq!(start(&rig, "request-0001", &sink), Err(AiError::MissingKey));
        assert!(rig.transport.seen.lock().unwrap().is_empty());
        assert!(sink.chunks.lock().unwrap().is_empty());
        assert_eq!(rig.service.active_count(), 0);
    }

    #[test]
    fn bad_ids_empty_and_oversized_prompts_are_refused() {
        let rig = rig(Script::Chunks(sse(&["x"])));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        for id in ["short", "has space in it", &"a".repeat(65)] {
            assert!(
                matches!(start(&rig, id, &sink), Err(AiError::InvalidRequest(_))),
                "{id}"
            );
        }
        let send = |prompt: String| {
            rig.service.start(
                StartRequest {
                    request_id: "request-0002".into(),
                    provider_id: "main".into(),
                    prompt,
                },
                sink.clone(),
            )
        };
        assert!(send("   ".into()).is_err());
        assert!(send("x".repeat(MAX_PROMPT_BYTES + 1)).is_err());
        assert!(rig.transport.seen.lock().unwrap().is_empty());
    }

    #[test]
    fn the_key_never_reaches_a_chunk_even_when_the_provider_echoes_it() {
        let body = format!("{{\"error\":{{\"message\":\"Incorrect API key provided: {KEY}.\"}}}}");
        let rig = rig(Script::Fail(TransportError::Status { code: 401, body }));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        let AiStreamPayload::Error { message } = &chunks.last().unwrap().payload else {
            panic!("expected an error, got {chunks:?}")
        };
        assert!(
            message.contains("rejected the API key (HTTP 401)"),
            "{message}"
        );
        assert!(
            message.contains("[key]") && !message.contains(KEY),
            "{message}"
        );
        assert_one_terminal_last(&chunks);
        assert!(!format!("{chunks:?}").contains(KEY));
    }

    #[test]
    fn a_stream_error_event_is_scrubbed_of_the_key_too() {
        let blocks = vec![
            format!("data: {{\"error\":{{\"message\":\"bad {KEY} here\"}}}}\n\n").into_bytes(),
        ];
        let rig = rig(Script::Chunks(blocks));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        assert!(!format!("{chunks:?}").contains(KEY));
        assert!(matches!(
            chunks.last().unwrap().payload,
            AiStreamPayload::Error { .. }
        ));
    }

    #[test]
    fn statuses_and_network_failures_become_one_readable_error() {
        for (error, expect) in [
            (
                TransportError::Status {
                    code: 429,
                    body: String::new(),
                },
                "quota was reached (HTTP 429).",
            ),
            (
                TransportError::Status {
                    code: 503,
                    body: "<html>".into(),
                },
                "had an error (HTTP 503).",
            ),
            (
                TransportError::Network("Could not connect to the provider.".into()),
                "Could not connect",
            ),
        ] {
            let rig = rig(Script::Fail(error));
            openai_provider(&rig);
            let sink = Arc::new(RecordingSink::default());
            start(&rig, "request-0001", &sink).unwrap();
            let chunks = sink.finished();
            let AiStreamPayload::Error { message } = &chunks.last().unwrap().payload else {
                panic!("{chunks:?}")
            };
            assert!(message.contains(expect), "{message}");
            assert_one_terminal_last(&chunks);
        }
    }

    #[test]
    fn a_body_cut_short_is_an_error_not_a_complete_answer() {
        let mut blocks = sse(&["partial"]);
        blocks.pop();
        let rig = rig(Script::Chunks(blocks));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        assert_eq!(texts(&chunks), "partial");
        assert!(matches!(
            chunks.last().unwrap().payload,
            AiStreamPayload::Error { .. }
        ));
        assert_one_terminal_last(&chunks);
    }

    #[test]
    fn cancel_ends_a_stalled_stream_promptly_with_one_cancelled() {
        let rig = rig(Script::ChunksThenStall(sse(&["abc"])[..1].to_vec()));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        sink.wait(|c| !c.is_empty());
        assert_eq!(rig.service.active_count(), 1);
        assert!(rig.service.cancel("request-0001"));
        let started = Instant::now();
        let chunks = sink.finished();
        assert!(started.elapsed() < Duration::from_secs(2));
        assert_eq!(chunks.last().unwrap().payload, AiStreamPayload::Cancelled);
        assert_one_terminal_last(&chunks);
        // The worker leaves the active set, and a late cancel is a no-op.
        let until = Instant::now() + Duration::from_secs(2);
        while rig.service.active_count() > 0 && Instant::now() < until {
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(rig.service.active_count(), 0);
        assert!(!rig.service.cancel("request-0001"));
    }

    #[test]
    fn an_answer_over_the_cap_fails_instead_of_being_cut() {
        let big = "x".repeat(64 * 1024);
        let blocks: Vec<Vec<u8>> = (0..6)
            .map(|_| {
                format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{big}\"}}}}]}}\n\n")
                    .into_bytes()
            })
            .collect();
        let rig = rig(Script::Chunks(blocks));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        assert!(texts(&chunks).len() <= MAX_ANSWER_BYTES);
        let AiStreamPayload::Error { message } = &chunks.last().unwrap().payload else {
            panic!("expected an error")
        };
        assert!(message.contains("256 KiB"));
        assert_one_terminal_last(&chunks);
    }

    #[test]
    fn a_duplicate_id_is_refused_and_the_active_set_is_capped() {
        let rig = rig(Script::ChunksThenStall(Vec::new()));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        assert!(matches!(
            start(&rig, "request-0001", &sink),
            Err(AiError::InvalidRequest(_))
        ));
        for n in 2..=MAX_ACTIVE {
            start(&rig, &format!("request-000{n}"), &sink).unwrap();
        }
        assert_eq!(start(&rig, "request-0099", &sink), Err(AiError::Busy));
        for n in 1..=MAX_ACTIVE {
            rig.service.cancel(&format!("request-000{n}"));
        }
        let chunks =
            sink.wait(|c| c.iter().filter(|x| x.payload.is_terminal()).count() == MAX_ACTIVE);
        assert!(chunks.iter().all(|c| !c.request_id.is_empty()));
    }

    #[test]
    fn ollama_needs_no_key_and_runs_over_loopback_http() {
        let ndjson = b"{\"message\":{\"content\":\"hi\"},\"done\":false}\n{\"message\":{\"content\":\"\"},\"done\":true}\n".to_vec();
        let rig = rig(Script::Chunks(vec![ndjson]));
        let mut ollama = config("local", "");
        ollama.kind = ProviderKind::Ollama;
        ollama.model = "llama3.2:3b".to_string();
        let view = rig.service.save_provider(&ollama).unwrap();
        assert!(view.local && !view.has_key);
        assert_eq!(view.host, "127.0.0.1:11434");
        let sink = Arc::new(RecordingSink::default());
        rig.service
            .start(
                StartRequest {
                    request_id: "request-0001".into(),
                    provider_id: "local".into(),
                    prompt: "hello".into(),
                },
                sink.clone(),
            )
            .unwrap();
        let chunks = sink.finished();
        assert_eq!(texts(&chunks), "hi");
        assert_eq!(chunks.last().unwrap().payload, AiStreamPayload::Done);
        let (url, headers, _) = rig.transport.seen.lock().unwrap()[0].clone();
        assert_eq!(url, "http://127.0.0.1:11434/api/chat");
        assert!(headers.iter().all(|h| !h.starts_with("authorization")));
    }

    #[test]
    fn re_pointing_a_provider_deletes_its_key_but_renaming_it_does_not() {
        let rig = rig(Script::Chunks(sse(&["x"])));
        openai_provider(&rig);
        assert!(rig.service.views()[0].has_key);

        let mut renamed = config("main", "https://api.example.com/v1");
        renamed.label = "Renamed".into();
        renamed.model = "other-model".into();
        assert!(rig.service.save_provider(&renamed).unwrap().has_key);
        let mut other_path = renamed.clone();
        other_path.base_url = "https://api.example.com/v2".into();
        assert!(rig.service.save_provider(&other_path).unwrap().has_key);

        for hostile in [
            "https://evil.example.net/v1",
            "https://api.example.com:8443/v1",
        ] {
            openai_provider(&rig);
            let mut moved = renamed.clone();
            moved.base_url = hostile.into();
            let view = rig.service.save_provider(&moved).unwrap();
            assert!(!view.has_key, "{hostile} must drop the stored key");
            assert!(rig
                .backend
                .get("rumik.ai.main", "api-key")
                .unwrap()
                .is_none());
        }
        // A kind change drops it too.
        openai_provider(&rig);
        let mut kind = config("main", "https://api.example.com/v1");
        kind.kind = ProviderKind::OpenaiCompatible;
        assert!(!rig.service.save_provider(&kind).unwrap().has_key);
    }

    #[test]
    fn removing_a_provider_deletes_its_key_and_the_view_never_holds_one() {
        let rig = rig(Script::Chunks(sse(&["x"])));
        openai_provider(&rig);
        let json = serde_json::to_string(&rig.service.views()).unwrap();
        assert!(json.contains("\"hasKey\":true") && !json.contains(KEY));
        rig.service.remove_provider("main").unwrap();
        assert!(rig.service.views().is_empty());
        assert!(rig
            .backend
            .get("rumik.ai.main", "api-key")
            .unwrap()
            .is_none());
        assert!(matches!(
            rig.service.set_key("main", KEY),
            Err(AiError::UnknownProvider(_))
        ));
        assert!(rig.dir.exists());
    }

    #[test]
    fn a_key_with_a_bad_shape_is_refused_and_leaves_the_old_one() {
        let rig = rig(Script::Chunks(sse(&["x"])));
        openai_provider(&rig);
        assert!(rig.service.set_key("main", "bad key with spaces").is_err());
        assert_eq!(
            rig.backend
                .get("rumik.ai.main", "api-key")
                .unwrap()
                .as_deref(),
            Some(KEY)
        );
        assert!(!rig.service.clear_key("main").unwrap().has_key);
    }

    fn delta_block(text: &str) -> Vec<u8> {
        format!("data: {{\"choices\":[{{\"delta\":{{\"content\":\"{text}\"}}}}]}}\n\n").into_bytes()
    }

    fn answer_blocks(parts: &[&str]) -> Vec<Vec<u8>> {
        let mut blocks: Vec<Vec<u8>> = parts.iter().map(|p| delta_block(p)).collect();
        blocks.push(b"data: [DONE]\n\n".to_vec());
        blocks
    }

    #[test]
    fn a_key_echoed_in_the_answer_is_removed_whole_or_split_across_deltas() {
        let (first, second) = KEY.split_at(9);
        let (a, b, c) = (&KEY[..5], &KEY[5..14], &KEY[14..]);
        let cases: Vec<Vec<String>> = vec![
            vec![format!("echo {KEY} end")],
            vec![format!("echo {first}"), format!("{second} end")],
            vec![format!("echo {a}"), b.to_string(), format!("{c} end")],
            vec!["echo ".to_string(), KEY.to_string(), " end".to_string()],
        ];
        for parts in cases {
            let refs: Vec<&str> = parts.iter().map(String::as_str).collect();
            let rig = rig(Script::Chunks(answer_blocks(&refs)));
            openai_provider(&rig);
            let sink = Arc::new(RecordingSink::default());
            start(&rig, "request-0001", &sink).unwrap();
            let chunks = sink.finished();
            assert_eq!(texts(&chunks), "echo [key] end", "{parts:?}");
            assert!(!format!("{chunks:?}").contains(KEY));
            assert!(!format!("{chunks:?}").contains(first), "{parts:?}");
            assert_eq!(chunks.last().unwrap().payload, AiStreamPayload::Done);
            assert_one_terminal_last(&chunks);
        }
    }

    #[test]
    fn a_trailing_start_of_the_key_is_never_sent_as_it_is_and_other_text_is_kept() {
        let rig = rig(Script::Chunks(answer_blocks(&[
            "Use sk-live",
            " and then sk-li",
        ])));
        openai_provider(&rig);
        let sink = Arc::new(RecordingSink::default());
        start(&rig, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        // The first "sk-live" is a start of the key, but the next piece shows it is not the key.
        assert_eq!(texts(&chunks), "Use sk-live and then [key]");
        assert_one_terminal_last(&chunks);
    }

    #[test]
    fn the_redactor_keeps_ordinary_text_and_only_holds_a_possible_key_start() {
        let mut redactor = Redactor::new(Some("sk-live-secret-0123456789"));
        assert_eq!(redactor.push("plain text"), "plain text");
        assert_eq!(redactor.push("ends with sk-"), "ends with sk-");
        // "sk-l" is long enough to be a fragment, so it waits for the next piece.
        assert_eq!(redactor.push("then sk-l"), "then ");
        assert_eq!(redactor.push("ater"), "sk-later");
        assert_eq!(redactor.finish(), "");
        // Multi-byte text never splits inside a character.
        assert_eq!(redactor.push("héllo wörld ✓"), "héllo wörld ✓");
        // No key, or a key too short to hide, passes everything.
        assert_eq!(Redactor::new(None).push("abc"), "abc");
        assert_eq!(Redactor::new(Some("abc")).push("abc"), "abc");
    }

    #[test]
    fn a_key_longer_than_the_error_clip_is_removed_before_it_is_clipped() {
        let long_key = format!("sk-{}", "k".repeat(400));
        // The key starts inside the first 300 characters and ends far after them.
        let message = format!("{}{long_key} tail", "x".repeat(120));
        let body = format!("{{\"error\":{{\"message\":\"{message}\"}}}}");
        let first = rig(Script::Fail(TransportError::Status { code: 401, body }));
        first
            .service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        first.service.set_key("main", &long_key).unwrap();
        let sink = Arc::new(RecordingSink::default());
        start(&first, "request-0001", &sink).unwrap();
        let chunks = sink.finished();
        let AiStreamPayload::Error { message } = &chunks.last().unwrap().payload else {
            panic!("expected an error, got {chunks:?}")
        };
        assert!(message.contains("[key]"), "{message}");
        assert!(!message.contains("sk-kkkk"), "{message}");
        assert!(!message.contains("kkkkkkkk"), "{message}");

        // The same in a streamed error event.
        let blocks = vec![format!(
            "data: {{\"error\":{{\"message\":\"{}{long_key}\"}}}}\n\n",
            "y".repeat(290)
        )
        .into_bytes()];
        let second = rig(Script::Chunks(blocks));
        second
            .service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        second.service.set_key("main", &long_key).unwrap();
        let sink = Arc::new(RecordingSink::default());
        start(&second, "request-0002", &sink).unwrap();
        let chunks = sink.finished();
        let AiStreamPayload::Error { message } = &chunks.last().unwrap().payload else {
            panic!("expected an error, got {chunks:?}")
        };
        assert!(
            !message.contains("sk-kk") && !message.contains("kkkk"),
            "{message}"
        );
    }

    #[test]
    fn a_save_or_key_change_never_pairs_a_key_with_another_address() {
        let rig = rig(Script::Chunks(answer_blocks(&["ok"])));
        let (key_a, key_b) = ("key-for-address-a-0001", "key-for-address-b-0002");
        rig.service
            .save_provider(&config("main", "https://a.example.com/v1"))
            .unwrap();
        rig.service.set_key("main", key_a).unwrap();
        let service = Arc::clone(&rig.service);
        let changer = thread::spawn(move || {
            for _ in 0..150 {
                service
                    .save_provider(&config("main", "https://b.example.com/v1"))
                    .unwrap();
                service.set_key("main", key_b).unwrap();
                service
                    .save_provider(&config("main", "https://a.example.com/v1"))
                    .unwrap();
                service.set_key("main", key_a).unwrap();
            }
        });
        let sink = Arc::new(RecordingSink::default());
        for n in 0..600 {
            let _ = rig.service.start(
                StartRequest {
                    request_id: format!("request-{n:06}"),
                    provider_id: "main".to_string(),
                    prompt: "Summarize".to_string(),
                },
                sink.clone(),
            );
        }
        changer.join().unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while rig.service.active_count() > 0 && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        let seen = rig.transport.seen.lock().unwrap().clone();
        assert!(!seen.is_empty());
        for (url, headers, _) in seen {
            let auth = headers
                .iter()
                .find(|h| h.starts_with("authorization:"))
                .expect("an authorization header");
            if url.contains("a.example.com") {
                assert!(auth.ends_with(key_a), "{url} {auth}");
            } else {
                assert!(url.contains("b.example.com"), "{url}");
                assert!(auth.ends_with(key_b), "{url} {auth}");
            }
        }
    }

    /// A keychain that can refuse to delete, as a locked or restarting secret service does.
    #[derive(Default)]
    struct RefusingBackend {
        inner: MemoryBackend,
        refuses_delete: AtomicBool,
    }

    impl SecretBackend for RefusingBackend {
        fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError> {
            self.inner.get(service, account)
        }
        fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError> {
            self.inner.set(service, account, value)
        }
        fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError> {
            if self.refuses_delete.load(Ordering::SeqCst) {
                return Err(AuthSessionError::Backend("locked".to_string()));
            }
            self.inner.delete(service, account)
        }
    }

    const ORPHAN: &str = "sk-orphan-from-another-server";
    const ITEM: (&str, &str) = ("rumik.ai.main", "api-key");

    /// A keychain item left under an id that no provider entry holds any more.
    fn orphaned(refuses_delete: bool) -> (Arc<RefusingBackend>, std::path::PathBuf) {
        let backend = Arc::new(RefusingBackend::default());
        backend.set(ITEM.0, ITEM.1, ORPHAN).unwrap();
        backend
            .refuses_delete
            .store(refuses_delete, Ordering::SeqCst);
        (backend, temp_dir("orphan"))
    }

    fn over(
        dir: &std::path::Path,
        backend: Arc<RefusingBackend>,
        script: Script,
    ) -> (Arc<AiService>, Arc<FakeTransport>) {
        let transport = FakeTransport::new(script);
        let service = Arc::new(AiService::new(
            ProviderStore::load(dir.join("ai-providers.json")),
            AiKeyStore::with_backend(backend),
            transport.clone(),
        ));
        (service, transport)
    }

    fn send(service: &Arc<AiService>) -> Result<Arc<RecordingSink>, AiError> {
        let sink = Arc::new(RecordingSink::default());
        service.start(
            StartRequest {
                request_id: "request-orphan".to_string(),
                provider_id: "main".to_string(),
                prompt: "Summarize this note".to_string(),
            },
            sink.clone(),
        )?;
        Ok(sink)
    }

    fn headers(transport: &FakeTransport) -> Vec<String> {
        let seen = transport.seen.lock().unwrap();
        seen.iter()
            .flat_map(|(_, headers, _)| headers.clone())
            .collect()
    }

    #[test]
    fn a_new_provider_never_adopts_a_key_left_under_its_id() {
        let (backend, dir) = orphaned(false);
        let (service, transport) = over(&dir, backend.clone(), Script::Chunks(sse(&["ok"])));
        let view = service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        assert!(!view.has_key);
        assert_eq!(backend.get(ITEM.0, ITEM.1).unwrap(), None);
        assert!(matches!(send(&service), Err(AiError::MissingKey)));
        assert!(headers(&transport).is_empty());
    }

    #[test]
    fn a_key_the_keychain_would_not_delete_stays_unread_after_it_recovers() {
        let (backend, dir) = orphaned(true);
        let script = Script::Chunks(sse(&["ok"]));
        let (service, transport) = over(&dir, backend.clone(), script.clone());
        let view = service
            .save_provider(&config("main", "https://api.example.com/v1"))
            .unwrap();
        assert!(!view.has_key);
        // Re-pointing it while the keychain still refuses keeps the item unread.
        service
            .save_provider(&config("main", "https://other.example.com/v1"))
            .unwrap();

        backend.refuses_delete.store(false, Ordering::SeqCst);
        assert!(!service.views()[0].has_key);
        assert!(matches!(send(&service), Err(AiError::MissingKey)));

        // It is still unread after a restart and another save.
        let (service, restarted) = over(&dir, backend, script);
        let view = service
            .save_provider(&config("main", "https://other.example.com/v1"))
            .unwrap();
        assert!(!view.has_key);
        assert!(matches!(send(&service), Err(AiError::MissingKey)));
        assert!(headers(&transport).is_empty() && headers(&restarted).is_empty());

        // A key the member types binds the provider again.
        assert!(service.set_key("main", KEY).unwrap().has_key);
        send(&service).unwrap().finished();
        assert!(headers(&restarted).contains(&format!("authorization: Bearer {KEY}")));
    }

    #[test]
    fn a_keyless_provider_runs_without_the_key_it_could_not_delete() {
        let (backend, dir) = orphaned(true);
        let body = b"{\"message\":{\"content\":\"ok\"},\"done\":true}\n".to_vec();
        let (service, transport) = over(&dir, backend.clone(), Script::Chunks(vec![body]));
        let ollama = ProviderConfig {
            kind: ProviderKind::Ollama,
            ..config("main", "http://127.0.0.1:11434")
        };
        assert!(!service.save_provider(&ollama).unwrap().has_key);
        backend.refuses_delete.store(false, Ordering::SeqCst);
        send(&service).unwrap().finished();
        assert!(!headers(&transport).is_empty());
        assert!(headers(&transport)
            .iter()
            .all(|header| !header.contains(ORPHAN)));
    }
}
