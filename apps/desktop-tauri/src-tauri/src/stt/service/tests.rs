use std::sync::mpsc;

use serde_json::json;

use super::*;
use crate::stt::process::{read_record, PidRecord};
use crate::stt::test_support::{
    wait_for, FakeProc, Fixture, Harness, Options, Step, FIRST_PID, MODEL_ID, READY_REPLY,
    START_TICKS, WHISPER_ID,
};
use crate::stt::wire::DropReason;

fn speech(text: &str) -> String {
    json!({ "text": text }).to_string()
}

fn engine_of(harness: &Harness) -> EngineState {
    harness.service.status().engine
}

fn failed_message(harness: &Harness) -> String {
    match engine_of(harness) {
        EngineState::Failed { message } => message,
        other => panic!("expected failed, got {other:?}"),
    }
}

fn samples() -> Vec<f32> {
    vec![0.25; 3200]
}

fn pid_record_exists(harness: &Harness) -> bool {
    read_record(&harness.paths.pid_file()).is_some()
}

// ---------------------------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------------------------

#[test]
fn building_the_service_and_asking_for_its_status_touches_nothing() {
    let harness = Harness::new();
    let first = harness.service.status();
    let second = harness.service.status();
    assert_eq!(first, second);

    assert_eq!(harness.source.opens(), 0, "no HTTP request");
    assert_eq!(harness.spawner.spawns(), 0, "no process");
    assert_eq!(harness.script.connects(), 0, "no link");
    assert!(!harness.paths.root.exists(), "nothing written to disk");

    assert!(first.supported);
    assert_eq!(first.engine, EngineState::NotInstalled);
    assert_eq!(first.install, None);
    assert_eq!(first.catalog_problems, vec!["problem entry: bad"]);
    let model = &first.models[0];
    assert_eq!(model.id, MODEL_ID);
    assert!(!model.installed);
    assert!(model.supported);
    assert_eq!(model.bytes, 6100.0);
}

/// `<dir>.old`, the name a swap moves the previous install to.
fn old_of(dir: &Path) -> PathBuf {
    let mut name = dir.file_name().expect("dir name").to_os_string();
    name.push(".old");
    dir.with_file_name(name)
}

/// Leaves the model as a crash between the two renames of a swap leaves it: the install sits at
/// `<dir>.old` and the final directory is absent.
fn interrupted_swap(paths: &SttPaths, fixture: &Fixture) {
    let model = paths.model_dir(MODEL_ID).unwrap();
    fs::create_dir_all(&model).unwrap();
    for (name, data) in &fixture.contents {
        fs::write(model.join(name), data).unwrap();
    }
    fs::rename(&model, old_of(&model)).unwrap();
}

#[test]
fn building_the_service_restores_an_install_left_aside_by_an_interrupted_swap() {
    let harness = Harness::with(Options {
        prepare: Some(Box::new(interrupted_swap)),
        ..Options::default()
    });
    let model = harness.paths.model_dir(MODEL_ID).unwrap();
    assert!(model.is_dir());
    assert!(!old_of(&model).exists());

    let status = harness.service.status();
    assert!(status.models[0].installed);
    assert_eq!(status.engine, EngineState::Stopped);
    assert_eq!(status.catalog_problems, vec!["problem entry: bad"]);
}

/// A syncer whose directory sync always fails, so a restore reports instead of finishing.
struct BrokenDirSync;

impl Syncer for BrokenDirSync {
    fn sync_file(&self, _path: &Path) -> std::io::Result<()> {
        Ok(())
    }

    fn sync_dir(&self, _path: &Path) -> std::io::Result<()> {
        Err(std::io::Error::other("injected sync failure"))
    }
}

#[test]
fn a_failed_restore_becomes_a_status_problem_and_never_fails_the_constructor() {
    let harness = Harness::with(Options {
        prepare: Some(Box::new(interrupted_swap)),
        syncer: Some(Arc::new(BrokenDirSync)),
        ..Options::default()
    });
    let problems = harness.service.status().catalog_problems;
    assert_eq!(problems[0], "problem entry: bad");
    assert_eq!(problems.len(), 2, "the model: {problems:?}");
    assert!(
        problems[1..]
            .iter()
            .all(|p| p.contains("injected sync failure")),
        "{problems:?}"
    );
}

#[test]
fn an_install_restores_an_interrupted_swap_before_any_download() {
    let harness = Harness::installed();
    let model = harness.paths.model_dir(MODEL_ID).unwrap();
    fs::rename(&model, old_of(&model)).unwrap();

    harness
        .service
        .run_install(&harness.fixture.entry, &CancelToken::new());

    assert_eq!(harness.source.opens(), 0, "nothing was downloaded");
    assert!(model.is_dir() && !old_of(&model).exists());
    assert_eq!(harness.service.status().install, None);
}

#[test]
fn a_build_without_an_engine_is_unsupported_and_refuses_everything() {
    // `ENGINE_COMPILED` is a build constant, so the catalog stands in for it: a catalog whose
    // only model names an adapter the build cannot run reads exactly like a build with no engine.
    let harness = Harness::with(Options {
        catalog_adapter: Some("transcribe_rs_sense_voice"),
        ..Options::default()
    });
    let status = harness.service.status();
    assert!(!status.supported);
    assert_eq!(status.engine, EngineState::Unsupported);
    assert!(harness
        .service
        .install(MODEL_ID)
        .unwrap_err()
        .contains("cannot be run"));
    assert!(harness.service.start(MODEL_ID).is_err());
    assert_eq!(harness.source.opens(), 0);
    assert_eq!(harness.spawner.spawns(), 0);
}

#[test]
fn a_legacy_sherpa_model_directory_reads_as_not_installed() {
    let harness = Harness::new();
    let dir = harness.paths.model_dir(MODEL_ID).unwrap();
    fs::create_dir_all(&dir).unwrap();
    for name in [
        "encoder.int8.onnx",
        "decoder.int8.onnx",
        "joiner.int8.onnx",
        "tokens.txt",
    ] {
        fs::write(dir.join(name), b"legacy").unwrap();
    }
    assert!(!harness.service.model_ready(MODEL_ID));
    let status = harness.service.status();
    assert!(!status.models[0].installed);
    assert_eq!(status.engine, EngineState::NotInstalled);
    assert!(harness
        .service
        .start(MODEL_ID)
        .unwrap_err()
        .contains("is not installed"));
    assert_eq!(harness.spawner.spawns(), 0);
}

#[test]
fn installed_files_make_the_engine_stopped_and_a_wrong_size_does_not_count() {
    let harness = Harness::installed();
    let status = harness.service.status();
    assert!(status.models[0].installed);
    assert_eq!(status.engine, EngineState::Stopped);

    let file = harness.paths.model_dir(MODEL_ID).unwrap().join("vocab.txt");
    fs::write(&file, b"short").unwrap();
    let status = harness.service.status();
    assert!(
        !status.models[0].installed,
        "a truncated file is not installed"
    );
    assert_eq!(status.engine, EngineState::NotInstalled);
}

#[test]
fn a_model_with_no_engine_is_listed_but_never_installed_or_started() {
    let harness = Harness::installed();
    let status = harness.service.status();
    let whisper = status.models.iter().find(|m| m.id == WHISPER_ID).unwrap();
    assert!(!whisper.supported);
    assert!(!whisper.installed);

    let error = harness.service.install(WHISPER_ID).unwrap_err();
    assert!(error.contains("cannot be run"), "{error}");
    let error = harness.service.start(WHISPER_ID).unwrap_err();
    assert!(error.contains("cannot be run"), "{error}");
    assert_eq!(harness.source.opens(), 0);
    assert_eq!(harness.spawner.spawns(), 0);
}

// ---------------------------------------------------------------------------------------------
// Install
// ---------------------------------------------------------------------------------------------

fn finished(harness: &Harness) -> bool {
    harness
        .service
        .status()
        .install
        .is_none_or(|i| i.error.is_some() || i.cancelled)
}

#[test]
fn install_downloads_the_model_and_reports_progress() {
    let harness = Harness::new();
    harness.serve_downloads();
    let seen = Arc::new(Mutex::new(Vec::new()));
    {
        let service = Arc::downgrade(&harness.service);
        let seen = Arc::clone(&seen);
        harness.source.on_open(Arc::new(move || {
            if let Some(service) = service.upgrade() {
                seen.lock().unwrap().push(service.status().install);
            }
        }));
    }

    harness.service.install(MODEL_ID).expect("install");
    assert!(
        harness.service.status().install.is_some() || harness.service.status().models[0].installed,
        "the install is visible at once"
    );
    wait_for("the install to finish", || {
        harness.service.status().models[0].installed && harness.service.status().install.is_none()
    });

    let status = harness.service.status();
    assert_eq!(status.install, None, "success leaves no install status");
    assert_eq!(status.engine, EngineState::Stopped);
    assert_eq!(
        harness.spawner.spawns(),
        0,
        "installing never starts anything"
    );

    assert_eq!(harness.source.urls().len(), 4, "the four model files");

    let seen = seen.lock().unwrap();
    let during: Vec<&InstallStatus> = seen.iter().flatten().collect();
    assert_eq!(during.len(), 4);
    assert!(during.iter().all(|s| s.error.is_none() && !s.cancelled));
    assert!(during.iter().all(|s| s.total_bytes == 6100.0));
    assert!(
        during
            .iter()
            .any(|s| s.done_bytes > 0.0 && !s.file.is_empty()),
        "{during:?}"
    );
}

#[test]
fn installing_what_is_installed_does_nothing() {
    let harness = Harness::installed();
    harness.service.install(MODEL_ID).expect("no-op");
    assert_eq!(harness.source.opens(), 0);
    assert_eq!(harness.service.status().install, None);
}

#[test]
fn install_refuses_an_unknown_model_id() {
    let harness = Harness::new();
    let error = harness.service.install("nope").unwrap_err();
    assert!(error.contains("unknown model"), "{error}");
    let error = harness.service.install("../escape").unwrap_err();
    assert!(error.contains("unknown model"), "{error}");
    assert_eq!(harness.source.opens(), 0);
}

#[test]
fn a_second_install_is_refused_while_one_runs() {
    let harness = Harness::new();
    harness.serve_downloads();
    let (opened_tx, opened_rx) = mpsc::channel::<()>();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let opened_tx = Mutex::new(opened_tx);
    let release_rx = Mutex::new(release_rx);
    harness.source.on_open(Arc::new(move || {
        let _ = opened_tx.lock().unwrap().send(());
        let _ = release_rx
            .lock()
            .unwrap()
            .recv_timeout(Duration::from_secs(10));
    }));

    harness.service.install(MODEL_ID).expect("first");
    opened_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the first download started");
    let error = harness.service.install(MODEL_ID).unwrap_err();
    assert!(error.contains("already running"), "{error}");

    for _ in 0..8 {
        let _ = release_tx.send(());
    }
    wait_for("the first install to finish", || {
        harness.service.status().models[0].installed && harness.service.status().install.is_none()
    });
}

#[test]
fn cancelling_stops_the_install_and_reports_it_cancelled() {
    let harness = Harness::new();
    harness.serve_downloads();
    {
        let service = Arc::downgrade(&harness.service);
        harness.source.on_open(Arc::new(move || {
            if let Some(service) = service.upgrade() {
                service.cancel_install();
            }
        }));
    }
    harness.service.install(MODEL_ID).expect("install");
    wait_for("the cancel", || finished(&harness));

    let install = harness.service.status().install.expect("a status stays");
    assert!(install.cancelled);
    assert_eq!(install.error, None);
    assert!(!harness.service.status().models[0].installed);

    // The slot is free again: a new install is accepted.
    harness.source.on_open(Arc::new(|| {}));
    harness
        .service
        .install(MODEL_ID)
        .expect("a retry is allowed");
    wait_for("the retry", || harness.service.status().models[0].installed);
}

#[test]
fn a_failed_download_is_reported_with_its_error() {
    let harness = Harness::new();
    // Nothing is served: the first request is a 404.
    harness.service.install(MODEL_ID).expect("install starts");
    wait_for("the failure", || finished(&harness));
    let install = harness.service.status().install.expect("status");
    assert!(!install.cancelled);
    assert!(install.error.unwrap().contains("404"));
    assert_eq!(harness.service.status().engine, EngineState::NotInstalled);
}

// ---------------------------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------------------------

#[test]
fn start_needs_the_model() {
    let harness = Harness::new();
    let error = harness.service.start(MODEL_ID).unwrap_err();
    assert!(error.contains("is not installed"), "{error}");
    assert_eq!(harness.spawner.spawns(), 0);
    assert_eq!(engine_of(&harness), EngineState::NotInstalled);
}

#[test]
fn start_launches_the_sidecar_and_is_ready_after_a_decode_answers() {
    let harness = Harness::installed();
    harness.start_ready();

    assert_eq!(engine_of(&harness), EngineState::Ready);
    assert_eq!(harness.spawner.spawns(), 1);
    let spec = harness.spawner.spec(0);
    assert_eq!(
        spec.binary,
        crate::stt::test_support::test_config().worker_program
    );
    assert_eq!(spec.cwd, harness.paths.model_dir(MODEL_ID).unwrap());
    let args: Vec<String> = spec
        .args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    assert_eq!(args[0], "--stt-worker");
    assert_eq!(args[1..3], ["--adapter", "transcribe_rs_parakeet"]);
    assert_eq!(args[3], "--model-dir");
    assert_eq!(args[5..], ["--threads", "2"]);
    assert!(!args.iter().any(|a| a.contains("port")), "no port");
    assert!(spec.env.is_empty(), "the worker needs no library path");

    let probe = &harness.script.frames()[0];
    assert_eq!(
        probe.len(),
        4 + 1 + 4 + 6400,
        "the readiness probe is 100 ms of silence"
    );
    assert_eq!(probe, &crate::stt::wire::silence_probe_frame());
    assert_eq!(
        harness.script.connects(),
        1,
        "one link, built from the pipes"
    );

    let record = read_record(&harness.paths.pid_file()).expect("pid record");
    assert_eq!(record.pid, FIRST_PID);
    assert_eq!(record.started_at_ticks, START_TICKS);

    // Asking again while it runs changes nothing.
    harness.service.start(MODEL_ID).expect("idempotent");
    assert_eq!(harness.spawner.spawns(), 1);
}

#[test]
fn readiness_waits_one_exchange_for_the_whole_readiness_timeout() {
    let harness = Harness::installed();
    harness.start_ready();

    assert_eq!(engine_of(&harness), EngineState::Ready);
    assert_eq!(
        harness.script.exchange_timeouts(),
        vec![crate::stt::test_support::test_config().readiness_timeout],
        "the worker loads its model before it answers, so there is one long wait and no retry"
    );
}

#[test]
fn a_sidecar_that_never_answers_fails_the_start_and_is_killed() {
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the sidecar did not answer in time".into()));
    let error = harness.service.start(MODEL_ID).unwrap_err();

    assert!(error.contains("not ready"), "{error}");
    assert!(error.contains("did not answer in time"), "{error}");
    assert_eq!(harness.spawner.child(0).kills(), 1, "no orphan");
    assert!(!pid_record_exists(&harness), "no pid record");
    assert_eq!(failed_message(&harness), error);
}

#[test]
fn a_later_start_retries_after_a_failure() {
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the sidecar did not answer in time".into()));
    assert!(harness.service.start(MODEL_ID).is_err());
    assert!(matches!(engine_of(&harness), EngineState::Failed { .. }));

    harness.script.reply(READY_REPLY);
    harness.service.start(MODEL_ID).expect("the retry works");
    assert_eq!(engine_of(&harness), EngineState::Ready);
    assert_eq!(
        harness.spawner.spawns(),
        2,
        "a fresh sidecar, not the failed one"
    );
    assert_eq!(harness.script.connects(), 2, "a fresh link too");
    assert!(pid_record_exists(&harness));
}

#[test]
fn a_child_that_exits_during_readiness_fails_with_its_stderr_tail() {
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the worker closed its output".into()));
    harness
        .spawner
        .doom_next(1, 3, "could not load the model\n");
    let error = harness.service.start(MODEL_ID).unwrap_err();

    assert_eq!(error, "exited with 3: could not load the model");
    assert_eq!(failed_message(&harness), error);
    assert!(!pid_record_exists(&harness));
}

#[test]
fn a_reply_that_is_not_json_is_not_ready() {
    let harness = Harness::installed();
    harness
        .script
        .set_default_reply("<html>not a decode</html>");
    let error = harness.service.start(MODEL_ID).unwrap_err();

    assert!(error.contains("not ready"), "{error}");
    assert!(error.contains("not valid JSON"), "{error}");
    assert_eq!(harness.spawner.child(0).kills(), 1);
    assert!(matches!(engine_of(&harness), EngineState::Failed { .. }));
}

#[test]
fn a_failed_spawn_is_a_failed_start_without_a_record() {
    let harness = Harness::installed();
    harness.spawner.fail_spawns();
    let error = harness.service.start(MODEL_ID).unwrap_err();
    assert!(error.contains("injected spawn failure"), "{error}");
    assert!(!pid_record_exists(&harness));
    assert!(matches!(engine_of(&harness), EngineState::Failed { .. }));
}

#[test]
fn a_stop_during_a_start_abandons_it_and_kills_the_late_sidecar() {
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the worker closed its output".into()));
    {
        let service = Arc::downgrade(&harness.service);
        harness.script.on_exchange(Arc::new(move || {
            if let Some(service) = service.upgrade() {
                service.stop();
            }
        }));
    }
    let error = harness.service.start(MODEL_ID).unwrap_err();
    assert!(error.contains("stopped while it was starting"), "{error}");
    assert_eq!(engine_of(&harness), EngineState::Stopped, "not failed");
    assert_eq!(harness.spawner.child(0).kills(), 1);
    assert!(!pid_record_exists(&harness));
}

#[test]
fn a_stop_kills_the_child_that_is_still_starting_at_once() {
    use std::sync::atomic::{AtomicUsize, Ordering};
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the worker closed its output".into()));
    let killed_when_stop_returned = Arc::new(AtomicUsize::new(usize::MAX));
    {
        let service = Arc::downgrade(&harness.service);
        let spawner = Arc::clone(&harness.spawner);
        let seen = Arc::clone(&killed_when_stop_returned);
        harness.script.on_exchange(Arc::new(move || {
            if let Some(service) = service.upgrade() {
                service.stop();
                // Not "on the next probe": the kill happened inside `stop` itself.
                seen.store(spawner.child(0).kills(), Ordering::SeqCst);
            }
        }));
    }
    let error = harness.service.start(MODEL_ID).unwrap_err();
    assert!(error.contains("stopped while it was starting"), "{error}");
    assert_eq!(killed_when_stop_returned.load(Ordering::SeqCst), 1);
    assert_eq!(
        harness.spawner.child(0).kills(),
        1,
        "killed once, not twice"
    );
    assert!(!pid_record_exists(&harness));
}

#[test]
fn installing_an_already_installed_model_clears_a_stale_failure() {
    let harness = Harness::new();
    // The first attempt fails (nothing is served) and leaves its error in the status.
    harness.service.install(MODEL_ID).expect("install starts");
    wait_for("the failure", || finished(&harness));
    assert!(harness.service.status().install.unwrap().error.is_some());

    // The files appear by other means; the retry has nothing to do and must not keep the banner.
    harness.put_model();
    harness.service.install(MODEL_ID).expect("a no-op install");
    let status = harness.service.status();
    assert!(status.models[0].installed);
    assert!(
        status.install.is_none(),
        "a stale failure stayed next to an installed model: {:?}",
        status.install
    );
}

// ---------------------------------------------------------------------------------------------
// Liveness
// ---------------------------------------------------------------------------------------------

#[test]
fn ready_turns_into_failed_when_the_child_exits() {
    let harness = Harness::installed();
    harness.start_ready();
    assert_eq!(engine_of(&harness), EngineState::Ready);

    harness
        .spawner
        .child(0)
        .exit(2, "segfault in onnxruntime\n");
    assert_eq!(
        failed_message(&harness),
        "exited with 2: segfault in onnxruntime"
    );
    assert!(!pid_record_exists(&harness), "the record goes with it");
    // It stays failed; it never goes back to ready by itself.
    assert!(matches!(engine_of(&harness), EngineState::Failed { .. }));

    // A later start replaces the dead sidecar.
    harness.script.reply(READY_REPLY);
    harness.service.start(MODEL_ID).expect("restart");
    assert_eq!(engine_of(&harness), EngineState::Ready);
    assert_eq!(harness.spawner.spawns(), 2);
}

// ---------------------------------------------------------------------------------------------
// Transcribe
// ---------------------------------------------------------------------------------------------

#[test]
fn transcribe_starts_the_sidecar_and_returns_the_trimmed_text() {
    let harness = Harness::installed();
    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("  hello world \n"));

    let transcript = harness
        .service
        .transcribe(MODEL_ID, &samples())
        .expect("transcript");
    assert_eq!(transcript.text, "hello world");
    assert!(!transcript.dropped);
    assert_eq!(harness.spawner.spawns(), 1, "started on demand");

    let frames = harness.script.frames();
    assert_eq!(frames.len(), 2);
    assert_eq!(
        frames[1].len(),
        4 + 1 + 4 + 3200 * 4,
        "length, kind, rate, samples"
    );
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn transcribe_uses_the_running_sidecar_without_starting_another() {
    let harness = Harness::installed();
    harness.start_ready();
    harness.script.reply(&speech("one"));
    harness.script.reply(&speech("two"));
    assert_eq!(
        harness
            .service
            .transcribe(MODEL_ID, &samples())
            .unwrap()
            .text,
        "one"
    );
    assert_eq!(
        harness
            .service
            .transcribe(MODEL_ID, &samples())
            .unwrap()
            .text,
        "two"
    );
    assert_eq!(harness.spawner.spawns(), 1);
    assert_eq!(harness.script.connects(), 1, "the link is reused");
}

fn recording_harness() -> (Harness, Arc<Mutex<Vec<GateOutcome>>>) {
    let logged = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&logged);
    let harness = Harness::with(Options {
        drop_hook: Some(Box::new(move |outcome| {
            sink.lock().unwrap().push(outcome.clone());
        })),
        ..Options::default()
    });
    harness.put_model();
    (harness, logged)
}

fn dropped() -> Transcript {
    Transcript {
        text: String::new(),
        dropped: true,
    }
}

#[test]
fn digital_silence_is_dropped_without_any_exchange() {
    let (harness, logged) = recording_harness();
    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("Yeah."));

    let transcript = harness
        .service
        .transcribe(MODEL_ID, &vec![0.0; 48_000])
        .expect("a drop is not an error");
    assert_eq!(transcript, dropped());
    assert_eq!(harness.spawner.spawns(), 0, "no worker is even started");
    assert_eq!(harness.script.connects(), 0, "no exchange");
    assert_eq!(
        *logged.lock().unwrap(),
        vec![GateOutcome::Drop {
            reason: DropReason::Silent,
            text_len: 0
        }]
    );
}

#[test]
fn nan_samples_are_dropped_as_silence() {
    let (harness, _) = recording_harness();
    let transcript = harness
        .service
        .transcribe(MODEL_ID, &vec![f32::NAN; 16_000])
        .unwrap();
    assert_eq!(transcript, dropped());
    assert_eq!(harness.script.connects(), 0);
}

#[test]
fn a_short_burst_is_dropped_as_short_without_any_decode_request() {
    let (harness, logged) = recording_harness();
    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("Yeah."));

    // 40 ms of voice inside a longer, quiet utterance.
    let mut utterance = vec![0.001; 16_000];
    utterance[4_000..4_640].fill(0.25);
    let transcript = harness.service.transcribe(MODEL_ID, &utterance).unwrap();
    assert_eq!(transcript, dropped());
    assert_eq!(
        *logged.lock().unwrap(),
        vec![GateOutcome::Drop {
            reason: DropReason::Short,
            text_len: 0
        }]
    );
    assert_eq!(harness.spawner.spawns(), 0, "no worker is even started");
    assert_eq!(harness.script.connects(), 0, "no decode request is sent");
}

#[test]
fn a_short_spoken_word_is_kept_and_typed() {
    let (harness, logged) = recording_harness();
    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("Yeah."));

    // 300 ms of voice inside a longer, quiet utterance.
    let mut utterance = vec![0.001; 16_000];
    utterance[4_000..8_800].fill(0.25);
    let transcript = harness.service.transcribe(MODEL_ID, &utterance).unwrap();
    assert_eq!(transcript.text, "Yeah.");
    assert!(!transcript.dropped);
    assert!(logged.lock().unwrap().is_empty());
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn the_same_word_over_a_long_voice_is_kept() {
    let (harness, logged) = recording_harness();
    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("Yeah."));

    let transcript = harness
        .service
        .transcribe(MODEL_ID, &vec![0.25; 24_000])
        .unwrap();
    assert_eq!(transcript.text, "Yeah.");
    assert!(!transcript.dropped);
    assert!(logged.lock().unwrap().is_empty());
}

#[test]
fn a_real_sentence_is_kept() {
    let (harness, logged) = recording_harness();
    harness.script.reply(READY_REPLY);
    harness
        .script
        .reply(&speech("Send the report to Ana tomorrow."));

    let transcript = harness.service.transcribe(MODEL_ID, &samples()).unwrap();
    assert_eq!(transcript.text, "Send the report to Ana tomorrow.");
    assert!(!transcript.dropped);
    assert!(logged.lock().unwrap().is_empty());
}

#[test]
fn an_exchange_error_stops_the_sidecar_and_the_next_call_restarts_it() {
    let harness = Harness::installed();
    harness.script.reply(READY_REPLY);
    harness
        .script
        .push(Step::Fail("the sidecar did not answer in time".into()));
    let error = harness
        .service
        .transcribe(MODEL_ID, &samples())
        .unwrap_err();
    assert!(error.contains("did not answer in time"), "{error}");
    assert_eq!(
        harness.spawner.child(0).kills(),
        1,
        "the sidecar is stopped"
    );
    assert!(!pid_record_exists(&harness));
    assert!(failed_message(&harness).contains("did not answer in time"));

    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("back again"));
    let transcript = harness.service.transcribe(MODEL_ID, &samples()).unwrap();
    assert_eq!(transcript.text, "back again");
    assert_eq!(harness.spawner.spawns(), 2);
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn a_reply_that_does_not_parse_is_an_error_but_keeps_the_sidecar() {
    let harness = Harness::installed();
    harness.start_ready();
    harness.script.reply("garbage");
    let error = harness
        .service
        .transcribe(MODEL_ID, &samples())
        .unwrap_err();
    assert!(error.contains("not valid JSON"), "{error}");
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn transcribe_rejects_empty_audio_and_unknown_models_before_starting_anything() {
    let harness = Harness::installed();
    assert!(harness.service.transcribe(MODEL_ID, &[]).is_err());
    assert!(harness.service.transcribe("nope", &samples()).is_err());
    assert_eq!(harness.spawner.spawns(), 0);
}

// ---------------------------------------------------------------------------------------------
// Idle shutdown
// ---------------------------------------------------------------------------------------------

#[test]
fn an_idle_sidecar_is_stopped_after_ten_minutes_and_restarts_on_the_next_decode() {
    let harness = Harness::installed();
    harness.start_ready();

    harness.clock.advance(Duration::from_secs(9 * 60 + 59));
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Ready, "not yet");

    harness.clock.advance(Duration::from_secs(1));
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Stopped);
    assert_eq!(harness.spawner.child(0).kills(), 1);
    assert!(!pid_record_exists(&harness));

    harness.script.reply(READY_REPLY);
    harness.script.reply(&speech("after the idle stop"));
    let transcript = harness.service.transcribe(MODEL_ID, &samples()).unwrap();
    assert_eq!(transcript.text, "after the idle stop");
    assert_eq!(harness.spawner.spawns(), 2);
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn a_decode_resets_the_idle_clock() {
    let harness = Harness::installed();
    harness.start_ready();
    harness.clock.advance(Duration::from_secs(9 * 60));
    harness.script.reply(&speech("still here"));
    harness.service.transcribe(MODEL_ID, &samples()).unwrap();
    harness.clock.advance(Duration::from_secs(9 * 60));
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Ready);
}

#[test]
fn the_idle_shutdown_never_fires_while_a_decode_is_in_flight() {
    let harness = Harness::installed();
    harness.start_ready();
    let (started_tx, started_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel();
    harness.script.push(Step::Block {
        started: started_tx,
        proceed: proceed_rx,
        reply: speech("slow words"),
    });

    let service = Arc::clone(&harness.service);
    let decoder = std::thread::spawn(move || service.transcribe(MODEL_ID, &samples()));
    started_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the decode started");

    harness.clock.advance(Duration::from_secs(11 * 60));
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Ready);
    assert_eq!(
        harness.spawner.child(0).kills(),
        0,
        "the decode was not cut"
    );

    proceed_tx.send(()).unwrap();
    let transcript = decoder.join().unwrap().expect("transcript");
    assert_eq!(transcript.text, "slow words");

    // The decode just finished, so the clock restarted from that moment.
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Ready);
    harness.clock.advance(Duration::from_secs(10 * 60));
    harness.service.tick_idle();
    assert_eq!(engine_of(&harness), EngineState::Stopped);
}

#[test]
fn a_decode_invalidated_by_stop_returns_a_stable_error_not_the_transcript() {
    let harness = Harness::installed();
    harness.start_ready();
    let (started_tx, started_rx) = mpsc::channel();
    let (proceed_tx, proceed_rx) = mpsc::channel();
    harness.script.push(Step::Block {
        started: started_tx,
        proceed: proceed_rx,
        reply: speech("words from a stopped recognizer"),
    });

    let service = Arc::clone(&harness.service);
    let decoder = std::thread::spawn(move || service.transcribe(MODEL_ID, &samples()));
    started_rx
        .recv_timeout(Duration::from_secs(10))
        .expect("the decode started");

    harness.service.stop();
    proceed_tx.send(()).unwrap();

    assert_eq!(
        decoder.join().unwrap().unwrap_err(),
        "the speech recognizer was stopped"
    );
    assert_eq!(engine_of(&harness), EngineState::Stopped);
}

#[test]
fn the_idle_monitor_stops_the_sidecar_and_ends_with_the_service() {
    let harness = Harness::installed();
    harness.start_ready();
    harness.clock.advance(Duration::from_secs(11 * 60));

    let handle = SttService::spawn_idle_monitor_every(
        Arc::clone(&harness.service),
        Duration::from_millis(5),
    )
    .expect("monitor thread");
    wait_for("the monitor to stop the sidecar", || {
        engine_of(&harness) == EngineState::Stopped
    });
    assert!(!handle.is_finished());

    drop(harness);
    wait_for("the monitor to end", || handle.is_finished());
    handle.join().expect("the monitor did not panic");
}

// ---------------------------------------------------------------------------------------------
// Stop, shutdown, orphans
// ---------------------------------------------------------------------------------------------

#[test]
fn stop_kills_the_tree_removes_the_record_and_is_idempotent() {
    let harness = Harness::installed();
    harness.service.stop();
    harness.service.stop();
    assert_eq!(harness.spawner.spawns(), 0, "stopping nothing does nothing");

    harness.start_ready();
    assert!(pid_record_exists(&harness));
    harness.service.stop();
    harness.service.stop();
    assert_eq!(harness.spawner.child(0).kills(), 1);
    assert!(!pid_record_exists(&harness));
    assert_eq!(engine_of(&harness), EngineState::Stopped);
}

#[test]
fn stop_clears_a_failure() {
    let harness = Harness::installed();
    harness
        .script
        .push(Step::Fail("the worker closed its output".into()));
    assert!(harness.service.start(MODEL_ID).is_err());
    assert!(matches!(engine_of(&harness), EngineState::Failed { .. }));
    harness.service.stop();
    assert_eq!(engine_of(&harness), EngineState::Stopped);
}

#[test]
fn shutdown_stops_the_sidecar() {
    let harness = Harness::installed();
    harness.start_ready();
    harness.service.shutdown();
    assert_eq!(harness.spawner.child(0).kills(), 1);
    assert!(!pid_record_exists(&harness));
}

fn seed_record(harness: &Harness, pid: u32, ticks: u64) {
    let record = PidRecord {
        pid,
        started_at_ticks: ticks,
        binary_path: "/runtime/bin/server".into(),
    };
    fs::create_dir_all(&harness.paths.root).unwrap();
    fs::write(
        harness.paths.pid_file(),
        serde_json::to_vec(&record).unwrap(),
    )
    .unwrap();
}

#[test]
fn reaping_kills_a_leftover_sidecar_the_record_still_describes() {
    let harness = Harness::new();
    seed_record(&harness, 9001, 555);
    harness.inspector.set(
        9001,
        FakeProc {
            alive: true,
            ticks: Some(555),
            exe: Some("/runtime/bin/server".into()),
        },
    );
    harness.service.reap_orphans();
    assert_eq!(*harness.killed.lock().unwrap(), vec![9001]);
    assert!(!pid_record_exists(&harness));
}

#[test]
fn reaping_leaves_a_recycled_pid_alone() {
    let harness = Harness::new();
    seed_record(&harness, 9001, 555);
    harness.inspector.set(
        9001,
        FakeProc {
            alive: true,
            ticks: Some(999),
            exe: Some("/usr/bin/other".into()),
        },
    );
    harness.service.reap_orphans();
    assert!(harness.killed.lock().unwrap().is_empty());
    assert!(!pid_record_exists(&harness), "only the stale record goes");
}

// ---------------------------------------------------------------------------------------------
// Stopping outside the lock
// ---------------------------------------------------------------------------------------------

#[test]
fn status_is_not_blocked_while_a_graceful_stop_waits_for_the_worker() {
    let grace = Duration::from_millis(800);
    let harness = Harness::with(Options {
        stop_grace: Some(grace),
        ..Options::default()
    });
    harness.put_model();
    harness.script.reply(READY_REPLY);
    harness.service.start(MODEL_ID).expect("starts");
    assert_eq!(engine_of(&harness), EngineState::Ready);

    // The fake child ignores the closed stdin, so the stop waits out the whole grace.
    let stopper = {
        let service = Arc::clone(&harness.service);
        std::thread::spawn(move || {
            let began = Instant::now();
            service.stop();
            began.elapsed()
        })
    };
    let child = harness.spawner.child(0);

    // Ask for the status until the stop has taken effect, timing every call: with the worker
    // stopped under the lock, one of these calls would wait out the grace.
    let mut slowest = Duration::ZERO;
    loop {
        let asked = Instant::now();
        let status = harness.service.status();
        slowest = slowest.max(asked.elapsed());
        if status.engine != EngineState::Ready {
            assert_eq!(status.engine, EngineState::Stopped);
            break;
        }
    }
    assert!(
        slowest < grace / 2,
        "status() waited {slowest:?} behind the stop"
    );

    let stop_took = stopper.join().expect("stop thread");
    assert!(
        stop_took >= grace,
        "the stop still waits its grace: {stop_took:?}"
    );
    assert_eq!(child.kills(), 1, "then kills the tree");
}

#[test]
fn a_failure_kills_the_worker_at_once_without_a_grace_wait() {
    let harness = Harness::with(Options {
        stop_grace: Some(Duration::from_secs(30)),
        ..Options::default()
    });
    harness.put_model();
    harness.script.reply(READY_REPLY);
    harness
        .script
        .push(Step::Fail("the sidecar did not answer in time".into()));
    let began = Instant::now();
    let error = harness
        .service
        .transcribe(MODEL_ID, &samples())
        .unwrap_err();
    assert!(error.contains("did not answer in time"), "{error}");
    assert!(began.elapsed() < Duration::from_secs(5), "no 30 s grace");
    assert_eq!(harness.spawner.child(0).kills(), 1);
}

#[test]
fn status_is_not_blocked_while_a_start_cancelled_before_it_registered_stops_its_worker() {
    let grace = Duration::from_millis(800);
    let harness = Harness::with(Options {
        stop_grace: Some(grace),
        ..Options::default()
    });
    harness.put_model();
    harness.script.reply(READY_REPLY);
    // The start is cancelled after its worker spawned and connected, before `core.starting` is set.
    {
        let service = Arc::clone(&harness.service);
        harness.script.on_connect(Arc::new(move || service.stop()));
    }

    let starter = {
        let service = Arc::clone(&harness.service);
        std::thread::spawn(move || service.start(MODEL_ID))
    };

    // Ask for the status until the start has given up, timing every call: with the abandoned worker
    // stopped under the lock, one of these calls would wait out the grace.
    let mut slowest = Duration::ZERO;
    while !starter.is_finished() {
        let asked = Instant::now();
        let _ = harness.service.status();
        slowest = slowest.max(asked.elapsed());
    }
    let error = starter.join().expect("start thread").unwrap_err();
    assert!(error.contains("stopped while it was starting"), "{error}");
    assert!(
        slowest < grace / 2,
        "status() waited {slowest:?} behind the abandoned worker's stop"
    );
    assert_eq!(harness.spawner.child(0).kills(), 1, "the worker is killed");
    assert_eq!(engine_of(&harness), EngineState::Stopped);
}
