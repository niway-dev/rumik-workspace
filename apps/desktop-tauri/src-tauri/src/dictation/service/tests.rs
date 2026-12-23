//! Service tests, driven by a scripted microphone, a scripted engine and a recording event log.
//! Nothing here opens a device, starts a sidecar or sleeps on real speech time.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use super::*;
use crate::dictation::capture::fake::FakeCapture;
use crate::dictation::capture::{ErrorSink, FrameSink};
use crate::dictation::events::fake::RecordingEvents;
use crate::dictation::events::TranscriptOut;
use crate::dictation::settings::Retention;
use crate::dictation::DictationResult;

const NOTE: &str = "note_1";
const PROFILE: &str = "0123456789abcdef0123456789abcdef";

fn wait_for(what: &str, mut condition: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "timed out waiting for {what}");
        std::thread::sleep(Duration::from_millis(1));
    }
}

/// A tone loud enough to be speech.
fn speech(ms: usize) -> Vec<f32> {
    (0..ms * 16)
        .map(|i| if i % 2 == 0 { 0.3 } else { -0.3 })
        .collect()
}

fn silence(ms: usize) -> Vec<f32> {
    vec![0.0; ms * 16]
}

/// Speech followed by enough silence to close the phrase: exactly one segment.
fn burst() -> Vec<f32> {
    let mut samples = speech(600);
    samples.extend(silence(1_000));
    samples
}

/// Holds decodes until opened.
#[derive(Default)]
struct Gate {
    open: Mutex<bool>,
    cv: Condvar,
}

impl Gate {
    fn wait(&self) {
        let mut open = self.open.lock().unwrap();
        while !*open {
            open = self.cv.wait(open).unwrap();
        }
    }
    fn release(&self) {
        *self.open.lock().unwrap() = true;
        self.cv.notify_all();
    }
}

type Reply = Result<TranscriptOut, String>;

struct FakeTranscriber {
    installed: Mutex<bool>,
    replies: Mutex<VecDeque<Reply>>,
    gate: Option<Arc<Gate>>,
    panics: bool,
    entered: AtomicUsize,
    delay: Duration,
    /// Runs inside `model_installed`: lets a test change the world between two checks of `start`.
    on_model_check: Mutex<Option<Box<dyn Fn() + Send + Sync>>>,
}

impl FakeTranscriber {
    fn new(replies: Vec<Reply>) -> Self {
        Self {
            installed: Mutex::new(true),
            replies: Mutex::new(replies.into()),
            gate: None,
            panics: false,
            entered: AtomicUsize::new(0),
            delay: Duration::ZERO,
            on_model_check: Mutex::new(None),
        }
    }

    fn says(texts: &[&str]) -> Self {
        Self::new(texts.iter().map(|t| ok(t)).collect())
    }

    fn blocked(texts: &[&str], gate: &Arc<Gate>) -> Self {
        let mut fake = Self::says(texts);
        fake.gate = Some(Arc::clone(gate));
        fake
    }

    fn entered(&self) -> usize {
        self.entered.load(Ordering::SeqCst)
    }
}

fn ok(text: &str) -> Reply {
    Ok(TranscriptOut {
        text: text.to_string(),
        dropped: false,
    })
}

impl Transcriber for FakeTranscriber {
    fn transcribe(&self, _model_id: &str, samples: &[f32]) -> Reply {
        assert!(!samples.is_empty());
        self.entered.fetch_add(1, Ordering::SeqCst);
        assert!(!self.panics, "the engine blew up");
        if let Some(gate) = &self.gate {
            gate.wait();
        }
        std::thread::sleep(self.delay);
        self.replies
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| ok("more"))
    }

    fn model_installed(&self, _model_id: &str) -> bool {
        if let Some(hook) = self.on_model_check.lock().unwrap().as_ref() {
            hook();
        }
        *self.installed.lock().unwrap()
    }
}

struct Rig {
    service: Arc<DictationService>,
    capture: FakeCapture,
    /// The system-audio capture; wired only when the rig was built with a meeting.
    system: FakeCapture,
    events: RecordingEvents,
    stt: Arc<FakeTranscriber>,
    dir: std::path::PathBuf,
}

fn rig_with(stt: FakeTranscriber, enabled: bool, config: ServiceConfig) -> Rig {
    rig_build(stt, enabled, config, |_| None)
}

/// `audio` gets the rig's folder (settings and, by convention, the saved audio live under it).
fn rig_build(
    stt: FakeTranscriber,
    enabled: bool,
    config: ServiceConfig,
    audio: impl FnOnce(&std::path::Path) -> Option<AudioSaving>,
) -> Rig {
    rig_build_meeting(stt, enabled, config, audio, None)
}

/// `meeting`: what `system_support` answers; `None` leaves meeting mode unwired.
fn rig_build_meeting(
    stt: FakeTranscriber,
    enabled: bool,
    config: ServiceConfig,
    audio: impl FnOnce(&std::path::Path) -> Option<AudioSaving>,
    meeting: Option<SystemAudioSupport>,
) -> Rig {
    let dir = std::env::temp_dir().join(format!("dictation-svc-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let settings = Arc::new(DictationSettingsStore::load(dir.join("dictation.json")));
    if enabled {
        settings
            .set(DictationSettingsPatch {
                enabled: Some(true),
                ..Default::default()
            })
            .unwrap();
    }
    let capture = FakeCapture::new();
    let events = RecordingEvents::default();
    let stt = Arc::new(stt);
    let audio = audio(&dir);
    let system = FakeCapture::new();
    let service = Arc::new(match meeting {
        None => DictationService::with_audio(
            settings,
            Arc::new(capture.clone()),
            stt.clone(),
            Arc::new(events.clone()),
            config,
            audio,
        ),
        Some(support) => DictationService::with_meeting(
            settings,
            Arc::new(capture.clone()),
            stt.clone(),
            Arc::new(events.clone()),
            config,
            audio,
            MeetingBackends {
                system: Arc::new(system.clone()),
                support: Arc::new(move || support.clone()),
            },
        ),
    });
    Rig {
        service,
        capture,
        system,
        events,
        stt,
        dir,
    }
}

fn rig(stt: FakeTranscriber) -> Rig {
    rig_with(stt, true, ServiceConfig::default())
}

impl Rig {
    fn listen(&self) {
        self.service.start(NOTE, PROFILE).unwrap();
        assert_eq!(self.service.status().phase, DictationPhase::Listening);
    }

    fn phase(&self) -> DictationPhase {
        self.service.status().phase
    }

    fn wait_phase(&self, phase: DictationPhase) {
        wait_for(&format!("phase {phase:?}"), || self.phase() == phase);
    }

    fn wait_segments(&self, n: usize) {
        wait_for(&format!("{n} segments"), || {
            self.events.segments().len() >= n
        });
    }

    fn wait_workers_gone(&self) {
        wait_for("the workers to exit", || self.service.live_workers() == 0);
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.service.cancel();
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

mod audio;
mod audio_rig;
mod consent;
mod meeting;
mod partial;
mod pause;
mod recording_controls;
mod retarget;
mod silence;

#[test]
fn start_is_refused_while_dictation_is_off_by_default() {
    let r = rig_with(FakeTranscriber::says(&[]), false, ServiceConfig::default());
    assert_eq!(
        r.service.start(NOTE, PROFILE).unwrap_err(),
        "Dictation is off. Turn it on in Settings."
    );
    assert_eq!(r.capture.starts(), 0);
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(r.events.all().is_empty());
}

#[test]
fn start_is_refused_when_the_model_is_not_installed() {
    let r = rig(FakeTranscriber::says(&[]));
    *r.stt.installed.lock().unwrap() = false;
    assert_eq!(
        r.service.start(NOTE, PROFILE).unwrap_err(),
        "Install the speech model in Settings first."
    );
    assert_eq!(r.capture.starts(), 0);
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn start_is_refused_for_ids_that_are_not_plain() {
    let r = rig(FakeTranscriber::says(&[]));
    let long_note = "a".repeat(65);
    for note in ["", "../x", "a/b", "a b", "é", long_note.as_str()] {
        assert!(r.service.start(note, PROFILE).is_err(), "note {note:?}");
    }
    for profile in [
        "",
        "short",
        "0123456789ABCDEF0123456789abcdef",
        "../0123456789abcdef0123456789abcdef",
        "0123456789abcdef0123456789abcdef.sqlite",
        "0123456789abcdef0123456789abcdeg",
    ] {
        assert!(
            r.service.start(NOTE, profile).is_err(),
            "profile {profile:?}"
        );
    }
    assert!(r
        .service
        .start("Note-9_x", &format!("{PROFILE}.db"))
        .is_ok());
    assert_eq!(r.capture.starts(), 1, "only the plain ids started");
}

#[test]
fn a_spoken_phrase_arrives_as_a_numbered_segment_event() {
    let r = rig(FakeTranscriber::says(&["hello world", "second phrase"]));
    r.listen();
    let status = r.service.status();
    assert_eq!(status.note_id.as_deref(), Some(NOTE));
    assert_eq!(status.device.as_deref(), Some("Fake microphone"));
    assert!(!status.saving_audio);

    assert!(r.capture.push(&burst()));
    r.wait_segments(1);
    assert!(r.capture.push(&burst()));
    r.wait_segments(2);

    let segments = r.events.segments();
    assert_eq!(segments[0].text, "hello world");
    assert_eq!(segments[0].seq, 0.0);
    assert_eq!(segments[1].text, "second phrase");
    assert_eq!(segments[1].seq, 1.0);
    assert_eq!(segments[0].note_id, NOTE);
    assert_eq!(segments[0].session_id, status.session_id);
    assert_eq!(
        r.events.phases(),
        vec![DictationPhase::Starting, DictationPhase::Listening]
    );
}

#[test]
fn phrases_keep_their_order_when_the_engine_is_slow() {
    let mut stt = FakeTranscriber::says(&["one", "two", "three"]);
    stt.delay = Duration::from_millis(5);
    let r = rig(stt);
    r.listen();
    for _ in 0..3 {
        r.capture.push(&burst());
    }
    r.wait_segments(3);
    let texts: Vec<_> = r.events.segments().into_iter().map(|s| s.text).collect();
    assert_eq!(texts, ["one", "two", "three"]);
}

#[test]
fn a_backlog_drops_the_oldest_phrases_and_says_so() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&[], &gate));
    r.listen();
    r.capture.push(&burst());
    wait_for("the first decode", || r.stt.entered() == 1);
    // One phrase is in flight; ten more wait for it and only eight fit.
    for _ in 0..10 {
        r.capture.push(&burst());
    }
    gate.release();
    r.wait_segments(9);
    let notices = r.events.notices();
    assert_eq!(notices.len(), 2, "one notice per dropped phrase");
    assert!(notices.iter().all(|n| n.kind == "backlog"));
    assert_eq!(r.events.segments().len(), 9);
}

#[test]
fn a_gate_dropped_or_empty_transcript_is_not_emitted() {
    let r = rig(FakeTranscriber::new(vec![
        Ok(TranscriptOut {
            text: String::new(),
            dropped: true,
        }),
        ok("   "),
        ok("kept"),
    ]));
    r.listen();
    for _ in 0..3 {
        r.capture.push(&burst());
    }
    wait_for("three decodes", || r.stt.entered() == 3);
    r.wait_segments(1);
    let segments = r.events.segments();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0].text, "kept");
    assert_eq!(segments[0].seq, 0.0, "seq counts delivered phrases only");
}

#[test]
fn a_decode_that_finishes_after_cancel_delivers_nothing() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["late"], &gate));
    r.listen();
    r.capture.push(&burst());
    wait_for("the decode to start", || r.stt.entered() == 1);

    r.service.cancel();
    assert_eq!(r.phase(), DictationPhase::Idle);
    gate.release();
    r.wait_workers_gone();

    assert!(r.events.segments().is_empty());
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn stop_delivers_the_phrase_still_open_and_then_goes_idle() {
    // The open phrase may already have produced one live preview with the same text.
    let r = rig(FakeTranscriber::says(&["the tail", "the tail"]));
    r.listen();
    // Speech with no pause after it: the phrase is still open when the member stops.
    r.capture.push(&speech(600));
    assert!(r.events.segments().is_empty());

    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);

    let segments = r.events.segments();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0].text, "the tail");
    assert_eq!(r.capture.stops(), 1);
    assert_eq!(
        r.events.phases(),
        vec![
            DictationPhase::Starting,
            DictationPhase::Listening,
            DictationPhase::Draining,
            DictationPhase::Idle
        ]
    );
}

#[test]
fn stop_with_nothing_said_goes_idle_without_text_or_notices() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.capture.push(&silence(500));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
    assert!(r.events.segments().is_empty());
    assert!(r.events.notices().is_empty());
    assert_eq!(r.stt.entered(), 0);
}

#[test]
fn a_drain_past_its_deadline_discards_the_rest_with_a_notice() {
    let config = ServiceConfig {
        drain_deadline: Duration::ZERO,
        ..ServiceConfig::default()
    };
    let r = rig_with(FakeTranscriber::says(&["never"]), true, config);
    r.listen();
    r.capture.push(&speech(600));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
    assert!(r.events.segments().is_empty());
    let notices = r.events.notices();
    assert_eq!(notices.len(), 1);
    assert_eq!(notices[0].kind, "backlog");
}

#[test]
fn the_live_session_reports_its_profile_and_note_until_it_ends() {
    let r = rig(FakeTranscriber::says(&[]));
    assert_eq!(r.service.session_info(), None);
    r.listen();
    assert_eq!(
        r.service.session_info(),
        Some(SessionInfo {
            profile_key: PROFILE.to_string(),
            note_id: NOTE.to_string(),
        })
    );
    r.service.cancel();
    assert_eq!(r.service.session_info(), None);
}

#[test]
fn cancel_during_a_drain_discards_what_is_left() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["tail"], &gate));
    r.listen();
    r.capture.push(&speech(600));
    r.service.stop().unwrap();
    wait_for("the tail decode", || r.stt.entered() == 1);
    assert_eq!(r.phase(), DictationPhase::Draining);

    r.service.cancel();
    assert_eq!(r.phase(), DictationPhase::Idle);
    gate.release();
    r.wait_workers_gone();
    assert!(r.events.segments().is_empty());
}

#[test]
fn a_dead_device_ends_the_session_as_an_error_and_stops_capturing() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    assert!(r.capture.die("The microphone was unplugged"));

    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Error);
    assert_eq!(
        status.error.as_deref(),
        Some("The microphone was unplugged")
    );
    wait_for("the capture handle to drop", || r.capture.stops() == 1);
    assert!(!r.capture.is_live());
    r.wait_workers_gone();
    assert!(!r.capture.push(&burst()), "nothing keeps recording");
}

#[test]
fn a_backend_that_fails_to_start_leaves_an_error_and_nothing_running() {
    let r = rig(FakeTranscriber::says(&[]));
    r.capture.fail_next_start("No microphone was found");
    let error = r.service.start(NOTE, PROFILE).unwrap_err();
    assert_eq!(error, "No microphone was found");
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Error);
    assert_eq!(status.error.as_deref(), Some("No microphone was found"));
    assert_eq!(r.service.live_workers(), 0);
    assert!(!r.capture.is_live());
    assert_eq!(
        r.events.phases(),
        vec![DictationPhase::Starting, DictationPhase::Error]
    );
}

/// Reports what the service says at the moment the device is being opened.
struct ProbingBackend {
    inner: FakeCapture,
    service: Arc<Mutex<Option<Arc<DictationService>>>>,
    seen: Arc<Mutex<Vec<DictationPhase>>>,
}

impl CaptureBackend for ProbingBackend {
    fn start(
        &self,
        sink: FrameSink,
        on_error: ErrorSink,
    ) -> DictationResult<Box<dyn CaptureHandle>> {
        let service = self.service.lock().unwrap().clone().unwrap();
        self.seen.lock().unwrap().push(service.status().phase);
        self.inner.start(sink, on_error)
    }
}

#[test]
fn the_status_is_starting_not_listening_while_the_device_opens() {
    let dir = std::env::temp_dir().join(format!("dictation-probe-{}", uuid::Uuid::new_v4()));
    let settings = Arc::new(DictationSettingsStore::load(dir.join("dictation.json")));
    settings
        .set(DictationSettingsPatch {
            enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
    let slot = Arc::new(Mutex::new(None));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let backend = ProbingBackend {
        inner: FakeCapture::new(),
        service: Arc::clone(&slot),
        seen: Arc::clone(&seen),
    };
    let service = Arc::new(DictationService::new(
        settings,
        Arc::new(backend),
        Arc::new(FakeTranscriber::says(&[])),
        Arc::new(RecordingEvents::default()),
    ));
    *slot.lock().unwrap() = Some(Arc::clone(&service));
    service.start(NOTE, PROFILE).unwrap();
    assert_eq!(*seen.lock().unwrap(), vec![DictationPhase::Starting]);
    assert_eq!(service.status().phase, DictationPhase::Listening);
    service.shutdown();
    *slot.lock().unwrap() = None;
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn starting_again_for_the_same_note_is_a_no_op_and_another_note_is_refused() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    let session = r.service.status().session_id;
    assert!(r.service.start(NOTE, PROFILE).is_ok());
    assert_eq!(r.capture.starts(), 1);
    assert_eq!(r.service.status().session_id, session);
    assert_eq!(
        r.service.start("other_note", PROFILE).unwrap_err(),
        "Dictation is already running in another note."
    );
    assert_eq!(r.capture.starts(), 1);
    assert_eq!(r.service.live_workers(), 1);
}

#[test]
fn start_is_refused_while_the_last_phrase_is_still_draining() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["tail"], &gate));
    r.listen();
    r.capture.push(&speech(600));
    r.service.stop().unwrap();
    wait_for("the tail decode", || r.stt.entered() == 1);
    assert!(r.service.start(NOTE, PROFILE).is_err());
    assert!(r.service.start("other_note", PROFILE).is_err());
    gate.release();
    r.wait_phase(DictationPhase::Idle);
    assert!(r.service.start("other_note", PROFILE).is_ok());
}

#[test]
fn a_new_session_can_start_after_an_error() {
    let r = rig(FakeTranscriber::says(&["again"]));
    r.listen();
    r.capture.die("The microphone was unplugged");
    assert_eq!(r.phase(), DictationPhase::Error);
    wait_for("the capture handle to drop", || r.capture.stops() == 1);

    r.listen();
    assert_eq!(r.capture.starts(), 2);
    r.capture.push(&burst());
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].seq, 0.0, "seq restarts per session");
}

#[test]
fn turning_dictation_off_cancels_a_live_session() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    let settings = r
        .service
        .update_settings(DictationSettingsPatch {
            enabled: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert!(!settings.enabled);
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert_eq!(r.capture.stops(), 1);
    assert!(r.service.start(NOTE, PROFILE).is_err());
}

#[test]
fn a_settings_change_waits_for_the_teardown_of_the_one_before_it() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    let gate = Arc::new(Gate::default());
    let (stopping, stopped) = std::sync::mpsc::channel();
    let held = Arc::clone(&gate);
    r.capture.on_next_stop(move || {
        stopping.send(()).unwrap();
        held.wait();
    });
    let set_enabled = |enabled: bool| {
        let service = Arc::clone(&r.service);
        let (done, result) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            done.send(service.update_settings(DictationSettingsPatch {
                enabled: Some(enabled),
                ..Default::default()
            }))
        });
        result
    };

    let off = set_enabled(false);
    stopped.recv_timeout(Duration::from_secs(5)).unwrap();
    let on = set_enabled(true);
    assert!(
        on.recv_timeout(Duration::from_millis(200)).is_err(),
        "the second change ran while the first was still closing the microphone"
    );
    assert!(!r.service.settings().enabled);

    gate.release();
    let wait = Duration::from_secs(5);
    assert!(!off.recv_timeout(wait).unwrap().unwrap().enabled);
    assert!(on.recv_timeout(wait).unwrap().unwrap().enabled);
}

#[test]
fn changing_the_model_cancels_a_live_session_but_other_settings_do_not() {
    // No audio store is wired in this rig, so a recorder cannot start whatever the setting says.
    let r = rig(FakeTranscriber::says(&[]));
    r.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(true),
            ..Default::default()
        })
        .unwrap();
    r.listen();
    assert!(
        !r.service.status().saving_audio,
        "a recorder that could not start is not reported as saving"
    );
    assert_eq!(r.events.notices().len(), 1);
    assert_eq!(r.events.notices()[0].kind, "audio");

    r.service
        .update_settings(DictationSettingsPatch {
            retention: Some(Retention::Days90),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(r.phase(), DictationPhase::Listening);

    r.service
        .update_settings(DictationSettingsPatch {
            model_id: Some("another-model".into()),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn an_engine_panic_ends_the_session_as_an_error() {
    let mut stt = FakeTranscriber::says(&[]);
    stt.panics = true;
    let r = rig(stt);
    r.listen();
    r.capture.push(&burst());
    r.wait_phase(DictationPhase::Error);
    assert!(r.service.status().error.is_some());
    wait_for("the capture handle to drop", || r.capture.stops() == 1);
    r.wait_workers_gone();
}

#[test]
fn restarting_leaves_a_single_worker_thread() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.service.cancel();
    r.listen();
    wait_for("only the new worker", || r.service.live_workers() == 1);
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
    r.wait_workers_gone();
    r.listen();
    wait_for("only the third worker", || r.service.live_workers() == 1);
}

#[test]
fn a_failing_engine_raises_one_notice_per_run_of_failures() {
    let r = rig(FakeTranscriber::new(vec![
        Err("sidecar down".into()),
        Err("sidecar down".into()),
        ok("back"),
        Err("down again".into()),
    ]));
    r.listen();
    for _ in 0..4 {
        r.capture.push(&burst());
    }
    wait_for("four decodes", || r.stt.entered() == 4);
    r.wait_segments(1);
    wait_for("the second run's notice", || r.events.notices().len() == 2);
    let notices = r.events.notices();
    assert!(notices.iter().all(|n| n.kind == "decode"));
}

#[test]
fn shutdown_ends_the_session_and_the_worker() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.service.shutdown();
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert_eq!(r.service.live_workers(), 0);
    assert_eq!(r.capture.stops(), 1);
}
