//! Engine hardware pause and resume: dropping both captures, flushing the open phrase, freezing
//! elapsed time, resuming the same session without stereo silence backfill, and stopping from
//! paused.

use super::audio_rig::{audio_rig, Options};
use super::*;
use crate::dictation::audio::test_support::decode_stereo;
use crate::dictation::meeting::{SessionMode, SystemAudioSupport};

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

    std::thread::sleep(Duration::from_millis(250));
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
    assert_eq!(resumed.elapsed_ms, frozen, "resumes from the paused offset");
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
        draining.elapsed_ms < frozen + 200.0,
        "the 250 ms pause was excluded: frozen {frozen}, final {}",
        draining.elapsed_ms
    );
    assert_eq!(r.events.segments().len(), 2);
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
