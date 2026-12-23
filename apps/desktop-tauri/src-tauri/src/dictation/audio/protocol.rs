//! The `rumik-audio:` playback protocol: how the webview's `<audio>` element reads a saved part
//! without the audio ever crossing IPC and without the asset protocol (which stays off).
//!
//! A request is `rumik-audio://localhost/<audioId>` (macOS, Linux) or
//! `http://rumik-audio.localhost/<audioId>` (Windows, Android): the path's single segment is the
//! only input used. The id is looked up in the OPEN profile's `local_note_audio` table (a live,
//! unexpired row), and the file its row names is resolved by the same jail the delete path uses
//! ([`super::files::resolve_existing`]: canonical, inside the profile folder, no symlink). Every
//! way of failing to find a part answers the same bare 404, so a caller learns nothing about which
//! ids exist, expired, belong to another profile or point somewhere they should not.
//!
//! [`respond`] is the pure part: method, `Range` header and a seekable file in, a [`Reply`] out.
//! It reads only the requested slice, never more than [`MAX_RESPONSE_BYTES`] (the browser asks for
//! the next one), so a long recording never sits whole in memory. Every reply approves anonymous
//! CORS reads and `OPTIONS` answers a preflight, since the app origin differs from the audio URL
//! and Web Audio silences a cross-origin media element without CORS.

use std::io::{Read, Seek, SeekFrom};
use std::sync::Arc;

use super::catalog::AudioPaths;
use super::files::resolve_existing;
use crate::replica::note_audio::NoteAudioRow;
use crate::replica::Replicas;

/// The URI scheme the webview asks for.
pub const SCHEME: &str = "rumik-audio";
/// The most one response carries; a longer range is cut here and the player asks again.
pub const MAX_RESPONSE_BYTES: u64 = 1024 * 1024;
/// A file this small is sent whole when the request has no `Range`.
pub const WHOLE_FILE_LIMIT: u64 = 4 * 1024 * 1024;

/// A response before it becomes an `http::Response`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(&'static str, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    #[cfg(test)]
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn into_response(self) -> tauri::http::Response<Vec<u8>> {
        let mut builder = tauri::http::Response::builder().status(self.status);
        for (name, value) in self.headers {
            builder = builder.header(name, value);
        }
        builder.body(self.body).unwrap_or_else(|_| {
            // Unreachable for the fixed names and ASCII values above; a plain 404 beats a panic.
            let mut fallback = tauri::http::Response::new(Vec::new());
            *fallback.status_mut() = tauri::http::StatusCode::NOT_FOUND;
            fallback
        })
    }
}

fn base_headers(content_length: u64) -> Vec<(&'static str, String)> {
    vec![
        ("Content-Length", content_length.to_string()),
        ("X-Content-Type-Options", "nosniff".to_string()),
        ("Cache-Control", "no-store".to_string()),
        // The audio URL is cross-origin from the app webview. Web Audio's
        // `MediaElementAudioSourceNode` outputs silence for a cross-origin element without CORS
        // approval, so every reply approves anonymous reads. The URL carries only an id.
        ("Access-Control-Allow-Origin", "*".to_string()),
    ]
}

/// The one answer for every part that cannot be served; identical on purpose (no oracle).
pub fn not_found() -> Reply {
    Reply {
        status: 404,
        headers: base_headers(0),
        body: Vec::new(),
    }
}

fn method_not_allowed() -> Reply {
    let mut headers = base_headers(0);
    headers.push(("Allow", "GET, HEAD".to_string()));
    Reply {
        status: 405,
        headers,
        body: Vec::new(),
    }
}

/// A CORS preflight for the `<audio crossOrigin="anonymous">` request. It looks up no part and
/// carries no body.
fn preflight() -> Reply {
    Reply {
        status: 204,
        headers: vec![
            ("Content-Length", "0".to_string()),
            ("Access-Control-Allow-Origin", "*".to_string()),
            ("Access-Control-Allow-Methods", "GET, HEAD".to_string()),
            ("Access-Control-Allow-Headers", "Range".to_string()),
            ("Access-Control-Max-Age", "600".to_string()),
            ("Cache-Control", "no-store".to_string()),
            ("Allow", "GET, HEAD, OPTIONS".to_string()),
        ],
        body: Vec::new(),
    }
}

/// What a `Range` header asks for, against a file of `total` (> 0) bytes.
#[derive(Debug, PartialEq, Eq)]
enum RangeAsk {
    /// No header, or one this server ignores (multi-range, malformed).
    Absent,
    /// First and last byte, inclusive, both inside the file.
    Bytes(u64, u64),
    Unsatisfiable,
}

/// Digits only; a number too big for `u64` saturates instead of failing, so it reads as "past the
/// end of any file" rather than as a malformed header.
fn number(text: &str) -> Option<u64> {
    if text.is_empty() || !text.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some(text.bytes().fold(0u64, |acc, b| {
        acc.saturating_mul(10).saturating_add(u64::from(b - b'0'))
    }))
}

fn parse_range(header: Option<&str>, total: u64) -> RangeAsk {
    let Some(header) = header.map(str::trim) else {
        return RangeAsk::Absent;
    };
    let has_unit = header
        .get(..6)
        .is_some_and(|unit| unit.eq_ignore_ascii_case("bytes="));
    if !has_unit || header.contains(',') {
        return RangeAsk::Absent;
    }
    let Some((first, last)) = header[6..].split_once('-') else {
        return RangeAsk::Absent;
    };
    let (first, last) = (first.trim(), last.trim());
    let last_byte = total - 1;
    match (first.is_empty(), last.is_empty()) {
        (true, false) => match number(last) {
            None => RangeAsk::Absent,
            Some(0) => RangeAsk::Unsatisfiable,
            Some(n) => RangeAsk::Bytes(total.saturating_sub(n), last_byte),
        },
        (false, true) => match number(first) {
            None => RangeAsk::Absent,
            Some(start) if start >= total => RangeAsk::Unsatisfiable,
            Some(start) => RangeAsk::Bytes(start, last_byte),
        },
        (false, false) => match (number(first), number(last)) {
            (Some(start), Some(end)) if end >= start => {
                if start >= total {
                    RangeAsk::Unsatisfiable
                } else {
                    RangeAsk::Bytes(start, end.min(last_byte))
                }
            }
            _ => RangeAsk::Absent,
        },
        (true, true) => RangeAsk::Absent,
    }
}

/// Answers one request for a file of `total` bytes (a `total` of 0 is a 404: nothing to play).
/// Only GET and HEAD are served; HEAD carries the headers and no body.
pub fn respond<R: Read + Seek>(
    method: &str,
    range: Option<&str>,
    file: &mut R,
    total: u64,
) -> Reply {
    if method == "OPTIONS" {
        return preflight();
    }
    if method != "GET" && method != "HEAD" {
        return method_not_allowed();
    }
    if total == 0 {
        return not_found();
    }
    let range = parse_range(range, total);
    if range == RangeAsk::Unsatisfiable {
        let mut headers = base_headers(0);
        headers.push(("Accept-Ranges", "bytes".to_string()));
        headers.push(("Content-Range", format!("bytes */{total}")));
        return Reply {
            status: 416,
            headers,
            body: Vec::new(),
        };
    }
    let (partial, start, end) = match range {
        RangeAsk::Bytes(start, end) => (true, start, end),
        _ if total <= WHOLE_FILE_LIMIT => (false, 0, total - 1),
        _ => (true, 0, total - 1),
    };
    // A whole 200 is the one answer allowed past the cap; a range is cut at it (`start < total`,
    // so the sum cannot overflow) and the browser asks again for the rest.
    let end = if partial {
        end.min(start.saturating_add(MAX_RESPONSE_BYTES - 1))
    } else {
        end
    };
    let length = end - start + 1;

    let mut body = Vec::new();
    if method == "GET" {
        let read = file
            .seek(SeekFrom::Start(start))
            .and_then(|_| file.take(length).read_to_end(&mut body));
        // A file that shrank or failed mid-read cannot honor the length it promised.
        if !matches!(read, Ok(n) if n as u64 == length) {
            return not_found();
        }
    }
    let mut headers = base_headers(length);
    headers.push(("Accept-Ranges", "bytes".to_string()));
    headers.push(("Content-Type", "audio/ogg".to_string()));
    if partial {
        headers.push(("Content-Range", format!("bytes {start}-{end}/{total}")));
    }
    Reply {
        status: if partial { 206 } else { 200 },
        headers,
        body,
    }
}

/// `abc_123` out of `/abc_123`: the path's single segment, in `[A-Za-z0-9_-]{1,64}`.
pub fn audio_id_from_path(path: &str) -> Option<&str> {
    let id = path.strip_prefix('/').unwrap_or(path);
    super::catalog::valid_note_id(id).then_some(id)
}

/// Finds a part in the profile that is open right now; the seam a test replaces.
pub trait PartLookup: Send + Sync {
    /// The open profile's key and the live row, or `None` when there is none (no profile open,
    /// unknown or deleted id, or a store error).
    fn live_part(&self, audio_id: &str) -> Option<(String, NoteAudioRow)>;
}

pub struct ReplicaLookup {
    replicas: Replicas,
}

impl ReplicaLookup {
    pub fn new(replicas: Replicas) -> Self {
        Self { replicas }
    }
}

impl PartLookup for ReplicaLookup {
    fn live_part(&self, audio_id: &str) -> Option<(String, NoteAudioRow)> {
        self.replicas
            .with_open(|key, store| {
                Ok(store
                    .get_note_audio(audio_id)?
                    .map(|row| (key.to_string(), row)))
            })
            .ok()
            .flatten()
    }
}

/// Everything the protocol needs, managed as app state and read by the registered handler.
pub struct AudioProtocol {
    lookup: Arc<dyn PartLookup>,
    paths: AudioPaths,
    clock: Arc<dyn Fn() -> i64 + Send + Sync>,
}

impl AudioProtocol {
    pub fn new(
        lookup: Arc<dyn PartLookup>,
        paths: AudioPaths,
        clock: Arc<dyn Fn() -> i64 + Send + Sync>,
    ) -> Self {
        Self {
            lookup,
            paths,
            clock,
        }
    }

    /// Serves `path` (the request URL's path) for the open profile.
    pub fn handle(&self, method: &str, path: &str, range: Option<&str>) -> Reply {
        if method == "OPTIONS" {
            return preflight();
        }
        if method != "GET" && method != "HEAD" {
            return method_not_allowed();
        }
        self.serve(method, path, range).unwrap_or_else(not_found)
    }

    fn serve(&self, method: &str, path: &str, range: Option<&str>) -> Option<Reply> {
        let audio_id = audio_id_from_path(path)?;
        let (profile_key, row) = self.lookup.live_part(audio_id)?;
        if row.deleted_at.is_some() || row.expires_at.is_some_and(|at| at <= (self.clock)()) {
            return None;
        }
        let resolved = resolve_existing(&self.paths, &profile_key, &row.rel_path).ok()??;
        let mut file = std::fs::File::open(resolved).ok()?;
        // Read now, so a part still being recorded is served up to what it holds this moment.
        let total = file.metadata().ok().filter(|m| m.is_file())?.len();
        Some(respond(method, range, &mut file, total))
    }
}

/// The handler registered on the Tauri builder: without the state (the app is still starting) or
/// with a malformed request it answers the same 404.
pub fn serve(
    state: Option<&AudioProtocol>,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let reply = match state {
        Some(protocol) => protocol.handle(
            request.method().as_str(),
            request.uri().path(),
            request
                .headers()
                .get(tauri::http::header::RANGE)
                .and_then(|value| value.to_str().ok()),
        ),
        None => not_found(),
    };
    reply.into_response()
}

/// Runs `serve` off the thread the webview asked on (it reads the database and the disk) and
/// calls `respond` exactly once: with its response, or a 404 when it panicked.
pub fn serve_off_thread(
    serve: impl FnOnce() -> tauri::http::Response<Vec<u8>> + Send + 'static,
    respond: impl FnOnce(tauri::http::Response<Vec<u8>>) + Send + 'static,
) {
    tauri::async_runtime::spawn(async move {
        let response = tauri::async_runtime::spawn_blocking(serve)
            .await
            .unwrap_or_else(|_| not_found().into_response());
        respond(response);
    });
}

#[cfg(test)]
mod tests;
