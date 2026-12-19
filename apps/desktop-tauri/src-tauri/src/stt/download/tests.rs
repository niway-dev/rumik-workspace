use std::collections::HashMap;
use std::io::Cursor;
use std::sync::atomic::AtomicUsize;
use std::sync::Mutex;

use bzip2::write::BzEncoder;
use bzip2::Compression;
use serde_json::json;
use tar::{Builder, EntryType, Header};

use super::super::manifest::RuntimeTarget;
use super::*;

// ---------------------------------------------------------------------------------------------
// Fakes and fixtures
// ---------------------------------------------------------------------------------------------

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("rumik-stt-download-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).expect("create scratch dir");
        Scratch(dir)
    }

    fn models(&self) -> PathBuf {
        self.0.join("models")
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

/// Serves byte vectors by URL, with scripted misbehaviour.
#[derive(Default)]
struct FakeSource {
    bodies: HashMap<String, Vec<u8>>,
    opens: AtomicUsize,
    ranges: Mutex<Vec<(String, u64)>>,
    /// Answer 200 with the whole body even when a range is asked.
    ignore_range: bool,
    /// Bytes appended after the real body.
    extra_tail: usize,
    /// Bytes cut from the end of the body (the connection "drops").
    short_by: usize,
    /// Whether `content_length` is reported.
    hide_length: bool,
    /// Trip this token once that many body bytes were served (on the first open only).
    cancel_after: Mutex<Option<(usize, CancelToken)>>,
}

impl FakeSource {
    fn new(bodies: HashMap<String, Vec<u8>>) -> Self {
        Self {
            bodies,
            ..Self::default()
        }
    }

    fn open_count(&self) -> usize {
        self.opens.load(Ordering::SeqCst)
    }

    fn ranges_for(&self, url: &str) -> Vec<u64> {
        self.ranges
            .lock()
            .unwrap()
            .iter()
            .filter(|(u, _)| u == url)
            .map(|(_, r)| *r)
            .collect()
    }
}

struct FakeBody {
    data: Cursor<Vec<u8>>,
    served: usize,
    cancel_after: Option<(usize, CancelToken)>,
}

impl Read for FakeBody {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.data.read(buf)?;
        self.served += n;
        if let Some((limit, token)) = &self.cancel_after {
            if self.served >= *limit {
                token.cancel();
            }
        }
        Ok(n)
    }
}

impl HttpSource for FakeSource {
    fn open(&self, url: &str, range_from: u64, _cancel: &CancelToken) -> SttResult<HttpBody> {
        self.opens.fetch_add(1, Ordering::SeqCst);
        self.ranges
            .lock()
            .unwrap()
            .push((url.to_string(), range_from));
        let data = self
            .bodies
            .get(url)
            .ok_or_else(|| SttError::Download("HTTP 404".into()))?;
        let (start, partial) = if range_from > 0 && !self.ignore_range {
            ((range_from as usize).min(data.len()), true)
        } else {
            (0, false)
        };
        let mut body = data[start..].to_vec();
        body.truncate(body.len().saturating_sub(self.short_by));
        body.extend(std::iter::repeat_n(0xAB, self.extra_tail));
        let content_length = (!self.hide_length).then_some(body.len() as u64);
        let cancel_after = self.cancel_after.lock().unwrap().take();
        Ok(HttpBody {
            status_partial: partial,
            content_length,
            body: Box::new(FakeBody {
                data: Cursor::new(body),
                served: 0,
                cancel_after,
            }),
        })
    }
}

struct FakeDisk(u64);

impl DiskSpace for FakeDisk {
    fn available(&self, _path: &Path) -> io::Result<u64> {
        Ok(self.0)
    }
}

const PLENTY: u64 = 1 << 40;

/// Records every call and fails the chosen one.
#[derive(Default)]
struct FakeSyncer {
    fail_file: Option<String>,
    fail_dir: Option<PathBuf>,
    calls: Mutex<Vec<String>>,
}

impl FakeSyncer {
    fn calls(&self) -> Vec<String> {
        self.calls.lock().unwrap().clone()
    }
}

impl Syncer for FakeSyncer {
    fn sync_file(&self, path: &Path) -> io::Result<()> {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        self.calls.lock().unwrap().push(format!("file:{name}"));
        if self.fail_file.as_deref() == Some(name.as_str()) {
            return Err(io::Error::other("injected sync_file failure"));
        }
        Ok(())
    }

    fn sync_dir(&self, path: &Path) -> io::Result<()> {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        self.calls.lock().unwrap().push(format!("dir:{name}"));
        if self.fail_dir.as_deref() == Some(path) {
            return Err(io::Error::other("injected sync_dir failure"));
        }
        Ok(())
    }
}

fn sha_hex(data: &[u8]) -> String {
    to_hex(&Sha256::digest(data))
}

fn pattern(len: usize, seed: u8) -> Vec<u8> {
    (0..len)
        .map(|i| (i as u8).wrapping_mul(31).wrapping_add(seed))
        .collect()
}

const ID: &str = "test-model";
const REVISION: &str = "2bda32ec70b097a55adaa07d9a7173915b43cc78";

struct Fixture {
    entry: ModelEntry,
    contents: Vec<(String, Vec<u8>)>,
}

impl Fixture {
    fn new() -> Self {
        let contents = vec![
            ("a.onnx".to_string(), pattern(300_000, 1)),
            ("b.onnx".to_string(), pattern(70_000, 2)),
            ("tokens.txt".to_string(), pattern(100, 3)),
        ];
        let files: Vec<_> = contents
            .iter()
            .map(|(name, data)| {
                json!({ "file": name, "bytes": data.len(), "sha256": sha_hex(data) })
            })
            .collect();
        let entry = serde_json::from_value(json!({
            "id": ID,
            "display_name": "Test model",
            "adapter": "sherpa_nemo_transducer",
            "task": "asr",
            "license": "MIT",
            "languages": ["en"],
            "source": { "repository": "someone/test-model", "revision": REVISION },
            "files": files,
        }))
        .expect("fixture entry");
        Self { entry, contents }
    }

    fn url(&self, name: &str) -> String {
        let file = self.entry.files.iter().find(|f| f.file == name).unwrap();
        self.entry.file_url(file)
    }

    fn data(&self, name: &str) -> &[u8] {
        &self.contents.iter().find(|(n, _)| n == name).unwrap().1
    }

    fn source(&self) -> FakeSource {
        FakeSource::new(
            self.contents
                .iter()
                .map(|(name, data)| (self.url(name), data.clone()))
                .collect(),
        )
    }

    fn total(&self) -> u64 {
        self.entry.total_bytes()
    }
}

struct Run {
    result: SttResult<PathBuf>,
    progress: Vec<Progress>,
}

fn run_model(
    fx: &Fixture,
    root: &Path,
    source: &FakeSource,
    disk: &FakeDisk,
    syncer: &FakeSyncer,
    cancel: &CancelToken,
) -> Run {
    let deps = Deps {
        source,
        disk,
        syncer,
    };
    let mut progress = Vec::new();
    let result = download_model(&fx.entry, root, &deps, cancel, &mut |p| {
        progress.push(p.clone())
    });
    Run { result, progress }
}

fn run_ok(fx: &Fixture, root: &Path, source: &FakeSource) -> Run {
    run_model(
        fx,
        root,
        source,
        &FakeDisk(PLENTY),
        &FakeSyncer::default(),
        &CancelToken::new(),
    )
}

fn assert_installed(fx: &Fixture, dir: &Path) {
    for (name, data) in &fx.contents {
        assert_eq!(&fs::read(dir.join(name)).unwrap(), data, "{name}");
    }
    let names: HashSet<_> = fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    assert_eq!(names.len(), fx.contents.len(), "no stray files: {names:?}");
}

fn write_marker(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    fs::write(dir.join("OLD.txt"), b"previous install").unwrap();
}

fn assert_marker_only(dir: &Path) {
    assert_eq!(fs::read(dir.join("OLD.txt")).unwrap(), b"previous install");
    assert_eq!(fs::read_dir(dir).unwrap().count(), 1);
}

// ---------------------------------------------------------------------------------------------
// download_model
// ---------------------------------------------------------------------------------------------

#[test]
fn happy_path_installs_three_files_and_cleans_up() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let source = fx.source();
    let syncer = FakeSyncer::default();
    let run = run_model(
        &fx,
        &root,
        &source,
        &FakeDisk(PLENTY),
        &syncer,
        &CancelToken::new(),
    );
    let dir = run.result.expect("download");
    assert_eq!(dir, root.join(ID));
    assert_installed(&fx, &dir);
    assert!(!root.join(format!("{ID}.partial")).exists());
    assert!(!root.join(format!("{ID}.old")).exists());
    assert_eq!(source.open_count(), 3);
    for (name, _) in &fx.contents {
        assert_eq!(source.ranges_for(&fx.url(name)), vec![0]);
    }
    let last = run.progress.last().unwrap();
    assert_eq!(last.done_bytes, fx.total());
    assert_eq!(last.total_bytes, fx.total());
    assert_eq!(last.file, "tokens.txt");
    assert!(run
        .progress
        .windows(2)
        .all(|w| w[0].done_bytes <= w[1].done_bytes));
}

#[test]
fn every_file_then_the_staging_dir_then_the_parent_are_synced_in_order() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let syncer = FakeSyncer::default();
    run_model(
        &fx,
        &scratch.models(),
        &fx.source(),
        &FakeDisk(PLENTY),
        &syncer,
        &CancelToken::new(),
    )
    .result
    .expect("download");
    assert_eq!(
        syncer.calls(),
        vec![
            "file:a.onnx".to_string(),
            "file:b.onnx".into(),
            "file:tokens.txt".into(),
            format!("dir:{ID}.partial"),
            "dir:models".into(),
        ]
    );
}

#[test]
fn resumes_a_half_file_with_a_206() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("a.onnx.part"), &fx.data("a.onnx")[..150_000]).unwrap();
    let source = fx.source();
    let dir = run_ok(&fx, &root, &source).result.expect("download");
    assert_installed(&fx, &dir);
    assert_eq!(source.ranges_for(&fx.url("a.onnx")), vec![150_000]);
}

#[test]
fn a_server_that_ignores_range_restarts_the_file_from_zero() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("a.onnx.part"), &fx.data("a.onnx")[..150_000]).unwrap();
    let mut source = fx.source();
    source.ignore_range = true;
    let dir = run_ok(&fx, &root, &source).result.expect("download");
    assert_installed(&fx, &dir);
    assert_eq!(source.ranges_for(&fx.url("a.onnx")), vec![150_000]);
}

#[test]
fn a_corrupt_prefix_is_caught_by_the_rehash_and_deleted() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("a.onnx.part"), vec![0xFF; 150_000]).unwrap();
    let source = fx.source();
    let err = run_ok(&fx, &root, &source).result.unwrap_err();
    match err {
        SttError::Checksum { file, expected, .. } => {
            assert_eq!(file, "a.onnx");
            assert_eq!(expected, sha_hex(fx.data("a.onnx")));
        }
        other => panic!("expected a checksum error, got {other:?}"),
    }
    assert!(
        !staging.join("a.onnx.part").exists(),
        "the bad file is deleted"
    );
    assert!(!staging.join("a.onnx").exists());
    assert!(!root.join(ID).exists());

    // A retry refetches the file from its first byte.
    let dir = run_ok(&fx, &root, &source).result.expect("retry");
    assert_installed(&fx, &dir);
    assert_eq!(source.ranges_for(&fx.url("a.onnx")), vec![150_000, 0]);
}

#[test]
fn a_corrupt_download_stays_in_staging_and_never_reaches_the_final_dir() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let mut source = fx.source();
    source.bodies.insert(fx.url("b.onnx"), pattern(70_000, 99));
    let err = run_ok(&fx, &root, &source).result.unwrap_err();
    assert!(matches!(err, SttError::Checksum { ref file, .. } if file == "b.onnx"));
    let staging = root.join(format!("{ID}.partial"));
    assert!(staging.join("a.onnx").exists(), "the verified file is kept");
    assert!(!staging.join("b.onnx").exists());
    assert!(!staging.join("b.onnx.part").exists());
    assert!(!root.join(ID).exists());
}

#[test]
fn a_corrupt_download_leaves_an_existing_install_untouched() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    write_marker(&root.join(ID));
    let mut source = fx.source();
    source.bodies.insert(fx.url("a.onnx"), pattern(300_000, 99));
    assert!(run_ok(&fx, &root, &source).result.is_err());
    assert_marker_only(&root.join(ID));
}

#[test]
fn a_body_longer_than_expected_is_an_error_and_the_file_is_removed() {
    for hide_length in [true, false] {
        let fx = Fixture::new();
        let scratch = Scratch::new();
        let root = scratch.models();
        let mut source = fx.source();
        source.extra_tail = 1;
        source.hide_length = hide_length;
        let err = run_ok(&fx, &root, &source).result.unwrap_err();
        assert!(matches!(err, SttError::Download(_)), "{err:?}");
        let staging = root.join(format!("{ID}.partial"));
        assert!(
            !staging.join("a.onnx.part").exists(),
            "hide_length={hide_length}"
        );
        assert!(!staging.join("a.onnx").exists());
        assert!(!root.join(ID).exists());
    }
}

#[test]
fn a_body_that_ends_early_keeps_the_part_and_resumes() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let mut source = fx.source();
    source.short_by = 1_000;
    let err = run_ok(&fx, &root, &source).result.unwrap_err();
    assert!(matches!(err, SttError::Download(_)), "{err:?}");
    let part = root.join(format!("{ID}.partial")).join("a.onnx.part");
    assert_eq!(fs::metadata(&part).unwrap().len(), 299_000);

    source.short_by = 0;
    let dir = run_ok(&fx, &root, &source).result.expect("resume");
    assert_installed(&fx, &dir);
    assert_eq!(source.ranges_for(&fx.url("a.onnx")), vec![0, 299_000]);
}

#[test]
fn cancel_mid_stream_keeps_the_part_and_a_resume_completes() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let source = fx.source();
    let cancel = CancelToken::new();
    *source.cancel_after.lock().unwrap() = Some((100_000, cancel.clone()));
    let run = run_model(
        &fx,
        &root,
        &source,
        &FakeDisk(PLENTY),
        &FakeSyncer::default(),
        &cancel,
    );
    assert!(matches!(run.result, Err(SttError::Cancelled)));
    let part = root.join(format!("{ID}.partial")).join("a.onnx.part");
    let kept = fs::metadata(&part).expect("the part is kept").len();
    assert!((100_000..300_000).contains(&kept), "kept {kept}");
    assert!(!root.join(ID).exists());

    let dir = run_ok(&fx, &root, &source).result.expect("resume");
    assert_installed(&fx, &dir);
    assert_eq!(source.ranges_for(&fx.url("a.onnx")), vec![0, kept]);
}

#[test]
fn a_token_cancelled_before_the_start_does_no_network_work() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let source = fx.source();
    let cancel = CancelToken::new();
    cancel.cancel();
    let run = run_model(
        &fx,
        &scratch.models(),
        &source,
        &FakeDisk(PLENTY),
        &FakeSyncer::default(),
        &cancel,
    );
    assert!(matches!(run.result, Err(SttError::Cancelled)));
    assert_eq!(source.open_count(), 0);
}

#[test]
fn not_enough_disk_space_is_refused_before_any_http_call() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let source = fx.source();
    let run = run_model(
        &fx,
        &root,
        &source,
        &FakeDisk(1_000),
        &FakeSyncer::default(),
        &CancelToken::new(),
    );
    match run.result {
        Err(SttError::DiskSpace { needed, available }) => {
            assert_eq!(needed, fx.total() + DISK_HEADROOM);
            assert_eq!(available, 1_000);
        }
        other => panic!("expected a disk space error, got {other:?}"),
    }
    assert_eq!(source.open_count(), 0);
    assert!(!root.exists(), "nothing is written when the check fails");
}

#[test]
fn the_disk_check_counts_only_the_bytes_still_to_fetch() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("a.onnx.part"), &fx.data("a.onnx")[..150_000]).unwrap();
    let exact = fx.total() - 150_000 + DISK_HEADROOM;
    let source = fx.source();
    let run = run_model(
        &fx,
        &root,
        &source,
        &FakeDisk(exact - 1),
        &FakeSyncer::default(),
        &CancelToken::new(),
    );
    assert!(matches!(run.result, Err(SttError::DiskSpace { .. })));
    assert_eq!(source.open_count(), 0);
    let run = run_model(
        &fx,
        &root,
        &source,
        &FakeDisk(exact),
        &FakeSyncer::default(),
        &CancelToken::new(),
    );
    run.result.expect("fits exactly");
}

#[test]
fn a_failing_sync_file_leaves_the_final_dir_untouched() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    write_marker(&root.join(ID));
    let syncer = FakeSyncer {
        fail_file: Some("b.onnx".into()),
        ..FakeSyncer::default()
    };
    let run = run_model(
        &fx,
        &root,
        &fx.source(),
        &FakeDisk(PLENTY),
        &syncer,
        &CancelToken::new(),
    );
    assert!(matches!(run.result, Err(SttError::Io(_))));
    assert_marker_only(&root.join(ID));
    assert!(root.join(format!("{ID}.partial")).join("a.onnx").exists());
    assert!(!root.join(format!("{ID}.old")).exists());
}

#[test]
fn a_failing_sync_of_the_staging_dir_leaves_the_final_dir_untouched() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let syncer = FakeSyncer {
        fail_dir: Some(root.join(format!("{ID}.partial"))),
        ..FakeSyncer::default()
    };
    let run = run_model(
        &fx,
        &root,
        &fx.source(),
        &FakeDisk(PLENTY),
        &syncer,
        &CancelToken::new(),
    );
    assert!(matches!(run.result, Err(SttError::Io(_))));
    assert!(!root.join(ID).exists());
    assert!(root.join(format!("{ID}.partial")).exists());
}

/// State after a failing fsync of the parent directory: the rename is undone, so the final dir is
/// exactly what it was (absent, or the previous install) and the verified files wait in staging.
#[test]
fn a_failing_sync_of_the_parent_undoes_the_swap() {
    for had_previous in [false, true] {
        let fx = Fixture::new();
        let scratch = Scratch::new();
        let root = scratch.models();
        if had_previous {
            write_marker(&root.join(ID));
        }
        let source = fx.source();
        let syncer = FakeSyncer {
            fail_dir: Some(root.clone()),
            ..FakeSyncer::default()
        };
        let run = run_model(
            &fx,
            &root,
            &source,
            &FakeDisk(PLENTY),
            &syncer,
            &CancelToken::new(),
        );
        assert!(
            matches!(run.result, Err(SttError::Io(_))),
            "had_previous={had_previous}"
        );
        if had_previous {
            assert_marker_only(&root.join(ID));
        } else {
            assert!(!root.join(ID).exists());
        }
        assert!(!root.join(format!("{ID}.old")).exists());
        assert_installed(&fx, &root.join(format!("{ID}.partial")));

        // The retry finds every file verified in staging and fetches nothing.
        let opens = source.open_count();
        let dir = run_ok(&fx, &root, &source).result.expect("retry");
        assert_installed(&fx, &dir);
        assert_eq!(source.open_count(), opens);
    }
}

#[test]
fn promoting_over_an_existing_install_swaps_it_and_removes_old() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    write_marker(&root.join(ID));
    let dir = run_ok(&fx, &root, &fx.source()).result.expect("download");
    assert_installed(&fx, &dir);
    assert!(!dir.join("OLD.txt").exists());
    assert!(!root.join(format!("{ID}.old")).exists());
    assert!(!root.join(format!("{ID}.partial")).exists());
}

#[test]
fn leftovers_from_another_revision_are_not_promoted() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(staging.join("nested")).unwrap();
    fs::write(staging.join("stale.onnx"), b"stale").unwrap();
    fs::write(staging.join("nested").join("x"), b"stale").unwrap();
    let dir = run_ok(&fx, &root, &fx.source()).result.expect("download");
    assert_installed(&fx, &dir);
}

#[test]
fn a_complete_but_corrupt_staged_file_is_refetched() {
    let fx = Fixture::new();
    let scratch = Scratch::new();
    let root = scratch.models();
    let staging = root.join(format!("{ID}.partial"));
    fs::create_dir_all(&staging).unwrap();
    fs::write(staging.join("b.onnx"), vec![0u8; 70_000]).unwrap();
    fs::write(staging.join("tokens.txt"), fx.data("tokens.txt")).unwrap();
    let source = fx.source();
    let dir = run_ok(&fx, &root, &source).result.expect("download");
    assert_installed(&fx, &dir);
    assert_eq!(
        source.open_count(),
        2,
        "a and b are fetched, tokens is reused"
    );
    assert!(source.ranges_for(&fx.url("tokens.txt")).is_empty());
}

#[test]
fn an_entry_with_a_hostile_file_name_is_refused_before_any_work() {
    let mut fx = Fixture::new();
    let scratch = Scratch::new();
    let source = fx.source();
    fx.entry.files[0].file = "../escape.onnx".into();
    let run = run_model(
        &fx,
        &scratch.models(),
        &source,
        &FakeDisk(PLENTY),
        &FakeSyncer::default(),
        &CancelToken::new(),
    );
    assert!(matches!(run.result, Err(SttError::Catalog(_))));
    assert_eq!(source.open_count(), 0);
    assert!(!scratch.models().exists());
}

// ---------------------------------------------------------------------------------------------
// fetch_verified_file
// ---------------------------------------------------------------------------------------------

fn fetch(
    source: &FakeSource,
    url: &str,
    part: &Path,
    data: &[u8],
    cancel: &CancelToken,
) -> SttResult<()> {
    fetch_verified_file(
        source,
        url,
        part,
        data.len() as u64,
        &sha_hex(data),
        cancel,
        &mut |_| {},
    )
}

#[test]
fn a_complete_verified_part_needs_no_request() {
    let scratch = Scratch::new();
    let data = pattern(5_000, 9);
    let part = scratch.0.join("x.part");
    fs::write(&part, &data).unwrap();
    let source = FakeSource::default();
    fetch(
        &source,
        "https://x.test/x",
        &part,
        &data,
        &CancelToken::new(),
    )
    .expect("verified");
    assert_eq!(source.open_count(), 0);
}

#[test]
fn a_part_longer_than_expected_starts_over() {
    let scratch = Scratch::new();
    let data = pattern(5_000, 9);
    let part = scratch.0.join("x.part");
    fs::write(&part, vec![1u8; 9_000]).unwrap();
    let source = FakeSource::new(HashMap::from([(
        "https://x.test/x".to_string(),
        data.clone(),
    )]));
    fetch(
        &source,
        "https://x.test/x",
        &part,
        &data,
        &CancelToken::new(),
    )
    .expect("fetched");
    assert_eq!(fs::read(&part).unwrap(), data);
    assert_eq!(source.ranges_for("https://x.test/x"), vec![0]);
}

#[test]
fn an_http_error_is_reported_and_leaves_no_file() {
    let scratch = Scratch::new();
    let part = scratch.0.join("x.part");
    let source = FakeSource::default();
    let err = fetch(
        &source,
        "https://x.test/missing",
        &part,
        b"abc",
        &CancelToken::new(),
    )
    .unwrap_err();
    assert!(matches!(err, SttError::Download(_)));
    assert!(!part.exists());
}

#[test]
fn progress_reports_start_and_completion() {
    let scratch = Scratch::new();
    let data = pattern(2_500_000, 4);
    let part = scratch.0.join("big.part");
    let source = FakeSource::new(HashMap::from([(
        "https://x.test/x".to_string(),
        data.clone(),
    )]));
    let mut seen = Vec::new();
    fetch_verified_file(
        &source,
        "https://x.test/x",
        &part,
        data.len() as u64,
        &sha_hex(&data),
        &CancelToken::new(),
        &mut |p| seen.push(p.clone()),
    )
    .expect("fetched");
    assert_eq!(seen.first().unwrap().done_bytes, 0);
    assert_eq!(seen.last().unwrap().done_bytes, data.len() as u64);
    assert!(seen.len() >= 3, "throttled but not silent: {}", seen.len());
    assert!(seen.len() < 10, "throttled: {}", seen.len());
    assert!(seen
        .iter()
        .all(|p| p.file == "big" && p.total_bytes == data.len() as u64));
}

// ---------------------------------------------------------------------------------------------
// promote_dir
// ---------------------------------------------------------------------------------------------

fn dir_with(path: &Path, name: &str, content: &str) {
    fs::create_dir_all(path).unwrap();
    fs::write(path.join(name), content).unwrap();
}

#[test]
fn promote_into_a_missing_final_dir() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    promote_dir(&partial, &final_dir, &FsSyncer).expect("promote");
    assert_eq!(fs::read(final_dir.join("new")).unwrap(), b"1");
    assert!(!partial.exists());
}

#[test]
fn promote_over_an_existing_dir_swaps_and_removes_old() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    dir_with(&final_dir, "old", "0");
    promote_dir(&partial, &final_dir, &FsSyncer).expect("promote");
    assert!(final_dir.join("new").exists());
    assert!(!final_dir.join("old").exists());
    assert!(!scratch.0.join("m.old").exists());
    assert!(!partial.exists());
}

#[test]
fn a_failing_second_rename_puts_the_old_dir_back() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    dir_with(&final_dir, "old", "0");
    let rename = |from: &Path, to: &Path| {
        if from == partial && to == final_dir {
            Err(io::Error::other("injected second rename failure"))
        } else {
            fs::rename(from, to)
        }
    };
    let err = promote_dir_with(&partial, &final_dir, &FsSyncer, &rename).unwrap_err();
    assert!(matches!(err, SttError::Io(_)));
    assert_eq!(fs::read(final_dir.join("old")).unwrap(), b"0");
    assert!(!scratch.0.join("m.old").exists());
    assert_eq!(
        fs::read(partial.join("new")).unwrap(),
        b"1",
        "staging is intact"
    );
}

#[test]
fn a_failing_first_rename_changes_nothing() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    dir_with(&final_dir, "old", "0");
    let rename = |from: &Path, to: &Path| {
        if from == final_dir {
            Err(io::Error::other("injected first rename failure"))
        } else {
            fs::rename(from, to)
        }
    };
    assert!(promote_dir_with(&partial, &final_dir, &FsSyncer, &rename).is_err());
    assert_eq!(fs::read(final_dir.join("old")).unwrap(), b"0");
    assert!(partial.join("new").exists());
    assert!(!scratch.0.join("m.old").exists());
}

#[test]
fn a_stale_old_dir_is_removed_when_the_final_dir_exists() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "2");
    dir_with(&final_dir, "mid", "1");
    dir_with(&scratch.0.join("m.old"), "ancient", "0");
    promote_dir(&partial, &final_dir, &FsSyncer).expect("promote");
    assert!(final_dir.join("new").exists());
    assert!(!scratch.0.join("m.old").exists());
}

#[test]
fn an_interrupted_swap_is_recovered_before_the_next_promote() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "2");
    dir_with(&scratch.0.join("m.old"), "previous", "1");
    // `m` is missing: a crash happened between the two renames of an earlier swap. If this
    // promote then fails, the previous install must be back in place.
    let rename = |from: &Path, to: &Path| {
        if from == partial && to == final_dir {
            Err(io::Error::other("injected"))
        } else {
            fs::rename(from, to)
        }
    };
    assert!(promote_dir_with(&partial, &final_dir, &FsSyncer, &rename).is_err());
    assert_eq!(fs::read(final_dir.join("previous")).unwrap(), b"1");
}

/// The parent directory is the only directory the swap touches, so its name is what the fake
/// syncer records.
fn parent_name(scratch: &Scratch) -> String {
    format!("dir:{}", scratch.0.file_name().unwrap().to_string_lossy())
}

#[test]
fn a_failing_second_rename_syncs_the_parent_after_putting_the_old_dir_back() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    dir_with(&final_dir, "old", "0");
    let rename = |from: &Path, to: &Path| {
        if from == partial && to == final_dir {
            Err(io::Error::other("injected second rename failure"))
        } else {
            fs::rename(from, to)
        }
    };
    let syncer = FakeSyncer::default();
    assert!(promote_dir_with(&partial, &final_dir, &syncer, &rename).is_err());
    assert_eq!(fs::read(final_dir.join("old")).unwrap(), b"0");
    assert_eq!(syncer.calls(), vec![parent_name(&scratch)]);
}

#[test]
fn undoing_the_swap_after_a_failed_parent_sync_syncs_the_parent_again_and_ignores_its_failure() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    dir_with(&partial, "new", "1");
    dir_with(&final_dir, "old", "0");
    let syncer = FakeSyncer {
        fail_dir: Some(scratch.0.clone()),
        ..FakeSyncer::default()
    };
    let err = promote_dir(&partial, &final_dir, &syncer).unwrap_err();
    assert!(
        err.to_string().contains("injected sync_dir failure"),
        "the first failure is the one reported: {err}"
    );
    assert_eq!(fs::read(final_dir.join("old")).unwrap(), b"0");
    assert!(partial.join("new").exists());
    assert_eq!(
        syncer.calls(),
        vec![parent_name(&scratch), parent_name(&scratch)],
        "once for the swap, once after the rollback"
    );
}

// ---------------------------------------------------------------------------------------------
// recover_interrupted_swap
// ---------------------------------------------------------------------------------------------

#[test]
fn recovery_restores_the_old_dir_after_a_crash_between_the_two_renames() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    let old = scratch.0.join("m.old");
    dir_with(&partial, "new", "2");
    dir_with(&old, "previous", "1");
    let syncer = FakeSyncer::default();

    let outcome = recover_interrupted_swap(&final_dir, &syncer).expect("recover");

    assert_eq!(outcome, RecoverOutcome::RestoredOld);
    assert_eq!(fs::read(final_dir.join("previous")).unwrap(), b"1");
    assert!(!old.exists());
    assert!(
        partial.join("new").exists(),
        "staging is left for the retry"
    );
    assert_eq!(syncer.calls(), vec![parent_name(&scratch)]);
}

#[test]
fn recovery_removes_a_leftover_old_dir_when_the_swap_completed() {
    let scratch = Scratch::new();
    let final_dir = scratch.0.join("m");
    let old = scratch.0.join("m.old");
    dir_with(&final_dir, "new", "2");
    dir_with(&old, "previous", "1");

    let outcome = recover_interrupted_swap(&final_dir, &FakeSyncer::default()).expect("recover");

    assert_eq!(outcome, RecoverOutcome::NothingToDo);
    assert_eq!(fs::read(final_dir.join("new")).unwrap(), b"2");
    assert!(!old.exists());
}

#[test]
fn recovery_does_nothing_on_a_clean_install() {
    let scratch = Scratch::new();
    let syncer = FakeSyncer::default();

    let missing = scratch.0.join("missing");
    assert_eq!(
        recover_interrupted_swap(&missing, &syncer).expect("recover"),
        RecoverOutcome::NothingToDo
    );

    let installed = scratch.0.join("m");
    dir_with(&installed, "new", "2");
    assert_eq!(
        recover_interrupted_swap(&installed, &syncer).expect("recover"),
        RecoverOutcome::NothingToDo
    );
    assert_eq!(fs::read(installed.join("new")).unwrap(), b"2");
    assert!(syncer.calls().is_empty());
}

#[test]
fn a_failing_restore_leaves_the_state_untouched_and_is_reported() {
    let scratch = Scratch::new();
    let partial = scratch.0.join("m.partial");
    let final_dir = scratch.0.join("m");
    let old = scratch.0.join("m.old");
    dir_with(&partial, "new", "2");
    dir_with(&old, "previous", "1");
    let syncer = FakeSyncer::default();
    let rename = |_: &Path, _: &Path| Err(io::Error::other("injected restore failure"));

    let err = recover_interrupted_swap_with(&final_dir, &syncer, &rename).unwrap_err();

    assert!(err.to_string().contains("injected restore failure"));
    assert!(!final_dir.exists());
    assert_eq!(fs::read(old.join("previous")).unwrap(), b"1");
    assert!(partial.join("new").exists());
    assert!(syncer.calls().is_empty());
}

// ---------------------------------------------------------------------------------------------
// download_runtime
// ---------------------------------------------------------------------------------------------

const ROOT: &str = "sherpa-test";

fn raw_header(path: &str, kind: EntryType, size: u64, mode: u32) -> Header {
    let mut header = Header::new_gnu();
    header.as_old_mut().name[..path.len()].copy_from_slice(path.as_bytes());
    header.set_entry_type(kind);
    header.set_size(size);
    header.set_mode(mode);
    header.set_cksum();
    header
}

fn add_file(builder: &mut Builder<Vec<u8>>, path: &str, mode: u32, data: &[u8]) {
    let header = raw_header(path, EntryType::Regular, data.len() as u64, mode);
    builder.append(&header, data).expect("append file");
}

fn add_dir(builder: &mut Builder<Vec<u8>>, path: &str) {
    let header = raw_header(path, EntryType::Directory, 0, 0o755);
    builder.append(&header, io::empty()).expect("append dir");
}

fn finish_archive(builder: Builder<Vec<u8>>) -> Vec<u8> {
    let tar = builder.into_inner().expect("finish tar");
    let mut encoder = BzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&tar).expect("compress");
    encoder.finish().expect("finish bz2")
}

fn runtime_archive(with_binary: bool, hostile: bool) -> Vec<u8> {
    let mut builder = Builder::new(Vec::new());
    add_dir(&mut builder, ROOT);
    add_dir(&mut builder, &format!("{ROOT}/bin"));
    add_dir(&mut builder, &format!("{ROOT}/lib"));
    if with_binary {
        add_file(
            &mut builder,
            &format!("{ROOT}/bin/server"),
            0o644,
            b"#!/bin/true\n",
        );
    }
    add_file(&mut builder, &format!("{ROOT}/lib/libx.so"), 0o644, b"lib");
    if hostile {
        add_file(&mut builder, &format!("{ROOT}/../evil.txt"), 0o644, b"evil");
    }
    finish_archive(builder)
}

fn leak(text: String) -> &'static str {
    Box::leak(text.into_boxed_str())
}

fn runtime_spec(archive: &[u8]) -> RuntimeSpec {
    RuntimeSpec {
        version: "vtest",
        target: RuntimeTarget::LinuxX64,
        archive_name: "sherpa-test.tar.bz2",
        url: "https://example.test/sherpa-test.tar.bz2",
        bytes: archive.len() as u64,
        sha256: leak(sha_hex(archive)),
        archive_root: ROOT,
        binary_relative: "bin/server",
    }
}

struct RuntimeRun {
    result: SttResult<PathBuf>,
    runtime_dir: PathBuf,
    work_dir: PathBuf,
}

fn run_runtime(
    scratch: &Scratch,
    spec: &RuntimeSpec,
    served: Vec<u8>,
    disk: u64,
    syncer: &FakeSyncer,
) -> RuntimeRun {
    let runtime_dir = scratch.0.join("runtimes").join("sherpa-onnx").join("vtest");
    let work_dir = scratch.0.join("work");
    let source = FakeSource::new(HashMap::from([(spec.url.to_string(), served)]));
    let disk = FakeDisk(disk);
    let deps = Deps {
        source: &source,
        disk: &disk,
        syncer,
    };
    let result = download_runtime(
        spec,
        &runtime_dir,
        &work_dir,
        &deps,
        &CancelToken::new(),
        &mut |_| {},
    );
    RuntimeRun {
        result,
        runtime_dir,
        work_dir,
    }
}

fn assert_nothing_extracted(scratch: &Scratch, run: &RuntimeRun) {
    assert!(!run.runtime_dir.exists());
    let extracting = run.runtime_dir.with_file_name("vtest.extracting");
    assert!(!extracting.exists());
    assert!(!scratch.0.join("evil.txt").exists());
    assert!(!scratch.0.join("runtimes").join("evil.txt").exists());
}

#[test]
fn runtime_download_unpacks_the_archive_and_removes_it() {
    let scratch = Scratch::new();
    let archive = runtime_archive(true, false);
    let spec = runtime_spec(&archive);
    let syncer = FakeSyncer::default();
    let run = run_runtime(&scratch, &spec, archive, PLENTY, &syncer);
    let dir = run.result.expect("runtime");
    assert_eq!(dir, run.runtime_dir);
    assert_eq!(fs::read(dir.join("bin/server")).unwrap(), b"#!/bin/true\n");
    assert_eq!(fs::read(dir.join("lib/libx.so")).unwrap(), b"lib");
    assert!(!run.work_dir.join("sherpa-test.tar.bz2.partial").exists());
    assert!(!dir.with_file_name("vtest.extracting").exists());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let mode = fs::metadata(dir.join("bin/server"))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o111, 0o111, "the binary is executable");
    }
    let calls = syncer.calls();
    assert!(calls.contains(&"file:server".to_string()));
    assert_eq!(
        calls.last().unwrap(),
        "dir:sherpa-onnx",
        "the parent is synced last"
    );
}

#[test]
fn a_hostile_archive_is_rejected_and_nothing_is_promoted() {
    let scratch = Scratch::new();
    let archive = runtime_archive(true, true);
    let spec = runtime_spec(&archive);
    let run = run_runtime(&scratch, &spec, archive, PLENTY, &FakeSyncer::default());
    assert!(
        matches!(run.result, Err(SttError::ArchiveRejected { .. })),
        "{:?}",
        run.result
    );
    assert_nothing_extracted(&scratch, &run);
}

#[test]
fn an_archive_without_the_binary_is_not_promoted() {
    let scratch = Scratch::new();
    let archive = runtime_archive(false, false);
    let spec = runtime_spec(&archive);
    let run = run_runtime(&scratch, &spec, archive, PLENTY, &FakeSyncer::default());
    assert!(
        matches!(run.result, Err(SttError::ArchiveRejected { .. })),
        "{:?}",
        run.result
    );
    assert_nothing_extracted(&scratch, &run);
}

#[test]
fn a_runtime_digest_mismatch_extracts_nothing() {
    let scratch = Scratch::new();
    let archive = runtime_archive(true, false);
    let spec = runtime_spec(&archive);
    let mut tampered = archive.clone();
    let last = tampered.len() - 1;
    tampered[last] ^= 0xFF;
    let run = run_runtime(&scratch, &spec, tampered, PLENTY, &FakeSyncer::default());
    assert!(
        matches!(run.result, Err(SttError::Checksum { .. })),
        "{:?}",
        run.result
    );
    assert_nothing_extracted(&scratch, &run);
    assert!(!run.work_dir.join("sherpa-test.tar.bz2.partial").exists());
}

#[test]
fn a_runtime_that_does_not_fit_is_refused_before_any_request() {
    let scratch = Scratch::new();
    let archive = runtime_archive(true, false);
    let spec = runtime_spec(&archive);
    let run = run_runtime(&scratch, &spec, archive, 1_000, &FakeSyncer::default());
    assert!(
        matches!(run.result, Err(SttError::DiskSpace { .. })),
        "{:?}",
        run.result
    );
    assert!(!run.work_dir.exists());
}

#[test]
fn a_failing_runtime_sync_leaves_the_existing_runtime_untouched() {
    let scratch = Scratch::new();
    let archive = runtime_archive(true, false);
    let spec = runtime_spec(&archive);
    let runtime_dir = scratch.0.join("runtimes").join("sherpa-onnx").join("vtest");
    write_marker(&runtime_dir);
    let syncer = FakeSyncer {
        fail_file: Some("libx.so".into()),
        ..FakeSyncer::default()
    };
    let run = run_runtime(&scratch, &spec, archive, PLENTY, &syncer);
    assert!(
        matches!(run.result, Err(SttError::Io(_))),
        "{:?}",
        run.result
    );
    assert_marker_only(&runtime_dir);
    assert!(!runtime_dir.with_file_name("vtest.extracting").exists());
}

// ---------------------------------------------------------------------------------------------
// Real implementations (local only, no network)
// ---------------------------------------------------------------------------------------------

#[test]
fn content_range_start_is_parsed() {
    assert_eq!(parse_content_range_start("bytes 100-999/1000"), Some(100));
    assert_eq!(parse_content_range_start("bytes 0-9/*"), Some(0));
    assert_eq!(parse_content_range_start("bytes */1000"), None);
    assert_eq!(parse_content_range_start("items 1-2/3"), None);
    assert_eq!(parse_content_range_start(""), None);
}

#[test]
fn the_real_http_source_refuses_plain_http() {
    let source = ReqwestSource::new().expect("client");
    for url in [
        "http://example.test/x",
        "ftp://example.test/x",
        "file:///etc/passwd",
    ] {
        let err = source
            .open(url, 0, &CancelToken::new())
            .err()
            .expect("refused");
        assert!(matches!(err, SttError::Download(_)), "{url}");
    }
}

#[test]
fn the_real_disk_query_measures_an_existing_ancestor() {
    let scratch = Scratch::new();
    let missing = scratch.0.join("not").join("created").join("yet");
    assert!(SystemDisk.available(&scratch.0).unwrap() > 0);
    assert!(SystemDisk.available(&missing).unwrap() > 0);
    assert!(!scratch.0.join("not").exists(), "the query creates nothing");
}

#[test]
fn the_real_syncer_syncs_files_and_directories() {
    let scratch = Scratch::new();
    let file = scratch.0.join("f");
    fs::write(&file, b"x").unwrap();
    FsSyncer.sync_file(&file).expect("sync file");
    FsSyncer.sync_dir(&scratch.0).expect("sync dir");
    assert!(FsSyncer.sync_file(&scratch.0.join("missing")).is_err());
}

#[test]
fn cancel_tokens_share_their_flag() {
    let token = CancelToken::new();
    let clone = token.clone();
    assert!(!clone.is_cancelled());
    token.cancel();
    assert!(clone.is_cancelled());
}

#[test]
fn a_wait_for_the_download_thread_ends_as_soon_as_the_token_is_cancelled() {
    let (_keep_open, rx) = mpsc::channel::<u8>();
    let cancel = CancelToken::new();
    let remote = cancel.clone();
    let started = std::time::Instant::now();
    let canceller = thread::spawn(move || {
        thread::sleep(Duration::from_millis(150));
        remote.cancel();
    });

    let outcome = recv_cancellable(&rx, &cancel);

    canceller.join().unwrap();
    assert!(matches!(outcome, Err(RecvStop::Cancelled)));
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "it waited for the 60 s read timeout"
    );
}

#[test]
fn a_wait_that_is_not_cancelled_still_gets_the_chunk() {
    let (tx, rx) = mpsc::channel::<u8>();
    tx.send(7).unwrap();
    assert!(matches!(recv_cancellable(&rx, &CancelToken::new()), Ok(7)));
    drop(tx);
    assert!(matches!(
        recv_cancellable(&rx, &CancelToken::new()),
        Err(RecvStop::Disconnected)
    ));
}
