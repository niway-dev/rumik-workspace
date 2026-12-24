//! Engine hardware pause and resume: dropping both captures, flushing the open phrase, freezing
//! elapsed time, resuming the same session without stereo silence backfill, and stopping from
//! paused.

use super::audio_rig::{audio_rig, Options};
use super::*;
use crate::dictation::audio::test_support::decode_stereo;
use crate::dictation::capture::fake::FakeCapture;
use crate::dictation::events::fake::RecordingEvents;
use crate::dictation::events::{
    DictationEvents, DictationNotice, DictationStateChanged, SttTranscriptPartial,
    SttTranscriptSegment,
};
use crate::dictation::meeting::{SessionMode, SystemAudioSupport};

/// Recording events with an optional callback fired while the service holds its state lock when
/// `Listening` is published, so a test can force the paused worker's phase read to interleave.
struct HookEvents {
    inner: RecordingEvents,
    on_listening: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

impl HookEvents {
    fn new() -> Self {
        Self {
            inner: RecordingEvents::default(),
            on_listening: Mutex::new(None),
        }
    }

    fn set_on_listening(&self, hook: Option<Arc<dyn Fn() + Send + Sync>>) {
        *self.on_listening.lock().unwrap_or_else(|e| e.into_inner()) = hook;
    }
}

impl DictationEvents for HookEvents {
    fn state(&self, event: &DictationStateChanged) {
        self.inner.state(event);
        if event.phase == DictationPhase::Listening {
            let hook = self
                .on_listening
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            if let Some(hook) = hook {
                hook();
            }
        }
    }

    fn segment(&self, event: &SttTranscriptSegment) {
        self.inner.segment(event);
    }

    fn partial(&self, event: &SttTranscriptPartial) {
        self.inner.partial(event);
    }

    fn notice(&self, event: &DictationNotice) {
        self.inner.notice(event);
    }

    fn levels(&self, event: &crate::dictation::events::DictationLevels) {
        self.inner.levels(event);
    }
}

fn allow_meetings(rig: &Rig) {
    rig.service
        .update_settings(DictationSettingsPatch {
            meeting_consent_accepted: Some(true),
            meeting_enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
}

fn start_meeting(rig: &Rig) {
    rig.service.start_meeting(NOTE, PROFILE).unwrap();
    assert_eq!(rig.phase(), DictationPhase::Listening);
}

fn no_partials() -> ServiceConfig {
    ServiceConfig {
        partial_interval: Duration::from_secs(60),
        partial_min_new_samples: usize::MAX,
        ..ServiceConfig::default()
    }
}

#[test]
fn pause_drops_the_microphone_flushes_the_open_phrase_and_freezes_the_clock() {
    let r = rig_with(
        FakeTranscriber::says(&["the last words", "the last words"]),
        true,
        no_partials(),
    );
    r.listen();
    // Speech with no closing silence: only the pause flush can cut this phrase.
    r.capture.push(&speech(600));
    assert!(r.events.segments().is_empty());

    std::thread::sleep(Duration::from_millis(20));
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);

    assert_eq!(r.capture.stops(), 1, "the microphone handle was dropped");
    assert!(!r.capture.is_live());
    assert!(!r.capture.push(&burst()), "nothing captures while paused");
    let segments = r.events.segments();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0].text, "the last words");

    let paused = r.service.status();
    assert_eq!(paused.phase, DictationPhase::Paused);
    assert_eq!(paused.device, None);
    assert!(paused.elapsed_ms > 0.0, "elapsed froze after time passed");
    assert!(r.service.is_active(), "a paused session is still active");
    assert_eq!(
        r.events.phases(),
        vec![
            DictationPhase::Starting,
            DictationPhase::Listening,
            DictationPhase::Paused
        ]
    );

    // The elapsed clock does not advance while paused and no silence is written to the session.
    let before = paused.elapsed_ms;
    std::thread::sleep(Duration::from_millis(80));
    assert_eq!(r.service.status().elapsed_ms, before);
    assert!(r.events.segments().len() == 1, "nothing more was recorded");
}

#[test]
fn pause_clears_the_live_partial_preview() {
    let config = ServiceConfig {
        partial_interval: Duration::from_millis(20),
        partial_min_new_samples: 3_200,
        ..ServiceConfig::default()
    };
    let r = rig_with(FakeTranscriber::says(&["interim", "final"]), true, config);
    r.listen();
    r.capture.push(&speech(800));
    wait_for("a live partial", || !r.events.partials().is_empty());
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);

    let partials = r.events.partials();
    assert_eq!(
        partials.last().map(|partial| partial.text.as_str()),
        Some(""),
        "the paused card keeps no preview"
    );
}

#[test]
fn status_reads_the_live_elapsed_clock_mid_listening() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    std::thread::sleep(Duration::from_millis(30));
    let live = r.service.status();
    assert_eq!(live.phase, DictationPhase::Listening);
    assert!(
        live.elapsed_ms >= 15.0,
        "status() refreshes the live elapsed offset: {}",
        live.elapsed_ms
    );
}

#[test]
fn resume_reopens_the_same_session_and_elapsed_excludes_the_paused_interval() {
    let r = rig_with(FakeTranscriber::says(&["one", "two"]), true, no_partials());
    r.listen();
    let first = r.service.status();
    r.capture.push(&burst());
    r.wait_segments(1);

    std::thread::sleep(Duration::from_millis(30));
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    let frozen = r.service.status().elapsed_ms;
    assert!(frozen > 0.0);

    std::thread::sleep(Duration::from_millis(1_000));
    assert_eq!(
        r.service.status().elapsed_ms,
        frozen,
        "paused time is not elapsed"
    );

    r.service.resume().unwrap();
    r.wait_phase(DictationPhase::Listening);
    let resumed = r.service.status();
    assert_eq!(resumed.session_id, first.session_id, "same session");
    assert_eq!(resumed.note_id, first.note_id, "same note");
    assert_eq!(resumed.mode, SessionMode::Dictation);
    assert!(
        resumed.elapsed_ms >= frozen && resumed.elapsed_ms < frozen + 100.0,
        "resumes from the paused offset (small publish offset allowed): frozen {frozen}, resumed {}",
        resumed.elapsed_ms
    );
    assert_eq!(
        r.capture.starts(),
        2,
        "the device reopened on the same worker"
    );
    assert!(r.capture.is_live());

    std::thread::sleep(Duration::from_millis(20));
    r.capture.push(&burst());
    r.wait_segments(2);
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);

    let draining = r
        .events
        .all()
        .into_iter()
        .filter_map(|event| match event {
            crate::dictation::events::fake::Recorded::State(state)
                if state.phase == DictationPhase::Draining =>
            {
                Some(state)
            }
            _ => None,
        })
        .next_back()
        .expect("stop published Draining");
    assert!(draining.elapsed_ms > frozen, "resumed time was added");
    assert!(
        draining.elapsed_ms < frozen + 500.0,
        "the 1000 ms pause was excluded: frozen {frozen}, final {}",
        draining.elapsed_ms
    );
    assert_eq!(r.events.segments().len(), 2);
}

#[test]
fn a_resume_that_wins_while_the_paused_worker_checks_the_phase_keeps_the_worker_alive() {
    let dir = std::env::temp_dir().join(format!("dictation-race-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&dir).unwrap();
    let settings = Arc::new(DictationSettingsStore::load(dir.join("dictation.json")));
    settings
        .set(DictationSettingsPatch {
            enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
    let capture = FakeCapture::new();
    let events = Arc::new(HookEvents::new());
    let service = Arc::new(DictationService::with_audio(
        settings,
        Arc::new(capture.clone()),
        Arc::new(FakeTranscriber::says(&["after the race"])),
        events.clone(),
        ServiceConfig::default(),
        None,
    ));
    service.start(NOTE, PROFILE).unwrap();
    wait_for("listening", || {
        service.status().phase == DictationPhase::Listening
    });
    service.pause().unwrap();
    wait_for("paused", || {
        service.status().phase == DictationPhase::Paused
    });

    let control = {
        let inner = lock(&service.shared.inner);
        Arc::clone(&inner.session.as_ref().unwrap().control)
    };
    #[derive(Default)]
    struct Gate {
        published: bool,
        checking: bool,
    }
    let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
    // Worker side: once `resume` publishes `Listening` (holding `inner`), the worker's timeout
    // wakes, enters this hook and is about to lock `inner` to read the phase.
    let worker_gate = Arc::clone(&gate);
    control.set_phase_check_hook(Arc::new(move || {
        let (state, cv) = &*worker_gate;
        let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
        while !state.published {
            state = cv.wait(state).unwrap_or_else(|e| e.into_inner());
        }
        state.checking = true;
        cv.notify_all();
    }));
    // Service side: block inside the `Listening` event callback while still holding `inner`
    // until the paused worker has reached its phase read.
    let service_gate = Arc::clone(&gate);
    events.set_on_listening(Some(Arc::new(move || {
        let (state, cv) = &*service_gate;
        let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
        state.published = true;
        cv.notify_all();
        while !state.checking {
            state = cv.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    })));

    let resuming = Arc::clone(&service);
    let resume = std::thread::spawn(move || resuming.resume());
    resume.join().unwrap().unwrap();
    wait_for("listening", || {
        service.status().phase == DictationPhase::Listening
    });
    assert!(!control.is_paused(), "the paused flag is cleared on resume");

    // Without the fix the worker treated `Listening` as `Ended`, exited, and this stop would
    // stay `Draining` forever.
    service.stop().unwrap();
    wait_for("idle after stop", || {
        service.status().phase == DictationPhase::Idle
    });
    assert_eq!(service.live_workers(), 0);
    service.shutdown();
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn a_resume_before_the_worker_notices_paused_still_resets_the_silence_watchdog() {
    let r = rig_with(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig {
            voice_silence_warn: Duration::from_millis(50),
            voice_silence_stop: Duration::from_millis(1_000),
            ..ServiceConfig::default()
        },
    );
    r.listen();
    let control = {
        let inner = lock(&r.service.shared.inner);
        Arc::clone(&inner.session.as_ref().unwrap().control)
    };
    #[derive(Default)]
    struct Gate {
        entered: bool,
        release: bool,
    }
    let gate = Arc::new((Mutex::new(Gate::default()), Condvar::new()));
    let worker_gate = Arc::clone(&gate);
    control.set_after_mark_paused_hook(Arc::new(move || {
        let (state, cv) = &*worker_gate;
        let mut state = state.lock().unwrap_or_else(|e| e.into_inner());
        state.entered = true;
        cv.notify_all();
        while !state.release {
            state = cv.wait(state).unwrap_or_else(|e| e.into_inner());
        }
    }));

    r.service.pause().unwrap();
    wait_for("the worker after mark_paused", || {
        gate.0.lock().unwrap_or_else(|e| e.into_inner()).entered
    });
    // A fast resume publishes Listening and clears the control flag while the worker is still
    // blocked right after mark_paused, so it enters its wait loop with control.paused already
    // false. The watchdog must still be reset when the worker handles that resume.
    r.service.resume().unwrap();
    wait_for("listening after resume", || {
        r.phase() == DictationPhase::Listening
    });
    // While the worker is blocked, its last speech timestamp ages past the silence stop deadline.
    std::thread::sleep(Duration::from_millis(1_150));
    {
        let (state, cv) = &*gate;
        state.lock().unwrap_or_else(|e| e.into_inner()).release = true;
        cv.notify_all();
    }
    wait_for("the silence warning", || {
        r.events
            .notices()
            .iter()
            .any(|notice| notice.kind == "silenceWarning")
    });
    assert_eq!(
        r.phase(),
        DictationPhase::Listening,
        "the watchdog was reset on resume instead of auto-stopping"
    );
    assert!(!r
        .events
        .notices()
        .iter()
        .any(|notice| notice.kind == "autoStopped"));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn pause_and_resume_are_refused_in_the_wrong_phase() {
    let r = rig(FakeTranscriber::says(&[]));
    assert_eq!(
        r.service.pause().unwrap_err(),
        "Dictation is not listening, so it cannot be paused."
    );
    assert_eq!(
        r.service.resume().unwrap_err(),
        "Dictation is not paused, so it cannot resume."
    );
    r.listen();
    assert_eq!(
        r.service.resume().unwrap_err(),
        "Dictation is not paused, so it cannot resume."
    );
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert_eq!(
        r.service.start(NOTE, PROFILE).unwrap_err(),
        "Dictation is paused. Resume it or stop it first."
    );
    assert_eq!(
        r.service.pause().unwrap_err(),
        "Dictation is not listening, so it cannot be paused."
    );
    r.service.resume().unwrap();
    r.wait_phase(DictationPhase::Listening);
    assert!(r.service.resume().is_err());
}

#[test]
fn a_meeting_pause_drops_both_captures_and_resume_reopens_both() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&["me last", "them last"]),
        true,
        no_partials(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    start_meeting(&r);
    r.capture.push(&speech(600));
    r.system.push(&speech(600));

    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert_eq!(
        (r.capture.stops(), r.system.stops()),
        (1, 1),
        "both capture handles were dropped"
    );
    assert!(!r.capture.is_live() && !r.system.is_live());
    let speakers: Vec<_> = r.events.segments().iter().map(|s| s.speaker).collect();
    assert_eq!(speakers.len(), 2, "both open phrases were flushed");
    assert!(speakers.contains(&Some(Speaker::Me)) && speakers.contains(&Some(Speaker::Them)));

    r.service.resume().unwrap();
    r.wait_phase(DictationPhase::Listening);
    assert_eq!(
        (r.capture.starts(), r.system.starts()),
        (2, 2),
        "both devices reopened on the same session"
    );
    assert!(r.capture.is_live() && r.system.is_live());
    assert_eq!(r.service.status().mode, SessionMode::Meeting);
}

#[test]
fn resuming_a_meeting_never_backfills_the_pause_as_stereo_silence() {
    let catalog = crate::dictation::audio::catalog::fake::FakeCatalog::default();
    let root = Arc::new(Mutex::new(std::path::PathBuf::new()));
    let (c, slot) = (catalog.clone(), Arc::clone(&root));
    let rig = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        move |dir| {
            let path = dir.join("note-audio");
            *slot.lock().unwrap() = path.clone();
            let now = Arc::new(std::sync::atomic::AtomicI64::new(1_700_000_000_000));
            Some(AudioSaving {
                catalog: Arc::new(c),
                paths: crate::dictation::audio::catalog::AudioPaths::new(path),
                fs: Arc::new(super::audio_rig::FlakyFs::default()),
                clock: Arc::new(move || now.load(Ordering::SeqCst)),
                queue_samples: None,
                finish_timeout: Duration::from_secs(5),
            })
        },
        Some(SystemAudioSupport::yes()),
    );
    rig.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(true),
            meeting_consent_accepted: Some(true),
            meeting_enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
    start_meeting(&rig);
    assert!(rig.service.status().saving_audio);

    let me = crate::dictation::audio::test_support::tone(440.0, 0.1, 0.4);
    let them = crate::dictation::audio::test_support::tone(880.0, 0.1, 0.4);
    for (a, b) in me.chunks(1_600).zip(them.chunks(1_600)) {
        rig.capture.push(a);
        rig.system.push(b);
    }
    std::thread::sleep(Duration::from_millis(20));
    rig.service.pause().unwrap();
    rig.wait_phase(DictationPhase::Paused);
    std::thread::sleep(Duration::from_millis(350));

    rig.service.resume().unwrap();
    rig.wait_phase(DictationPhase::Listening);
    for (a, b) in me.chunks(1_600).zip(them.chunks(1_600)) {
        rig.capture.push(a);
        rig.system.push(b);
    }
    rig.service.stop().unwrap();
    rig.wait_phase(DictationPhase::Idle);

    let root = root.lock().unwrap().clone();
    let bytes = std::fs::read(root.join(PROFILE).join(NOTE).join("part-0.ogg")).unwrap();
    let decoded = decode_stereo(&bytes);
    assert_eq!(decoded.left.len(), decoded.right.len());
    // 0.1 s before + 0.1 s after the pause: about 3,200 frames, never the 350 ms pause
    // (5,600 extra silence frames) backfilled on resume.
    assert!(
        decoded.left.len() < 4_800,
        "the pause was backfilled as silence: {} frames",
        decoded.left.len()
    );
    assert!(
        decoded.left.len() >= 3_000,
        "both sides kept their real audio: {} frames",
        decoded.left.len()
    );
}

#[test]
fn a_resume_that_cannot_reopen_the_device_ends_in_error() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    r.capture.fail_next_start("No microphone was found");

    assert_eq!(r.service.resume().unwrap_err(), "No microphone was found");
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Error);
    assert_eq!(status.error.as_deref(), Some("No microphone was found"));
    assert!(!r.capture.is_live());
    assert!(r.service.session_info().is_none());
    r.wait_workers_gone();
}

#[test]
fn a_meeting_resume_that_cannot_reopen_system_audio_closes_the_microphone() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    start_meeting(&r);
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    r.system.fail_next_start("No system audio output was found");

    assert_eq!(
        r.service.resume().unwrap_err(),
        "No system audio output was found"
    );
    assert_eq!(r.phase(), DictationPhase::Error);
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(
        r.capture.stops(),
        2,
        "the reopened microphone was closed again"
    );
    r.wait_workers_gone();
}

#[test]
fn a_cancel_while_resume_opens_the_microphone_never_opens_system_audio() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    start_meeting(&r);
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert_eq!(r.system.starts(), 1);

    let service = Arc::clone(&r.service);
    r.capture.after_next_start(move || service.cancel());
    assert_eq!(r.service.resume().unwrap_err(), "Dictation was cancelled.");
    assert_eq!(
        r.system.starts(),
        1,
        "the system audio capture was never reopened"
    );
    assert_eq!(r.capture.stops(), 2, "the reopened microphone was closed");
    assert_eq!(r.system.stops(), 1);
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(r.phase(), DictationPhase::Idle);
    r.wait_workers_gone();
}

#[test]
fn a_consent_revoke_while_resume_opens_the_microphone_never_opens_system_audio() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    start_meeting(&r);
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert_eq!(r.system.starts(), 1);

    let settings = Arc::clone(&r.service.shared.settings);
    r.capture.after_next_start(move || {
        settings
            .set(DictationSettingsPatch {
                meeting_consent_accepted: Some(false),
                ..Default::default()
            })
            .unwrap();
    });
    assert_eq!(
        r.service.resume().unwrap_err(),
        crate::dictation::settings::MSG_CONSENT_FIRST
    );
    assert_eq!(
        r.system.starts(),
        1,
        "the system audio capture was never reopened"
    );
    assert_eq!(r.capture.stops(), 2, "the reopened microphone was closed");
    assert_eq!(r.system.stops(), 1);
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(r.phase(), DictationPhase::Error);
    assert!(r.service.session_info().is_none());
    r.wait_workers_gone();
}

#[test]
fn stop_from_paused_finalizes_saved_audio_and_goes_idle() {
    let m = audio_rig(Options {
        texts: vec!["before stopping"],
        ..Options::default()
    });
    m.listen();
    m.capture.push(&speech(600));
    m.service.pause().unwrap();
    m.wait_phase(DictationPhase::Paused);
    assert!(m.service.status().saving_audio);

    m.service.stop().unwrap();
    m.wait_phase(DictationPhase::Idle);
    assert!(!m.service.is_active());
    assert!(m.service.session_info().is_none());
    assert_eq!(m.capture.stops(), 1, "no device reopened for stop");
    assert!(
        m.ends_cleanly(NOTE, 0),
        "the saved audio trailer was finalized"
    );
    assert_eq!(m.events.segments()[0].text, "before stopping");
    assert_eq!(
        m.notice_kinds()
            .iter()
            .filter(|kind| *kind == "autoStopped")
            .count(),
        0,
        "a manual stop is not reported as auto-stop"
    );
    m.wait_workers_gone();

    // The same service can start again cleanly after a stop from paused.
    m.service.start(NOTE, PROFILE).unwrap();
    assert_eq!(m.phase(), DictationPhase::Listening);
}

#[test]
fn cancel_while_paused_ends_the_session_and_worker() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    r.service.cancel();
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(r.service.session_info().is_none());
    r.wait_workers_gone();
    assert_eq!(r.capture.starts(), 1, "cancel never reopens a device");
}

#[test]
fn shutdown_while_resume_is_opening_the_microphone_returns_and_cancels() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);

    // Block `resume` inside the device open, where it holds the retarget serial lock.
    let gate = Arc::new(Gate::default());
    let hook_gate = Arc::clone(&gate);
    let (entered_tx, entered_rx) = std::sync::mpsc::channel();
    r.capture.after_next_start(move || {
        entered_tx.send(()).unwrap();
        hook_gate.wait();
    });
    let resume_service = Arc::clone(&r.service);
    let resume = std::thread::spawn(move || resume_service.resume());
    entered_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("resume reached the device open");

    let started = Instant::now();
    r.service.shutdown();
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "shutdown must not wait for the resume serial lock"
    );
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(r.service.session_info().is_none());
    assert!(!r.service.is_active());

    gate.release();
    let outcome = resume.join().expect("resume thread finishes");
    assert!(
        outcome.is_err(),
        "the interrupted device open was cancelled"
    );
    r.wait_workers_gone();
}
