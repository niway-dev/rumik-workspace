//! Meeting mode: two captures in one session, their labels, the consent gates and the stereo
//! recording. The microphone and the system audio are both scripted; nothing opens a device.

use std::sync::atomic::AtomicI64;

use super::audio_rig::{FlakyFs, CREATED_AT};
use super::*;
use crate::dictation::audio::catalog::fake::FakeCatalog;
use crate::dictation::audio::catalog::AudioPaths;
use crate::dictation::audio::test_support::{decode_stereo, goertzel, tone};
use crate::dictation::meeting::{SessionMode, Speaker, SystemAudioSupport};
use crate::dictation::settings::MSG_CONSENT_FIRST;

pub(super) fn meeting_rig(stt: FakeTranscriber) -> Rig {
    rig_build_meeting(
        stt,
        true,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    )
}

/// The member accepted the participant consent and turned meeting mode on.
pub(super) fn allow_meetings(rig: &Rig) {
    rig.service
        .update_settings(DictationSettingsPatch {
            meeting_consent_accepted: Some(true),
            meeting_enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
}

impl Rig {
    pub(super) fn meet(&self) {
        self.service.start_meeting(NOTE, PROFILE).unwrap();
        assert_eq!(self.service.status().phase, DictationPhase::Listening);
    }

    fn nothing_is_open(&self) {
        assert_eq!(self.capture.starts(), 0, "the microphone was not opened");
        assert_eq!(self.system.starts(), 0, "the system audio was not opened");
        assert!(self.service.session_info().is_none());
        assert_eq!(self.phase(), DictationPhase::Idle);
    }
}

#[test]
fn a_meeting_is_refused_until_the_participant_consent_was_accepted() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        MSG_CONSENT_FIRST
    );
    r.nothing_is_open();
    assert!(r.events.all().is_empty(), "nothing was published");
}

#[test]
fn a_meeting_is_refused_while_the_mode_is_off_even_with_the_consent_accepted() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    r.service
        .update_settings(DictationSettingsPatch {
            meeting_consent_accepted: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "Meeting mode is off. Turn it on in Settings."
    );
    r.nothing_is_open();
}

#[test]
fn a_meeting_is_refused_while_dictation_itself_is_off() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        false,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "Dictation is off. Turn it on in Settings."
    );
    r.nothing_is_open();
}

#[test]
fn a_machine_that_cannot_capture_system_audio_says_why_and_opens_nothing() {
    let r = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        |_| None,
        Some(SystemAudioSupport::no(
            "System audio capture needs macOS 14.6 or later.",
        )),
    );
    allow_meetings(&r);
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "System audio capture needs macOS 14.6 or later."
    );
    r.nothing_is_open();
    assert!(!r.service.meeting_support().supported);
}

#[test]
fn a_build_without_meeting_support_refuses_the_meeting() {
    let r = rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "Meeting mode is not available in this build."
    );
    r.nothing_is_open();
}

#[test]
fn a_meeting_opens_both_captures_and_the_status_says_meeting() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.meet();
    assert_eq!((r.capture.starts(), r.system.starts()), (1, 1));
    let status = r.service.status();
    assert_eq!(status.mode, SessionMode::Meeting);
    assert_eq!(
        status.device.as_deref(),
        Some("Fake microphone"),
        "the microphone is named"
    );
    assert!(r.service.meeting_support().supported);
}

#[test]
fn phrases_carry_the_speaker_of_the_side_that_said_them() {
    let r = meeting_rig(FakeTranscriber::says(&["hello there", "hi, welcome"]));
    allow_meetings(&r);
    r.meet();
    r.capture.push(&burst());
    r.wait_segments(1);
    r.system.push(&burst());
    r.wait_segments(2);

    let segments = r.events.segments();
    assert_eq!(
        segments.iter().map(|s| s.speaker).collect::<Vec<_>>(),
        vec![Some(Speaker::Me), Some(Speaker::Them)]
    );
    assert_eq!(
        segments.iter().map(|s| s.text.as_str()).collect::<Vec<_>>(),
        vec!["hello there", "hi, welcome"]
    );
    assert_eq!(segments[1].seq, 1.0, "one numbering for both sides");
}

#[test]
fn plain_dictation_phrases_carry_no_speaker() {
    let r = rig(FakeTranscriber::says(&["just me"]));
    r.listen();
    assert_eq!(r.service.status().mode, SessionMode::Dictation);
    r.capture.push(&burst());
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].speaker, None);
}

#[test]
fn a_system_audio_that_cannot_open_closes_the_microphone_and_leaves_nothing_running() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.system.fail_next_start("No system audio output was found");
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "No system audio output was found"
    );
    assert_eq!(r.capture.stops(), 1, "the microphone was closed again");
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(r.phase(), DictationPhase::Error);
    assert_eq!(r.service.live_workers(), 0);
    assert!(r.service.session_info().is_none());
}

#[test]
fn a_microphone_that_cannot_open_never_touches_the_system_audio() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.capture.fail_next_start("Microphone access was denied");
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        "Microphone access was denied"
    );
    assert_eq!(r.system.starts(), 0);
    assert_eq!(r.phase(), DictationPhase::Error);
}

#[test]
fn stop_closes_both_captures_and_still_delivers_the_open_phrases() {
    let r = meeting_rig(FakeTranscriber::says(&["me last", "them last"]));
    allow_meetings(&r);
    r.meet();
    // Speech without the closing silence: only the flush at `stop` can cut these phrases.
    r.capture.push(&speech(600));
    r.system.push(&speech(600));
    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
    assert_eq!((r.capture.stops(), r.system.stops()), (1, 1));
    let speakers: Vec<_> = r.events.segments().iter().map(|s| s.speaker).collect();
    assert_eq!(speakers.len(), 2);
    assert!(speakers.contains(&Some(Speaker::Me)) && speakers.contains(&Some(Speaker::Them)));
}

#[test]
fn cancel_closes_both_captures_and_delivers_nothing() {
    let r = meeting_rig(FakeTranscriber::says(&["never"]));
    allow_meetings(&r);
    r.meet();
    r.capture.push(&speech(600));
    r.service.cancel();
    assert_eq!((r.capture.stops(), r.system.stops()), (1, 1));
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(r.phase(), DictationPhase::Idle);
    r.wait_workers_gone();
    assert!(r.events.segments().is_empty());
}

#[test]
fn a_system_capture_that_dies_ends_the_whole_meeting_as_an_error() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.meet();
    assert!(r.system.die("The system audio was disconnected"));
    r.wait_phase(DictationPhase::Error);
    let status = r.service.status();
    assert_eq!(status.mode, SessionMode::Meeting);
    assert_eq!(
        status.error.as_deref(),
        Some("The system audio was disconnected")
    );
    wait_for("both captures to close", || {
        r.capture.stops() == 1 && r.system.stops() == 1
    });
}

#[test]
fn withdrawing_the_consent_ends_a_running_meeting_at_once() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.meet();
    r.service
        .update_settings(DictationSettingsPatch {
            meeting_consent_accepted: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert_eq!((r.capture.stops(), r.system.stops()), (1, 1));
    assert!(!r.service.settings().meeting_enabled);
}

#[test]
fn turning_the_mode_off_ends_a_running_meeting_but_not_a_plain_dictation() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.meet();
    let off = || DictationSettingsPatch {
        meeting_enabled: Some(false),
        ..Default::default()
    };
    r.service.update_settings(off()).unwrap();
    assert_eq!(r.phase(), DictationPhase::Idle);
    r.wait_workers_gone();

    // Back on, a plain dictation session ignores the meeting switch.
    r.service
        .update_settings(DictationSettingsPatch {
            meeting_enabled: Some(true),
            ..Default::default()
        })
        .unwrap();
    let system_starts = r.system.starts();
    r.listen();
    r.service.update_settings(off()).unwrap();
    assert_eq!(r.phase(), DictationPhase::Listening);
    assert_eq!(r.system.starts(), system_starts, "dictation never opens it");
}

#[test]
fn a_consent_revoked_while_the_devices_open_is_refused_under_the_state_lock() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    let settings = Arc::clone(&r.service.shared.settings);
    *r.stt.on_model_check.lock().unwrap() = Some(Box::new(move || {
        settings
            .set(DictationSettingsPatch {
                meeting_consent_accepted: Some(false),
                ..Default::default()
            })
            .unwrap();
    }));
    assert_eq!(
        r.service.start_meeting(NOTE, PROFILE).unwrap_err(),
        MSG_CONSENT_FIRST
    );
    r.nothing_is_open();
}

#[test]
fn a_consent_withdrawn_while_the_microphone_opens_never_opens_the_system_audio() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    let service = Arc::clone(&r.service);
    r.capture.after_next_start(move || {
        service
            .update_settings(DictationSettingsPatch {
                meeting_consent_accepted: Some(false),
                ..Default::default()
            })
            .unwrap();
    });
    assert!(r.service.start_meeting(NOTE, PROFILE).is_err());
    assert_eq!(r.system.starts(), 0, "the system audio was never opened");
    assert_eq!(r.capture.stops(), 1, "the microphone was closed");
    assert!(!r.capture.is_live());
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn a_consent_withdrawn_while_the_system_audio_opens_closes_both_captures() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    let service = Arc::clone(&r.service);
    r.system.after_next_start(move || {
        service
            .update_settings(DictationSettingsPatch {
                meeting_consent_accepted: Some(false),
                ..Default::default()
            })
            .unwrap();
    });
    assert!(r.service.start_meeting(NOTE, PROFILE).is_err());
    assert_eq!(r.capture.stops(), 1, "the microphone was closed");
    assert_eq!(r.system.stops(), 1, "the system audio was closed");
    assert!(!r.capture.is_live() && !r.system.is_live());
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn a_phrase_of_a_side_that_then_goes_quiet_still_ends() {
    // The system side says something and then delivers nothing at all (a loopback with nothing
    // playing); only the microphone keeps the stream alive. The silence the shared clock owes the
    // system side must reach its segmenter, or its phrase would wait for Stop.
    //
    // Previews decode with the same scripted engine as the final phrase, so each one eats a reply.
    // Under load the phrase can stay open past the preview interval and a second preview would
    // leave the final decode with the fallback text. One preview is allowed (the first needs no
    // new samples), so the two replies are always enough, whatever the timing.
    let r = rig_build_meeting(
        FakeTranscriber::says(&["are you there", "are you there"]),
        true,
        ServiceConfig {
            partial_interval: Duration::from_secs(3_600),
            partial_min_new_samples: usize::MAX,
            ..ServiceConfig::default()
        },
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    r.meet();
    r.system.push(&speech(600));
    let deadline = Instant::now() + Duration::from_secs(4);
    while r.events.segments().is_empty() {
        assert!(Instant::now() < deadline, "the phrase never ended");
        r.capture.push(&silence(20));
        std::thread::sleep(Duration::from_millis(20));
    }
    let segments = r.events.segments();
    assert_eq!(segments[0].speaker, Some(Speaker::Them));
    assert_eq!(segments[0].text, "are you there");
}

#[test]
fn a_meeting_and_a_dictation_never_share_a_note() {
    let r = meeting_rig(FakeTranscriber::says(&[]));
    allow_meetings(&r);
    r.meet();
    // The same mode again is a no-op; the other mode is refused, not silently adopted.
    r.service.start_meeting(NOTE, PROFILE).unwrap();
    assert_eq!((r.capture.starts(), r.system.starts()), (1, 1));
    assert_eq!(
        r.service.start(NOTE, PROFILE).unwrap_err(),
        "Another capture mode is already running in this note. Stop it before starting this one."
    );
    assert_eq!(r.service.status().mode, SessionMode::Meeting);
}

#[test]
fn retargeting_a_meeting_keeps_both_captures_and_the_mode() {
    let r = meeting_rig(FakeTranscriber::says(&["into the new note"]));
    allow_meetings(&r);
    r.meet();
    r.service.retarget("note_2").unwrap();
    let status = r.service.status();
    assert_eq!(status.mode, SessionMode::Meeting);
    assert_eq!(status.note_id.as_deref(), Some("note_2"));
    assert_eq!((r.capture.stops(), r.system.stops()), (0, 0));
    r.system.push(&burst());
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].note_id, "note_2");
}

// ---- the stereo recording ----

pub(super) struct SavedMeeting {
    pub(super) rig: Rig,
    catalog: FakeCatalog,
    root: std::path::PathBuf,
}

pub(super) fn saving_meeting_rig() -> SavedMeeting {
    let catalog = FakeCatalog::default();
    let root = Arc::new(Mutex::new(std::path::PathBuf::new()));
    let (c, slot) = (catalog.clone(), Arc::clone(&root));
    let rig = rig_build_meeting(
        FakeTranscriber::says(&[]),
        true,
        ServiceConfig::default(),
        move |dir| {
            let path = dir.join("note-audio");
            *slot.lock().unwrap() = path.clone();
            let now = Arc::new(AtomicI64::new(CREATED_AT));
            Some(AudioSaving {
                catalog: Arc::new(c),
                paths: AudioPaths::new(path),
                fs: Arc::new(FlakyFs::default()),
                clock: Arc::new(move || now.load(std::sync::atomic::Ordering::SeqCst)),
                queue_samples: None,
                finish_timeout: Duration::from_secs(5),
            })
        },
        Some(SystemAudioSupport::yes()),
    );
    rig.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(true),
            ..Default::default()
        })
        .unwrap();
    allow_meetings(&rig);
    let root = root.lock().unwrap().clone();
    SavedMeeting { rig, catalog, root }
}

impl SavedMeeting {
    pub(super) fn part(&self) -> Vec<u8> {
        std::fs::read(self.root.join(PROFILE).join(NOTE).join("part-0.ogg")).unwrap()
    }
}

#[test]
fn the_recording_is_stereo_with_the_microphone_left_and_the_system_audio_right() {
    let m = saving_meeting_rig();
    m.rig.meet();
    assert!(m.rig.service.status().saving_audio);
    assert_eq!(m.catalog.rows()[0].channel_mode, "stereo");

    // Both sides speak the whole time, each with its own pitch.
    let me = tone(440.0, 1.5, 0.4);
    let them = tone(880.0, 1.5, 0.4);
    for (a, b) in me.chunks(1_600).zip(them.chunks(1_600)) {
        m.rig.capture.push(a);
        m.rig.system.push(b);
    }
    m.rig.service.stop().unwrap();
    m.rig.wait_phase(DictationPhase::Idle);

    let decoded = decode_stereo(&m.part());
    assert_eq!(decoded.head_channels, 2);
    let (left, right) = (&decoded.left, &decoded.right);
    let window = 16_000;
    let skip = 4_000;
    let (l440, l880) = (
        goertzel(&left[skip..window], 440.0),
        goertzel(&left[skip..window], 880.0),
    );
    let (r440, r880) = (
        goertzel(&right[skip..window], 440.0),
        goertzel(&right[skip..window], 880.0),
    );
    assert!(
        l440 > 100.0 * l880,
        "left carries the microphone: {l440} vs {l880}"
    );
    assert!(
        r880 > 100.0 * r440,
        "right carries the system audio: {r880} vs {r440}"
    );
    assert!(
        (23_000..=24_500).contains(&left.len()),
        "about 1.5 s of frames, got {}",
        left.len()
    );
    assert_eq!(left.len(), right.len(), "the channels never drift apart");
}

#[test]
fn a_silent_system_side_does_not_stall_or_shorten_the_recording() {
    let m = saving_meeting_rig();
    m.rig.meet();
    // Only the microphone delivers, as a loopback with nothing playing may do.
    let me = tone(440.0, 2.0, 0.4);
    for chunk in me.chunks(1_600) {
        m.rig.capture.push(chunk);
    }
    m.rig.service.stop().unwrap();
    m.rig.wait_phase(DictationPhase::Idle);

    let decoded = decode_stereo(&m.part());
    assert_eq!(decoded.left.len(), decoded.right.len());
    assert!(
        decoded.left.len() >= 30_000,
        "all of the microphone was kept"
    );
    let loud = decoded.right.iter().fold(0f32, |a, b| a.max(b.abs()));
    assert!(loud < 0.02, "the silent side stays silent, peak {loud}");
    let (own, other) = (
        goertzel(&decoded.left[4_000..16_000], 440.0),
        goertzel(&decoded.left[4_000..16_000], 880.0),
    );
    assert!(
        own > 100.0 * other,
        "the microphone tone is intact: {own} vs {other}"
    );
}

#[test]
fn a_dictation_recording_stays_mono_in_the_same_build() {
    let m = saving_meeting_rig();
    m.rig.listen();
    assert_eq!(m.catalog.rows()[0].channel_mode, "mono");
    m.rig.service.cancel();
}
