use std::io::{self, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use ogg::PacketReader;

use super::*;
use crate::dictation::audio::fs::StdAudioFs;
use crate::dictation::audio::ogg_opus::AudioChannels;
use crate::dictation::audio::ogg_opus::OggOpusWriter;
use crate::dictation::audio::test_support::{
    decode, decode_stereo, goertzel, interleave, temp_dir, tone,
};

/// Blocks sink writes while closed.
struct Gate {
    open: Mutex<bool>,
    changed: Condvar,
}

impl Gate {
    fn new(open: bool) -> Arc<Self> {
        Arc::new(Self {
            open: Mutex::new(open),
            changed: Condvar::new(),
        })
    }

    fn set(&self, open: bool) {
        *self.open.lock().unwrap() = open;
        self.changed.notify_all();
    }

    fn wait(&self) {
        let deadline = Instant::now() + Duration::from_secs(30);
        let mut open = self.open.lock().unwrap();
        while !*open && Instant::now() < deadline {
            open = self
                .changed
                .wait_timeout(open, Duration::from_millis(50))
                .unwrap()
                .0;
        }
    }
}

/// The real file system with a gate on sink writes and one step that can be made to fail.
struct TestFs {
    gate: Arc<Gate>,
    /// "write_synced", "rename", "sync_dir" or "sink_sync".
    fail_step: Option<&'static str>,
    /// Sink `write` calls that succeed before every later one fails.
    sink_writes_ok: Option<usize>,
    sink_writes: Arc<AtomicUsize>,
}

impl TestFs {
    fn new() -> Self {
        Self {
            gate: Gate::new(true),
            fail_step: None,
            sink_writes_ok: None,
            sink_writes: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn failing(step: &'static str) -> Self {
        Self {
            fail_step: Some(step),
            ..Self::new()
        }
    }

    fn check(&self, step: &'static str) -> io::Result<()> {
        if self.fail_step == Some(step) {
            Err(io::Error::other(format!("injected {step} failure")))
        } else {
            Ok(())
        }
    }
}

struct TestSink {
    inner: Box<dyn AudioSink>,
    gate: Arc<Gate>,
    writes: Arc<AtomicUsize>,
    writes_ok: Option<usize>,
    fail_sync: bool,
}

impl Write for TestSink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        self.gate.wait();
        let n = self.writes.fetch_add(1, Ordering::SeqCst) + 1;
        if self.writes_ok.is_some_and(|ok| n > ok) {
            return Err(io::Error::other("injected disk write failure"));
        }
        self.inner.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

impl AudioSink for TestSink {
    fn sync(&mut self) -> io::Result<()> {
        if self.fail_sync {
            return Err(io::Error::other("injected fsync failure"));
        }
        self.inner.sync()
    }
}

impl AudioFileSystem for TestFs {
    fn create_dir_all(&self, dir: &Path) -> io::Result<()> {
        StdAudioFs.create_dir_all(dir)
    }

    fn create_new(&self, path: &Path) -> io::Result<Box<dyn AudioSink>> {
        Ok(Box::new(TestSink {
            inner: StdAudioFs.create_new(path)?,
            gate: Arc::clone(&self.gate),
            writes: Arc::clone(&self.sink_writes),
            writes_ok: self.sink_writes_ok,
            fail_sync: self.fail_step == Some("sink_sync"),
        }))
    }

    fn write_synced(&self, path: &Path, bytes: &[u8]) -> io::Result<()> {
        self.check("write_synced")?;
        StdAudioFs.write_synced(path, bytes)
    }

    fn rename(&self, from: &Path, to: &Path) -> io::Result<()> {
        self.check("rename")?;
        StdAudioFs.rename(from, to)
    }

    fn sync_dir(&self, dir: &Path) -> io::Result<()> {
        self.check("sync_dir")?;
        StdAudioFs.sync_dir(dir)
    }

    fn remove_file(&self, path: &Path) -> io::Result<()> {
        StdAudioFs.remove_file(path)
    }
}

fn config() -> RecorderConfig {
    RecorderConfig {
        serial: Some(7),
        ..RecorderConfig::default()
    }
}

/// Five seconds of frames, so a few pushes overflow the queue.
const SHORT_QUEUE: usize = 5 * 16_000;

fn short_queue(config: RecorderConfig) -> RecorderConfig {
    RecorderConfig {
        queue_samples: SHORT_QUEUE,
        ..config
    }
}

fn start_with(fs: TestFs, dir: &Path, config: RecorderConfig) -> AudioRecorder {
    AudioRecorder::start_with(Arc::new(fs), dir.to_path_buf(), 1, config).unwrap()
}

fn wait_until(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// True when the file parses to its end and the last packet closes the stream.
fn ends_with_eos(path: &Path) -> bool {
    let Ok(bytes) = std::fs::read(path) else {
        return false;
    };
    let mut reader = PacketReader::new(std::io::Cursor::new(bytes));
    let mut last = None;
    while let Ok(Some(packet)) = reader.read_packet() {
        last = Some(packet.last_in_stream());
    }
    last == Some(true)
}

fn names_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

#[test]
fn chunks_arrive_in_order_and_the_file_is_what_a_direct_encode_produces() {
    let dir = temp_dir("recorder-order");
    let input = tone(440.0, 2.0, 0.5);
    let recorder = AudioRecorder::start(dir.clone(), 1, config()).unwrap();
    for piece in input.chunks(777) {
        recorder.push(piece);
    }
    let part = recorder.finish().unwrap();

    assert_eq!(part.file_name, "part-1.ogg");
    assert_eq!(part.peaks_file_name, "part-1.peaks.bin");
    assert_eq!(part.gaps_file_name, "part-1.gaps.json");
    assert_eq!(part.duration_ms, 2_000);
    assert!(part.gaps.is_empty());
    let on_disk = std::fs::read(dir.join("part-1.ogg")).unwrap();
    assert_eq!(part.bytes, on_disk.len() as u64);

    let mut direct = Vec::new();
    let mut writer = OggOpusWriter::with_serial(&mut direct, 7).unwrap();
    writer.write(&input).unwrap();
    writer.finish().unwrap();
    assert_eq!(
        on_disk, direct,
        "pieces are encoded as one continuous stream"
    );

    let decoded = decode(&on_disk);
    assert_eq!(decoded.pcm.len(), input.len());
    assert!(goertzel(&decoded.pcm, 440.0) > 1_000.0 * goertzel(&decoded.pcm, 1_500.0));

    assert_eq!(
        std::fs::read(dir.join("part-1.peaks.bin")).unwrap().len(),
        100
    );
    assert_eq!(
        std::fs::read_to_string(dir.join("part-1.gaps.json")).unwrap(),
        "[]"
    );
    assert_eq!(
        names_in(&dir),
        ["part-1.gaps.json", "part-1.ogg", "part-1.peaks.bin"],
        "no temporary file is left behind"
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn pushes_after_finish_are_ignored() {
    let dir = temp_dir("recorder-after");
    let recorder = AudioRecorder::start(dir.clone(), 1, config()).unwrap();
    let pusher = recorder.pusher();
    pusher.push(&tone(440.0, 1.0, 0.5));
    let part = recorder.finish().unwrap();
    let before = std::fs::read(dir.join("part-1.ogg")).unwrap();

    pusher.push(&tone(440.0, 1.0, 0.5));
    pusher.push(&[0.1; 10]);

    assert_eq!(std::fs::read(dir.join("part-1.ogg")).unwrap(), before);
    assert_eq!(part.duration_ms, 1_000);
    assert!(
        lock(&pusher.shared.producer).gaps.is_empty(),
        "not a gap either"
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_slow_encoder_drops_chunks_as_one_gap_and_push_never_blocks() {
    let dir = temp_dir("recorder-slow");
    let fs = TestFs::new();
    let gate = Arc::clone(&fs.gate);
    let gaps_seen = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&gaps_seen);
    let recorder = start_with(
        fs,
        &dir,
        RecorderConfig {
            on_gap: Some(Arc::new(move |start, duration| {
                seen.lock().unwrap().push((start, duration));
            })),
            queue_samples: SHORT_QUEUE,
            ..config()
        },
    );

    // The headers are already written; close the gate so the first audio page stalls the encoder.
    gate.set(false);
    recorder.push(&tone(440.0, 2.0, 0.5));
    wait_until("the encoder to take the first chunk", || {
        recorder.queued_samples() == 0
    });

    let mut slowest = Duration::ZERO;
    for _ in 0..9 {
        let started = Instant::now();
        recorder.push(&tone(440.0, 1.0, 0.5));
        slowest = slowest.max(started.elapsed());
    }
    assert!(
        slowest < Duration::from_millis(50),
        "slowest push {slowest:?}"
    );
    // Five seconds fit in the queue (2 s taken, then 5 x 1 s); the last four chunks were dropped.
    assert_eq!(recorder.queued_samples(), 5 * 16_000);
    assert_eq!(
        *gaps_seen.lock().unwrap(),
        vec![(7_000, 1_000)],
        "one callback per gap"
    );

    gate.set(true);
    wait_until("the queue to drain", || recorder.queued_samples() == 0);
    recorder.push(&tone(700.0, 1.0, 0.5));
    let part = recorder.finish().unwrap();

    assert_eq!(
        part.gaps,
        vec![Gap {
            start_ms: 7_000,
            duration_ms: 4_000
        }]
    );
    // The dropped four seconds are silence in the file, so its timeline matches the dictation.
    assert_eq!(part.duration_ms, 12_000);
    let json = std::fs::read_to_string(dir.join("part-1.gaps.json")).unwrap();
    assert_eq!(json, r#"[{"startMs":7000,"durationMs":4000}]"#);
    let decoded = decode(&std::fs::read(dir.join("part-1.ogg")).unwrap());
    assert_eq!(decoded.pcm.len(), 12 * 16_000);
    let silent = &decoded.pcm[7 * 16_000..11 * 16_000];
    let after = &decoded.pcm[11 * 16_000..];
    assert!(goertzel(after, 700.0) > 1_000.0 * goertzel(silent, 700.0));
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_gap_at_the_very_end_is_still_silence_in_the_file() {
    let dir = temp_dir("recorder-tail");
    let fs = TestFs::new();
    let gate = Arc::clone(&fs.gate);
    let recorder = start_with(fs, &dir, short_queue(config()));
    gate.set(false);
    recorder.push(&tone(440.0, 2.0, 0.5));
    wait_until("the encoder to take the first chunk", || {
        recorder.queued_samples() == 0
    });
    for _ in 0..7 {
        recorder.push(&tone(440.0, 1.0, 0.5));
    }
    gate.set(true);
    let part = recorder.finish().unwrap();
    assert_eq!(part.gaps.len(), 1);
    assert_eq!(part.duration_ms, 9_000);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_failing_disk_write_fails_finish_but_never_the_capture_side() {
    let dir = temp_dir("recorder-disk");
    // Count the sink writes the two header pages take, then fail every one after them.
    let probe = TestFs::new();
    let counter = Arc::clone(&probe.sink_writes);
    let probe_dir = temp_dir("recorder-disk-probe");
    let probe_recorder = start_with(probe, &probe_dir, config());
    let header_writes = counter.load(Ordering::SeqCst);
    drop(probe_recorder);
    assert!(header_writes >= 2);
    let _ = std::fs::remove_dir_all(probe_dir);
    let fs = TestFs {
        sink_writes_ok: Some(header_writes),
        ..TestFs::new()
    };
    let recorder = start_with(fs, &dir, config());
    let mut slowest = Duration::ZERO;
    // Two batches that fit the queue: the second one arrives after the disk already failed.
    for _ in 0..2 {
        for _ in 0..4 {
            let started = Instant::now();
            recorder.push(&tone(440.0, 1.0, 0.5));
            slowest = slowest.max(started.elapsed());
        }
        wait_until("the failed encoder to keep draining", || {
            recorder.queued_samples() == 0
        });
    }
    assert!(
        slowest < Duration::from_millis(50),
        "slowest push {slowest:?}"
    );
    assert!(
        lock(&recorder.shared.producer).gaps.is_empty(),
        "a failed disk is not a gap"
    );
    let started = Instant::now();
    let result = recorder.finish();
    assert!(
        started.elapsed() < Duration::from_secs(5),
        "finish must not hang"
    );
    assert!(matches!(result, Err(DictationError::Io(_))), "{result:?}");
    assert!(!dir.join("part-1.peaks.bin").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn the_first_write_failure_is_reported_once_while_the_capture_side_goes_on() {
    let dir = temp_dir("recorder-failure-callback");
    let probe = TestFs::new();
    let counter = Arc::clone(&probe.sink_writes);
    let probe_dir = temp_dir("recorder-failure-probe");
    drop(start_with(probe, &probe_dir, config()));
    let header_writes = counter.load(Ordering::SeqCst);
    let _ = std::fs::remove_dir_all(probe_dir);
    let reports = Arc::new(Mutex::new(Vec::<String>::new()));
    let sink = Arc::clone(&reports);
    let recorder = start_with(
        TestFs {
            sink_writes_ok: Some(header_writes),
            ..TestFs::new()
        },
        &dir,
        RecorderConfig {
            on_failure: Some(Arc::new(move |why| sink.lock().unwrap().push(why))),
            ..config()
        },
    );
    for _ in 0..3 {
        recorder.push(&tone(440.0, 1.0, 0.5));
        wait_until("the encoder to drain", || recorder.queued_samples() == 0);
    }
    wait_until("the failure report", || !reports.lock().unwrap().is_empty());
    recorder.push(&tone(440.0, 1.0, 0.5));
    wait_until("the encoder to drain again", || {
        recorder.queued_samples() == 0
    });
    assert_eq!(reports.lock().unwrap().len(), 1, "one report per failure");
    assert!(reports.lock().unwrap()[0].contains("injected disk write failure"));
    assert!(recorder.finish().is_err());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_failed_finish_step_leaves_no_half_written_peaks_file() {
    for step in ["write_synced", "rename"] {
        let dir = temp_dir(&format!("recorder-{step}"));
        let recorder = start_with(TestFs::failing(step), &dir, config());
        recorder.push(&tone(440.0, 1.0, 0.5));
        let result = recorder.finish();
        assert!(
            matches!(result, Err(DictationError::Io(_))),
            "{step}: {result:?}"
        );
        assert_eq!(
            names_in(&dir),
            ["part-1.ogg"],
            "{step}: only the stream remains"
        );
        assert!(
            ends_with_eos(&dir.join("part-1.ogg")),
            "{step}: the stream is complete"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[test]
fn a_failed_file_or_directory_fsync_is_reported() {
    for step in ["sink_sync", "sync_dir"] {
        let dir = temp_dir(&format!("recorder-{step}"));
        let recorder = start_with(TestFs::failing(step), &dir, config());
        recorder.push(&tone(440.0, 1.0, 0.5));
        let result = recorder.finish();
        assert!(
            matches!(result, Err(DictationError::Io(_))),
            "{step}: {result:?}"
        );
        assert!(
            !names_in(&dir).iter().any(|n| n.ends_with(".tmp")),
            "{step}: {:?}",
            names_in(&dir)
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}

#[test]
fn a_part_file_that_already_exists_is_refused_and_left_untouched() {
    let dir = temp_dir("recorder-exists");
    std::fs::write(dir.join("part-1.ogg"), b"someone else's audio").unwrap();
    let result = AudioRecorder::start(dir.clone(), 1, config());
    match result {
        Err(DictationError::Io(error)) => {
            assert_eq!(error.kind(), io::ErrorKind::AlreadyExists)
        }
        other => panic!("expected AlreadyExists, got {:?}", other.map(|_| ())),
    }
    assert_eq!(
        std::fs::read(dir.join("part-1.ogg")).unwrap(),
        b"someone else's audio"
    );
    // The next part index is free.
    AudioRecorder::start(dir.clone(), 2, config())
        .unwrap()
        .finish()
        .unwrap();
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn dropping_a_recorder_without_finish_still_ends_the_stream() {
    let dir = temp_dir("recorder-drop");
    {
        let recorder = AudioRecorder::start(dir.clone(), 1, config()).unwrap();
        recorder.push(&tone(440.0, 1.5, 0.5));
    }
    let decoded = decode(&std::fs::read(dir.join("part-1.ogg")).unwrap());
    assert!(decoded.ended);
    assert_eq!(decoded.pcm.len(), 24_000);
    assert!(dir.join("part-1.peaks.bin").exists());
    assert!(dir.join("part-1.gaps.json").exists());
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_stuck_encoder_times_finish_out_and_the_file_still_ends_cleanly_later() {
    let dir = temp_dir("recorder-stuck");
    let fs = TestFs::new();
    let gate = Arc::clone(&fs.gate);
    let recorder = start_with(
        fs,
        &dir,
        RecorderConfig {
            finish_timeout: Duration::from_millis(150),
            ..config()
        },
    );
    gate.set(false);
    recorder.push(&tone(440.0, 2.0, 0.5));
    wait_until("the encoder to take the chunk", || {
        recorder.queued_samples() == 0
    });

    let started = Instant::now();
    let result = recorder.finish();
    assert!(started.elapsed() < Duration::from_secs(5));
    assert!(
        matches!(result, Err(DictationError::Storage(_))),
        "{result:?}"
    );

    gate.set(true);
    let ogg = dir.join("part-1.ogg");
    wait_until("the stream to end once the disk answers", || {
        ends_with_eos(&ogg)
    });
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_start_that_cannot_write_the_headers_leaves_no_file_behind() {
    let dir = temp_dir("recorder-headers");
    let fs = TestFs {
        sink_writes_ok: Some(0),
        ..TestFs::new()
    };
    let result = AudioRecorder::start_with(Arc::new(fs), dir.clone(), 1, config());
    assert!(matches!(result, Err(DictationError::Io(_))));
    assert!(names_in(&dir).is_empty());
    let _ = std::fs::remove_dir_all(dir);
}

#[cfg(unix)]
#[test]
fn files_and_the_directory_are_private_to_the_user() {
    use std::os::unix::fs::PermissionsExt;
    let root = temp_dir("recorder-perms");
    let dir = root.join("audio").join("note");
    let recorder = AudioRecorder::start(dir.clone(), 1, config()).unwrap();
    recorder.push(&tone(440.0, 0.5, 0.5));
    recorder.finish().unwrap();
    let mode = |path: &Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!(mode(&dir), 0o700);
    assert_eq!(mode(&root.join("audio")), 0o700);
    for name in ["part-1.ogg", "part-1.peaks.bin", "part-1.gaps.json"] {
        assert_eq!(mode(&dir.join(name)), 0o600, "{name}");
    }
    let _ = std::fs::remove_dir_all(root);
}

#[test]
fn a_flag_proves_the_gate_helper_blocks() {
    // Guards the test double itself: a closed gate really holds a writer.
    let gate = Gate::new(false);
    let released = Arc::new(AtomicBool::new(false));
    let (g, r) = (Arc::clone(&gate), Arc::clone(&released));
    let thread = std::thread::spawn(move || {
        g.wait();
        r.store(true, Ordering::SeqCst);
    });
    std::thread::sleep(Duration::from_millis(100));
    assert!(!released.load(Ordering::SeqCst));
    gate.set(true);
    thread.join().unwrap();
    assert!(released.load(Ordering::SeqCst));
}

fn stereo_config() -> RecorderConfig {
    RecorderConfig {
        channels: AudioChannels::Stereo,
        ..config()
    }
}

#[test]
fn the_default_recorder_is_mono_and_a_part_reports_its_layout() {
    assert_eq!(RecorderConfig::default().channels, AudioChannels::Mono);
    let dir = temp_dir("recorder-layout");
    let mono = AudioRecorder::start(dir.clone(), 1, config()).unwrap();
    assert_eq!(mono.finish().unwrap().channels, AudioChannels::Mono);
    let stereo = AudioRecorder::start(dir.clone(), 2, stereo_config()).unwrap();
    assert_eq!(stereo.finish().unwrap().channels, AudioChannels::Stereo);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn stereo_chunks_arrive_in_order_on_the_right_channels() {
    let dir = temp_dir("recorder-stereo-order");
    let interleaved = interleave(&tone(440.0, 2.0, 0.5), &tone(880.0, 2.0, 0.5));
    let recorder = AudioRecorder::start(dir.clone(), 1, stereo_config()).unwrap();
    // 777 is odd: each piece ends mid frame, and the recorder drops that half frame, so use an
    // even size here and test the odd one separately.
    for piece in interleaved.chunks(778) {
        recorder.push(piece);
    }
    let part = recorder.finish().unwrap();
    assert_eq!(part.duration_ms, 2_000);
    assert!(part.gaps.is_empty());
    let on_disk = std::fs::read(dir.join("part-1.ogg")).unwrap();
    assert_eq!(part.bytes, on_disk.len() as u64);

    let mut direct = Vec::new();
    let mut writer = OggOpusWriter::with_channels(&mut direct, 7, AudioChannels::Stereo).unwrap();
    writer.write(&interleaved).unwrap();
    writer.finish().unwrap();
    assert_eq!(on_disk, direct);

    let decoded = decode_stereo(&on_disk);
    assert!(goertzel(&decoded.left, 440.0) > 1_000.0 * goertzel(&decoded.left, 880.0));
    assert!(goertzel(&decoded.right, 880.0) > 1_000.0 * goertzel(&decoded.right, 440.0));
    // One peak per 20 ms window, whatever the channel count.
    assert_eq!(
        std::fs::read(dir.join("part-1.peaks.bin")).unwrap().len(),
        100
    );
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn an_odd_stereo_chunk_loses_its_half_frame_instead_of_shifting_the_channels() {
    let dir = temp_dir("recorder-stereo-odd");
    let left = tone(440.0, 2.0, 0.5);
    let right = tone(880.0, 2.0, 0.5);
    let interleaved = interleave(&left, &right);
    let recorder = AudioRecorder::start(dir.clone(), 1, stereo_config()).unwrap();
    // The first chunk is 1 s of frames plus a stray left value; the second starts on a frame.
    let split = 2 * 16_000;
    recorder.push(&interleaved[..split + 1]);
    recorder.push(&interleaved[split..]);
    let part = recorder.finish().unwrap();

    assert_eq!(part.duration_ms, 2_000, "the stray value is not a frame");
    assert!(part.gaps.is_empty(), "dropping a half frame is not a gap");
    let decoded = decode_stereo(&std::fs::read(dir.join("part-1.ogg")).unwrap());
    assert_eq!(decoded.left.len(), 32_000);
    assert!(goertzel(&decoded.left, 440.0) > 1_000.0 * goertzel(&decoded.left, 880.0));
    assert!(goertzel(&decoded.right, 880.0) > 1_000.0 * goertzel(&decoded.right, 440.0));

    // A chunk of one value has no frame at all.
    let recorder = AudioRecorder::start(dir.clone(), 2, stereo_config()).unwrap();
    recorder.push(&[0.5]);
    assert_eq!(recorder.finish().unwrap().duration_ms, 0);
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_stereo_gap_is_silence_on_both_channels_and_as_long_as_the_mono_gap() {
    // The same scenario as the mono slow-encoder test, in frames: 2 s taken, 5 x 1 s queued,
    // four seconds dropped, 1 s after.
    let dir = temp_dir("recorder-stereo-slow");
    let fs = TestFs::new();
    let gate = Arc::clone(&fs.gate);
    let gaps_seen = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&gaps_seen);
    let recorder = start_with(
        fs,
        &dir,
        RecorderConfig {
            on_gap: Some(Arc::new(move |start, duration| {
                seen.lock().unwrap().push((start, duration));
            })),
            queue_samples: SHORT_QUEUE,
            ..stereo_config()
        },
    );
    let stereo_tone =
        |seconds: f32| interleave(&tone(440.0, seconds, 0.5), &tone(880.0, seconds, 0.5));

    gate.set(false);
    recorder.push(&stereo_tone(2.0));
    wait_until("the encoder to take the first chunk", || {
        recorder.queued_samples() == 0
    });
    for _ in 0..9 {
        recorder.push(&stereo_tone(1.0));
    }
    assert_eq!(
        recorder.queued_samples(),
        5 * 16_000,
        "the queue counts frames, not values"
    );
    assert_eq!(*gaps_seen.lock().unwrap(), vec![(7_000, 1_000)]);

    gate.set(true);
    wait_until("the queue to drain", || recorder.queued_samples() == 0);
    recorder.push(&interleave(
        &tone(700.0, 1.0, 0.5),
        &tone(1_300.0, 1.0, 0.5),
    ));
    let part = recorder.finish().unwrap();

    assert_eq!(
        part.gaps,
        vec![Gap {
            start_ms: 7_000,
            duration_ms: 4_000
        }],
        "the same gap the mono recorder reports"
    );
    assert_eq!(part.duration_ms, 12_000);
    let decoded = decode_stereo(&std::fs::read(dir.join("part-1.ogg")).unwrap());
    assert_eq!(decoded.left.len(), 12 * 16_000);
    assert_eq!(decoded.right.len(), 12 * 16_000);
    // Stay 100 ms away from the edges: the codec smears a tone a little into the silence.
    let range = 7 * 16_000 + 1_600..11 * 16_000 - 1_600;
    let after = 11 * 16_000 + 1_600..;
    for (name, channel, freq) in [
        ("left", &decoded.left, 700.0),
        ("right", &decoded.right, 1_300.0),
    ] {
        let silent = &channel[range.clone()];
        let tail = &channel[after.clone()];
        assert!(
            goertzel(tail, freq) > 1_000.0 * goertzel(silent, freq),
            "{name} has silence in the gap and audio after it"
        );
        let peak = silent.iter().fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak < 0.01, "{name} gap peak {peak}");
    }
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_stereo_gap_at_the_very_end_is_silence_on_both_channels() {
    let dir = temp_dir("recorder-stereo-tail");
    let fs = TestFs::new();
    let gate = Arc::clone(&fs.gate);
    let recorder = start_with(fs, &dir, short_queue(stereo_config()));
    let chunk = |seconds: f32| interleave(&tone(440.0, seconds, 0.5), &tone(880.0, seconds, 0.5));
    gate.set(false);
    recorder.push(&chunk(2.0));
    wait_until("the encoder to take the first chunk", || {
        recorder.queued_samples() == 0
    });
    for _ in 0..7 {
        recorder.push(&chunk(1.0));
    }
    gate.set(true);
    let part = recorder.finish().unwrap();
    assert_eq!(part.gaps.len(), 1);
    assert_eq!(part.duration_ms, 9_000);
    let decoded = decode_stereo(&std::fs::read(dir.join("part-1.ogg")).unwrap());
    assert_eq!(decoded.left.len(), 9 * 16_000);
    let tail = 7 * 16_000 + 1_600..;
    for channel in [&decoded.left, &decoded.right] {
        let peak = channel[tail.clone()]
            .iter()
            .fold(0.0f32, |m, s| m.max(s.abs()));
        assert!(peak < 0.01, "tail peak {peak}");
    }
    let _ = std::fs::remove_dir_all(dir);
}
