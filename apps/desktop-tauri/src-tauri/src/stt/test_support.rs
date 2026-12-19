//! Fakes shared by the tests of the speech-to-text service: a process spawner and its children, a
//! process inspector, a websocket connector with a script, an HTTP source, a clock, and a harness
//! that wires them into a real [`SttService`] over a scratch directory. Nothing here touches the
//! network, a real process or a real model.

use std::collections::{HashMap, VecDeque};
use std::fs;
use std::io::{self, Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use bzip2::write::BzEncoder;
use bzip2::Compression;
use serde_json::json;
use sha2::{Digest, Sha256};
use tar::{Builder, EntryType, Header};

use super::catalog::{Catalog, ModelEntry};
use super::download::{DiskSpace, HttpBody, HttpSource, Syncer};
use super::engine::{LinkConnector, SidecarLink};
use super::manifest::{RuntimeSpec, RuntimeTarget};
use super::process::{Child, ProcessInspector, SpawnSpec, Spawner};
use super::service::{Clock, Killer, ServiceConfig, Services, SttService};
use super::{SttError, SttPaths, SttResult};

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------------------------------------------------------------------------------------------
// Scratch directory, polling.
// ---------------------------------------------------------------------------------------------

pub struct TempDir(PathBuf);

impl TempDir {
    pub fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("rumik-stt-service-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create scratch dir");
        Self(dir)
    }

    pub fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Polls `condition` for up to ten seconds of real time (threads, not the fake clock).
pub fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

// ---------------------------------------------------------------------------------------------
// Clock.
// ---------------------------------------------------------------------------------------------

/// Time that only moves when told to, or when the service sleeps.
pub struct FakeClock {
    base: Instant,
    offset: Mutex<Duration>,
    sleeps: Mutex<Vec<Duration>>,
    on_sleep: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl FakeClock {
    pub fn new() -> Self {
        Self {
            base: Instant::now(),
            offset: Mutex::new(Duration::ZERO),
            sleeps: Mutex::new(Vec::new()),
            on_sleep: Mutex::new(None),
        }
    }

    pub fn advance(&self, by: Duration) {
        *lock(&self.offset) += by;
    }

    pub fn elapsed(&self) -> Duration {
        *lock(&self.offset)
    }

    pub fn sleeps(&self) -> Vec<Duration> {
        lock(&self.sleeps).clone()
    }

    /// Runs `hook` inside every sleep (before time moves).
    pub fn on_sleep(&self, hook: Arc<dyn Fn() + Send + Sync>) {
        *lock(&self.on_sleep) = Some(hook);
    }
}

impl Clock for FakeClock {
    fn now(&self) -> Instant {
        self.base + *lock(&self.offset)
    }

    fn sleep(&self, duration: Duration) {
        let hook = lock(&self.on_sleep).clone();
        if let Some(hook) = hook {
            hook();
        }
        lock(&self.sleeps).push(duration);
        self.advance(duration);
    }
}

// ---------------------------------------------------------------------------------------------
// Processes.
// ---------------------------------------------------------------------------------------------

/// What a fake child shares with the test that watches it.
pub struct ChildState {
    pub kills: AtomicUsize,
    exit: Mutex<Option<i32>>,
    polls: AtomicUsize,
    die_after_polls: Option<(usize, i32)>,
    stderr: Mutex<String>,
}

impl ChildState {
    /// The child ends by itself, as a crashing sidecar would.
    pub fn exit(&self, code: i32, stderr: &str) {
        *lock(&self.stderr) = stderr.to_string();
        *lock(&self.exit) = Some(code);
    }

    pub fn kills(&self) -> usize {
        self.kills.load(Ordering::SeqCst)
    }
}

struct FakeChild {
    pid: u32,
    state: Arc<ChildState>,
}

impl Child for FakeChild {
    fn id(&self) -> u32 {
        self.pid
    }

    fn try_wait(&mut self) -> io::Result<Option<i32>> {
        let polls = self.state.polls.fetch_add(1, Ordering::SeqCst) + 1;
        if let Some((after, code)) = self.state.die_after_polls {
            if polls > after {
                let mut exit = lock(&self.state.exit);
                exit.get_or_insert(code);
            }
        }
        Ok(*lock(&self.state.exit))
    }

    fn kill_tree(&mut self) {
        self.state.kills.fetch_add(1, Ordering::SeqCst);
        lock(&self.state.exit).get_or_insert(-1);
    }

    fn stderr_tail(&self) -> String {
        lock(&self.state.stderr).clone()
    }
}

pub const FIRST_PID: u32 = 4242;

#[derive(Default)]
pub struct FakeSpawner {
    spawns: AtomicUsize,
    fail: AtomicBool,
    specs: Mutex<Vec<SpawnSpec>>,
    children: Mutex<Vec<Arc<ChildState>>>,
    /// Applied to children spawned from now on: (live polls, exit code, stderr).
    doom: Mutex<Option<(usize, i32, String)>>,
}

impl FakeSpawner {
    pub fn spawns(&self) -> usize {
        self.spawns.load(Ordering::SeqCst)
    }

    pub fn spec(&self, index: usize) -> SpawnSpec {
        lock(&self.specs)[index].clone()
    }

    pub fn child(&self, index: usize) -> Arc<ChildState> {
        Arc::clone(&lock(&self.children)[index])
    }

    pub fn fail_spawns(&self) {
        self.fail.store(true, Ordering::SeqCst);
    }

    /// The next children stay alive for `polls` checks, then exit with `code`.
    pub fn doom_next(&self, polls: usize, code: i32, stderr: &str) {
        *lock(&self.doom) = Some((polls, code, stderr.to_string()));
    }
}

impl Spawner for FakeSpawner {
    fn spawn(&self, spec: &SpawnSpec) -> SttResult<Box<dyn Child>> {
        self.spawns.fetch_add(1, Ordering::SeqCst);
        lock(&self.specs).push(spec.clone());
        if self.fail.load(Ordering::SeqCst) {
            return Err(SttError::Sidecar("injected spawn failure".into()));
        }
        let doom = lock(&self.doom).clone();
        let state = Arc::new(ChildState {
            kills: AtomicUsize::new(0),
            exit: Mutex::new(None),
            polls: AtomicUsize::new(0),
            die_after_polls: doom.as_ref().map(|(polls, code, _)| (*polls, *code)),
            stderr: Mutex::new(doom.map(|(_, _, text)| text).unwrap_or_default()),
        });
        let mut children = lock(&self.children);
        children.push(Arc::clone(&state));
        Ok(Box::new(FakeChild {
            pid: FIRST_PID + (children.len() as u32 - 1),
            state,
        }))
    }
}

#[derive(Clone)]
pub struct FakeProc {
    pub alive: bool,
    pub ticks: Option<u64>,
    pub exe: Option<PathBuf>,
}

/// Start time 777 for every pid it does not know, as a real system always has one for a live
/// child. A pid registered with [`FakeInspector::set`] answers as given.
pub struct FakeInspector {
    procs: Mutex<HashMap<u32, FakeProc>>,
}

pub const START_TICKS: u64 = 777;

impl FakeInspector {
    pub fn new() -> Self {
        Self {
            procs: Mutex::new(HashMap::new()),
        }
    }

    pub fn set(&self, pid: u32, proc: FakeProc) {
        lock(&self.procs).insert(pid, proc);
    }
}

impl ProcessInspector for FakeInspector {
    fn start_ticks(&self, pid: u32) -> Option<u64> {
        match lock(&self.procs).get(&pid) {
            Some(proc) => proc.ticks,
            None => Some(START_TICKS),
        }
    }

    fn is_alive(&self, pid: u32) -> bool {
        lock(&self.procs).get(&pid).is_some_and(|p| p.alive)
    }

    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        lock(&self.procs).get(&pid).and_then(|p| p.exe.clone())
    }
}

// ---------------------------------------------------------------------------------------------
// The websocket link.
// ---------------------------------------------------------------------------------------------

pub const READY_REPLY: &str =
    r#"{"lang":"","text":"","tokens":[],"timestamps":[],"ys_log_probs":[]}"#;

/// One scripted answer of the fake link.
pub enum Step {
    Reply(String),
    Fail(String),
    /// Tells the test the exchange started, waits to be released, then answers.
    Block {
        started: Sender<()>,
        proceed: Receiver<()>,
        reply: String,
    },
}

#[derive(Default)]
pub struct LinkScript {
    steps: Mutex<VecDeque<Step>>,
    /// Answers every exchange the steps do not cover.
    default_reply: Mutex<Option<String>>,
    frames: Mutex<Vec<Vec<u8>>>,
    connects: AtomicUsize,
    connect_failures: AtomicUsize,
    connect_always_fails: AtomicBool,
    /// Runs inside every successful connect (a test uses it to spend fake time there).
    on_connect: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    /// The timeout each exchange was given.
    exchange_timeouts: Mutex<Vec<Duration>>,
}

impl LinkScript {
    pub fn on_connect(&self, hook: Arc<dyn Fn() + Send + Sync>) {
        *lock(&self.on_connect) = Some(hook);
    }

    pub fn exchange_timeouts(&self) -> Vec<Duration> {
        lock(&self.exchange_timeouts).clone()
    }

    pub fn push(&self, step: Step) {
        lock(&self.steps).push_back(step);
    }

    pub fn reply(&self, body: &str) {
        self.push(Step::Reply(body.to_string()));
    }

    pub fn set_default_reply(&self, body: &str) {
        *lock(&self.default_reply) = Some(body.to_string());
    }

    pub fn fail_first_connects(&self, count: usize) {
        self.connect_failures.store(count, Ordering::SeqCst);
    }

    pub fn never_connects(&self) {
        self.connect_always_fails.store(true, Ordering::SeqCst);
    }

    /// Undoes [`Self::never_connects`].
    pub fn connects_again(&self) {
        self.connect_always_fails.store(false, Ordering::SeqCst);
    }

    pub fn connects(&self) -> usize {
        self.connects.load(Ordering::SeqCst)
    }

    pub fn frames(&self) -> Vec<Vec<u8>> {
        lock(&self.frames).clone()
    }
}

pub struct FakeConnector {
    pub script: Arc<LinkScript>,
}

impl LinkConnector for FakeConnector {
    fn connect(&self, _port: u16, _timeout: Duration) -> SttResult<Box<dyn SidecarLink>> {
        self.script.connects.fetch_add(1, Ordering::SeqCst);
        if self.script.connect_always_fails.load(Ordering::SeqCst) {
            return Err(SttError::Sidecar("connection refused".into()));
        }
        let failing = self
            .script
            .connect_failures
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |n| n.checked_sub(1))
            .is_ok();
        if failing {
            return Err(SttError::Sidecar("connection refused".into()));
        }
        let hook = lock(&self.script.on_connect).clone();
        if let Some(hook) = hook {
            hook();
        }
        Ok(Box::new(FakeLink {
            script: Arc::clone(&self.script),
        }))
    }
}

struct FakeLink {
    script: Arc<LinkScript>,
}

impl SidecarLink for FakeLink {
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        lock(&self.script.exchange_timeouts).push(timeout);
        lock(&self.script.frames).push(frame.to_vec());
        let step = lock(&self.script.steps).pop_front();
        match step {
            Some(Step::Reply(body)) => Ok(body),
            Some(Step::Fail(reason)) => Err(SttError::Sidecar(reason)),
            Some(Step::Block {
                started,
                proceed,
                reply,
            }) => {
                let _ = started.send(());
                proceed
                    .recv_timeout(Duration::from_secs(10))
                    .map_err(|_| SttError::Sidecar("the test never released the decode".into()))?;
                Ok(reply)
            }
            None => match lock(&self.script.default_reply).clone() {
                Some(body) => Ok(body),
                None => Err(SttError::Sidecar("the fake link has no answer".into())),
            },
        }
    }
}

// ---------------------------------------------------------------------------------------------
// HTTP, disk, fsync.
// ---------------------------------------------------------------------------------------------

#[derive(Default)]
pub struct FakeSource {
    bodies: Mutex<HashMap<String, Vec<u8>>>,
    opens: AtomicUsize,
    urls: Mutex<Vec<String>>,
    observer: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl FakeSource {
    pub fn serve(&self, url: &str, body: Vec<u8>) {
        lock(&self.bodies).insert(url.to_string(), body);
    }

    pub fn opens(&self) -> usize {
        self.opens.load(Ordering::SeqCst)
    }

    pub fn urls(&self) -> Vec<String> {
        lock(&self.urls).clone()
    }

    /// Runs `hook` at the start of every `open` (it may block, to hold an install in flight).
    pub fn on_open(&self, hook: Arc<dyn Fn() + Send + Sync>) {
        *lock(&self.observer) = Some(hook);
    }
}

impl HttpSource for FakeSource {
    fn open(
        &self,
        url: &str,
        range_from: u64,
        _cancel: &crate::stt::download::CancelToken,
    ) -> SttResult<HttpBody> {
        self.opens.fetch_add(1, Ordering::SeqCst);
        lock(&self.urls).push(url.to_string());
        let hook = lock(&self.observer).clone();
        if let Some(hook) = hook {
            hook();
        }
        let data = lock(&self.bodies)
            .get(url)
            .cloned()
            .ok_or_else(|| SttError::Download("HTTP 404".into()))?;
        let start = (range_from as usize).min(data.len());
        let body = data[start..].to_vec();
        Ok(HttpBody {
            status_partial: range_from > 0,
            content_length: Some(body.len() as u64),
            body: Box::new(Cursor::new(body)),
        })
    }
}

pub struct FakeDisk;

impl DiskSpace for FakeDisk {
    fn available(&self, _path: &Path) -> io::Result<u64> {
        Ok(1 << 40)
    }
}

pub struct FakeSyncer;

impl Syncer for FakeSyncer {
    fn sync_file(&self, _path: &Path) -> io::Result<()> {
        Ok(())
    }

    fn sync_dir(&self, _path: &Path) -> io::Result<()> {
        Ok(())
    }
}

// ---------------------------------------------------------------------------------------------
// Catalog and runtime fixtures.
// ---------------------------------------------------------------------------------------------

pub const MODEL_ID: &str = "test-model";
pub const WHISPER_ID: &str = "whisper-test";
const REVISION: &str = "2bda32ec70b097a55adaa07d9a7173915b43cc78";
const ARCHIVE_ROOT: &str = "sherpa-test";

pub fn sha_hex(data: &[u8]) -> String {
    use std::fmt::Write as _;
    Sha256::digest(data)
        .iter()
        .fold(String::with_capacity(64), |mut out, b| {
            let _ = write!(out, "{b:02x}");
            out
        })
}

pub fn pattern(len: usize, seed: u8) -> Vec<u8> {
    (0..len)
        .map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed))
        .collect()
}

fn raw_header(path: &str, kind: EntryType, size: u64, mode: u32) -> Header {
    let mut header = Header::new_gnu();
    header.as_old_mut().name[..path.len()].copy_from_slice(path.as_bytes());
    header.set_entry_type(kind);
    header.set_size(size);
    header.set_mode(mode);
    header.set_cksum();
    header
}

fn runtime_archive() -> Vec<u8> {
    let mut builder = Builder::new(Vec::new());
    for dir in [
        ARCHIVE_ROOT.to_string(),
        format!("{ARCHIVE_ROOT}/bin"),
        format!("{ARCHIVE_ROOT}/lib"),
    ] {
        let header = raw_header(&dir, EntryType::Directory, 0, 0o755);
        builder.append(&header, io::empty()).expect("append dir");
    }
    for (path, data) in [
        (format!("{ARCHIVE_ROOT}/bin/server"), &b"#!/bin/true\n"[..]),
        (format!("{ARCHIVE_ROOT}/lib/libx.so"), &b"lib"[..]),
    ] {
        let header = raw_header(&path, EntryType::Regular, data.len() as u64, 0o644);
        builder.append(&header, data).expect("append file");
    }
    let tar = builder.into_inner().expect("finish tar");
    let mut encoder = BzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&tar).expect("compress");
    encoder.finish().expect("finish bz2")
}

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

/// A tiny model that the nemo engine accepts, a model whose adapter is not implemented, and a
/// runtime archive whose digest matches the spec.
pub struct Fixture {
    pub entry: ModelEntry,
    pub whisper: ModelEntry,
    pub contents: Vec<(String, Vec<u8>)>,
    pub runtime: RuntimeSpec,
    pub archive: Vec<u8>,
}

impl Fixture {
    pub fn new() -> Self {
        let contents = vec![
            ("encoder.int8.onnx".to_string(), pattern(3_000, 1)),
            ("decoder.int8.onnx".to_string(), pattern(2_000, 2)),
            ("joiner.int8.onnx".to_string(), pattern(1_000, 3)),
            ("tokens.txt".to_string(), pattern(100, 4)),
        ];
        let files: Vec<_> = contents
            .iter()
            .map(|(name, data)| {
                json!({ "file": name, "bytes": data.len(), "sha256": sha_hex(data) })
            })
            .collect();
        let entry = |id: &str, adapter: &str, files: Vec<serde_json::Value>| -> ModelEntry {
            serde_json::from_value(json!({
                "id": id,
                "display_name": format!("Model {id}"),
                "adapter": adapter,
                "task": "asr",
                "license": "MIT",
                "languages": ["en"],
                "source": { "repository": "someone/test-model", "revision": REVISION },
                "files": files,
            }))
            .expect("fixture entry")
        };
        let whisper_data = pattern(500, 9);
        let whisper = entry(
            WHISPER_ID,
            "sherpa_whisper",
            vec![json!({
                "file": "model.onnx",
                "bytes": whisper_data.len(),
                "sha256": sha_hex(&whisper_data),
            })],
        );
        let archive = runtime_archive();
        let runtime = RuntimeSpec {
            version: "vtest",
            target: RuntimeTarget::LinuxX64,
            archive_name: "sherpa-test.tar.bz2",
            url: "https://example.test/sherpa-test.tar.bz2",
            bytes: archive.len() as u64,
            sha256: leak(sha_hex(&archive)),
            archive_root: ARCHIVE_ROOT,
            binary_relative: "bin/server",
        };
        Self {
            entry: entry(MODEL_ID, "sherpa_nemo_transducer", files),
            whisper,
            contents,
            runtime,
            archive,
        }
    }

    pub fn catalog(&self) -> Catalog {
        Catalog::from_entries(vec![self.entry.clone(), self.whisper.clone()])
    }
}

// ---------------------------------------------------------------------------------------------
// The harness.
// ---------------------------------------------------------------------------------------------

pub type PrepareHook = Box<dyn FnOnce(&SttPaths, &Fixture)>;

pub type DropHook = Box<dyn Fn(&super::wire::GateOutcome) + Send + Sync>;

pub struct Options {
    pub runtime: bool,
    pub drop_hook: Option<DropHook>,
    /// Runs before the service is built, to leave a state on disk for its constructor to find.
    pub prepare: Option<PrepareHook>,
    /// Replaces the syncer that never fails.
    pub syncer: Option<Arc<dyn Syncer>>,
}

impl Default for Options {
    fn default() -> Self {
        Self {
            runtime: true,
            drop_hook: None,
            prepare: None,
            syncer: None,
        }
    }
}

/// Short fake-time limits, so a timeout costs microseconds.
pub fn test_config() -> ServiceConfig {
    ServiceConfig {
        readiness_timeout: Duration::from_secs(5),
        probe_interval: Duration::from_millis(100),
        decode_timeout: Duration::from_secs(2),
        idle_after: Duration::from_secs(10 * 60),
        threads: 2,
    }
}

pub struct Harness {
    pub _dir: TempDir,
    pub paths: SttPaths,
    pub fixture: Fixture,
    pub spawner: Arc<FakeSpawner>,
    pub inspector: Arc<FakeInspector>,
    pub script: Arc<LinkScript>,
    pub source: Arc<FakeSource>,
    pub clock: Arc<FakeClock>,
    pub killed: Arc<Mutex<Vec<u32>>>,
    pub service: Arc<SttService>,
}

impl Harness {
    /// Nothing installed yet.
    pub fn new() -> Self {
        Self::with(Options::default())
    }

    /// The runtime and the model are on disk.
    pub fn installed() -> Self {
        let harness = Self::new();
        harness.put_runtime();
        harness.put_model();
        harness
    }

    pub fn with(options: Options) -> Self {
        let dir = TempDir::new();
        let paths = SttPaths::new(dir.path().join("data"));
        let fixture = Fixture::new();
        if let Some(prepare) = options.prepare {
            prepare(&paths, &fixture);
        }
        let spawner = Arc::new(FakeSpawner::default());
        let inspector = Arc::new(FakeInspector::new());
        let script = Arc::new(LinkScript::default());
        let source = Arc::new(FakeSource::default());
        let clock = Arc::new(FakeClock::new());
        let killed = Arc::new(Mutex::new(Vec::new()));
        let record = Arc::clone(&killed);
        let killer: Killer = Arc::new(move |pid| lock(&record).push(pid));
        let services = Services {
            spawner: spawner.clone(),
            inspector: inspector.clone(),
            connector: Arc::new(FakeConnector {
                script: Arc::clone(&script),
            }),
            source: source.clone(),
            disk: Arc::new(FakeDisk),
            syncer: options.syncer.unwrap_or_else(|| Arc::new(FakeSyncer)),
            clock: clock.clone(),
            killer,
        };
        let mut service = SttService::new(
            paths.clone(),
            fixture.catalog(),
            vec!["problem entry: bad".to_string()],
            options.runtime.then_some(fixture.runtime),
            services,
            test_config(),
        );
        if let Some(hook) = options.drop_hook {
            service.set_drop_hook(hook);
        }
        Self {
            _dir: dir,
            paths,
            fixture,
            spawner,
            inspector,
            script,
            source,
            clock,
            killed,
            service: Arc::new(service),
        }
    }

    pub fn runtime_dir(&self) -> PathBuf {
        self.paths.runtime_dir(self.fixture.runtime.version)
    }

    pub fn put_runtime(&self) {
        let binary = self.fixture.runtime.binary_path(&self.runtime_dir());
        fs::create_dir_all(binary.parent().expect("binary parent")).expect("create bin");
        fs::write(&binary, b"#!/bin/true\n").expect("write binary");
    }

    pub fn put_model(&self) {
        let dir = self.paths.model_dir(MODEL_ID).expect("model dir");
        fs::create_dir_all(&dir).expect("create model dir");
        for (name, data) in &self.fixture.contents {
            fs::write(dir.join(name), data).expect("write model file");
        }
    }

    /// Makes the downloads of the fixture's runtime and model succeed.
    pub fn serve_downloads(&self) {
        self.source
            .serve(self.fixture.runtime.url, self.fixture.archive.clone());
        for (name, data) in &self.fixture.contents {
            let file = self
                .fixture
                .entry
                .files
                .iter()
                .find(|f| &f.file == name)
                .expect("fixture file");
            self.source
                .serve(&self.fixture.entry.file_url(file), data.clone());
        }
    }

    /// Starts the sidecar with one scripted readiness answer.
    pub fn start_ready(&self) {
        self.script.reply(READY_REPLY);
        self.service.start(MODEL_ID).expect("start");
    }
}
