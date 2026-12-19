//! The local speech-to-text service: one state machine over the model and the sidecar process, shared by the Tauri commands, the idle monitor and (in Layer 4) the dictation code.
//!
//! What it owns:
//!
//! - **Status.** [`SttService::status`] says what is installed and what the engine is doing. It
//!   reads the disk by file size only (no hashing) and asks the child whether it is alive, so
//!   `ready` is never reported for a process that no longer runs: a dead child becomes
//!   `failed { message: "exited with <code>: <stderr tail>" }`.
//! - **Install.** [`SttService::install`] downloads the model files on one worker thread,
//!   publishing progress into the status. [`SttService::cancel_install`]
//!   stops it between chunks.
//! - **Start, decode, stop.** [`SttService::start`] launches the sidecar and waits until it
//!   answers a real decode, [`SttService::transcribe`] sends one utterance, and an idle monitor
//!   stops the sidecar after ten quiet minutes; the next decode starts it again.
//!
//! What it refuses, and why:
//!
//! - **Touching the network on its own.** Nothing here opens a connection unless
//!   [`SttService::install`] was called, and nothing calls it at startup. The real HTTP client is
//!   not even built until the install thread first uses it. A test builds the service, asks for the
//!   status, and asserts zero `HttpSource::open` calls and zero spawns.
//! - **Reporting a lie.** `ready` means the process is alive and answered a decode. A start that
//!   times out, whose child exits, or whose reply is not valid JSON ends `failed`, the sidecar is
//!   killed (no orphan, no pid record) and a later `start` retries from scratch.
//! - **Sending audio through IPC.** [`SttService::transcribe`] takes samples from Rust callers
//!   only; no Tauri command takes or returns audio.
//! - **An engine it cannot run.** A model whose adapter has no implementation is shown, never
//!   installed or started.
//! - **A hang.** Readiness and every decode have a deadline; a failed exchange kills the sidecar
//!   and the next call starts a fresh one. Starting is serialised, so two callers never launch two
//!   sidecars, and a stop during a start wins: the late sidecar is killed.
//! - **Idle memory.** The sidecar holds about 1 GB; it stops after [`ServiceConfig::idle_after`]
//!   without a decode, but never while one is in flight.
//!
//! Every collaborator (process spawning, process inspection, the stdio link, HTTP, free disk
//! space, fsync, the clock) is injected as a trait object, so the tests run on fakes in
//! milliseconds.

use std::fs;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use serde::Serialize;
use specta::Type;

use super::catalog::{Catalog, ModelEntry};
use super::download::{
    download_model, recover_interrupted_swap, CancelToken, Deps, DiskSpace, FsSyncer, HttpBody,
    HttpSource, Progress, ReqwestSource, Syncer, SystemDisk,
};
use super::engine::{self, LinkConnector, SidecarLink, StdioConnector, SttEngine, DEFAULT_THREADS};
use super::process::{
    self, ProcessInspector, SidecarProcess, SpawnSpec, Spawner, SystemInspector, SystemSpawner,
};
use super::wire::{self, GateOutcome};
use super::{SttError, SttPaths, SttResult};

/// How often the idle monitor looks at the sidecar.
const IDLE_CHECK_EVERY: Duration = Duration::from_secs(30);

// ---------------------------------------------------------------------------------------------
// What the webview sees.
// ---------------------------------------------------------------------------------------------

/// One catalog model as the Settings screen shows it.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ModelStatus {
    pub id: String,
    pub display_name: String,
    pub license: String,
    pub languages: Vec<String>,
    /// Size of all its files, in bytes.
    pub bytes: f64,
    /// Every file is on disk with the catalog size (no hashing on a status call).
    pub installed: bool,
    /// This build has an engine for the model's adapter; when false it can be listed, never run.
    pub supported: bool,
}

/// What the engine is doing right now.
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum EngineState {
    /// This build compiled no engine, or no catalog model has an engine.
    Unsupported,
    /// Every runnable model is missing.
    NotInstalled,
    /// Installed and not running (never started, stopped, or shut down after being idle).
    Stopped,
    Starting,
    /// The process is alive and answered a decode.
    Ready,
    Failed {
        message: String,
    },
}

/// The latest (or last) install. While it runs `error` is `None` and `cancelled` is false; a
/// finished install that succeeded leaves no status at all (the model reads `installed`).
#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct InstallStatus {
    pub file: String,
    pub done_bytes: f64,
    pub total_bytes: f64,
    pub error: Option<String>,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SttStatus {
    pub supported: bool,
    pub models: Vec<ModelStatus>,
    pub engine: EngineState,
    pub install: Option<InstallStatus>,
    pub catalog_problems: Vec<String>,
}

/// One decoded utterance. A dropped one (silence or a filler word) has empty text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Transcript {
    pub text: String,
    pub dropped: bool,
}

// ---------------------------------------------------------------------------------------------
// Collaborators.
// ---------------------------------------------------------------------------------------------

/// Time, so tests need not wait: the service reads the clock and sleeps through it.
pub trait Clock: Send + Sync {
    fn now(&self) -> Instant;
    fn sleep(&self, duration: Duration);
}

pub struct SystemClock;

impl Clock for SystemClock {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn sleep(&self, duration: Duration) {
        thread::sleep(duration);
    }
}

/// Kills a process tree by pid: the real one in the app, a recorder in tests.
pub type Killer = Arc<dyn Fn(u32) + Send + Sync>;

/// Everything the service reaches the outside world through.
pub struct Services {
    pub spawner: Arc<dyn Spawner>,
    pub inspector: Arc<dyn ProcessInspector>,
    pub connector: Arc<dyn LinkConnector>,
    pub source: Arc<dyn HttpSource>,
    pub disk: Arc<dyn DiskSpace>,
    pub syncer: Arc<dyn Syncer>,
    pub clock: Arc<dyn Clock>,
    pub killer: Killer,
}

/// The timings of the service; tests shrink them to milliseconds.
#[derive(Debug, Clone)]
pub struct ServiceConfig {
    /// How long a start waits for the worker to load its model and answer the probe.
    pub readiness_timeout: Duration,
    /// How long a stop waits for the worker to exit on end of input before it kills the tree.
    pub stop_grace: Duration,
    /// How long one utterance may take.
    pub decode_timeout: Duration,
    /// Quiet time after which the idle monitor stops the sidecar.
    pub idle_after: Duration,
    /// Worker threads handed to the sidecar.
    pub threads: u32,
    /// The program the sidecar runs: the app's own executable in a real run. Tests point it at a
    /// path a fake spawner never executes.
    pub worker_program: PathBuf,
}

impl Default for ServiceConfig {
    fn default() -> Self {
        Self {
            readiness_timeout: Duration::from_secs(60),
            stop_grace: process::STOP_GRACE,
            decode_timeout: Duration::from_secs(30),
            idle_after: Duration::from_secs(10 * 60),
            threads: DEFAULT_THREADS,
            worker_program: PathBuf::new(),
        }
    }
}

/// The real HTTP client, built on first use: constructing the service touches nothing, and the
/// blocking client is only ever created on the install thread.
struct LazyReqwest {
    client: OnceLock<Result<ReqwestSource, String>>,
}

impl HttpSource for LazyReqwest {
    fn open(&self, url: &str, range_from: u64, cancel: &CancelToken) -> SttResult<HttpBody> {
        match self
            .client
            .get_or_init(|| ReqwestSource::new().map_err(|e| e.to_string()))
        {
            Ok(source) => source.open(url, range_from, cancel),
            Err(reason) => Err(SttError::Download(reason.clone())),
        }
    }
}

// ---------------------------------------------------------------------------------------------
// The state machine.
// ---------------------------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum Phase {
    Stopped,
    Starting,
    Ready,
    Failed(String),
}

/// A launched sidecar that answered a decode.
struct Running {
    process: SidecarProcess,
    /// Taken out while a decode is in flight, so the lock is not held for seconds.
    link: Option<Box<dyn SidecarLink>>,
    model_id: String,
}

/// The processes a halt took out of [`Core`], to be stopped after the core lock is released.
/// Dropping one stops it gracefully too, but never do that while holding the lock.
#[derive(Default)]
struct Retired {
    starting: Option<Arc<Mutex<SidecarProcess>>>,
    running: Option<Running>,
}

impl Retired {
    /// Closes stdin, waits up to `stop_grace` for the worker to exit, then kills the tree.
    fn stop(self) {
        if let Some(starting) = self.starting {
            lock(&starting).stop();
        }
        if let Some(mut running) = self.running {
            running.process.stop();
        }
    }

    /// Kills at once, with no grace.
    fn kill(self) {
        if let Some(starting) = self.starting {
            lock(&starting).kill();
        }
        if let Some(mut running) = self.running {
            running.process.kill();
        }
    }
}

struct Core {
    phase: Phase,
    running: Option<Running>,
    /// Bumped by every stop, failure and start, so a slow start or decode that finishes after
    /// the sidecar it belonged to was stopped knows to discard its result.
    generation: u64,
    /// The child of a start that has not answered a decode yet. It lives here, and not only in
    /// `launch`, so that `stop` and `shutdown` can kill it at once instead of waiting for the next
    /// probe to notice that the start was abandoned.
    starting: Option<Arc<Mutex<SidecarProcess>>>,
    decoding: bool,
    last_used: Instant,
}

struct InstallSlot {
    running: bool,
    status: Option<InstallStatus>,
    cancel: CancelToken,
}

pub struct SttService {
    paths: SttPaths,
    catalog: Catalog,
    problems: Vec<String>,
    services: Services,
    config: ServiceConfig,
    core: Mutex<Core>,
    /// Serialises starts (and the orphan reap), so two callers never launch two sidecars.
    start_lock: Mutex<()>,
    /// One decode at a time: the link carries one request and one reply.
    decode_gate: Mutex<()>,
    install: Mutex<InstallSlot>,
    on_drop: Box<dyn Fn(&GateOutcome) + Send + Sync>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Finishes or undoes a directory swap that the app died in the middle of, for every catalog
/// model. Cheap renames only. A failure is returned as a problem line, never
/// raised: a broken restore must not stop the app from starting.
fn recover_interrupted_installs(
    paths: &SttPaths,
    catalog: &Catalog,
    syncer: &dyn Syncer,
) -> Vec<String> {
    let mut dirs: Vec<(String, PathBuf)> = Vec::new();
    for entry in catalog.models() {
        match paths.model_dir(&entry.id) {
            Ok(dir) => dirs.push((format!("model {}", entry.id), dir)),
            Err(error) => eprintln!("[stt] no directory for model {:?}: {error}", entry.id),
        }
    }
    let mut problems = Vec::new();
    for (what, dir) in dirs {
        if let Err(error) = recover_interrupted_swap(&dir, syncer) {
            problems.push(format!(
                "could not restore the {what} after an interrupted update ({}): {error}",
                dir.display()
            ));
        }
    }
    problems
}

impl SttService {
    /// Builds the service. Reads nothing from the network and starts nothing.
    pub fn new(
        paths: SttPaths,
        catalog: Catalog,
        mut problems: Vec<String>,
        services: Services,
        config: ServiceConfig,
    ) -> Self {
        problems.extend(recover_interrupted_installs(
            &paths,
            &catalog,
            &*services.syncer,
        ));
        let now = services.clock.now();
        Self {
            paths,
            catalog,
            problems,
            services,
            config,
            core: Mutex::new(Core {
                phase: Phase::Stopped,
                running: None,
                generation: 0,
                starting: None,
                decoding: false,
                last_used: now,
            }),
            start_lock: Mutex::new(()),
            decode_gate: Mutex::new(()),
            install: Mutex::new(InstallSlot {
                running: false,
                status: None,
                cancel: CancelToken::new(),
            }),
            on_drop: Box::new(wire::log_drop),
        }
    }

    /// The service with the real collaborators. `user_catalog` is the optional
    /// `stt-catalog.json` of the config directory. Never fails: a broken catalog becomes a
    /// problem the status reports.
    pub fn system(paths: SttPaths, user_catalog: &Path) -> Self {
        let (catalog, problems) = match Catalog::with_user_file(user_catalog) {
            Ok(load) => (
                load.catalog,
                load.problems
                    .into_iter()
                    .map(|p| format!("{}: {}", p.entry, p.message))
                    .collect(),
            ),
            Err(error) => (Catalog::empty(), vec![error.to_string()]),
        };
        let services = Services {
            spawner: Arc::new(SystemSpawner),
            inspector: Arc::new(SystemInspector),
            connector: Arc::new(StdioConnector),
            source: Arc::new(LazyReqwest {
                client: OnceLock::new(),
            }),
            disk: Arc::new(SystemDisk),
            syncer: Arc::new(FsSyncer),
            clock: Arc::new(SystemClock),
            killer: Arc::new(process::kill_process_tree),
        };
        let config = ServiceConfig {
            worker_program: std::env::current_exe()
                .unwrap_or_else(|_| PathBuf::from("desktop-tauri")),
            ..ServiceConfig::default()
        };
        Self::new(paths, catalog, problems, services, config)
    }

    /// Replaces what a dropped segment is reported to (tests assert on it).
    #[cfg(test)]
    pub(super) fn set_drop_hook(&mut self, hook: Box<dyn Fn(&GateOutcome) + Send + Sync>) {
        self.on_drop = hook;
    }

    fn core(&self) -> MutexGuard<'_, Core> {
        lock(&self.core)
    }

    // ----- status ---------------------------------------------------------------------------

    /// Whether this build and this catalog can run speech-to-text at all: some catalog model has
    /// an adapter the build compiled an engine for.
    fn supported(&self) -> bool {
        self.catalog
            .models()
            .iter()
            .any(|m| m.adapter.is_implemented())
    }

    /// Every file of `entry` is a regular file of the catalog size. Sizes only: hashing 650 MB
    /// on a status call would stall the Settings screen; the download verified the hash.
    fn model_installed(&self, entry: &ModelEntry) -> bool {
        let Ok(dir) = self.paths.model_dir(&entry.id) else {
            return false;
        };
        entry.files.iter().all(|file| {
            fs::symlink_metadata(dir.join(&file.file))
                .map(|meta| meta.file_type().is_file() && meta.len() == file.bytes)
                .unwrap_or(false)
        })
    }

    /// Every file of `model_id` is on disk, and the build has an engine for it.
    pub fn model_ready(&self, model_id: &str) -> bool {
        self.catalog.get(model_id).is_some_and(|entry| {
            entry.adapter.is_implemented()
                && self.model_installed(entry)
                && self.required_files_present(entry)
        })
    }

    /// The files the engine reads are in the model directory. A catalog entry can name an adapter
    /// whose engine reads names the entry does not list; such a model never counts as ready.
    fn required_files_present(&self, entry: &ModelEntry) -> bool {
        let Some(engine) = engine::engine_for(entry.adapter) else {
            return false;
        };
        let Ok(dir) = self.paths.model_dir(&entry.id) else {
            return false;
        };
        engine
            .required_files()
            .iter()
            .all(|name| dir.join(name).is_file())
    }

    pub fn status(&self) -> SttStatus {
        let supported = self.supported();
        let models: Vec<ModelStatus> = self
            .catalog
            .models()
            .iter()
            .map(|entry| ModelStatus {
                id: entry.id.clone(),
                display_name: entry.display_name.clone(),
                license: entry.license.clone(),
                languages: entry.languages.clone(),
                bytes: entry.total_bytes() as f64,
                installed: self.model_installed(entry),
                supported: entry.adapter.is_implemented(),
            })
            .collect();
        let runnable_installed = models
            .iter()
            .any(|model| model.installed && model.supported);

        let engine = if !supported {
            EngineState::Unsupported
        } else {
            let mut core = self.core();
            self.refresh_liveness(&mut core);
            match &core.phase {
                Phase::Starting => EngineState::Starting,
                Phase::Ready => EngineState::Ready,
                Phase::Failed(message) => EngineState::Failed {
                    message: message.clone(),
                },
                Phase::Stopped if runnable_installed => EngineState::Stopped,
                Phase::Stopped => EngineState::NotInstalled,
            }
        };
        SttStatus {
            supported,
            models,
            engine,
            install: lock(&self.install).status.clone(),
            catalog_problems: self.problems.clone(),
        }
    }

    /// Turns a `ready` whose child is gone into `failed`, with the exit code and the stderr tail.
    fn refresh_liveness(&self, core: &mut Core) {
        if core.phase != Phase::Ready {
            return;
        }
        let message = match core.running.as_mut() {
            Some(running) => {
                if running.process.is_running() {
                    return;
                }
                exit_message(&mut running.process)
            }
            None => "the sidecar is not running".to_string(),
        };
        eprintln!("stt: {message}");
        Self::fail_locked(core, message);
    }

    // ----- stopping -------------------------------------------------------------------------

    /// Takes the sidecar (if any) out of `core` and leaves `phase` as given. Invalidates every
    /// start or decode that is still in flight.
    ///
    /// With `graceful` the processes are returned, not stopped: stopping waits up to
    /// `stop_grace` for the worker to exit, which must not happen while the core mutex is held
    /// (it would block `status()` and app quit). The caller drops its guard, then calls
    /// [`Retired::stop`]. Without `graceful` the processes are killed here, at once.
    #[must_use = "a graceful halt only takes the processes out; call Retired::stop after the lock"]
    fn halt_locked(core: &mut Core, phase: Phase, graceful: bool) -> Retired {
        core.generation += 1;
        let retired = Retired {
            starting: core.starting.take(),
            running: core.running.take(),
        };
        core.phase = phase;
        if graceful {
            retired
        } else {
            retired.kill();
            Retired::default()
        }
    }

    /// Marks the sidecar failed and kills it immediately: a broken worker gets no grace.
    fn fail_locked(core: &mut Core, message: String) {
        let _ = Self::halt_locked(core, Phase::Failed(message), false);
    }

    /// Stops the sidecar: closes its stdin, gives it `stop_grace` to exit, then kills its process
    /// tree and removes the pid record. Idempotent, and it also clears a `failed` state. A start
    /// in flight is abandoned. The wait happens outside the core lock.
    pub fn stop(&self) {
        let retired = Self::halt_locked(&mut self.core(), Phase::Stopped, true);
        retired.stop();
    }

    /// On app exit: stop the sidecar and abandon any install.
    pub fn shutdown(&self) {
        lock(&self.install).cancel.cancel();
        self.stop();
    }

    /// Stops the sidecar when nothing decoded for [`ServiceConfig::idle_after`] and no decode is
    /// in flight.
    pub fn tick_idle(&self) {
        let retired = {
            let mut core = self.core();
            if core.phase != Phase::Ready || core.decoding {
                return;
            }
            let quiet = self
                .services
                .clock
                .now()
                .saturating_duration_since(core.last_used);
            if quiet < self.config.idle_after {
                return;
            }
            eprintln!("stt: stopping the idle sidecar");
            Self::halt_locked(&mut core, Phase::Stopped, true)
        };
        retired.stop();
    }

    /// One thread that calls [`Self::tick_idle`] every 30 s and ends when the service is dropped.
    pub fn spawn_idle_monitor(service: Arc<Self>) {
        let _ = Self::spawn_idle_monitor_every(service, IDLE_CHECK_EVERY);
    }

    fn spawn_idle_monitor_every(service: Arc<Self>, every: Duration) -> Option<JoinHandle<()>> {
        let weak = Arc::downgrade(&service);
        drop(service);
        thread::Builder::new()
            .name("stt-idle-monitor".into())
            .spawn(move || loop {
                thread::sleep(every);
                match weak.upgrade() {
                    Some(service) => service.tick_idle(),
                    None => return,
                }
            })
            .map_err(|error| eprintln!("stt: could not start the idle monitor: {error}"))
            .ok()
    }

    /// Kills a sidecar a previous run left behind. Called once at startup, off the main thread.
    pub fn reap_orphans(&self) {
        // A start must not race the reap: it would overwrite the record the reaper is reading.
        let _serial = lock(&self.start_lock);
        let outcome = process::reap_orphan(
            &self.paths.pid_file(),
            &*self.services.inspector,
            &*self.services.killer,
        );
        if outcome != process::ReapOutcome::NoRecord {
            eprintln!("stt: orphan reap: {outcome:?}");
        }
    }

    // ----- install --------------------------------------------------------------------------

    /// Starts downloading the model on a worker thread and returns at once; progress shows in [`Self::status`]. This is the only call that can reach
    /// the network, and only the user's opt-in reaches it.
    pub fn install(self: &Arc<Self>, model_id: &str) -> Result<(), String> {
        if !super::ENGINE_COMPILED {
            return Err("local speech-to-text is not supported on this platform".into());
        }
        let entry = self
            .catalog
            .get(model_id)
            .ok_or_else(|| format!("unknown model {model_id:?}"))?
            .clone();
        if !entry.adapter.is_implemented() {
            return Err(format!(
                "{} cannot be run by this app yet",
                entry.display_name
            ));
        }
        self.paths
            .model_dir(&entry.id)
            .map_err(|error| error.to_string())?;
        if self.model_installed(&entry) {
            let mut slot = lock(&self.install);
            if !slot.running {
                // A failed or cancelled earlier attempt must not outlive the files that appeared.
                slot.status = None;
            }
            return Ok(());
        }

        let cancel = {
            let mut slot = lock(&self.install);
            if slot.running {
                return Err("an install is already running".into());
            }
            slot.running = true;
            slot.cancel = CancelToken::new();
            slot.status = Some(InstallStatus {
                file: String::new(),
                done_bytes: 0.0,
                total_bytes: 0.0,
                error: None,
                cancelled: false,
            });
            slot.cancel.clone()
        };
        let service = Arc::clone(self);
        let spawned = thread::Builder::new()
            .name("stt-install".into())
            .spawn(move || service.run_install(&entry, &cancel));
        if let Err(error) = spawned {
            let mut slot = lock(&self.install);
            slot.running = false;
            slot.status = None;
            return Err(format!("could not start the install thread: {error}"));
        }
        Ok(())
    }

    /// Asks a running install to stop at its next chunk. Nothing happens when none runs.
    pub fn cancel_install(&self) {
        let slot = lock(&self.install);
        if slot.running {
            slot.cancel.cancel();
        }
    }

    /// The body of the install thread; also called directly by tests.
    fn run_install(&self, entry: &ModelEntry, cancel: &CancelToken) {
        let outcome = catch_unwind(AssertUnwindSafe(|| self.install_steps(entry, cancel)));
        let mut slot = lock(&self.install);
        slot.running = false;
        match outcome {
            Ok(Ok(())) => slot.status = None,
            Ok(Err(error)) => {
                let cancelled = matches!(error, SttError::Cancelled);
                let mut status = slot.status.take().unwrap_or(InstallStatus {
                    file: String::new(),
                    done_bytes: 0.0,
                    total_bytes: 0.0,
                    error: None,
                    cancelled: false,
                });
                status.cancelled = cancelled;
                status.error = (!cancelled).then(|| error.to_string());
                slot.status = Some(status);
            }
            Err(_) => {
                if let Some(status) = slot.status.as_mut() {
                    status.error = Some("the install stopped unexpectedly".into());
                }
            }
        }
    }

    fn install_steps(&self, entry: &ModelEntry, cancel: &CancelToken) -> SttResult<()> {
        let deps = Deps {
            source: &*self.services.source,
            disk: &*self.services.disk,
            syncer: &*self.services.syncer,
        };
        let publish = |progress: &Progress| {
            if let Some(status) = lock(&self.install).status.as_mut() {
                status.file = progress.file.clone();
                status.done_bytes = progress.done_bytes as f64;
                status.total_bytes = progress.total_bytes as f64;
            }
        };

        for problem in
            recover_interrupted_installs(&self.paths, &self.catalog, &*self.services.syncer)
        {
            eprintln!("[stt] {problem}");
        }

        if cancel.is_cancelled() {
            return Err(SttError::Cancelled);
        }
        if !self.model_installed(entry) {
            download_model(entry, &self.paths.models_root(), &deps, cancel, &mut |p| {
                publish(p)
            })?;
        }
        Ok(())
    }

    // ----- start ----------------------------------------------------------------------------

    fn engine_for(&self, model_id: &str) -> Result<(ModelEntry, Box<dyn SttEngine>), String> {
        let entry = self
            .catalog
            .get(model_id)
            .ok_or_else(|| format!("unknown model {model_id:?}"))?;
        let engine = engine::engine_for(entry.adapter)
            .filter(|engine| engine.adapter() == entry.adapter)
            .ok_or_else(|| format!("{} cannot be run by this app yet", entry.display_name))?;
        Ok((entry.clone(), engine))
    }

    /// Whether the sidecar for `model_id` is up and its process alive.
    fn is_serving(&self, model_id: &str) -> bool {
        let mut core = self.core();
        core.phase == Phase::Ready
            && core
                .running
                .as_mut()
                .is_some_and(|r| r.model_id == model_id && r.process.is_running())
    }

    /// Launches the sidecar for `model_id` and returns once it has answered a decode. Does
    /// nothing when it already runs. On any failure the process is killed, the state is `failed`
    /// and the next call tries again.
    pub fn start(&self, model_id: &str) -> Result<(), String> {
        let _serial = lock(&self.start_lock);
        if self.is_serving(model_id) {
            return Ok(());
        }
        let (entry, engine) = self.engine_for(model_id)?;
        let model_dir = self
            .paths
            .model_dir(&entry.id)
            .map_err(|error| error.to_string())?;
        let complete = self.model_installed(&entry)
            && engine
                .required_files()
                .iter()
                .all(|name| model_dir.join(name).is_file());
        if !complete {
            return Err(format!("{} is not installed", entry.display_name));
        }

        let (retired, generation) = {
            let mut core = self.core();
            // Whatever ran before (another model, a dead child, a failure) is gone first.
            let retired = Self::halt_locked(&mut core, Phase::Starting, true);
            (retired, core.generation)
        };
        retired.stop();
        match self.launch(&*engine, &entry.id, &model_dir, generation) {
            Ok(running) => {
                let mut core = self.core();
                if core.generation != generation {
                    // Stopped while it was starting: `running` is dropped, which kills it.
                    return Err("the sidecar was stopped while it was starting".into());
                }
                core.running = Some(running);
                core.phase = Phase::Ready;
                core.last_used = self.services.clock.now();
                Ok(())
            }
            Err(message) => {
                let mut core = self.core();
                if core.generation == generation {
                    Self::fail_locked(&mut core, message.clone());
                }
                Err(message)
            }
        }
    }

    fn launch(
        &self,
        engine: &dyn SttEngine,
        model_id: &str,
        model_dir: &Path,
        generation: u64,
    ) -> Result<Running, String> {
        let spec = SpawnSpec {
            binary: self.config.worker_program.clone(),
            args: engine.worker_args(model_dir, self.config.threads),
            env: Vec::new(),
            cwd: model_dir.to_path_buf(),
        };
        let mut process = SidecarProcess::launch(
            &*self.services.spawner,
            &*self.services.inspector,
            &*self.services.syncer,
            &spec,
            &self.paths.pid_file(),
        )
        .map_err(|error| error.to_string())?;
        process.set_grace(self.config.stop_grace);
        let Some(pipes) = process.take_pipes() else {
            process.stop();
            return Err("the worker's pipes are not available".into());
        };
        let link = self.services.connector.connect(pipes);
        let process = Arc::new(Mutex::new(process));
        {
            let mut core = self.core();
            if core.generation != generation {
                lock(&process).stop();
                return Err("the sidecar was stopped while it was starting".into());
            }
            core.starting = Some(Arc::clone(&process));
        }
        let ready = self.await_ready(&process, link, engine, generation);
        let handed_over = {
            let mut core = self.core();
            // A stop during the start already killed the child and took this slot.
            core.generation == generation && core.starting.take().is_some()
        };
        match ready {
            Ok(link) if handed_over => {
                let process = Arc::try_unwrap(process)
                    .map_err(|_| "the sidecar handle is still shared".to_string())?
                    .into_inner()
                    .unwrap_or_else(|e| e.into_inner());
                Ok(Running {
                    process,
                    link: Some(link),
                    model_id: model_id.to_string(),
                })
            }
            Ok(_) => {
                lock(&process).stop();
                Err("the sidecar was stopped while it was starting".into())
            }
            Err(message) => {
                lock(&process).stop();
                Err(message)
            }
        }
    }

    /// Sends the readiness probe (100 ms of silence) and waits for a reply that parses. The worker
    /// answers only after its model loaded, so a valid reply is what makes the engine ready. A dead
    /// child, a timeout, a closed pipe or a reply that is not valid ends the start with an error.
    fn await_ready(
        &self,
        process: &Mutex<SidecarProcess>,
        mut link: Box<dyn SidecarLink>,
        engine: &dyn SttEngine,
        generation: u64,
    ) -> Result<Box<dyn SidecarLink>, String> {
        let clock = &self.services.clock;
        let frame = engine.readiness_frame();
        let stopped = || self.core().generation != generation;
        // First: a stop kills the child itself, which must not read as an exit.
        if stopped() {
            return Err("the sidecar was stopped while it was starting".into());
        }
        let probed = link
            .exchange(&frame, self.config.readiness_timeout)
            .and_then(|reply| engine.parse_reply(&reply));
        let Err(error) = probed else {
            return Ok(link);
        };
        if stopped() {
            return Err("the sidecar was stopped while it was starting".into());
        }
        // The pipe closes before the exit status is known: give the child a moment to report it.
        for _ in 0..20 {
            if !lock(process).is_running() {
                return Err(exit_message(&mut lock(process)));
            }
            clock.sleep(Duration::from_millis(50));
        }
        Err(format!(
            "the sidecar was not ready ({error}){}",
            stderr_suffix(&lock(process))
        ))
    }

    // ----- decode ---------------------------------------------------------------------------

    /// Decodes one utterance of 16 kHz mono samples, starting the sidecar first when it is not
    /// running (after an idle shutdown, a crash or a failure). A segment the gate
    /// rejects returns empty text with `dropped` set, and is logged without its text.
    ///
    /// A failed exchange kills the sidecar, marks it `failed` and returns the error; the next
    /// call starts a fresh one.
    // Dictation calls this from Rust. Audio never crosses IPC, so no command does.
    pub fn transcribe(&self, model_id: &str, samples: &[f32]) -> Result<Transcript, String> {
        let (_, engine) = self.engine_for(model_id)?;
        let frame = engine
            .utterance_frame(samples)
            .map_err(|error| error.to_string())?;
        // Silence never reaches the model (it decodes zeros into "Yeah."): no start, no exchange.
        let silent = engine.silence_gate(samples);
        if matches!(silent, GateOutcome::Drop { .. }) {
            (self.on_drop)(&silent);
            return Ok(Transcript {
                text: String::new(),
                dropped: true,
            });
        }
        let _one_at_a_time = lock(&self.decode_gate);
        if !self.is_serving(model_id) {
            self.start(model_id)?;
        }

        let (mut link, generation) = {
            let mut core = self.core();
            let now = self.services.clock.now();
            let serving = core.phase == Phase::Ready;
            let taken = core
                .running
                .as_mut()
                .filter(|r| serving && r.model_id == model_id)
                .and_then(|r| r.link.take());
            let Some(link) = taken else {
                return Err("the sidecar is not ready".into());
            };
            core.decoding = true;
            core.last_used = now;
            (link, core.generation)
        };

        let result = link.exchange(&frame, self.config.decode_timeout);

        let reply = {
            let mut core = self.core();
            core.decoding = false;
            core.last_used = self.services.clock.now();
            match result {
                Ok(reply) => {
                    if core.generation != generation {
                        // `stop()` or a model switch ran during the decode; the link was not
                        // restored, and the reply belongs to a recognizer that no longer runs.
                        return Err("the speech recognizer was stopped".to_string());
                    }
                    if let Some(running) = core.running.as_mut() {
                        running.link = Some(link);
                    }
                    reply
                }
                Err(error) => {
                    let message = format!("the sidecar failed to decode: {error}");
                    if core.generation == generation {
                        Self::fail_locked(&mut core, message.clone());
                    }
                    return Err(message);
                }
            }
        };

        let decoded = engine
            .parse_reply(&reply)
            .map_err(|error| error.to_string())?;
        let outcome = engine.gate(samples, &decoded);
        if matches!(outcome, GateOutcome::Drop { .. }) {
            (self.on_drop)(&outcome);
            return Ok(Transcript {
                text: String::new(),
                dropped: true,
            });
        }
        Ok(Transcript {
            text: decoded.text.trim().to_string(),
            dropped: false,
        })
    }
}

fn exit_message(process: &mut SidecarProcess) -> String {
    let code = process
        .exit_code()
        .map_or_else(|| "an unknown status".to_string(), |code| code.to_string());
    format!("exited with {code}{}", stderr_suffix(process))
}

/// `: <last stderr lines>`, or nothing when the sidecar said nothing.
fn stderr_suffix(process: &SidecarProcess) -> String {
    let tail = process.stderr_tail();
    let tail = tail.trim();
    if tail.is_empty() {
        String::new()
    } else {
        format!(": {tail}")
    }
}

#[cfg(test)]
mod integration;
#[cfg(test)]
mod tests;

impl crate::dictation::events::Transcriber for SttService {
    fn transcribe(
        &self,
        model_id: &str,
        samples: &[f32],
    ) -> Result<crate::dictation::events::TranscriptOut, String> {
        SttService::transcribe(self, model_id, samples).map(|transcript| {
            crate::dictation::events::TranscriptOut {
                text: transcript.text,
                dropped: transcript.dropped,
            }
        })
    }

    fn model_installed(&self, model_id: &str) -> bool {
        self.model_ready(model_id)
    }
}
