//! The speech-to-text sidecar as an operating-system process: spawn it, track it, and make sure
//! it never outlives Rumik.
//!
//! The sidecar is the app's own executable running as `--stt-worker`, a ~1 GB resident model
//! host. Its stdin and stdout carry the protocol (see `wire`); there is no socket. A copy that
//! survives its parent keeps that memory until the user reboots, so every way Rumik can end has an
//! answer:
//!
//! - **A clean quit, or a plain drop.** [`SidecarProcess`] closes the worker's stdin (the worker
//!   exits on that end of input), waits up to [`STOP_GRACE`] for it, then kills the whole tree in
//!   `Drop` and removes the pid record.
//! - **Any end of Rumik, on every OS.** The pipe closes with Rumik, the worker reads end of input
//!   and exits. The mechanisms below are a second line of defence for a worker that is stuck and
//!   cannot read it.
//! - **A panic.** Unwinding runs the same `Drop`. (The release profile is `panic = "abort"`, which
//!   skips destructors; the next two items cover that case.)
//! - **A crash or a kill -9 of Rumik.**
//!   - Windows: the child sits in a Job Object with `KILL_ON_JOB_CLOSE`, so the kernel kills the
//!     tree when Rumik's last handle to the job goes away, however Rumik ended.
//!   - Linux: the child asks for `PR_SET_PDEATHSIG = SIGKILL`. That signal is tied to the
//!     *thread* that spawned the child, so the spawn runs on a dedicated parent thread that lives
//!     as long as the child handle (a pool thread that retires would otherwise kill a healthy
//!     sidecar).
//!   - macOS has no equivalent, so the next start of Rumik reaps a stuck orphan ([`reap_orphan`]).
//!     That makes the pid record the only cleanup there, so on macOS a sidecar whose record
//!     cannot be written is killed and the start fails ([`RECORD_REQUIRED`]).
//!
//! What it refuses, and why:
//!
//! - **Killing a process only because a pid matches.** The pid record (`stt-pid.json`) also holds
//!   the process start time and the binary path. A pid the system recycled for an unrelated
//!   program differs in at least one of them, and [`reap_orphan`] then only deletes the record.
//!   A record with pid 0, 1 or Rumik's own pid is never acted on: `kill(-0)` would signal Rumik's
//!   own process group.
//! - **A half-written record.** The record is written to a temporary file, fsynced, renamed over
//!   the old one, and the directory is fsynced ([`write_record`]); if a step fails the previous
//!   record is left as it was. A corrupt or missing record reads as "no record", never an error.
//! - **An unjobbed sidecar on Windows.** If the Job Object cannot be created or the child cannot
//!   be assigned to it, the child is killed and the start fails.
//! - **A leaked child.** If the stderr thread cannot start after the child was spawned, the
//!   whole tree is killed and reaped before the error returns.
//! - **A blocked child.** stderr is drained by a thread into a bounded tail (8 KiB), so a chatty
//!   sidecar never stalls on a full pipe; stdin and stdout are handed once to the link
//!   ([`SidecarProcess::take_pipes`]) and nobody else reads or writes them.
//!
//! Process creation, process inspection and fsync sit behind traits ([`Spawner`], [`Child`],
//! [`ProcessInspector`], [`Syncer`]) so tests inject fakes; the `#[cfg(unix)]` tests also spawn
//! real `/bin/sh` and `sleep` processes. The Windows code lives in `process/windows.rs` and the
//! macOS inspector below is small on purpose: neither could be compiled where they were written.

use std::ffi::OsString;
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use super::download::Syncer;
use super::{SttError, SttResult};

/// Also ties the AI CLI to the app (`crate::ade`).
#[cfg(windows)]
pub mod windows;

/// How much of the sidecar's stderr is kept for error messages.
pub const STDERR_TAIL_BYTES: usize = 8 * 1024;

/// How long a stop waits for the worker to exit after its stdin closed, before the kill.
pub const STOP_GRACE: Duration = Duration::from_secs(2);

/// macOS has neither `PR_SET_PDEATHSIG` nor a Job Object, so the pid record is the only way the
/// next run can find a sidecar that outlived Rumik: there a sidecar without a record must not run.
const RECORD_REQUIRED: bool = cfg!(target_os = "macos");

/// Everything needed to start the sidecar.
#[derive(Debug, Clone)]
pub struct SpawnSpec {
    pub binary: PathBuf,
    pub args: Vec<OsString>,
    pub env: Vec<(OsString, OsString)>,
    pub cwd: PathBuf,
}

/// A running sidecar, as far as the rest of the app needs to know.
pub trait Child: Send {
    fn id(&self) -> u32;
    /// `Ok(Some(code))` once it exited (`-1` when a signal ended it), `Ok(None)` while it runs.
    fn try_wait(&mut self) -> io::Result<Option<i32>>;
    /// Kills the whole process group or job, then reaps the child so no zombie is left.
    fn kill_tree(&mut self);
    /// The last bytes the sidecar wrote to stderr.
    fn stderr_tail(&self) -> String;
    /// Hands out the worker's stdin and stdout, once. `None` after the first call.
    fn take_pipes(&mut self) -> Option<Pipes>;
}

/// The worker's stdin, shared so [`SidecarProcess::stop`] can close it (end of input is the
/// worker's cue to exit) while the link still owns the writing side.
#[derive(Clone)]
pub struct StdinHandle(Arc<Mutex<Option<Box<dyn Write + Send>>>>);

impl StdinHandle {
    pub fn new(stdin: Box<dyn Write + Send>) -> Self {
        Self(Arc::new(Mutex::new(Some(stdin))))
    }

    /// Closes the pipe unless a write is in flight (a stuck worker; the kill frees that write).
    pub fn close(&self) {
        if let Ok(mut guard) = self.0.try_lock() {
            guard.take();
        }
    }
}

impl Write for StdinHandle {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        match self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            Some(stdin) => stdin.write(buf),
            None => Err(io::ErrorKind::BrokenPipe.into()),
        }
    }

    fn flush(&mut self) -> io::Result<()> {
        match self.0.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
            Some(stdin) => stdin.flush(),
            None => Err(io::ErrorKind::BrokenPipe.into()),
        }
    }
}

/// The two pipes a link speaks over: where requests go and where replies come from.
pub type Pipes = (StdinHandle, Box<dyn Read + Send>);

pub trait Spawner: Send + Sync {
    fn spawn(&self, spec: &SpawnSpec) -> SttResult<Box<dyn Child>>;
}

// ---------------------------------------------------------------------------------------------
// The real spawner.
// ---------------------------------------------------------------------------------------------

/// Starts real processes: a process group on unix, a Job Object on Windows.
pub struct SystemSpawner;

impl Spawner for SystemSpawner {
    fn spawn(&self, spec: &SpawnSpec) -> SttResult<Box<dyn Child>> {
        spawn_with_drain(spec, &start_stderr_drain)
    }
}

/// The captured stderr of a sidecar, as the drain thread fills it.
type StderrTail = Arc<Mutex<Vec<u8>>>;

/// Starts the thread that drains `stderr` into `tail`.
type StartDrain<'a> = &'a dyn Fn(std::process::ChildStderr, StderrTail) -> io::Result<()>;

fn start_stderr_drain(stderr: std::process::ChildStderr, tail: StderrTail) -> io::Result<()> {
    std::thread::Builder::new()
        .name("stt-sidecar-stderr".into())
        .spawn(move || drain_into_tail(stderr, &tail))
        .map(|_| ())
}

/// Spawns the child and starts its stderr drain with `start_drain`. When the drain cannot start,
/// the child is already running: kill its whole tree and reap it before returning the error,
/// because dropping a bare `std::process::Child` does neither.
fn spawn_with_drain(spec: &SpawnSpec, start_drain: StartDrain<'_>) -> SttResult<Box<dyn Child>> {
    let mut command = Command::new(&spec.binary);
    command
        .args(&spec.args)
        .current_dir(&spec.cwd)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    for (key, value) in &spec.env {
        command.env(key, value);
    }
    let (mut child, guard) = spawn_platform(command).map_err(|e| {
        SttError::Sidecar(format!("could not start {}: {e}", spec.binary.display()))
    })?;

    let tail = Arc::new(Mutex::new(Vec::new()));
    let stderr = child.stderr.take();
    let pipes = child
        .stdin
        .take()
        .zip(child.stdout.take())
        .map(|(stdin, stdout)| {
            (
                StdinHandle::new(Box::new(stdin)),
                Box::new(stdout) as Box<dyn Read + Send>,
            )
        });
    let mut child = SystemChild {
        child,
        pipes,
        tail: Arc::clone(&tail),
        exit_code: None,
        guard,
    };
    if let Some(stderr) = stderr {
        if let Err(error) = start_drain(stderr, tail) {
            child.kill_tree();
            return Err(SttError::Io(error));
        }
    }
    Ok(Box::new(child))
}

/// Reads until EOF, keeping only the last [`STDERR_TAIL_BYTES`].
fn drain_into_tail(mut source: impl Read, tail: &Mutex<Vec<u8>>) {
    let mut chunk = [0u8; 4096];
    loop {
        match source.read(&mut chunk) {
            Ok(0) | Err(_) => return,
            Ok(n) => {
                let mut tail = tail.lock().unwrap_or_else(|e| e.into_inner());
                tail.extend_from_slice(&chunk[..n]);
                if tail.len() > STDERR_TAIL_BYTES {
                    let excess = tail.len() - STDERR_TAIL_BYTES;
                    tail.drain(..excess);
                }
            }
        }
    }
}

/// Linux keeps the parent-thread handle alive; other unix has nothing to hold.
#[cfg(target_os = "linux")]
type Guard = std::sync::mpsc::Sender<()>;
#[cfg(all(unix, not(target_os = "linux")))]
type Guard = ();
#[cfg(windows)]
type Guard = windows::Job;

struct SystemChild {
    child: std::process::Child,
    pipes: Option<Pipes>,
    tail: Arc<Mutex<Vec<u8>>>,
    /// Set once the child was reaped; the pid may be recycled after that.
    exit_code: Option<i32>,
    /// Linux: dropping it lets the parent thread end. Windows: the Job Object.
    #[cfg_attr(not(windows), allow(dead_code))]
    guard: Guard,
}

impl Child for SystemChild {
    fn id(&self) -> u32 {
        self.child.id()
    }

    fn try_wait(&mut self) -> io::Result<Option<i32>> {
        if let Some(code) = self.exit_code {
            return Ok(Some(code));
        }
        match self.child.try_wait()? {
            Some(status) => {
                let code = status.code().unwrap_or(-1);
                self.exit_code = Some(code);
                // The leader is gone; whatever it left in its group goes with it. Done right
                // after the reap, before the pid could be handed to anyone else.
                #[cfg(unix)]
                signal_group(self.child.id());
                Ok(Some(code))
            }
            None => Ok(None),
        }
    }

    fn kill_tree(&mut self) {
        #[cfg(unix)]
        if self.exit_code.is_none() {
            signal_group(self.child.id());
        }
        #[cfg(windows)]
        self.guard.terminate();
        let _ = self.child.kill();
        if let Ok(status) = self.child.wait() {
            self.exit_code = Some(status.code().unwrap_or(-1));
        }
    }

    fn stderr_tail(&self) -> String {
        let tail = self.tail.lock().unwrap_or_else(|e| e.into_inner());
        String::from_utf8_lossy(&tail).into_owned()
    }

    fn take_pipes(&mut self) -> Option<Pipes> {
        self.pipes.take()
    }
}

/// A pid that is safe to hand to `kill`: it fits `pid_t` and is neither 0 (our own group) nor
/// 1 (init).
#[cfg(unix)]
fn checked_pid(pid: u32) -> Option<libc::pid_t> {
    i32::try_from(pid).ok().filter(|p| *p > 1)
}

/// SIGKILL to the process group `pid` leads.
#[cfg(unix)]
fn signal_group(pid: u32) {
    if let Some(pid) = checked_pid(pid) {
        // SAFETY: `kill` takes plain integers and has no memory effects; a negative pid
        // addresses the process group the child leads (`checked_pid` excludes 0 and 1).
        unsafe {
            libc::kill(-pid, libc::SIGKILL);
        }
    }
}

/// SIGKILL to the one process `pid`.
#[cfg(unix)]
fn signal_process(pid: u32) {
    if let Some(pid) = checked_pid(pid) {
        // SAFETY: `kill` takes plain integers and has no memory effects.
        unsafe {
            libc::kill(pid, libc::SIGKILL);
        }
    }
}

#[cfg(unix)]
fn spawn_unix(mut command: Command) -> io::Result<std::process::Child> {
    use std::os::unix::process::CommandExt;
    // The child leads its own group, so one `kill(-pid)` reaches everything it started.
    command.process_group(0);
    #[cfg(target_os = "linux")]
    {
        // SAFETY: the closure runs between fork and exec and only makes one `prctl` syscall,
        // which is async-signal-safe and touches no memory of ours.
        unsafe {
            command.pre_exec(|| {
                if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_ulong) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    command.spawn()
}

/// Spawns on a thread that outlives the call: `PR_SET_PDEATHSIG` fires when the *thread* that
/// forked the child ends, and the caller may be a short-lived pool thread. The returned sender
/// keeps that thread parked; dropping it lets the thread (and the signal) go.
#[cfg(target_os = "linux")]
fn spawn_platform(command: Command) -> io::Result<(std::process::Child, Guard)> {
    use std::sync::mpsc;
    let (result_tx, result_rx) = mpsc::channel();
    let (hold_tx, hold_rx) = mpsc::channel::<()>();
    std::thread::Builder::new()
        .name("stt-sidecar-parent".into())
        .spawn(move || {
            let spawned = spawn_unix(command);
            let started = spawned.is_ok();
            let _ = result_tx.send(spawned);
            if started {
                // Returns an error as soon as `hold_tx` is dropped.
                let _ = hold_rx.recv();
            }
        })?;
    let child = result_rx
        .recv()
        .map_err(|_| io::Error::other("the spawn thread ended without a result"))??;
    Ok((child, hold_tx))
}

#[cfg(all(unix, not(target_os = "linux")))]
fn spawn_platform(command: Command) -> io::Result<(std::process::Child, Guard)> {
    Ok((spawn_unix(command)?, ()))
}

#[cfg(windows)]
fn spawn_platform(command: Command) -> io::Result<(std::process::Child, Guard)> {
    windows::spawn_in_job(command)
}

// ---------------------------------------------------------------------------------------------
// Process identity.
// ---------------------------------------------------------------------------------------------

/// What the reaper may learn about a process it did not start.
pub trait ProcessInspector: Send + Sync {
    /// A number that is fixed for the life of the process and differs for a recycled pid.
    fn start_ticks(&self, pid: u32) -> Option<u64>;
    /// True while the process exists and has not exited (a zombie is not alive).
    fn is_alive(&self, pid: u32) -> bool;
    /// The executable the process runs, when the platform lets us read it.
    fn exe_path(&self, pid: u32) -> Option<PathBuf>;
}

pub struct SystemInspector;

#[cfg(target_os = "linux")]
mod linux {
    use std::path::PathBuf;

    #[derive(Debug, PartialEq, Eq)]
    pub struct Stat {
        pub state: char,
        pub start_ticks: u64,
    }

    /// Parses `/proc/<pid>/stat`. The command name is in parentheses and may itself contain
    /// spaces and parentheses, so the fields are counted from the last `)`: after it come the
    /// state (field 3) and then field 4 onward; the start time is field 22.
    pub fn parse_stat(text: &str) -> Option<Stat> {
        let rest = &text[text.rfind(')')? + 1..];
        let mut fields = rest.split_whitespace();
        let state = fields.next()?.chars().next()?;
        let start_ticks = fields.nth(22 - 4)?.parse().ok()?;
        Some(Stat { state, start_ticks })
    }

    pub fn read_stat(pid: u32) -> Option<Stat> {
        parse_stat(&std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?)
    }

    pub fn exe_path(pid: u32) -> Option<PathBuf> {
        std::fs::read_link(format!("/proc/{pid}/exe")).ok()
    }
}

#[cfg(target_os = "linux")]
impl ProcessInspector for SystemInspector {
    fn start_ticks(&self, pid: u32) -> Option<u64> {
        linux::read_stat(pid).map(|s| s.start_ticks)
    }

    fn is_alive(&self, pid: u32) -> bool {
        linux::read_stat(pid).is_some_and(|s| !matches!(s.state, 'Z' | 'X'))
    }

    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        linux::exe_path(pid)
    }
}

#[cfg(target_os = "macos")]
impl ProcessInspector for SystemInspector {
    fn start_ticks(&self, pid: u32) -> Option<u64> {
        let pid = libc::c_int::try_from(pid).ok()?;
        // SAFETY: `proc_bsdinfo` is plain data and an all-zero value is valid.
        let mut info: libc::proc_bsdinfo = unsafe { std::mem::zeroed() };
        let size = std::mem::size_of::<libc::proc_bsdinfo>() as libc::c_int;
        // SAFETY: the buffer is a live local of exactly `size` bytes.
        let written = unsafe {
            libc::proc_pidinfo(
                pid,
                libc::PROC_PIDTBSDINFO,
                0,
                (&mut info as *mut libc::proc_bsdinfo).cast(),
                size,
            )
        };
        (written == size).then(|| info.pbi_start_tvsec * 1_000_000 + info.pbi_start_tvusec)
    }

    fn is_alive(&self, pid: u32) -> bool {
        let Some(pid) = checked_pid(pid) else {
            return false;
        };
        // SAFETY: signal 0 only checks that the process exists.
        let result = unsafe { libc::kill(pid, 0) };
        result == 0 || io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
    }

    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        use std::os::unix::ffi::OsStrExt;
        let pid = libc::c_int::try_from(pid).ok()?;
        let mut buffer = vec![0u8; libc::PROC_PIDPATHINFO_MAXSIZE as usize];
        // SAFETY: the buffer is live and the length passed is its size.
        let length =
            unsafe { libc::proc_pidpath(pid, buffer.as_mut_ptr().cast(), buffer.len() as u32) };
        let length = usize::try_from(length).ok().filter(|n| *n > 0)?;
        Some(PathBuf::from(std::ffi::OsStr::from_bytes(
            &buffer[..length],
        )))
    }
}

#[cfg(windows)]
impl ProcessInspector for SystemInspector {
    fn start_ticks(&self, pid: u32) -> Option<u64> {
        windows::start_ticks(pid)
    }

    fn is_alive(&self, pid: u32) -> bool {
        windows::is_alive(pid)
    }

    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        windows::exe_path(pid)
    }
}

/// Other unixes are not shipped targets: nothing can be identified, so nothing is ever reaped.
#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
impl ProcessInspector for SystemInspector {
    fn start_ticks(&self, _pid: u32) -> Option<u64> {
        None
    }

    fn is_alive(&self, _pid: u32) -> bool {
        false
    }

    fn exe_path(&self, _pid: u32) -> Option<PathBuf> {
        None
    }
}

/// Kills `pid` and everything it started: the process group on unix, the process on Windows
/// (the Job Object, when it still exists, already took the rest).
pub fn kill_process_tree(pid: u32) {
    #[cfg(unix)]
    {
        signal_group(pid);
        signal_process(pid);
    }
    #[cfg(windows)]
    windows::terminate_process(pid);
}

// ---------------------------------------------------------------------------------------------
// The pid record.
// ---------------------------------------------------------------------------------------------

/// `stt-pid.json`: who the sidecar is, precisely enough to recognise it after a crash.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PidRecord {
    pub pid: u32,
    pub started_at_ticks: u64,
    pub binary_path: String,
}

/// Replaces the record atomically: temp file, fsync, rename, fsync of the directory. If any step
/// fails the previous record is what is left on disk.
pub fn write_record(path: &Path, record: &PidRecord, syncer: &dyn Syncer) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let bytes = serde_json::to_vec(record).map_err(io::Error::other)?;
    let previous = fs::read(path).ok();
    let temp = temp_path(path);

    let staged = (|| {
        let mut file = fs::File::create(&temp)?;
        file.write_all(&bytes)?;
        file.flush()?;
        drop(file);
        syncer.sync_file(&temp)?;
        fs::rename(&temp, path)
    })();
    if let Err(error) = staged {
        let _ = fs::remove_file(&temp);
        return Err(error);
    }
    if let Err(error) = syncer.sync_dir(parent) {
        // The rename is not durable: put the previous record back rather than keep a new one the
        // next boot may not see.
        match previous {
            Some(old) => {
                if fs::write(&temp, old)
                    .and_then(|()| fs::rename(&temp, path))
                    .is_err()
                {
                    let _ = fs::remove_file(&temp);
                }
            }
            None => {
                let _ = fs::remove_file(path);
            }
        }
        return Err(error);
    }
    Ok(())
}

fn temp_path(path: &Path) -> PathBuf {
    let mut name = path.file_name().map(OsString::from).unwrap_or_default();
    name.push(".tmp");
    path.with_file_name(name)
}

/// The record on disk; a missing, unreadable or corrupt file is `None`, never an error.
pub fn read_record(path: &Path) -> Option<PidRecord> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

/// Deletes the record. With `only_if_pid`, only when it names that pid, so a late cleanup never
/// removes the record of a newer sidecar. Returns whether a file was removed.
pub fn remove_record(path: &Path, only_if_pid: Option<u32>) -> io::Result<bool> {
    if let Some(pid) = only_if_pid {
        if read_record(path).map(|r| r.pid) != Some(pid) {
            return Ok(false);
        }
    }
    match fs::remove_file(path) {
        Ok(()) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

// ---------------------------------------------------------------------------------------------
// The orphan reaper.
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReapOutcome {
    /// There was no usable record.
    NoRecord,
    /// The record named a process that is gone or is not our sidecar (the pid was recycled).
    /// Nothing was killed; the record was removed.
    StaleRecord,
    /// A leftover sidecar was found and killed.
    Reaped { pid: u32 },
}

/// Kills a sidecar a previous run of Rumik left behind, when the record still describes a live
/// process that is provably the same one: alive, same start time, and (where the platform tells)
/// the same executable. Anything else only deletes the record.
pub fn reap_orphan(
    path: &Path,
    inspector: &dyn ProcessInspector,
    killer: &dyn Fn(u32),
) -> ReapOutcome {
    let Some(record) = read_record(path) else {
        // A corrupt file cannot be used again; do not leave it to confuse the next start.
        let _ = remove_record(path, None);
        return ReapOutcome::NoRecord;
    };
    let stale = |reason: &str| {
        eprintln!("stt: ignoring pid record for {} ({reason})", record.pid);
        if let Err(error) = remove_record(path, None) {
            eprintln!("stt: could not remove the pid record: {error}");
        }
        ReapOutcome::StaleRecord
    };
    if record.pid <= 1 || record.pid == std::process::id() {
        return stale("not a pid we may signal");
    }
    if !inspector.is_alive(record.pid) {
        return stale("process is gone");
    }
    if inspector.start_ticks(record.pid) != Some(record.started_at_ticks) {
        return stale("start time differs, the pid was recycled");
    }
    if let Some(actual) = inspector.exe_path(record.pid) {
        if !same_file(Path::new(&record.binary_path), &actual) {
            return stale("a different program");
        }
    }
    killer(record.pid);
    if let Err(error) = remove_record(path, None) {
        eprintln!("stt: could not remove the pid record: {error}");
    }
    ReapOutcome::Reaped { pid: record.pid }
}

/// Same path, or the same file once symlinks are resolved (`/bin` is `/usr/bin` on many systems).
fn same_file(recorded: &Path, actual: &Path) -> bool {
    recorded == actual
        || match (fs::canonicalize(recorded), fs::canonicalize(actual)) {
            (Ok(a), Ok(b)) => a == b,
            _ => false,
        }
}

// ---------------------------------------------------------------------------------------------
// A started sidecar.
// ---------------------------------------------------------------------------------------------

/// A running sidecar: the child, its pipes, and the pid record that lets the next run
/// find it if this one dies. Dropping it kills the tree and removes the record.
pub struct SidecarProcess {
    child: Box<dyn Child>,
    stdin: Option<StdinHandle>,
    grace: Duration,
    pid: u32,
    record_path: PathBuf,
    stopped: bool,
}

impl SidecarProcess {
    /// Spawns the sidecar and records it, with [`RECORD_REQUIRED`] for the platform. A failed
    /// spawn leaves no record.
    pub fn launch(
        spawner: &dyn Spawner,
        inspector: &dyn ProcessInspector,
        syncer: &dyn Syncer,
        spec: &SpawnSpec,
        record_path: &Path,
    ) -> SttResult<Self> {
        Self::launch_with(
            spawner,
            inspector,
            syncer,
            spec,
            record_path,
            RECORD_REQUIRED,
        )
    }

    /// [`Self::launch`] with an explicit policy. When `require_record` is false, a start time
    /// that cannot be read or a record that cannot be written is logged and the child keeps
    /// running (it is still grouped or jobbed). When it is true that child could be orphaned with
    /// nothing to find it, so the tree is killed, no record is left and the start fails.
    pub fn launch_with(
        spawner: &dyn Spawner,
        inspector: &dyn ProcessInspector,
        syncer: &dyn Syncer,
        spec: &SpawnSpec,
        record_path: &Path,
        require_record: bool,
    ) -> SttResult<Self> {
        let child = spawner.spawn(spec)?;
        let pid = child.id();
        let mut process = Self {
            child,
            stdin: None,
            grace: STOP_GRACE,
            pid,
            record_path: record_path.to_path_buf(),
            stopped: false,
        };
        let problem = match inspector.start_ticks(pid) {
            Some(started_at_ticks) => {
                let record = PidRecord {
                    pid,
                    started_at_ticks,
                    binary_path: spec.binary.to_string_lossy().into_owned(),
                };
                write_record(record_path, &record, syncer)
                    .err()
                    .map(|error| format!("could not write the pid record: {error}"))
            }
            None => Some(format!(
                "could not read the start time of pid {pid}; no pid record"
            )),
        };
        if let Some(problem) = problem {
            if !require_record {
                eprintln!("stt: {problem}");
                return Ok(process);
            }
            // Kills the tree, then removes a record of this pid (a stale one included).
            process.stop();
            return Err(SttError::Sidecar(format!(
                "the speech recognizer was not started because the pid record is required on this platform and {problem}"
            )));
        }
        Ok(process)
    }

    /// Hands the worker's pipes to the link, once. The process keeps a handle on stdin so
    /// [`Self::stop`] can close it.
    pub fn take_pipes(&mut self) -> Option<Pipes> {
        let (stdin, stdout) = self.child.take_pipes()?;
        self.stdin = Some(stdin.clone());
        Some((stdin, stdout))
    }

    /// How long [`Self::stop`] waits for the worker to exit on its own before it kills the tree.
    pub fn set_grace(&mut self, grace: Duration) {
        self.grace = grace;
    }

    #[cfg(test)]
    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// The pid, for the end-to-end test in `tests/`.
    #[cfg(debug_assertions)]
    pub fn pid_for_tests(&self) -> u32 {
        self.pid
    }

    pub fn stderr_tail(&self) -> String {
        self.child.stderr_tail()
    }

    /// False once it exited or was stopped.
    pub fn is_running(&mut self) -> bool {
        !self.stopped && matches!(self.child.try_wait(), Ok(None))
    }

    /// The exit code once the child ended on its own (`-1` when a signal ended it); `None` while it
    /// runs, after [`Self::stop`], and when the system cannot say.
    pub fn exit_code(&mut self) -> Option<i32> {
        if self.stopped {
            return None;
        }
        self.child.try_wait().ok().flatten()
    }

    /// Closes the worker's stdin, gives it [`STOP_GRACE`] to exit on that, then kills the tree
    /// and removes the record. Safe to call again.
    pub fn stop(&mut self) {
        if self.stopped {
            return;
        }
        self.stopped = true;
        if let Some(stdin) = self.stdin.take() {
            let deadline = Instant::now() + self.grace;
            stdin.close();
            while !matches!(self.child.try_wait(), Ok(Some(_))) && Instant::now() < deadline {
                // Keep this retry: docs/features/desktop-tauri.md (Gotchas).
                stdin.close();
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        self.child.kill_tree();
        if let Err(error) = remove_record(&self.record_path, Some(self.pid)) {
            eprintln!("stt: could not remove the pid record: {error}");
        }
    }
}

impl SidecarProcess {
    /// Kills the tree at once, with no grace period, and removes the record. For a worker that
    /// is already broken (a timeout, a dead child, a bad reply).
    pub fn kill(&mut self) {
        self.grace = Duration::ZERO;
        self.stop();
    }
}

impl Drop for SidecarProcess {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(test)]
mod tests;
