//! Staged, resumable, hash-verified downloads of the speech-to-text model and runtime.
//!
//! **Nothing here runs by itself.** No network request and no disk write happens unless the
//! caller calls [`download_model`], [`download_runtime`] or [`fetch_verified_file`]: the opt-in is
//! the caller (the user pressing "Download" in settings), never this module.
//!
//! What it refuses, and why:
//!
//! - **Bytes that are not the pinned bytes.** Every file is checked against the exact size and
//!   SHA-256 the catalog or the runtime manifest names. A body longer than expected is an error
//!   and the file is removed; a digest mismatch removes the file so a retry refetches it, and a
//!   file that failed verification never sits where a promote could take it.
//! - **A half-written install.** Files are staged in `<id>.partial/` (next to the final
//!   directory, so the final rename never crosses a file system) and the whole directory is
//!   promoted with one rename. If any step fails the final directory is left exactly as it was.
//! - **An install that is not durable.** Each file is fsynced, then the staging directory, then
//!   the directory is renamed, then the parent directory is fsynced ([`Syncer`]). Where the last
//!   step fails, the rename is undone ([`promote_dir`]).
//! - **A download that cannot fit.** Free space is checked before the first byte is requested
//!   ([`DiskSpace`]): remaining bytes plus 64 MiB of headroom.
//! - **Plain-text or foreign hosts.** The real source ([`ReqwestSource`]) speaks https only, also
//!   for every redirect, with connect, read and redirect limits.
//! - **A hostile runtime archive.** The runtime archive is verified first and then unpacked by
//!   [`super::archive`], which treats it as untrusted, into `<runtime>.extracting`; only a tree
//!   that holds the server binary is promoted.
//!
//! The network, the free-space query and fsync sit behind traits ([`HttpSource`], [`DiskSpace`],
//! [`Syncer`]) so tests inject fakes: no test touches the network or a real model.
//!
//! Resume: a `.part` file (or the runtime's `.partial` archive) is kept after a cancel, a dropped
//! connection or a full disk. The next call re-hashes the bytes it already has, then asks the
//! server for the rest (`Range`). A server that ignores `Range` (answers 200) restarts that file
//! from zero.

use std::collections::HashSet;
use std::ffi::CString;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

use super::archive;
use super::catalog::{validate_entry, ModelEntry};
use super::manifest::RuntimeSpec;
use super::{SttError, SttResult};

/// Free space that must remain after a model download, on top of the bytes still to fetch.
pub const DISK_HEADROOM: u64 = 64 * 1024 * 1024;
/// Free space the runtime needs besides its archive: room to unpack it and slack.
pub const RUNTIME_HEADROOM: u64 = 256 * 1024 * 1024;

const CHUNK: usize = 64 * 1024;
/// Progress is reported at most this often while bytes stream in.
const PROGRESS_STEP: u64 = 1024 * 1024;
const CONNECT_TIMEOUT: Duration = Duration::from_secs(15);
const READ_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_REDIRECTS: usize = 10;

/// How far a download got. In [`download_model`] the byte counts cover the whole model and `file`
/// names the file being fetched; in [`fetch_verified_file`] they cover that one file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Progress {
    pub file: String,
    pub done_bytes: u64,
    pub total_bytes: u64,
}

/// A flag the caller sets to stop a download between chunks. Clones share the flag.
#[derive(Debug, Clone, Default)]
pub struct CancelToken(Arc<AtomicBool>);

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

/// The response to one request.
pub struct HttpBody {
    /// The server honoured the `Range` header (status 206).
    pub status_partial: bool,
    /// Length of this body, when the server said.
    pub content_length: Option<u64>,
    pub body: Box<dyn Read + Send>,
}

/// Where bytes come from. No `reqwest` type crosses this boundary.
pub trait HttpSource: Send + Sync {
    /// Starts a GET of `url`; `range_from > 0` asks for the bytes from that offset on. A wait for
    /// the response or for a chunk ends early with [`SttError::Cancelled`] once `cancel` is set.
    fn open(&self, url: &str, range_from: u64, cancel: &CancelToken) -> SttResult<HttpBody>;
}

/// Free space on the volume that holds a path.
pub trait DiskSpace: Send + Sync {
    fn available(&self, path: &Path) -> io::Result<u64>;
}

/// Flushes files and directory entries to stable storage.
pub trait Syncer: Send + Sync {
    fn sync_file(&self, path: &Path) -> io::Result<()>;
    fn sync_dir(&self, path: &Path) -> io::Result<()>;
}

/// What a download needs from the outside world.
#[derive(Clone, Copy)]
pub struct Deps<'a> {
    pub source: &'a dyn HttpSource,
    pub disk: &'a dyn DiskSpace,
    pub syncer: &'a dyn Syncer,
}

// ---------------------------------------------------------------------------------------------
// Real implementations
// ---------------------------------------------------------------------------------------------

/// The real [`HttpSource`]: a blocking reqwest client. https only (also across redirects),
/// connect timeout 15 s, read timeout 60 s, at most 10 redirects, user agent `rumik-desktop`. It
/// must not be built or used on an async runtime thread; run downloads on a worker thread.
///
/// The blocking reqwest builder has no read timeout (its only timeout caps the whole request, which
/// a 650 MB model never meets), so each request runs on its own thread and the caller waits on a
/// channel for at most 60 s for the response and for each chunk. A stalled connection fails with
/// a timeout instead of hanging the download; its thread ends when the socket does (TCP keepalive
/// is on) or when the peer answers.
pub struct ReqwestSource {
    client: reqwest::blocking::Client,
}

impl ReqwestSource {
    pub fn new() -> SttResult<Self> {
        // reqwest is built without a bundled TLS provider (the updater's setup); install ring as
        // the process default, as the updater does. An error only means one is already installed.
        let _ = rustls::crypto::ring::default_provider().install_default();
        let policy = reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= MAX_REDIRECTS {
                attempt.error("too many redirects")
            } else if attempt.url().scheme() != "https" {
                attempt.error("redirect to a non-https URL")
            } else {
                attempt.follow()
            }
        });
        let client = reqwest::blocking::Client::builder()
            .https_only(true)
            .connect_timeout(CONNECT_TIMEOUT)
            .tcp_keepalive(Duration::from_secs(30))
            .timeout(None)
            .redirect(policy)
            .user_agent("rumik-desktop")
            .build()
            .map_err(|e| SttError::Download(format!("cannot build the HTTP client: {e}")))?;
        Ok(Self { client })
    }
}

/// What the request thread learned from the response headers.
struct ResponseHead {
    status_partial: bool,
    content_length: Option<u64>,
}

type Chunk = io::Result<Vec<u8>>;

impl HttpSource for ReqwestSource {
    fn open(&self, url: &str, range_from: u64, cancel: &CancelToken) -> SttResult<HttpBody> {
        if !url.starts_with("https://") {
            return Err(SttError::Download("only https URLs are allowed".into()));
        }
        let client = self.client.clone();
        let url = url.to_string();
        let (head_tx, head_rx) = mpsc::sync_channel::<SttResult<ResponseHead>>(1);
        let (chunk_tx, chunk_rx) = mpsc::sync_channel::<Chunk>(4);
        thread::Builder::new()
            .name("stt-download".into())
            .spawn(move || {
                let mut response = match send_request(&client, &url, range_from) {
                    Ok((head, response)) => {
                        if head_tx.send(Ok(head)).is_err() {
                            return;
                        }
                        response
                    }
                    Err(e) => {
                        let _ = head_tx.send(Err(e));
                        return;
                    }
                };
                let mut buffer = vec![0u8; CHUNK];
                loop {
                    let message = match response.read(&mut buffer) {
                        Ok(n) => Ok(buffer[..n].to_vec()),
                        Err(e) => Err(e),
                    };
                    let last = !matches!(&message, Ok(chunk) if !chunk.is_empty());
                    if chunk_tx.send(message).is_err() || last {
                        return;
                    }
                }
            })
            .map_err(|e| SttError::Download(format!("cannot start the download thread: {e}")))?;
        let head = match recv_cancellable(&head_rx, cancel) {
            Ok(head) => head?,
            Err(RecvStop::Cancelled) => return Err(SttError::Cancelled),
            Err(_) => {
                return Err(SttError::Download(
                    "the server did not answer in 60 s".into(),
                ))
            }
        };
        Ok(HttpBody {
            status_partial: head.status_partial,
            content_length: head.content_length,
            body: Box::new(WatchedBody {
                chunks: chunk_rx,
                current: Vec::new(),
                position: 0,
                cancel: cancel.clone(),
            }),
        })
    }
}

fn send_request(
    client: &reqwest::blocking::Client,
    url: &str,
    range_from: u64,
) -> SttResult<(ResponseHead, reqwest::blocking::Response)> {
    let mut request = client.get(url);
    if range_from > 0 {
        request = request.header(reqwest::header::RANGE, format!("bytes={range_from}-"));
    }
    let response = request
        .send()
        .map_err(|e| SttError::Download(format!("request failed: {}", e.without_url())))?;
    let status_partial = match response.status().as_u16() {
        200 => false,
        206 => {
            let start = response
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .and_then(parse_content_range_start);
            if start != Some(range_from) {
                return Err(SttError::Download(
                    "the server answered a different byte range than requested".into(),
                ));
            }
            true
        }
        code => return Err(SttError::Download(format!("HTTP {code}"))),
    };
    let head = ResponseHead {
        status_partial,
        content_length: response.content_length(),
    };
    Ok((head, response))
}

/// A body fed by the request thread; a chunk that takes more than 60 s is a timeout.
struct WatchedBody {
    chunks: mpsc::Receiver<Chunk>,
    current: Vec<u8>,
    position: usize,
    cancel: CancelToken,
}

/// How often a wait for the download thread looks at the cancel token.
const CANCEL_POLL: Duration = Duration::from_millis(100);

enum RecvStop {
    Cancelled,
    Timeout,
    Disconnected,
}

/// Waits up to [`READ_TIMEOUT`] for a value from the download thread, but looks at `cancel`
/// every [`CANCEL_POLL`], so Cancel is not held back by a stalled server.
fn recv_cancellable<T>(rx: &mpsc::Receiver<T>, cancel: &CancelToken) -> Result<T, RecvStop> {
    let deadline = Instant::now() + READ_TIMEOUT;
    loop {
        if cancel.is_cancelled() {
            return Err(RecvStop::Cancelled);
        }
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() {
            return Err(RecvStop::Timeout);
        }
        match rx.recv_timeout(left.min(CANCEL_POLL)) {
            Ok(value) => return Ok(value),
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return Err(RecvStop::Disconnected),
        }
    }
}

impl Read for WatchedBody {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if self.position >= self.current.len() {
            match recv_cancellable(&self.chunks, &self.cancel) {
                Ok(Ok(chunk)) => {
                    if chunk.is_empty() {
                        return Ok(0);
                    }
                    self.current = chunk;
                    self.position = 0;
                }
                Ok(Err(e)) => return Err(e),
                Err(RecvStop::Cancelled) => {
                    return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"))
                }
                Err(RecvStop::Timeout) => {
                    return Err(io::Error::new(io::ErrorKind::TimedOut, "no data for 60 s"))
                }
                Err(RecvStop::Disconnected) => {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "the download thread ended",
                    ))
                }
            }
        }
        let n = out.len().min(self.current.len() - self.position);
        out[..n].copy_from_slice(&self.current[self.position..self.position + n]);
        self.position += n;
        Ok(n)
    }
}

/// The first byte of `Content-Range: bytes 100-999/1000`.
fn parse_content_range_start(value: &str) -> Option<u64> {
    let range = value.trim().strip_prefix("bytes ")?;
    let (start, _) = range.split_once('-')?;
    start.trim().parse().ok()
}

/// The real [`DiskSpace`]: `statvfs` on unix, `GetDiskFreeSpaceExW` on Windows. A path that does
/// not exist yet is measured through its nearest existing ancestor.
pub struct SystemDisk;

impl DiskSpace for SystemDisk {
    fn available(&self, path: &Path) -> io::Result<u64> {
        available_bytes(&nearest_existing(path))
    }
}

fn nearest_existing(path: &Path) -> PathBuf {
    let mut current = path.to_path_buf();
    while fs::symlink_metadata(&current).is_err() {
        match current.parent() {
            Some(parent) if !parent.as_os_str().is_empty() => current = parent.to_path_buf(),
            _ => return PathBuf::from("."),
        }
    }
    current
}

#[cfg(unix)]
fn available_bytes(path: &Path) -> io::Result<u64> {
    use std::os::unix::ffi::OsStrExt;
    let c_path = CString::new(path.as_os_str().as_bytes())
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "path contains a NUL byte"))?;
    // SAFETY: `statvfs` is plain old data, so a zeroed value is valid; `c_path` is a NUL-terminated
    // string that outlives the call, and `stat` is a valid pointer to write into.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: both pointers are valid for the duration of the call (see above).
    if unsafe { libc::statvfs(c_path.as_ptr(), &mut stat) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // The field types differ per platform (u32 on macOS, u64 on Linux).
    #[allow(clippy::unnecessary_cast)]
    Ok((stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64))
}

#[cfg(windows)]
fn available_bytes(path: &Path) -> io::Result<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut free_to_caller: u64 = 0;
    // SAFETY: `wide` is NUL-terminated and outlives the call; `free_to_caller` is a valid u64
    // to write into; the two optional out-pointers are allowed to be null.
    let ok = unsafe {
        GetDiskFreeSpaceExW(
            wide.as_ptr(),
            &mut free_to_caller,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        )
    };
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(free_to_caller)
}

#[cfg(not(any(unix, windows)))]
fn available_bytes(_path: &Path) -> io::Result<u64> {
    Err(io::Error::new(
        io::ErrorKind::Unsupported,
        "free disk space is not available on this platform",
    ))
}

/// The real [`Syncer`]. Directory fsync is a no-op on Windows, which cannot open a directory
/// like a file; NTFS orders the rename in its journal.
pub struct FsSyncer;

impl Syncer for FsSyncer {
    fn sync_file(&self, path: &Path) -> io::Result<()> {
        fsync_file(path)
    }

    fn sync_dir(&self, path: &Path) -> io::Result<()> {
        #[cfg(windows)]
        {
            let _ = path;
            Ok(())
        }
        #[cfg(not(windows))]
        {
            File::open(path)?.sync_all()
        }
    }
}

fn fsync_file(path: &Path) -> io::Result<()> {
    // Windows `FlushFileBuffers` needs write access; on unix a read-only open works for files
    // whose mode has no write bit.
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    options.write(true);
    options.open(path)?.sync_all()
}

// ---------------------------------------------------------------------------------------------
// One verified file
// ---------------------------------------------------------------------------------------------

/// Downloads `url` into `dest_part` and verifies it against `expected_bytes` and
/// `expected_sha256`.
///
/// - An existing `dest_part` is resumed: its bytes are re-hashed, then the rest is requested with
///   `Range`. One longer than `expected_bytes` is discarded. A server that answers 200 instead of
///   206 restarts the file from zero.
/// - It stops at `expected_bytes`: a longer body is an error and the file is removed.
/// - A cancel (checked between chunks) or a dropped connection keeps `dest_part` for a resume.
/// - A digest mismatch removes `dest_part` (a retry refetches) and returns
///   [`SttError::Checksum`].
/// - A file that verified is fsynced before this returns.
///
/// The caller promotes `dest_part` (renames it) only after this returns `Ok`.
pub fn fetch_verified_file(
    source: &dyn HttpSource,
    url: &str,
    dest_part: &Path,
    expected_bytes: u64,
    expected_sha256: &str,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(&Progress),
) -> SttResult<()> {
    let label = progress_label(dest_part);
    if let Some(parent) = dest_part.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut done = match fs::symlink_metadata(dest_part) {
        Ok(meta) if meta.is_file() => meta.len(),
        Ok(_) => {
            remove_path(dest_part)?;
            0
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => 0,
        Err(e) => return Err(e.into()),
    };
    if done > expected_bytes {
        fs::remove_file(dest_part)?;
        done = 0;
    }
    let mut hasher = Sha256::new();
    if done > 0 {
        hash_prefix(dest_part, done, &mut hasher, cancel)?;
    }
    let report = |on_progress: &mut dyn FnMut(&Progress), done: u64| {
        on_progress(&Progress {
            file: label.clone(),
            done_bytes: done,
            total_bytes: expected_bytes,
        });
    };
    report(on_progress, done);

    if done < expected_bytes {
        if cancel.is_cancelled() {
            return Err(SttError::Cancelled);
        }
        let mut body = source.open(url, done, cancel)?;
        if done > 0 && !body.status_partial {
            // The server ignored the range and is sending the file from its first byte.
            hasher = Sha256::new();
            done = 0;
        }
        if let Some(length) = body.content_length {
            if done.saturating_add(length) > expected_bytes {
                remove_path(dest_part)?;
                return Err(SttError::Download(format!(
                    "{label}: the server announced more than the {expected_bytes} bytes expected"
                )));
            }
        }
        let mut file = OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(dest_part)?;
        file.set_len(done)?;
        file.seek(SeekFrom::Start(done))?;

        let mut buffer = vec![0u8; CHUNK];
        let mut last_reported = done;
        loop {
            if cancel.is_cancelled() {
                file.flush()?;
                return Err(SttError::Cancelled);
            }
            let n = match body.body.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(SttError::Download(format!("{label}: connection lost: {e}"))),
            };
            if done + n as u64 > expected_bytes {
                drop(file);
                remove_path(dest_part)?;
                return Err(SttError::Download(format!(
                    "{label}: the body is longer than the {expected_bytes} bytes expected"
                )));
            }
            file.write_all(&buffer[..n])?;
            hasher.update(&buffer[..n]);
            done += n as u64;
            if done - last_reported >= PROGRESS_STEP {
                last_reported = done;
                report(on_progress, done);
            }
        }
        file.flush()?;
        if done < expected_bytes {
            return Err(SttError::Download(format!(
                "{label}: the body ended after {done} of {expected_bytes} bytes"
            )));
        }
        report(on_progress, done);
    }

    let actual = to_hex(&hasher.finalize());
    if actual != expected_sha256 {
        remove_path(dest_part)?;
        return Err(SttError::Checksum {
            file: label,
            expected: expected_sha256.to_string(),
            actual,
        });
    }
    fsync_file(dest_part)?;
    Ok(())
}

fn progress_label(path: &Path) -> String {
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    name.strip_suffix(".partial")
        .or_else(|| name.strip_suffix(".part"))
        .unwrap_or(&name)
        .to_string()
}

/// Feeds the first `len` bytes of `path` to `hasher`.
fn hash_prefix(path: &Path, len: u64, hasher: &mut Sha256, cancel: &CancelToken) -> SttResult<()> {
    let mut file = File::open(path)?.take(len);
    let mut buffer = vec![0u8; CHUNK];
    loop {
        if cancel.is_cancelled() {
            return Err(SttError::Cancelled);
        }
        let n = file.read(&mut buffer)?;
        if n == 0 {
            return Ok(());
        }
        hasher.update(&buffer[..n]);
    }
}

/// Whether `path` holds exactly `bytes` bytes with SHA-256 `sha256`.
fn file_matches(path: &Path, bytes: u64, sha256: &str, cancel: &CancelToken) -> SttResult<bool> {
    let meta = fs::symlink_metadata(path)?;
    if !meta.is_file() || meta.len() != bytes {
        return Ok(false);
    }
    let mut hasher = Sha256::new();
    hash_prefix(path, bytes, &mut hasher, cancel)?;
    Ok(to_hex(&hasher.finalize()) == sha256)
}

fn to_hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(64), |mut out, b| {
        let _ = write!(out, "{b:02x}");
        out
    })
}

// ---------------------------------------------------------------------------------------------
// Model
// ---------------------------------------------------------------------------------------------

/// Downloads every file of `entry` into `<models_root>/<id>` and returns that directory.
///
/// Nothing is downloaded or written unless this is called: the opt-in is the caller.
///
/// Steps: validate the entry; check free space (remaining bytes plus [`DISK_HEADROOM`]) before
/// any request; stage files in `<id>.partial/` (a complete, verified file there is skipped, and
/// the rest resume); fsync every file and the staging directory; then [`promote_dir`]. If any step
/// fails the final directory is left exactly as it was; the staging directory stays so that a
/// retry resumes.
pub fn download_model(
    entry: &ModelEntry,
    models_root: &Path,
    deps: &Deps,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(&Progress),
) -> SttResult<PathBuf> {
    validate_entry(entry).map_err(SttError::Catalog)?;
    let final_dir = models_root.join(entry.directory());
    let partial_dir = models_root.join(format!("{}.partial", entry.id));

    let remaining = remaining_model_bytes(entry, &partial_dir);
    let needed = remaining.saturating_add(DISK_HEADROOM);
    let available = deps.disk.available(models_root)?;
    if available < needed {
        return Err(SttError::DiskSpace { needed, available });
    }
    if cancel.is_cancelled() {
        return Err(SttError::Cancelled);
    }

    fs::create_dir_all(models_root)?;
    prepare_staging(entry, &partial_dir)?;

    let total = entry.total_bytes();
    let mut base = 0u64;
    for file in &entry.files {
        if cancel.is_cancelled() {
            return Err(SttError::Cancelled);
        }
        let dest = partial_dir.join(&file.file);
        if fs::symlink_metadata(&dest).is_ok() {
            if file_matches(&dest, file.bytes, &file.sha256, cancel)? {
                base += file.bytes;
                on_progress(&Progress {
                    file: file.file.clone(),
                    done_bytes: base,
                    total_bytes: total,
                });
                continue;
            }
            remove_path(&dest)?;
        }
        let part = partial_dir.join(format!("{}.part", file.file));
        fetch_verified_file(
            deps.source,
            &entry.file_url(file),
            &part,
            file.bytes,
            &file.sha256,
            cancel,
            &mut |p| {
                on_progress(&Progress {
                    file: file.file.clone(),
                    done_bytes: base + p.done_bytes,
                    total_bytes: total,
                })
            },
        )?;
        fs::rename(&part, &dest)?;
        base += file.bytes;
    }

    for file in &entry.files {
        deps.syncer.sync_file(&partial_dir.join(&file.file))?;
    }
    deps.syncer.sync_dir(&partial_dir)?;
    promote_dir(&partial_dir, &final_dir, deps.syncer)?;
    Ok(final_dir)
}

/// Bytes still to fetch, judged from file sizes alone (nothing is read or hashed).
fn remaining_model_bytes(entry: &ModelEntry, partial_dir: &Path) -> u64 {
    let size = |path: PathBuf| fs::metadata(path).ok().map(|m| m.len());
    entry
        .files
        .iter()
        .map(|file| {
            if size(partial_dir.join(&file.file)) == Some(file.bytes) {
                return 0;
            }
            match size(partial_dir.join(format!("{}.part", file.file))) {
                Some(have) if have <= file.bytes => file.bytes - have,
                _ => file.bytes,
            }
        })
        .sum()
}

/// Makes `partial_dir` a real directory that holds only files this entry can produce, so
/// leftovers from another revision can never be promoted with it.
fn prepare_staging(entry: &ModelEntry, partial_dir: &Path) -> SttResult<()> {
    match fs::symlink_metadata(partial_dir) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => remove_path(partial_dir)?,
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(e) => return Err(e.into()),
    }
    fs::create_dir_all(partial_dir)?;
    let mut expected = HashSet::new();
    for file in &entry.files {
        expected.insert(file.file.clone());
        expected.insert(format!("{}.part", file.file));
    }
    for item in fs::read_dir(partial_dir)? {
        let item = item?;
        if !expected.contains(item.file_name().to_string_lossy().as_ref()) {
            remove_path(&item.path())?;
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Runtime
// ---------------------------------------------------------------------------------------------

/// Downloads, verifies and unpacks the sherpa-onnx runtime into `runtime_dir`.
///
/// Nothing is downloaded or written unless this is called: the opt-in is the caller.
///
/// The archive goes to `<work_dir>/<archive_name>.partial` (verified in place; resumable). It is
/// unpacked by [`archive::extract_tar_bz2`] into `<runtime_dir>.extracting`; the tree must hold
/// `spec.binary_relative` as a regular file, which gets its exec bit (unix) and, on macOS, a
/// best-effort removal of the quarantine attribute. Every file and directory is fsynced and the
/// tree is promoted with [`promote_dir`]. On success the archive is deleted. On any failure
/// `runtime_dir` is left as it was and no `.extracting` directory remains; a verified archive is
/// kept so a retry skips the download.
pub fn download_runtime(
    spec: &RuntimeSpec,
    runtime_dir: &Path,
    work_dir: &Path,
    deps: &Deps,
    cancel: &CancelToken,
    on_progress: &mut dyn FnMut(&Progress),
) -> SttResult<PathBuf> {
    let archive_path = work_dir.join(format!("{}.partial", spec.archive_name));
    let have = fs::metadata(&archive_path).ok().map(|m| m.len());
    let remaining = match have {
        Some(have) if have <= spec.bytes => spec.bytes - have,
        _ => spec.bytes,
    };
    let needed = remaining.saturating_add(RUNTIME_HEADROOM);
    let available = deps.disk.available(work_dir)?;
    if available < needed {
        return Err(SttError::DiskSpace { needed, available });
    }
    fs::create_dir_all(work_dir)?;

    fetch_verified_file(
        deps.source,
        spec.url,
        &archive_path,
        spec.bytes,
        spec.sha256,
        cancel,
        &mut |p| {
            on_progress(&Progress {
                file: spec.archive_name.to_string(),
                done_bytes: p.done_bytes,
                total_bytes: p.total_bytes,
            })
        },
    )?;
    if cancel.is_cancelled() {
        return Err(SttError::Cancelled);
    }

    let extracting = sibling_with_suffix(runtime_dir, ".extracting")?;
    remove_path(&extracting)?;
    if let Some(parent) = runtime_dir.parent() {
        fs::create_dir_all(parent)?;
    }
    let result = unpack_runtime(spec, &archive_path, &extracting, runtime_dir, deps);
    if result.is_err() {
        let _ = remove_path(&extracting);
        return result.map(|_| runtime_dir.to_path_buf());
    }
    if let Err(e) = fs::remove_file(&archive_path) {
        eprintln!("[stt] could not remove the runtime archive: {e}");
    }
    Ok(runtime_dir.to_path_buf())
}

fn unpack_runtime(
    spec: &RuntimeSpec,
    archive_path: &Path,
    extracting: &Path,
    runtime_dir: &Path,
    deps: &Deps,
) -> SttResult<()> {
    archive::extract_tar_bz2(archive_path, extracting, spec.archive_root)?;
    let binary = spec.binary_path(extracting);
    let is_file = fs::symlink_metadata(&binary)
        .map(|m| m.file_type().is_file())
        .unwrap_or(false);
    if !is_file {
        return Err(SttError::ArchiveRejected {
            entry: spec.binary_relative.to_string(),
            reason: "the runtime binary is missing or is not a regular file".into(),
        });
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&binary, fs::Permissions::from_mode(0o755))?;
    }
    #[cfg(target_os = "macos")]
    clear_quarantine(extracting);
    sync_tree(extracting, deps.syncer)?;
    promote_dir(extracting, runtime_dir, deps.syncer)
}

/// Best effort: a downloaded binary may carry the Gatekeeper quarantine attribute.
#[cfg(target_os = "macos")]
fn clear_quarantine(dir: &Path) {
    match std::process::Command::new("xattr")
        .arg("-dr")
        .arg("com.apple.quarantine")
        .arg(dir)
        .output()
    {
        Ok(out) if out.status.success() => {}
        Ok(out) => eprintln!("[stt] xattr exited with {}", out.status),
        Err(e) => eprintln!("[stt] could not run xattr: {e}"),
    }
}

/// fsyncs every file, then every directory, of the tree (children before parents).
fn sync_tree(dir: &Path, syncer: &dyn Syncer) -> SttResult<()> {
    for item in fs::read_dir(dir)? {
        let item = item?;
        let kind = item.file_type()?;
        if kind.is_dir() {
            sync_tree(&item.path(), syncer)?;
        } else if kind.is_file() {
            syncer.sync_file(&item.path())?;
        }
    }
    syncer.sync_dir(dir)?;
    Ok(())
}

// ---------------------------------------------------------------------------------------------
// Promote
// ---------------------------------------------------------------------------------------------

/// Atomically makes `partial` the directory `final_dir`.
///
/// 1. A stale `<final>.old` is dealt with: if `final_dir` exists it is removed; if `final_dir` is
///    missing it is the previous install of an interrupted swap and is renamed back first.
/// 2. An existing `final_dir` is renamed to `<final>.old`; `partial` is renamed to `final_dir`. If
///    that second rename fails, the old directory is put back.
/// 3. The parent directory is fsynced. If that fails, the swap is undone (the new tree goes back
///    to `partial`, the old one back to `final_dir`) and the error is returned.
/// 4. `<final>.old` is removed (a failure there is logged, not returned: the install is done).
///
/// Whatever fails, `final_dir` ends as it was before the call. The caller fsyncs `partial` and
/// its files first.
pub fn promote_dir(partial: &Path, final_dir: &Path, syncer: &dyn Syncer) -> SttResult<()> {
    promote_dir_with(partial, final_dir, syncer, &|from, to| fs::rename(from, to))
}

/// [`promote_dir`] with the rename injected, so tests can fail a chosen step.
fn promote_dir_with(
    partial: &Path,
    final_dir: &Path,
    syncer: &dyn Syncer,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> SttResult<()> {
    let parent = final_dir.parent().ok_or_else(|| {
        SttError::Io(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the destination has no parent directory",
        ))
    })?;
    let old = sibling_with_suffix(final_dir, ".old")?;
    let exists = |path: &Path| fs::symlink_metadata(path).is_ok();

    let mut final_exists = exists(final_dir);
    if exists(&old) {
        if final_exists {
            remove_path(&old)?;
        } else {
            rename(&old, final_dir)?;
            final_exists = true;
        }
    }

    if final_exists {
        rename(final_dir, &old)?;
        if let Err(e) = rename(partial, final_dir) {
            if let Err(restore) = rename(&old, final_dir) {
                eprintln!("[stt] could not restore {}: {restore}", final_dir.display());
            }
            sync_after_rollback(syncer, parent);
            return Err(e.into());
        }
    } else {
        rename(partial, final_dir)?;
    }

    if let Err(e) = syncer.sync_dir(parent) {
        let undone = rename(final_dir, partial).and_then(|_| {
            if final_exists {
                rename(&old, final_dir)
            } else {
                Ok(())
            }
        });
        if let Err(undo) = undone {
            eprintln!(
                "[stt] could not undo the swap of {}: {undo}",
                final_dir.display()
            );
        }
        sync_after_rollback(syncer, parent);
        return Err(e.into());
    }
    if final_exists {
        if let Err(e) = remove_path(&old) {
            eprintln!("[stt] could not remove {}: {e}", old.display());
        }
    }
    Ok(())
}

/// Makes a rollback rename durable too. The error the caller returns is the one that caused the
/// rollback, so a failure here is logged and nothing else.
fn sync_after_rollback(syncer: &dyn Syncer, parent: &Path) {
    if let Err(e) = syncer.sync_dir(parent) {
        eprintln!(
            "[stt] could not sync {} after a rollback: {e}",
            parent.display()
        );
    }
}

/// What [`recover_interrupted_swap`] did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoverOutcome {
    /// The directory was in a consistent state (a leftover `.old` may have been cleaned up).
    NothingToDo,
    /// The app died between the two renames of a swap; the previous install is back.
    RestoredOld,
}

/// Repairs a swap that [`promote_dir`] did not finish because the app died.
///
/// - `<final>.old` exists and `<final>` does not: the app died after moving the install aside and
///   before moving the new one in. `.old` is renamed back and the parent is fsynced.
/// - both exist: the swap completed and only the cleanup was missed; `.old` is removed (best
///   effort, a failure is logged).
/// - otherwise nothing happens.
///
/// Only renames: cheap enough to run when the service is built. If the rename fails nothing
/// changed and the error is returned.
pub fn recover_interrupted_swap(
    final_dir: &Path,
    syncer: &dyn Syncer,
) -> io::Result<RecoverOutcome> {
    recover_interrupted_swap_with(final_dir, syncer, &|from, to| fs::rename(from, to))
}

/// [`recover_interrupted_swap`] with the rename injected, so tests can fail it.
fn recover_interrupted_swap_with(
    final_dir: &Path,
    syncer: &dyn Syncer,
    rename: &dyn Fn(&Path, &Path) -> io::Result<()>,
) -> io::Result<RecoverOutcome> {
    let old = sibling_with_suffix(final_dir, ".old").map_err(|e| match e {
        SttError::Io(e) => e,
        other => io::Error::other(other.to_string()),
    })?;
    let exists = |path: &Path| fs::symlink_metadata(path).is_ok();
    if !exists(&old) {
        return Ok(RecoverOutcome::NothingToDo);
    }
    if exists(final_dir) {
        if let Err(e) = remove_path(&old) {
            eprintln!("[stt] could not remove {}: {e}", old.display());
        }
        return Ok(RecoverOutcome::NothingToDo);
    }
    rename(&old, final_dir)?;
    if let Some(parent) = final_dir.parent() {
        syncer.sync_dir(parent)?;
    }
    Ok(RecoverOutcome::RestoredOld)
}

/// `<path><suffix>` next to `path`.
fn sibling_with_suffix(path: &Path, suffix: &str) -> SttResult<PathBuf> {
    let name = path.file_name().ok_or_else(|| {
        SttError::Io(io::Error::new(
            io::ErrorKind::InvalidInput,
            "the path has no final component",
        ))
    })?;
    let mut name = name.to_os_string();
    name.push(suffix);
    Ok(path.with_file_name(name))
}

/// Removes a file, a symlink or a whole directory; a missing path is fine.
fn remove_path(path: &Path) -> io::Result<()> {
    match fs::symlink_metadata(path) {
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(path),
        Ok(_) => fs::remove_file(path),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
    }
}

#[cfg(test)]
mod tests;
