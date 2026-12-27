use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use super::*;
use crate::stt::download::FsSyncer;

// ---------------------------------------------------------------------------------------------
// Helpers.
// ---------------------------------------------------------------------------------------------

struct TempDir(PathBuf);

impl TempDir {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("rumik-stt-process-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn join(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Records every call and fails the chosen one.
#[derive(Default)]
struct FakeSyncer {
    fail_file: bool,
    fail_dir: bool,
    calls: Mutex<Vec<&'static str>>,
}

impl FakeSyncer {
    fn calls(&self) -> Vec<&'static str> {
        self.calls.lock().unwrap().clone()
    }
}

impl Syncer for FakeSyncer {
    fn sync_file(&self, _path: &Path) -> io::Result<()> {
        self.calls.lock().unwrap().push("file");
        if self.fail_file {
            return Err(io::Error::other("injected sync_file failure"));
        }
        Ok(())
    }

    fn sync_dir(&self, _path: &Path) -> io::Result<()> {
        self.calls.lock().unwrap().push("dir");
        if self.fail_dir {
            return Err(io::Error::other("injected sync_dir failure"));
        }
        Ok(())
    }
}

const FAKE_PID: u32 = 4242;

#[derive(Default)]
struct FakeChildState {
    kills: AtomicUsize,
}

struct FakeChild {
    state: Arc<FakeChildState>,
    exited: bool,
}

impl Child for FakeChild {
    fn id(&self) -> u32 {
        FAKE_PID
    }

    fn try_wait(&mut self) -> io::Result<Option<i32>> {
        Ok(self.exited.then_some(0))
    }

    fn kill_tree(&mut self) {
        self.state.kills.fetch_add(1, Ordering::SeqCst);
        self.exited = true;
    }

    fn stderr_tail(&self) -> String {
        "fake stderr".into()
    }

    fn take_pipes(&mut self) -> Option<Pipes> {
        None
    }
}

#[derive(Default)]
struct FakeSpawner {
    fail: bool,
    state: Arc<FakeChildState>,
    specs: Mutex<Vec<SpawnSpec>>,
}

impl Spawner for FakeSpawner {
    fn spawn(&self, spec: &SpawnSpec) -> SttResult<Box<dyn Child>> {
        self.specs.lock().unwrap().push(spec.clone());
        if self.fail {
            return Err(SttError::Sidecar("injected spawn failure".into()));
        }
        Ok(Box::new(FakeChild {
            state: Arc::clone(&self.state),
            exited: false,
        }))
    }
}

#[derive(Clone)]
struct FakeProc {
    alive: bool,
    ticks: Option<u64>,
    exe: Option<PathBuf>,
}

#[derive(Default)]
struct FakeInspector {
    procs: HashMap<u32, FakeProc>,
}

impl FakeInspector {
    fn with(pid: u32, alive: bool, ticks: Option<u64>, exe: Option<&str>) -> Self {
        let mut procs = HashMap::new();
        procs.insert(
            pid,
            FakeProc {
                alive,
                ticks,
                exe: exe.map(PathBuf::from),
            },
        );
        Self { procs }
    }
}

impl ProcessInspector for FakeInspector {
    fn start_ticks(&self, pid: u32) -> Option<u64> {
        self.procs.get(&pid).and_then(|p| p.ticks)
    }

    fn is_alive(&self, pid: u32) -> bool {
        self.procs.get(&pid).is_some_and(|p| p.alive)
    }

    fn exe_path(&self, pid: u32) -> Option<PathBuf> {
        self.procs.get(&pid).and_then(|p| p.exe.clone())
    }
}

fn spec() -> SpawnSpec {
    SpawnSpec {
        binary: PathBuf::from("/runtime/bin/desktop-tauri"),
        args: vec![OsString::from("--stt-worker")],
        env: vec![],
        cwd: PathBuf::from("/runtime"),
    }
}

fn record(pid: u32, ticks: u64, binary: &str) -> PidRecord {
    PidRecord {
        pid,
        started_at_ticks: ticks,
        binary_path: binary.into(),
    }
}

// ---------------------------------------------------------------------------------------------
// SidecarProcess with fakes.
// ---------------------------------------------------------------------------------------------

#[test]
fn launch_writes_the_record_with_the_childs_start_ticks() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(777), None);
    let syncer = FakeSyncer::default();

    let mut sidecar =
        SidecarProcess::launch(&spawner, &inspector, &syncer, &spec(), &path).unwrap();

    assert_eq!(sidecar.pid(), FAKE_PID);
    assert!(sidecar.is_running());
    assert_eq!(sidecar.stderr_tail(), "fake stderr");
    assert_eq!(
        read_record(&path),
        Some(record(FAKE_PID, 777, "/runtime/bin/desktop-tauri"))
    );
    assert_eq!(syncer.calls(), ["file", "dir"]);
    assert_eq!(spawner.specs.lock().unwrap().len(), 1);
}

#[test]
fn the_record_uses_the_documented_camel_case_keys() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    write_record(&path, &record(7, 99, "/bin/x"), &FakeSyncer::default()).unwrap();
    let value: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
    assert_eq!(
        value,
        serde_json::json!({ "pid": 7, "startedAtTicks": 99, "binaryPath": "/bin/x" })
    );
}

#[test]
fn stop_kills_once_removes_the_record_and_is_idempotent() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);
    let mut sidecar =
        SidecarProcess::launch(&spawner, &inspector, &FakeSyncer::default(), &spec(), &path)
            .unwrap();

    sidecar.stop();
    sidecar.stop();

    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 1);
    assert!(!path.exists());
    assert!(!sidecar.is_running());
    drop(sidecar);
    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 1);
}

#[test]
fn drop_kills_the_tree_and_removes_the_record() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);
    let sidecar =
        SidecarProcess::launch(&spawner, &inspector, &FakeSyncer::default(), &spec(), &path)
            .unwrap();
    assert!(path.exists());

    drop(sidecar);

    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 1);
    assert!(!path.exists());
}

#[test]
fn a_panic_still_kills_the_tree() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);
    let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _sidecar =
            SidecarProcess::launch(&spawner, &inspector, &FakeSyncer::default(), &spec(), &path)
                .unwrap();
        panic!("boom");
    }));
    assert!(outcome.is_err());
    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 1);
    assert!(!path.exists());
}

#[test]
fn stop_leaves_the_record_of_a_newer_sidecar_alone() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);
    let mut sidecar =
        SidecarProcess::launch(&spawner, &inspector, &FakeSyncer::default(), &spec(), &path)
            .unwrap();
    let newer = record(FAKE_PID + 1, 5, "/bin/newer");
    write_record(&path, &newer, &FakeSyncer::default()).unwrap();

    sidecar.stop();

    assert_eq!(read_record(&path), Some(newer));
}

#[test]
fn a_failed_record_write_does_not_fail_the_launch() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);
    let syncer = FakeSyncer {
        fail_file: true,
        ..FakeSyncer::default()
    };

    let mut sidecar =
        SidecarProcess::launch_with(&spawner, &inspector, &syncer, &spec(), &path, false).unwrap();

    assert!(sidecar.is_running());
    assert!(!path.exists());
    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 0);
}

#[test]
fn an_unreadable_start_time_does_not_fail_the_launch_and_writes_no_record() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let inspector = FakeInspector::default();

    let mut sidecar = SidecarProcess::launch_with(
        &spawner,
        &inspector,
        &FakeSyncer::default(),
        &spec(),
        &path,
        false,
    )
    .unwrap();

    assert!(sidecar.is_running());
    assert!(!path.exists());
}

/// The two ways a record can be missing after a spawn.
enum RecordFailure {
    UnreadableStartTime,
    FailedWrite,
}

/// Launches with the given policy and one failure injected; returns the result, the spawner (for
/// its kill count) and the record path.
fn launch_failing(
    require_record: bool,
    failure: RecordFailure,
    dir: &TempDir,
) -> (SttResult<SidecarProcess>, FakeSpawner, PathBuf) {
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let (inspector, syncer) = match failure {
        RecordFailure::UnreadableStartTime => (FakeInspector::default(), FakeSyncer::default()),
        RecordFailure::FailedWrite => (
            FakeInspector::with(FAKE_PID, true, Some(1), None),
            FakeSyncer {
                fail_file: true,
                ..FakeSyncer::default()
            },
        ),
    };
    let result = SidecarProcess::launch_with(
        &spawner,
        &inspector,
        &syncer,
        &spec(),
        &path,
        require_record,
    );
    (result, spawner, path)
}

#[test]
fn a_required_record_that_cannot_be_written_kills_the_tree_and_fails_the_launch() {
    for failure in [
        RecordFailure::UnreadableStartTime,
        RecordFailure::FailedWrite,
    ] {
        let dir = TempDir::new();
        let (result, spawner, path) = launch_failing(true, failure, &dir);

        match result {
            Err(SttError::Sidecar(message)) => {
                assert!(message.contains("pid record"), "{message}");
            }
            _ => panic!("expected a sidecar error"),
        }
        assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 1);
        assert!(!path.exists());
    }
}

#[test]
fn a_required_record_removes_a_stale_record_of_the_same_pid_it_could_not_replace() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    write_record(
        &path,
        &record(FAKE_PID, 5, "/old/binary"),
        &FakeSyncer::default(),
    )
    .unwrap();

    let result = SidecarProcess::launch_with(
        &FakeSpawner::default(),
        &FakeInspector::default(),
        &FakeSyncer::default(),
        &spec(),
        &path,
        true,
    );

    assert!(result.is_err());
    assert!(!path.exists());
}

#[test]
fn an_optional_record_that_cannot_be_written_keeps_the_sidecar_running() {
    for failure in [
        RecordFailure::UnreadableStartTime,
        RecordFailure::FailedWrite,
    ] {
        let dir = TempDir::new();
        let (result, spawner, path) = launch_failing(false, failure, &dir);

        let mut sidecar = result.unwrap();
        assert!(sidecar.is_running());
        assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 0);
        assert!(!path.exists());
    }
}

#[test]
fn a_required_record_that_is_written_keeps_the_sidecar_running() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner::default();
    let mut sidecar = SidecarProcess::launch_with(
        &spawner,
        &FakeInspector::with(FAKE_PID, true, Some(9), None),
        &FakeSyncer::default(),
        &spec(),
        &path,
        true,
    )
    .unwrap();

    assert!(sidecar.is_running());
    assert!(path.exists());
    assert_eq!(spawner.state.kills.load(Ordering::SeqCst), 0);
}

#[test]
fn a_failed_spawn_leaves_no_record() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let spawner = FakeSpawner {
        fail: true,
        ..FakeSpawner::default()
    };
    let inspector = FakeInspector::with(FAKE_PID, true, Some(1), None);

    let result =
        SidecarProcess::launch(&spawner, &inspector, &FakeSyncer::default(), &spec(), &path);

    assert!(matches!(result, Err(SttError::Sidecar(_))));
    assert!(!path.exists());
}

// ---------------------------------------------------------------------------------------------
// The record file.
// ---------------------------------------------------------------------------------------------

#[test]
fn a_missing_or_corrupt_record_reads_as_none() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    assert_eq!(read_record(&path), None);
    for garbage in [
        "",
        "not json",
        "{\"pid\":1}",
        "{\"pid\":-1,\"startedAtTicks\":1,\"binaryPath\":\"x\"}",
    ] {
        fs::write(&path, garbage).unwrap();
        assert_eq!(read_record(&path), None, "{garbage:?}");
    }
}

#[test]
fn write_record_replaces_the_previous_record() {
    let dir = TempDir::new();
    let path = dir.join("nested").join("stt-pid.json");
    write_record(&path, &record(1, 1, "/a"), &FakeSyncer::default()).unwrap();
    write_record(&path, &record(2, 2, "/b"), &FakeSyncer::default()).unwrap();
    assert_eq!(read_record(&path), Some(record(2, 2, "/b")));
    assert!(!temp_path(&path).exists());
}

#[test]
fn a_failed_file_sync_leaves_the_previous_record_untouched() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let old = record(1, 1, "/old");
    write_record(&path, &old, &FakeSyncer::default()).unwrap();
    let syncer = FakeSyncer {
        fail_file: true,
        ..FakeSyncer::default()
    };

    assert!(write_record(&path, &record(2, 2, "/new"), &syncer).is_err());

    assert_eq!(read_record(&path), Some(old));
    assert!(!temp_path(&path).exists());
}

#[test]
fn a_failed_rename_leaves_the_previous_state_untouched() {
    let dir = TempDir::new();
    // A non-empty directory where the record should go makes the rename fail.
    let path = dir.join("stt-pid.json");
    fs::create_dir_all(path.join("keep")).unwrap();

    assert!(write_record(&path, &record(2, 2, "/new"), &FakeSyncer::default()).is_err());

    assert!(path.join("keep").is_dir());
    assert!(!temp_path(&path).exists());
}

#[test]
fn a_failed_directory_sync_restores_the_previous_record() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let old = record(1, 1, "/old");
    write_record(&path, &old, &FakeSyncer::default()).unwrap();
    let syncer = FakeSyncer {
        fail_dir: true,
        ..FakeSyncer::default()
    };

    assert!(write_record(&path, &record(2, 2, "/new"), &syncer).is_err());

    assert_eq!(read_record(&path), Some(old));
    assert!(!temp_path(&path).exists());
}

#[test]
fn a_failed_directory_sync_with_no_previous_record_leaves_none() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    let syncer = FakeSyncer {
        fail_dir: true,
        ..FakeSyncer::default()
    };

    assert!(write_record(&path, &record(2, 2, "/new"), &syncer).is_err());

    assert!(!path.exists());
}

#[test]
fn remove_record_honours_only_if_pid() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    assert!(!remove_record(&path, None).unwrap());
    write_record(&path, &record(5, 1, "/a"), &FakeSyncer::default()).unwrap();
    assert!(!remove_record(&path, Some(6)).unwrap());
    assert!(path.exists());
    assert!(remove_record(&path, Some(5)).unwrap());
    assert!(!path.exists());
}

// ---------------------------------------------------------------------------------------------
// reap_orphan with fakes.
// ---------------------------------------------------------------------------------------------

/// Runs the reaper and returns the outcome and the pids the killer received.
fn reap(path: &Path, inspector: &FakeInspector) -> (ReapOutcome, Vec<u32>) {
    let killed = Mutex::new(Vec::new());
    let outcome = reap_orphan(path, inspector, &|pid| killed.lock().unwrap().push(pid));
    (outcome, killed.into_inner().unwrap())
}

fn seed(dir: &TempDir, rec: &PidRecord) -> PathBuf {
    let path = dir.join("stt-pid.json");
    write_record(&path, rec, &FakeSyncer::default()).unwrap();
    path
}

const BIN: &str = "/runtime/bin/desktop-tauri";

#[test]
fn no_record_means_nothing_to_reap() {
    let dir = TempDir::new();
    let (outcome, killed) = reap(&dir.join("stt-pid.json"), &FakeInspector::default());
    assert_eq!(outcome, ReapOutcome::NoRecord);
    assert!(killed.is_empty());
}

#[test]
fn a_corrupt_record_is_ignored_and_removed() {
    let dir = TempDir::new();
    let path = dir.join("stt-pid.json");
    fs::write(&path, "{ not json").unwrap();
    let (outcome, killed) = reap(&path, &FakeInspector::default());
    assert_eq!(outcome, ReapOutcome::NoRecord);
    assert!(killed.is_empty());
    assert!(!path.exists());
}

#[test]
fn a_dead_pid_only_removes_the_record() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, false, Some(10), Some(BIN));
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::StaleRecord);
    assert!(killed.is_empty());
    assert!(!path.exists());
}

#[test]
fn a_recycled_pid_with_a_different_start_time_is_not_killed() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, true, Some(11), Some(BIN));
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::StaleRecord);
    assert!(killed.is_empty());
    assert!(!path.exists());
}

#[test]
fn the_same_start_time_with_a_different_program_is_not_killed() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, true, Some(10), Some("/usr/bin/firefox"));
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::StaleRecord);
    assert!(killed.is_empty());
    assert!(!path.exists());
}

#[test]
fn an_alive_pid_whose_start_time_cannot_be_read_is_not_killed() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, true, None, Some(BIN));
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::StaleRecord);
    assert!(killed.is_empty());
}

#[test]
fn a_matching_process_is_killed_and_the_record_removed() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, true, Some(10), Some(BIN));
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::Reaped { pid: 900_001 });
    assert_eq!(killed, vec![900_001]);
    assert!(!path.exists());
}

#[test]
fn when_the_platform_cannot_name_the_program_the_start_time_decides() {
    let dir = TempDir::new();
    let path = seed(&dir, &record(900_001, 10, BIN));
    let inspector = FakeInspector::with(900_001, true, Some(10), None);
    let (outcome, killed) = reap(&path, &inspector);
    assert_eq!(outcome, ReapOutcome::Reaped { pid: 900_001 });
    assert_eq!(killed, vec![900_001]);
}

#[test]
fn pids_that_must_never_be_signalled_are_refused() {
    for pid in [0, 1, std::process::id()] {
        let dir = TempDir::new();
        let path = seed(&dir, &record(pid, 10, BIN));
        let inspector = FakeInspector::with(pid, true, Some(10), Some(BIN));
        let (outcome, killed) = reap(&path, &inspector);
        assert_eq!(outcome, ReapOutcome::StaleRecord, "pid {pid}");
        assert!(killed.is_empty(), "pid {pid}");
        assert!(!path.exists());
    }
}

// ---------------------------------------------------------------------------------------------
// Linux inspector.
// ---------------------------------------------------------------------------------------------

#[cfg(target_os = "linux")]
mod linux_inspector {
    use super::*;

    #[test]
    fn the_stat_parser_counts_fields_after_the_last_parenthesis() {
        // Field 22 (starttime) is 4242; the command name holds a space and a parenthesis.
        let line = "123 (a b) c) S 1 123 123 0 -1 4194560 100 0 0 0 1 2 0 0 20 0 1 0 4242 1000 50 \
                    18446744073709551615 0 0 0 0 0 0 0 0 0 0 0 0 17 0 0 0 0 0 0";
        let stat = linux::parse_stat(line).unwrap();
        assert_eq!(stat.state, 'S');
        assert_eq!(stat.start_ticks, 4242);
    }

    #[test]
    fn the_stat_parser_handles_a_plain_name_and_rejects_short_input() {
        let line = "9 (sleep) Z 1 9 9 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 77 0 0";
        let stat = linux::parse_stat(line).unwrap();
        assert_eq!((stat.state, stat.start_ticks), ('Z', 77));
        assert_eq!(linux::parse_stat("9 (sleep) S 1 2 3"), None);
        assert_eq!(linux::parse_stat("no parenthesis at all"), None);
    }

    #[test]
    fn the_current_process_has_a_stable_start_time_and_a_program() {
        let me = std::process::id();
        let first = SystemInspector.start_ticks(me);
        assert!(first.is_some());
        assert_eq!(first, SystemInspector.start_ticks(me));
        assert!(SystemInspector.is_alive(me));
        let exe = SystemInspector.exe_path(me).unwrap();
        assert_eq!(
            fs::canonicalize(exe).unwrap(),
            fs::canonicalize(std::env::current_exe().unwrap()).unwrap()
        );
    }
}

// ---------------------------------------------------------------------------------------------
// Real processes (unix).
// ---------------------------------------------------------------------------------------------

#[cfg(unix)]
mod real_processes {
    use super::*;
    use std::time::{Duration, Instant};

    /// True once the process no longer exists or is only an unreaped zombie.
    fn is_gone(pid: u32) -> bool {
        !SystemInspectorForTests.is_alive(pid)
    }

    /// `kill(pid, 0)` based, so it also works where the inspector is not implemented; a Linux
    /// zombie (killed, its parent not yet reaped) counts as gone.
    struct SystemInspectorForTests;

    impl SystemInspectorForTests {
        fn is_alive(&self, pid: u32) -> bool {
            // SAFETY: signal 0 only checks that the process exists.
            let exists = unsafe { libc::kill(pid as libc::pid_t, 0) } == 0;
            #[cfg(target_os = "linux")]
            {
                exists && SystemInspector.is_alive(pid)
            }
            #[cfg(not(target_os = "linux"))]
            {
                // A killed child that nobody waited for is a zombie: `kill(pid, 0)` still
                // succeeds, so ask `ps` for its state (`Z...`).
                exists && !is_zombie(pid)
            }
        }
    }

    #[cfg(not(target_os = "linux"))]
    fn is_zombie(pid: u32) -> bool {
        std::process::Command::new("ps")
            .args(["-o", "stat=", "-p", &pid.to_string()])
            .output()
            .map(|out| String::from_utf8_lossy(&out.stdout).trim().starts_with('Z'))
            .unwrap_or(false)
    }

    fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !condition() {
            assert!(Instant::now() < deadline, "timed out waiting for {what}");
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    fn sh_spec(script: &str) -> SpawnSpec {
        SpawnSpec {
            binary: PathBuf::from("/bin/sh"),
            args: vec![OsString::from("-c"), OsString::from(script)],
            env: vec![],
            cwd: std::env::temp_dir(),
        }
    }

    #[test]
    fn kill_tree_takes_down_the_whole_group_and_reaps_the_child() {
        let dir = TempDir::new();
        let pid_file = dir.join("grandchild.pid");
        let script = format!("sleep 300 & echo $! > '{}'; wait", pid_file.display());
        let mut child = SystemSpawner.spawn(&sh_spec(&script)).unwrap();
        let child_pid = child.id();

        wait_until("the grandchild pid file", || {
            fs::read_to_string(&pid_file).is_ok_and(|s| s.trim().parse::<u32>().is_ok())
        });
        let grandchild: u32 = fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert!(!is_gone(child_pid));
        assert!(!is_gone(grandchild));
        assert_eq!(child.try_wait().unwrap(), None);

        child.kill_tree();

        wait_until("the group to die", || is_gone(grandchild));
        // The child was waited for, so it is not even a zombie: the pid no longer exists.
        // SAFETY: signal 0 only checks that the process exists.
        let result = unsafe { libc::kill(child_pid as libc::pid_t, 0) };
        let errno = io::Error::last_os_error().raw_os_error();
        assert_eq!(result, -1);
        assert_eq!(errno, Some(libc::ESRCH));
        assert!(child.try_wait().unwrap().is_some());
    }

    #[test]
    fn stderr_is_drained_into_a_bounded_tail() {
        // 64 KiB on stderr would block a child whose pipe nobody reads.
        let script = "i=0; while [ $i -lt 1024 ]; do printf '%063d\\n' $i >&2; i=$((i+1)); done; echo done-marker >&2";
        let mut child = SystemSpawner.spawn(&sh_spec(script)).unwrap();
        wait_until("the child to exit", || {
            matches!(child.try_wait(), Ok(Some(0)))
        });
        // The drain thread may still be flushing its last read.
        wait_until("the tail to hold the last line", || {
            child.stderr_tail().contains("done-marker")
        });
        let tail = child.stderr_tail();
        assert!(tail.len() <= STDERR_TAIL_BYTES, "{} bytes", tail.len());
        assert!(tail.contains("0000000000000000000000000000000000000000000000000000000001023"));
    }

    #[test]
    fn an_exit_code_is_reported() {
        let mut child = SystemSpawner.spawn(&sh_spec("exit 3")).unwrap();
        wait_until("the exit code", || matches!(child.try_wait(), Ok(Some(3))));
    }

    #[test]
    fn a_missing_binary_is_a_sidecar_error() {
        let spec = SpawnSpec {
            binary: PathBuf::from("/nonexistent/rumik-stt-binary"),
            args: vec![],
            env: vec![],
            cwd: std::env::temp_dir(),
        };
        assert!(matches!(
            SystemSpawner.spawn(&spec),
            Err(SttError::Sidecar(_))
        ));
    }

    #[test]
    fn the_environment_reaches_the_child() {
        let dir = TempDir::new();
        let out = dir.join("env.txt");
        let mut spec = sh_spec(&format!(
            "printf %s \"$RUMIK_STT_TEST\" > '{}'",
            out.display()
        ));
        spec.env = vec![(OsString::from("RUMIK_STT_TEST"), OsString::from("value-1"))];
        let mut child = SystemSpawner.spawn(&spec).unwrap();
        wait_until("the child to exit", || {
            matches!(child.try_wait(), Ok(Some(0)))
        });
        assert_eq!(fs::read_to_string(&out).unwrap(), "value-1");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn the_child_survives_the_thread_that_spawned_it() {
        // PR_SET_PDEATHSIG is tied to the spawning thread; the spawner must not inherit that.
        let spec = sh_spec("sleep 300");
        let mut child = std::thread::spawn(move || SystemSpawner.spawn(&spec).unwrap())
            .join()
            .unwrap();
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(child.try_wait().unwrap(), None);
        child.kill_tree();
    }

    #[test]
    fn a_failed_stderr_thread_kills_and_reaps_the_child_before_the_error() {
        let dir = TempDir::new();
        let pid_file = dir.join("child.pid");
        let script = format!("echo $$ > '{}'; exec sleep 300", pid_file.display());
        let pid = std::cell::Cell::new(0u32);

        let result = spawn_with_drain(&sh_spec(&script), &|_stderr, _tail| {
            // Hold the failure until the child has written its pid, so the test knows it.
            wait_until("the child pid file", || {
                fs::read_to_string(&pid_file).is_ok_and(|s| s.trim().parse::<u32>().is_ok())
            });
            pid.set(
                fs::read_to_string(&pid_file)
                    .unwrap()
                    .trim()
                    .parse()
                    .unwrap(),
            );
            Err(io::Error::other("injected thread failure"))
        });

        assert!(matches!(result, Err(SttError::Io(_))));
        let pid = pid.get();
        assert_ne!(pid, 0);
        // Reaped, not merely killed: the pid no longer exists, not even as a zombie.
        // SAFETY: signal 0 only checks that the process exists.
        let exists = unsafe { libc::kill(pid as libc::pid_t, 0) };
        let errno = io::Error::last_os_error().raw_os_error();
        assert_eq!(exists, -1);
        assert_eq!(errno, Some(libc::ESRCH));
    }

    fn sleep_spec() -> SpawnSpec {
        SpawnSpec {
            binary: fs::canonicalize("/bin/sleep").unwrap(),
            args: vec![OsString::from("300")],
            env: vec![],
            cwd: std::env::temp_dir(),
        }
    }

    fn kill_and_wait_for(pid: u32) {
        kill_process_tree(pid);
        wait_until("the process to die", || is_gone(pid));
    }

    #[test]
    fn the_reaper_kills_a_real_leftover_sidecar() {
        let dir = TempDir::new();
        let path = dir.join("stt-pid.json");
        let spawner = SystemSpawner;
        let sidecar =
            SidecarProcess::launch(&spawner, &SystemInspector, &FsSyncer, &sleep_spec(), &path)
                .unwrap();
        let pid = sidecar.pid();
        // Simulate a crashed Rumik: the handle is gone but the process and the record remain.
        std::mem::forget(sidecar);
        assert!(read_record(&path).is_some());
        assert!(!is_gone(pid));

        let outcome = reap_orphan(&path, &SystemInspector, &kill_process_tree);

        assert_eq!(outcome, ReapOutcome::Reaped { pid });
        wait_until("the leftover to die", || is_gone(pid));
        assert!(!path.exists());
    }

    #[test]
    fn the_reaper_does_not_kill_when_the_start_time_differs_by_one() {
        let dir = TempDir::new();
        let path = dir.join("stt-pid.json");
        let sidecar = SidecarProcess::launch(
            &SystemSpawner,
            &SystemInspector,
            &FsSyncer,
            &sleep_spec(),
            &path,
        )
        .unwrap();
        let pid = sidecar.pid();
        std::mem::forget(sidecar);
        let mut tampered = read_record(&path).unwrap();
        tampered.started_at_ticks += 1;
        write_record(&path, &tampered, &FsSyncer).unwrap();

        let outcome = reap_orphan(&path, &SystemInspector, &kill_process_tree);

        assert_eq!(outcome, ReapOutcome::StaleRecord);
        assert!(!is_gone(pid), "an unrelated process must survive");
        assert!(!path.exists());
        kill_and_wait_for(pid);
    }

    #[test]
    fn dropping_a_real_sidecar_kills_it_and_removes_the_record() {
        let dir = TempDir::new();
        let path = dir.join("stt-pid.json");
        let sidecar = SidecarProcess::launch(
            &SystemSpawner,
            &SystemInspector,
            &FsSyncer,
            &sleep_spec(),
            &path,
        )
        .unwrap();
        let pid = sidecar.pid();
        assert!(path.exists());

        drop(sidecar);

        assert!(is_gone(pid));
        assert!(!path.exists());
    }
}

/// The worker can reply before the link's writer thread lets go of the stdin lock, so the first
/// close can find it held.
#[cfg(unix)]
#[test]
fn stop_closes_stdin_once_a_write_in_flight_ends() {
    let dir = TempDir::new();
    let spec = SpawnSpec {
        binary: "/bin/cat".into(),
        args: Vec::new(),
        env: Vec::new(),
        cwd: std::env::temp_dir(),
    };
    let mut process = SidecarProcess::launch(
        &SystemSpawner,
        &SystemInspector,
        &FsSyncer,
        &spec,
        &dir.join("stt-pid.json"),
    )
    .unwrap();
    process.set_grace(Duration::from_secs(10));
    let (stdin, _stdout) = process.take_pipes().unwrap();
    let (locked_tx, locked_rx) = std::sync::mpsc::channel();
    let writer = std::thread::spawn(move || {
        let _in_flight = stdin.0.lock().unwrap();
        locked_tx.send(()).unwrap();
        std::thread::sleep(Duration::from_millis(100));
    });
    locked_rx.recv().unwrap();

    let started = Instant::now();
    process.stop();

    assert!(
        started.elapsed() < Duration::from_secs(5),
        "stop waited out the grace: {:?}",
        started.elapsed()
    );
    writer.join().unwrap();
}
