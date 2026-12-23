//! Prolonged-silence guard and paused-timeout auto-stop: thresholds per mode, warning and clear
//! notices, clean auto-stop with saved audio, and the Settings toggle.

use std::sync::atomic::AtomicI64;

use super::audio_rig::{FlakyFs, CREATED_AT};
use super::*;
use crate::dictation::audio::catalog::fake::FakeCatalog;
use crate::dictation::audio::catalog::AudioPaths;
use crate::dictation::audio::test_support::decode;
use crate::dictation::meeting::{SessionMode, SystemAudioSupport};

fn config(
    voice_warn_ms: u64,
    voice_stop_ms: u64,
    meeting_warn_ms: u64,
    meeting_stop_ms: u64,
    paused_ms: u64,
) -> ServiceConfig {
    ServiceConfig {
        voice_silence_warn: Duration::from_millis(voice_warn_ms),
        voice_silence_stop: Duration::from_millis(voice_stop_ms),
        meeting_silence_warn: Duration::from_millis(meeting_warn_ms),
        meeting_silence_stop: Duration::from_millis(meeting_stop_ms),
        paused_auto_stop: Duration::from_millis(paused_ms),
        ..ServiceConfig::default()
    }
}

fn has_notice(r: &Rig, kind: &str) -> bool {
    r.events.notices().iter().any(|notice| notice.kind == kind)
}

fn wait_notice(r: &Rig, kind: &str) {
    wait_for(&format!("the {kind} notice"), || has_notice(r, kind));
}

struct SavedRig {
    rig: Rig,
    catalog: FakeCatalog,
    root: std::path::PathBuf,
}

fn saving_rig(cfg: ServiceConfig) -> SavedRig {
    let catalog = FakeCatalog::default();
    let root = Arc::new(Mutex::new(std::path::PathBuf::new()));
    let (c, slot) = (catalog.clone(), Arc::clone(&root));
    let rig = rig_build(
        FakeTranscriber::says(&["saved phrase"]),
        true,
        cfg,
        move |dir| {
            let path = dir.join("note-audio");
            *slot.lock().unwrap() = path.clone();
            let now = Arc::new(AtomicI64::new(CREATED_AT));
            Some(AudioSaving {
                catalog: Arc::new(c),
                paths: AudioPaths::new(path),
                fs: Arc::new(FlakyFs::default()),
                clock: Arc::new(move || now.load(Ordering::SeqCst)),
                queue_samples: None,
                finish_timeout: Duration::from_secs(5),
            })
        },
    );
    rig.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(true),
            ..Default::default()
        })
        .unwrap();
    let root = root.lock().unwrap().clone();
    SavedRig { rig, catalog, root }
}

impl SavedRig {
    fn part(&self) -> std::path::PathBuf {
        self.root.join(PROFILE).join(NOTE).join("part-0.ogg")
    }

    fn ended_cleanly(&self) -> bool {
        let bytes = std::fs::read(self.part()).unwrap();
        let decoded = decode(&bytes);
        decoded.ended && !decoded.pcm.is_empty()
    }
}

#[test]
fn prolonged_silence_warns_and_speech_resuming_clears_the_warning() {
    let r = rig_with(
        FakeTranscriber::says(&["back again"]),
        true,
        config(60, 10_000, 10_000, 20_000, 60_000),
    );
    r.listen();
    wait_notice(&r, "silenceWarning");
    assert_eq!(r.phase(), DictationPhase::Listening, "warn never stops");
    let warning = r
        .events
        .notices()
        .into_iter()
        .find(|notice| notice.kind == "silenceWarning")
        .unwrap();
    assert!(
        warning.message.contains("microphone"),
        "{}",
        warning.message
    );
    assert!(
        !warning.message.to_ascii_lowercase().contains("stop"),
        "the warning must stay true with auto-stop off too: {}",
        warning.message
    );

    r.capture.push(&speech(600));
    wait_notice(&r, "silenceCleared");
    let kinds: Vec<_> = r.events.notices().into_iter().map(|n| n.kind).collect();
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| *kind == "silenceWarning")
            .count(),
        1,
        "one warning per silent stretch"
    );
    assert!(kinds.iter().any(|kind| kind == "silenceCleared"));
    assert!(!kinds.iter().any(|kind| kind == "autoStopped"));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn meeting_silence_uses_the_longer_meeting_thresholds() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        config(30, 60, 1_000, 2_000, 60_000),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    r.service
        .update_settings(DictationSettingsPatch {
            meeting_consent_accepted: Some(true),
            meeting_enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
    r.service.start_meeting(NOTE, PROFILE).unwrap();
    assert_eq!(r.service.status().mode, SessionMode::Meeting);
    // Past the much shorter voice thresholds but far below the meeting warning threshold.
    std::thread::sleep(Duration::from_millis(200));
    assert!(
        !has_notice(&r, "silenceWarning"),
        "the voice threshold never warns a meeting"
    );
    wait_notice(&r, "silenceWarning");
    assert_eq!(r.phase(), DictationPhase::Listening);
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn silence_auto_stop_cleanly_stops_and_saves_the_session() {
    let s = saving_rig(config(50, 140, 50, 140, 60_000));
    s.rig.listen();
    s.rig.capture.push(&burst());
    s.rig.wait_segments(1);
    assert!(s.rig.service.status().saving_audio);

    s.rig.wait_phase(DictationPhase::Idle);
    wait_notice(&s.rig, "autoStopped");
    assert!(!s.rig.service.is_active());
    assert!(s.rig.service.session_info().is_none());
    assert_eq!(s.rig.capture.stops(), 1, "the microphone was closed");
    assert!(!s.rig.service.status().saving_audio);
    assert!(s.ended_cleanly(), "the saved audio was finalized");
    assert_eq!(s.catalog.rows().len(), 1);
    let phases = s.rig.events.phases();
    assert_eq!(phases[phases.len() - 2], DictationPhase::Draining);
    assert_eq!(phases[phases.len() - 1], DictationPhase::Idle);
    s.rig.wait_workers_gone();
    assert_eq!(s.rig.events.segments().len(), 1, "spoken words were kept");
}

#[test]
fn turning_silence_auto_stop_off_keeps_recording_through_silence() {
    let r = rig_with(
        FakeTranscriber::says(&[]),
        true,
        config(40, 100, 40, 100, 100),
    );
    r.listen();
    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(false),
            ..Default::default()
        })
        .unwrap();
    wait_notice(&r, "silenceWarning");
    std::thread::sleep(Duration::from_millis(350));
    assert_eq!(
        r.phase(),
        DictationPhase::Listening,
        "no auto-stop while off"
    );
    assert!(!has_notice(&r, "autoStopped"));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn pausing_clears_the_worker_silence_warning_state() {
    let r = rig_with(
        FakeTranscriber::says(&[]),
        true,
        config(60, 20_000, 20_000, 40_000, 60_000),
    );
    r.listen();
    wait_notice(&r, "silenceWarning");
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    r.service.resume().unwrap();
    r.wait_phase(DictationPhase::Listening);
    wait_for("a fresh warning after resuming", || {
        r.events
            .notices()
            .iter()
            .filter(|notice| notice.kind == "silenceWarning")
            .count()
            >= 2
    });
    assert!(
        !has_notice(&r, "silenceCleared"),
        "pausing already cleared the warning; resuming does not clear it again"
    );
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn a_long_pause_auto_stops_and_finalizes_the_saved_audio() {
    let s = saving_rig(config(10_000, 20_000, 10_000, 20_000, 80));
    s.rig.listen();
    s.rig.capture.push(&speech(600));
    s.rig.service.pause().unwrap();
    s.rig.wait_phase(DictationPhase::Paused);
    assert!(s.rig.service.status().saving_audio);

    s.rig.wait_phase(DictationPhase::Idle);
    wait_notice(&s.rig, "autoStopped");
    assert_eq!(
        s.rig.capture.starts(),
        1,
        "no device reopened after the cap"
    );
    assert_eq!(s.rig.capture.stops(), 1);
    assert!(s.ended_cleanly(), "the part was closed cleanly");
    assert_eq!(s.rig.events.segments()[0].text, "saved phrase");
    s.rig.wait_workers_gone();
}

#[test]
fn turning_silence_auto_stop_off_also_disables_the_paused_timeout() {
    let r = rig_with(
        FakeTranscriber::says(&[]),
        true,
        config(10_000, 20_000, 10_000, 20_000, 80),
    );
    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(false),
            ..Default::default()
        })
        .unwrap();
    r.listen();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(r.phase(), DictationPhase::Paused, "still paused while off");
    assert!(!has_notice(&r, "autoStopped"));

    r.service.resume().unwrap();
    r.wait_phase(DictationPhase::Listening);
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}

#[test]
fn speech_resets_the_silence_deadline_before_auto_stop() {
    let r = rig_with(
        FakeTranscriber::says(&["still here"]),
        true,
        config(60, 1_000, 20_000, 30_000, 60_000),
    );
    r.listen();
    wait_notice(&r, "silenceWarning");
    // Speaking before the auto-stop deadline resets the clock; without it the 1 s deadline would
    // have passed long before this test's post-speech wait.
    r.capture.push(&speech(600));
    wait_notice(&r, "silenceCleared");
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(r.phase(), DictationPhase::Listening);
    assert!(!has_notice(&r, "autoStopped"));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
}
