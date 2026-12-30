//! The sandboxed ADE: the member's own AI CLI, run to propose a merge of one conflicting block.
//!
//! The text of a doc is written by teammates, so it is untrusted data (Decision 10 of the Docs
//! bank, `docs/features/docs-bank.md`). This module is the only place a CLI is spawned, and it
//! keeps one contract:
//!
//! - **No shell, fixed argv.** The program is the binary the member configured and the arguments
//!   are a constant of the preset. Nothing from a doc, a title or the renderer reaches `argv`.
//! - **The prompt goes through stdin only.**
//! - **Tools are disabled** by the preset's flags (verified per CLI, see [`AdePreset`]).
//! - **An empty temporary working directory** outside any repository, removed afterwards.
//! - **A hard timeout and a stdout cap.** The child is killed when either is hit.
//! - **No CLI outlives the app.** Exit cancels every run and waits for it; on Linux (parent-death
//!   signal) and Windows (Job Object) the kernel also kills the CLI when the app dies without
//!   running its exit.
//! - **Only the configured binary.** The renderer sends a prompt and nothing else; the binary
//!   must be an absolute path to an executable file named like the preset's CLI.
//!
//! The output is text the caller still has to validate; the CLI never writes to a doc.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{sync_channel, Receiver};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

/// Hard limit on a conflict merge (spec Decision 10): one block, a short answer.
pub const TIMEOUT: Duration = Duration::from_secs(30);
/// Hard limit on a note run (formalize, Ask-AI): a long meeting transcript takes longer to read.
pub const NOTE_TIMEOUT: Duration = Duration::from_secs(60);
/// Hard limit on what a run may print: 256 KiB (a formalized long note is longer than a merge).
pub const MAX_STDOUT_BYTES: usize = 256 * 1024;
/// Largest prompt accepted from the renderer: three versions of one block fit far below this.
pub const MAX_PROMPT_BYTES: usize = 512 * 1024;
const MAX_STDERR_BYTES: usize = 8 * 1024;
/// How long the pipe threads get, together, to finish once the CLI is gone. Only a process that
/// left its group can hold a pipe open that long.
const DRAIN_TIMEOUT: Duration = Duration::from_millis(500);
/// How long exit waits for the runs it cancelled to kill their CLI and remove their directory.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(1);

#[derive(Debug, thiserror::Error)]
pub enum AdeError {
    #[error("No AI CLI is configured. Choose one in Settings.")]
    NotConfigured,
    #[error("{0}")]
    InvalidBinary(String),
    #[error("The prompt is too large.")]
    PromptTooLarge,
    #[error("The AI CLI took longer than {0} seconds.")]
    Timeout(u64),
    #[error("The AI CLI printed more than {} KiB.", MAX_STDOUT_BYTES / 1024)]
    OutputTooLarge,
    #[error("The AI run was cancelled.")]
    Cancelled,
    #[error("The AI CLI failed: {0}")]
    Failed(String),
    #[error("The AI CLI answered nothing.")]
    EmptyOutput,
    #[error("Could not run the AI CLI: {0}")]
    Io(String),
}

/// The CLIs with a verified tool-disabled preset.
///
/// `codex` and `opencode` have no preset: `codex exec --sandbox read-only` still lets the model
/// read any file the user can, and `opencode run` has no flag that turns its tools off, so
/// neither can keep the "tools disabled" part of the contract. Add one here when a CLI gains a
/// verified flag (`docs/features/docs-bank.md`, Decisions).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "lowercase")]
pub enum AdePreset {
    Claude,
}

impl AdePreset {
    /// The file stem the configured binary must have.
    fn binary_stem(self) -> &'static str {
        match self {
            AdePreset::Claude => "claude",
        }
    }

    /// The fixed argv. `claude -p` reads the prompt from stdin; `--tools ""` removes every
    /// built-in tool, `--strict-mcp-config` with no config loads no MCP server,
    /// `--setting-sources ""` skips user, project and local settings (hooks included),
    /// and nothing is written to disk. Verified against claude 2.1.336 with a prompt that
    /// asked for a shell command: no tool ran and no file was created.
    fn args(self) -> &'static [&'static str] {
        match self {
            AdePreset::Claude => &[
                "-p",
                "--tools",
                "",
                "--disable-slash-commands",
                "--no-session-persistence",
                "--setting-sources",
                "",
                "--strict-mcp-config",
                "--output-format",
                "text",
            ],
        }
    }
}

/// What a run is for. It picks the time limit and nothing else: the argv, the sandbox and the
/// output cap are the same for every task, so no task can loosen the tool-disabled contract.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AdeTask {
    /// One conflicting block of a document (the offline merge): 30 s.
    Merge,
    /// Summarize or structure a whole note or selected blocks into a doc or a ticket: 60 s.
    NoteFormalize,
    /// Answer a question about a note: 60 s.
    AskAi,
}

impl AdeTask {
    pub fn timeout(self) -> Duration {
        match self {
            AdeTask::Merge => TIMEOUT,
            AdeTask::NoteFormalize | AdeTask::AskAi => NOTE_TIMEOUT,
        }
    }
}

/// What the member configured: which CLI, and where its binary is.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct AdeConfig {
    pub preset: Option<AdePreset>,
    pub binary_path: Option<String>,
}

/// Persists the configuration as `ade.json` in the config dir, like the settings store.
pub struct AdeStore {
    path: PathBuf,
    cache: Mutex<AdeConfig>,
    runs: Arc<Runs>,
}

/// The runs in flight, shared with each run's [`RunGuard`].
#[derive(Default)]
struct Runs {
    state: Mutex<RunState>,
    finished: Condvar,
}

#[derive(Default)]
struct RunState {
    /// The cancel flag of the newest run. One run at a time: starting another cancels the one
    /// before it, so a Cancel followed by a new request never leaves two CLIs alive.
    current: Option<Arc<AtomicBool>>,
    /// Every run that has not ended yet, the cancelled ones that are still stopping included.
    active: Vec<Arc<AtomicBool>>,
    /// Set by exit: no run starts after it.
    closing: bool,
}

impl Runs {
    fn lock(&self) -> MutexGuard<'_, RunState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }
}

/// One run's registration. It lives with the thread that runs the CLI, not with the call that
/// waits for it, and ends the run when dropped.
struct RunGuard {
    runs: Arc<Runs>,
    cancel: Arc<AtomicBool>,
}

impl Drop for RunGuard {
    fn drop(&mut self) {
        let mut state = self.runs.lock();
        state.active.retain(|flag| !Arc::ptr_eq(flag, &self.cancel));
        if state
            .current
            .as_ref()
            .is_some_and(|current| Arc::ptr_eq(current, &self.cancel))
        {
            state.current = None;
        }
        self.runs.finished.notify_all();
    }
}

impl AdeStore {
    pub fn load(path: PathBuf) -> Self {
        let cache = Mutex::new(read_config(&path));
        Self {
            path,
            cache,
            runs: Arc::default(),
        }
    }

    /// Registers a new run and cancels the previous one. `None` once [`Self::shutdown`] began.
    fn begin_run(&self) -> Option<RunGuard> {
        let mut state = self.runs.lock();
        if state.closing {
            return None;
        }
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some(previous) = state.current.replace(Arc::clone(&cancel)) {
            previous.store(true, Ordering::Release);
        }
        state.active.push(Arc::clone(&cancel));
        Some(RunGuard {
            runs: Arc::clone(&self.runs),
            cancel,
        })
    }

    /// Asks the run in flight to stop; its process group is killed within a few milliseconds.
    pub fn cancel_run(&self) {
        if let Some(flag) = self.runs.lock().current.as_ref() {
            flag.store(true, Ordering::Release);
        }
    }

    /// Cancels every run, refuses new ones and waits (up to a second) for the CLIs to be killed
    /// and their directories removed. Called once at exit.
    pub fn shutdown(&self) {
        let mut state = self.runs.lock();
        state.closing = true;
        for flag in &state.active {
            flag.store(true, Ordering::Release);
        }
        // A run that is still going past the wait is left to die with the process.
        let _ = self
            .runs
            .finished
            .wait_timeout_while(state, SHUTDOWN_WAIT, |state| !state.active.is_empty());
    }

    pub fn get(&self) -> AdeConfig {
        self.cache.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Validates the binary before saving, so a bad path never becomes the configuration.
    pub fn set(&self, config: AdeConfig) -> Result<AdeConfig, AdeError> {
        if let (Some(preset), Some(path)) = (config.preset, config.binary_path.as_deref()) {
            validate_binary(preset, path)?;
        }
        // The lock covers the write: two saves at once would share one temporary file.
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        write_config(&self.path, &config).map_err(|e| AdeError::Io(e.to_string()))?;
        *cache = config.clone();
        Ok(config)
    }
}

fn read_config(path: &Path) -> AdeConfig {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_config(path: &Path, config: &AdeConfig) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(
        &tmp,
        format!(
            "{}\n",
            serde_json::to_string_pretty(config).map_err(std::io::Error::other)?
        ),
    )?;
    std::fs::rename(tmp, path)
}

/// The binary must be an absolute path to an executable file whose name is the preset's CLI
/// (`claude`, `claude.exe`). A compromised renderer cannot then pick an arbitrary program by
/// name, though it can still point at any executable file that carries that name.
pub fn validate_binary(preset: AdePreset, path: &str) -> Result<PathBuf, AdeError> {
    let invalid = |message: &str| AdeError::InvalidBinary(message.to_string());
    let path = PathBuf::from(path);
    if !path.is_absolute() {
        return Err(invalid("The AI CLI path must be absolute."));
    }
    let stem = path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
    let extension = path.extension().and_then(|s| s.to_str());
    // A `.cmd` or `.bat` file would run through the Windows command interpreter.
    // Windows file names are case-insensitive: `Claude.EXE` is the same binary as `claude.exe`.
    let same = |a: &str, b: &str| {
        if cfg!(windows) {
            a.eq_ignore_ascii_case(b)
        } else {
            a == b
        }
    };
    let extension_ok = match extension {
        None => true,
        Some(extension) => same(extension, "exe"),
    };
    if !same(stem, preset.binary_stem()) || !extension_ok {
        return Err(AdeError::InvalidBinary(format!(
            "The AI CLI must be the `{}` binary.",
            preset.binary_stem()
        )));
    }
    let metadata = std::fs::metadata(&path).map_err(|_| invalid("The AI CLI was not found."))?;
    if !metadata.is_file() {
        return Err(invalid("The AI CLI path is not a file."));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        if metadata.permissions().mode() & 0o111 == 0 {
            return Err(invalid("The AI CLI is not executable."));
        }
    }
    Ok(path)
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A fresh empty directory, private to the run and removed when dropped.
struct Sandbox(PathBuf);

impl Sandbox {
    fn create() -> Result<Self, AdeError> {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let name = format!(
            "rumik-ade-{}-{nanos}-{}",
            std::process::id(),
            COUNTER.fetch_add(1, Ordering::Relaxed)
        );
        let dir = std::env::temp_dir().join(name);
        // `create_dir` fails when the path exists, so the run never reuses a directory.
        std::fs::create_dir(&dir).map_err(|e| AdeError::Io(e.to_string()))?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700))
                .map_err(|e| AdeError::Io(e.to_string()))?;
        }
        let sandbox = Sandbox(dir);
        if inside_repository(&sandbox.0) {
            return Err(AdeError::Io(
                "The temporary directory is inside a repository.".to_string(),
            ));
        }
        Ok(sandbox)
    }
}

impl Drop for Sandbox {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// True when the path or one of its ancestors holds a `.git`, so a CLI started there would
/// read a repository.
fn inside_repository(path: &Path) -> bool {
    path.ancestors().any(|dir| dir.join(".git").exists())
}

/// What reaches every process the CLI starts: on Unix the group the child leads, so nothing more
/// is held; on Windows the kill-on-close Job Object it was put in.
#[cfg(unix)]
type Tree = ();
#[cfg(windows)]
type Tree = crate::stt::process::windows::Job;

#[cfg(unix)]
fn spawn_tree(mut command: Command) -> std::io::Result<(Child, Tree)> {
    use std::os::unix::process::CommandExt;
    command.process_group(0);
    #[cfg(target_os = "linux")]
    die_with_parent(&mut command);
    Ok((command.spawn()?, ()))
}

/// Without a console window: the app has none, so Windows would open one for the CLI.
#[cfg(windows)]
fn spawn_tree(command: Command) -> std::io::Result<(Child, Tree)> {
    crate::stt::process::windows::spawn_in_job(command)
}

/// Kills the child and everything it started, so nothing of it keeps running.
fn kill_tree(child: &mut Child, tree: &Tree) {
    kill_group(child, tree);
    let _ = child.kill();
    let _ = child.wait();
}

/// Kills the process group the child leads.
#[cfg(unix)]
fn kill_group(child: &Child, _tree: &Tree) {
    let pid = child.id() as libc::pid_t;
    // SAFETY: `kill` takes plain integers and has no memory effects; a negative pid
    // addresses the process group the child leads.
    unsafe {
        libc::kill(-pid, libc::SIGKILL);
    }
}

/// Kills every process in the child's job.
#[cfg(windows)]
fn kill_group(_child: &Child, tree: &Tree) {
    tree.terminate();
}

/// True once the child has exited but not been waited for yet (`waitid` with `WNOWAIT` leaves
/// the zombie in place).
#[cfg(unix)]
fn exited_unreaped(child: &Child) -> std::io::Result<bool> {
    loop {
        // SAFETY: `siginfo_t` is plain data that `waitid` fills in, and an all-zero value is
        // valid.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        // SAFETY: the pointer is to a live local; `WNOHANG` makes the call return at once.
        let result = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id() as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if result != 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            return Err(error);
        }
        // `si_pid` stays 0 when no child changed state.
        #[cfg(any(target_os = "linux", target_os = "android"))]
        // SAFETY: `waitid` filled the union for a child state change.
        let pid = unsafe { info.si_pid() };
        #[cfg(not(any(target_os = "linux", target_os = "android")))]
        let pid = info.si_pid;
        return Ok(pid != 0);
    }
}

/// The exit status once the child has exited, `None` while it runs.
#[cfg(unix)]
fn try_finish(child: &mut Child, tree: &Tree) -> std::io::Result<Option<ExitStatus>> {
    if !exited_unreaped(child)? {
        return Ok(None);
    }
    // What the CLI left behind is killed while its zombie still holds the pid (and so the group
    // id), which therefore cannot belong to an unrelated process.
    kill_group(child, tree);
    child.wait().map(Some)
}

#[cfg(windows)]
fn try_finish(child: &mut Child, tree: &Tree) -> std::io::Result<Option<ExitStatus>> {
    let status = child.try_wait()?;
    if status.is_some() {
        // What the CLI left behind would keep its pipes open.
        kill_group(child, tree);
    }
    Ok(status)
}

/// Has the kernel kill the child when the thread that spawns it dies, which covers an app that
/// crashes or is killed without running its exit.
#[cfg(target_os = "linux")]
fn die_with_parent(command: &mut Command) {
    use std::os::unix::process::CommandExt;
    // SAFETY: `getpid` takes nothing and cannot fail.
    let parent = unsafe { libc::getpid() };
    // SAFETY: between `fork` and `exec` the closure only makes the `prctl`, `getppid` and
    // `_exit` system calls: it allocates nothing and takes no lock.
    unsafe {
        command.pre_exec(move || {
            if libc::prctl(libc::PR_SET_PDEATHSIG, libc::SIGKILL as libc::c_ulong) != 0 {
                return Err(std::io::Error::last_os_error());
            }
            // The parent may have died before the request above was in place.
            if libc::getppid() != parent {
                libc::_exit(1);
            }
            Ok(())
        });
    }
}

/// Runs one blocking pipe job on its own thread; the receiver gets its result.
fn pipe_thread<T: Send + 'static>(work: impl FnOnce() -> T + Send + 'static) -> Receiver<T> {
    let (done, result) = sync_channel(1);
    std::thread::spawn(move || {
        let _ = done.send(work());
    });
    result
}

/// Spawns `binary` with `args` in a fresh empty directory, writes `prompt` to its stdin and
/// returns its stdout. The caller picks the binary and the argv; neither depends on the prompt.
/// The app always runs [`run_cli_until`]; this uncancellable form is what most tests need.
#[cfg(all(test, unix))]
pub fn run_cli(
    binary: &Path,
    args: &[&str],
    prompt: &str,
    timeout: Duration,
    max_stdout: usize,
) -> Result<String, AdeError> {
    run_cli_until(
        binary,
        args,
        prompt,
        timeout,
        max_stdout,
        &AtomicBool::new(false),
    )
}

/// [`run_cli`] that also stops, killing the whole process tree, once `cancel` is set.
pub fn run_cli_until(
    binary: &Path,
    args: &[&str],
    prompt: &str,
    timeout: Duration,
    max_stdout: usize,
    cancel: &AtomicBool,
) -> Result<String, AdeError> {
    if prompt.len() > MAX_PROMPT_BYTES {
        return Err(AdeError::PromptTooLarge);
    }
    if cancel.load(Ordering::Acquire) {
        return Err(AdeError::Cancelled);
    }
    let sandbox = Sandbox::create()?;
    let mut command = Command::new(binary);
    command
        .args(args)
        .current_dir(&sandbox.0)
        // The inherited `PWD` would still name the repository the app was launched from.
        .env("PWD", &sandbox.0)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let (mut child, tree) = spawn_tree(command).map_err(|e| AdeError::Io(e.to_string()))?;

    // The pipes are drained on their own threads so a full pipe never blocks the child, and
    // the prompt is written on a thread so a child that never reads cannot block the timeout.
    let stdin = child.stdin.take();
    let prompt_bytes = prompt.as_bytes().to_vec();
    let writer = pipe_thread(move || {
        if let Some(mut stdin) = stdin {
            // A child that exits early closes the pipe; that is not an error of ours.
            let _ = stdin.write_all(&prompt_bytes);
        }
    });
    let overflow = Arc::new(AtomicBool::new(false));
    let stdout = child.stdout.take();
    let flag = Arc::clone(&overflow);
    let reader = pipe_thread(move || read_capped(stdout, max_stdout, Some(&flag)));
    let stderr = child.stderr.take();
    let err_reader = pipe_thread(move || read_capped(stderr, MAX_STDERR_BYTES, None));

    let started = Instant::now();
    let mut outcome = None;
    let status = loop {
        if cancel.load(Ordering::Acquire) {
            outcome = Some(AdeError::Cancelled);
            kill_tree(&mut child, &tree);
            break None;
        }
        if overflow.load(Ordering::Acquire) {
            outcome = Some(AdeError::OutputTooLarge);
            kill_tree(&mut child, &tree);
            break None;
        }
        match try_finish(&mut child, &tree) {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {}
            Err(e) => {
                outcome = Some(AdeError::Io(e.to_string()));
                kill_tree(&mut child, &tree);
                break None;
            }
        }
        if started.elapsed() >= timeout {
            outcome = Some(AdeError::Timeout(timeout.as_secs()));
            kill_tree(&mut child, &tree);
            break None;
        }
        std::thread::sleep(Duration::from_millis(10));
    };
    // One deadline for all three. A thread that misses it is left behind: it ends when the
    // process holding its pipe does.
    let deadline = Instant::now() + DRAIN_TIMEOUT;
    let left = || deadline.saturating_duration_since(Instant::now());
    let out = reader.recv_timeout(left()).ok();
    let err = err_reader.recv_timeout(left()).unwrap_or_default();
    let _ = writer.recv_timeout(left());

    if let Some(error) = outcome {
        return Err(error);
    }
    // A child that wrote more than the cap and then exited is still over the cap.
    if overflow.load(Ordering::Acquire) {
        return Err(AdeError::OutputTooLarge);
    }
    let status = status.expect("a finished child has a status");
    if !status.success() {
        let detail = String::from_utf8_lossy(&err);
        let detail = detail.trim();
        let detail = if detail.is_empty() {
            format!("exit status {status}")
        } else {
            detail.chars().take(500).collect()
        };
        return Err(AdeError::Failed(detail));
    }
    // Without the end of the stream, what was printed may be a part of the answer.
    let Some(out) = out else {
        return Err(AdeError::Failed(
            "it left a process running that kept its output open".to_string(),
        ));
    };
    let text = String::from_utf8_lossy(&out).into_owned();
    if text.trim().is_empty() {
        return Err(AdeError::EmptyOutput);
    }
    Ok(text)
}

/// Reads at most `cap` bytes. When the stream holds more it raises `overflow` and stops, and
/// the caller kills the child. Without an `overflow` flag the rest is read and dropped, so the
/// child never meets a closed pipe.
fn read_capped(stream: Option<impl Read>, cap: usize, overflow: Option<&AtomicBool>) -> Vec<u8> {
    let Some(mut stream) = stream else {
        return Vec::new();
    };
    let mut buffer = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) | Err(_) => return buffer,
            Ok(n) => {
                let room = cap.saturating_sub(buffer.len());
                buffer.extend_from_slice(&chunk[..n.min(room)]);
                if n > room {
                    if let Some(flag) = overflow {
                        flag.store(true, Ordering::Release);
                        return buffer;
                    }
                }
            }
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn ade_get_config(store: State<'_, AdeStore>) -> AdeConfig {
    store.get()
}

#[tauri::command]
#[specta::specta]
pub fn ade_set_config(
    store: State<'_, AdeStore>,
    preset: Option<AdePreset>,
    binary_path: Option<String>,
) -> Result<AdeConfig, String> {
    store
        .set(AdeConfig {
            preset,
            binary_path,
        })
        .map_err(|e| e.to_string())
}

/// Sends `prompt` to the configured CLI and returns what it printed. Blocking work runs off
/// the async runtime's workers.
#[tauri::command]
#[specta::specta]
pub async fn ade_run(store: State<'_, AdeStore>, prompt: String) -> Result<String, String> {
    run_task(&store, prompt, AdeTask::Merge).await
}

/// Like [`ade_run`] for a note: the task only picks the time limit (30 s for a merge, 60 s for a
/// note). The renderer still sends a prompt and nothing else.
#[tauri::command]
#[specta::specta]
pub async fn ade_run_task(
    store: State<'_, AdeStore>,
    prompt: String,
    task: AdeTask,
) -> Result<String, String> {
    run_task(&store, prompt, task).await
}

/// Stops the AI run in flight, if any. The renderer calls it on Cancel and when the note closes.
#[tauri::command]
#[specta::specta]
pub fn ade_cancel(store: State<'_, AdeStore>) {
    store.cancel_run();
}

async fn run_task(store: &AdeStore, prompt: String, task: AdeTask) -> Result<String, String> {
    let config = store.get();
    let (Some(preset), Some(path)) = (config.preset, config.binary_path) else {
        return Err(AdeError::NotConfigured.to_string());
    };
    let Some(run) = store.begin_run() else {
        return Err(AdeError::Cancelled.to_string());
    };
    tauri::async_runtime::spawn_blocking(move || {
        // The closure owns the run: a caller that stops waiting does not end it early.
        let run = run;
        let binary = validate_binary(preset, &path)?;
        run_cli_until(
            &binary,
            preset.args(),
            &prompt,
            task.timeout(),
            MAX_STDOUT_BYTES,
            &run.cancel,
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[cfg(all(test, unix))]
mod tests;
