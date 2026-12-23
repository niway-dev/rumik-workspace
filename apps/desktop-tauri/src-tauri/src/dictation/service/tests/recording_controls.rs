//! The recording controls: muting the microphone of a meeting, keeping a recording that went
//! silent, the countdowns in the status, and the loudness levels.

use super::meeting::allow_meetings;
use super::meeting::{meeting_rig, saving_meeting_rig};
use super::*;
use crate::dictation::audio::test_support::{decode_stereo, goertzel, tone};
use crate::dictation::events::DictationLevels;
use crate::dictation::meeting::Speaker;
use crate::dictation::worker::LEVELS_EVERY;

fn meeting() -> Rig {
    let r = meeting_rig(FakeTranscriber::says(&["me words", "them words"]));
    allow_meetings(&r);
    r.meet();
    r
}

fn dictating() -> Rig {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    r
}

fn has_notice(r: &Rig, kind: &str) -> bool {
    r.events.notices().iter().any(|notice| notice.kind == kind)
}

fn silent_config() -> ServiceConfig {
    ServiceConfig {
        voice_silence_warn: Duration::from_millis(60),
        voice_silence_stop: Duration::from_millis(60_000),
        paused_auto_stop: Duration::from_millis(30_000),
        ..ServiceConfig::default()
    }
}

fn last_state(r: &Rig) -> DictationStateChanged {
    r.events
        .all()
        .into_iter()
        .rev()
        .find_map(|event| match event {
            crate::dictation::events::fake::Recorded::State(state) => Some(state),
            _ => None,
        })
        .unwrap()
}

// ---- mute ----

#[test]
fn muting_is_refused_outside_a_listening_meeting() {
    let idle = meeting_rig(FakeTranscriber::says(&[]));
    assert_eq!(
        idle.service.set_mic_muted(true).unwrap_err(),
        "Dictation is not listening, so the microphone cannot be muted or unmuted."
    );

    let dictation = dictating();
    assert_eq!(
        dictation.service.set_mic_muted(true).unwrap_err(),
        "Only a meeting has a microphone to mute apart from the call audio."
    );
    assert!(dictation.capture.is_live());

    let paused = meeting();
    paused.service.pause().unwrap();
    paused.wait_phase(DictationPhase::Paused);
    assert!(paused.service.set_mic_muted(true).is_err());
    assert!(!paused.service.status().mic_muted);
}

#[test]
fn muting_closes_the_microphone_for_real_and_keeps_the_call_audio_running() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();

    assert_eq!(r.capture.stops(), 1, "the microphone capture was dropped");
    assert!(!r.capture.is_live());
    assert!(r.system.is_live(), "the system audio keeps capturing");
    assert_eq!(r.system.stops(), 0);
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Listening);
    assert!(status.mic_muted);
    assert_eq!(status.device.as_deref(), Some("Fake microphone"));
    assert!(last_state(&r).mic_muted, "the change was published");

    // Idempotent: nothing more happens and nothing more is published.
    let published = r.events.all().len();
    r.service.set_mic_muted(true).unwrap();
    assert_eq!(r.capture.stops(), 1);
    assert_eq!(r.events.all().len(), published);
}

#[test]
fn muted_is_only_said_once_the_microphone_is_closed() {
    let r = meeting();
    let service = Arc::clone(&r.service);
    let events = r.events.clone();
    let published = r.events.all().len();
    let seen = Arc::new(Mutex::new(None));
    let slot = Arc::clone(&seen);
    r.capture.on_next_stop(move || {
        // The device is still closing here.
        *slot.lock().unwrap() = Some((service.status().mic_muted, events.all().len()));
    });
    r.service.set_mic_muted(true).unwrap();
    assert_eq!(*seen.lock().unwrap(), Some((false, published)));
    assert!(r.service.status().mic_muted);
    assert!(last_state(&r).mic_muted);
}

#[test]
fn a_cancel_while_the_microphone_closes_refuses_the_mute() {
    let r = meeting();
    let service = Arc::clone(&r.service);
    r.capture.on_next_stop(move || service.cancel());
    assert!(r.service.set_mic_muted(true).is_err());
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(!r.service.status().mic_muted);
    assert!(!r.capture.is_live());
    assert!(!r.system.is_live());
}

#[test]
fn muting_flushes_the_open_phrase_and_clears_its_preview() {
    let r = rig_build_with_previews();
    r.meet();
    // Me is mid-phrase: no closing silence yet, and a preview is showing.
    r.capture.push(&speech(900));
    wait_for("the Me preview", || {
        r.events
            .partials()
            .iter()
            .any(|p| p.speaker == Some(Speaker::Me) && !p.text.is_empty())
    });

    r.service.set_mic_muted(true).unwrap();

    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].speaker, Some(Speaker::Me));
    wait_for("the Me preview to clear", || {
        r.events
            .partials()
            .last()
            .is_some_and(|p| p.speaker == Some(Speaker::Me) && p.text.is_empty())
    });
}

fn rig_build_with_previews() -> Rig {
    let r = rig_build_meeting(
        FakeTranscriber::says(&["preview text", "me words"]),
        true,
        ServiceConfig {
            partial_interval: Duration::from_millis(20),
            partial_min_new_samples: 3_200,
            ..ServiceConfig::default()
        },
        |_| None,
        Some(crate::dictation::meeting::SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    r
}

#[test]
fn a_muted_meeting_still_hears_and_transcribes_them() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    r.system.push(&burst());
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].speaker, Some(Speaker::Them));
    assert_eq!(r.phase(), DictationPhase::Listening);
}

#[test]
fn the_recording_keeps_every_call_frame_and_the_microphone_channel_goes_silent() {
    let m = saving_meeting_rig();
    m.rig.meet();
    let me = tone(440.0, 0.5, 0.4);
    let them = tone(880.0, 1.0, 0.4);
    for (a, b) in me.chunks(1_600).zip(them.chunks(1_600)) {
        m.rig.capture.push(a);
        m.rig.system.push(b);
    }
    m.rig.service.set_mic_muted(true).unwrap();
    for chunk in them.chunks(1_600).skip(5) {
        m.rig.system.push(chunk);
    }
    m.rig.service.stop().unwrap();
    m.rig.wait_phase(DictationPhase::Idle);

    let decoded = decode_stereo(&m.part());
    assert_eq!(decoded.left.len(), decoded.right.len());
    assert!(
        (15_000..=16_500).contains(&decoded.right.len()),
        "1 s of call audio, got {}",
        decoded.right.len()
    );
    let tail = decoded.left.len() - 6_000..decoded.left.len() - 1_000;
    assert!(
        goertzel(&decoded.right[tail.clone()], 880.0) > 0.01,
        "the call audio is recorded to the end"
    );
    assert!(
        goertzel(&decoded.left[tail], 440.0) < 1e-5,
        "the microphone channel is silence after the mute"
    );
}

#[test]
fn unmuting_reopens_the_microphone_into_the_same_session() {
    let r = meeting();
    let before = r.service.status();
    r.service.set_mic_muted(true).unwrap();
    r.service.set_mic_muted(false).unwrap();

    assert_eq!(r.capture.starts(), 2);
    assert!(r.capture.is_live());
    let after = r.service.status();
    assert!(!after.mic_muted);
    assert_eq!(after.session_id, before.session_id);
    assert_eq!(after.device.as_deref(), Some("Fake microphone"));
    r.capture.push(&burst());
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].speaker, Some(Speaker::Me));

    // Idempotent too.
    r.service.set_mic_muted(false).unwrap();
    assert_eq!(r.capture.starts(), 2);
}

#[test]
fn an_unmute_that_cannot_reopen_the_microphone_stays_muted_and_recording_them() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    r.capture.fail_next_start("The microphone is busy");
    assert_eq!(
        r.service.set_mic_muted(false).unwrap_err(),
        "The microphone is busy"
    );
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Listening);
    assert!(status.mic_muted);
    assert!(r.system.is_live());
    r.system.push(&burst());
    r.wait_segments(1);
    // A second try works once the device is back.
    r.service.set_mic_muted(false).unwrap();
    assert!(!r.service.status().mic_muted);
}

#[test]
fn a_resume_keeps_the_mute_and_does_not_open_the_microphone() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert!(r.service.status().mic_muted, "the mute survives the pause");

    r.service.resume().unwrap();
    assert_eq!(r.capture.starts(), 1, "the microphone stays closed");
    assert_eq!(r.system.starts(), 2, "the call audio reopened");
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Listening);
    assert!(status.mic_muted);
    assert_eq!(status.device.as_deref(), Some("Fake microphone"));

    r.service.set_mic_muted(false).unwrap();
    assert_eq!(r.capture.starts(), 2);
}

#[test]
fn a_new_session_starts_unmuted() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    r.service.cancel();
    r.meet();
    assert!(!r.service.status().mic_muted);
    assert!(r.capture.is_live());
}

#[test]
fn a_late_error_from_the_dropped_microphone_does_not_fail_the_session() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    assert!(r.capture.die_after_stop("The microphone was unplugged"));
    std::thread::sleep(Duration::from_millis(50));
    let status = r.service.status();
    assert_eq!(status.phase, DictationPhase::Listening);
    assert!(status.error.is_none());
    assert!(r.system.is_live());
}

#[test]
fn an_error_from_the_reopened_microphone_still_ends_the_session() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    r.service.set_mic_muted(false).unwrap();
    assert!(r.capture.die("The microphone was unplugged"));
    r.wait_phase(DictationPhase::Error);
}

#[test]
fn a_cancel_while_the_microphone_reopens_leaves_nothing_open() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    let service = Arc::clone(&r.service);
    r.capture.after_next_start(move || service.cancel());
    assert!(r.service.set_mic_muted(false).is_err());
    assert_eq!(r.phase(), DictationPhase::Idle);
    assert!(
        !r.capture.is_live(),
        "the reopened microphone was closed again"
    );
    assert!(!r.system.is_live());
}

#[test]
fn consent_withdrawn_while_the_microphone_reopens_keeps_it_closed() {
    let r = meeting();
    r.service.set_mic_muted(true).unwrap();
    let service = Arc::clone(&r.service);
    r.capture.after_next_start(move || {
        service
            .update_settings(DictationSettingsPatch {
                meeting_enabled: Some(false),
                ..Default::default()
            })
            .unwrap();
    });
    assert!(r.service.set_mic_muted(false).is_err());
    assert!(!r.capture.is_live());
    assert_eq!(r.phase(), DictationPhase::Idle);
}

#[test]
fn muting_and_pausing_at_once_never_leaves_a_microphone_open() {
    for _ in 0..20 {
        let r = meeting();
        let (a, b) = (Arc::clone(&r.service), Arc::clone(&r.service));
        let mute = std::thread::spawn(move || a.set_mic_muted(true));
        let pause = std::thread::spawn(move || b.pause());
        let (mute, pause) = (mute.join().unwrap(), pause.join().unwrap());
        r.wait_phase(DictationPhase::Paused);
        assert!(pause.is_ok());
        assert!(!r.capture.is_live(), "no microphone survives a pause");
        assert_eq!(
            r.service.status().mic_muted,
            mute.is_ok(),
            "muted exactly when the mute won the race"
        );
        // Whatever the order, resuming honours the state.
        r.service.resume().unwrap();
        assert_eq!(r.capture.is_live(), mute.is_err());
    }
}

#[test]
fn muting_and_stopping_at_once_ends_idle_with_everything_closed() {
    for _ in 0..20 {
        let r = meeting();
        let (a, b) = (Arc::clone(&r.service), Arc::clone(&r.service));
        let mute = std::thread::spawn(move || a.set_mic_muted(true));
        let stop = std::thread::spawn(move || b.stop());
        let _ = mute.join().unwrap();
        stop.join().unwrap().unwrap();
        r.wait_phase(DictationPhase::Idle);
        r.wait_workers_gone();
        assert!(!r.capture.is_live());
        assert!(!r.system.is_live());
    }
}

// ---- keep recording ----

#[test]
fn keeping_the_recording_is_refused_when_nothing_is_listening() {
    let r = rig_with(FakeTranscriber::says(&[]), true, silent_config());
    assert!(r.service.keep_recording().is_err());
    r.listen();
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    assert_eq!(
        r.service.keep_recording().unwrap_err(),
        "Dictation is not listening, so there is no silence warning to keep."
    );
}

#[test]
fn keeping_the_recording_clears_the_warning_and_restarts_the_silence_count() {
    let r = rig_with(FakeTranscriber::says(&[]), true, silent_config());
    r.listen();
    wait_for("the warning", || has_notice(&r, "silenceWarning"));
    assert!(r.service.status().silence.is_some());

    r.service.keep_recording().unwrap();
    assert!(has_notice(&r, "silenceCleared"));
    assert!(r.service.status().silence.is_none());
    assert!(last_state(&r).silence.is_none(), "the clear was published");
    assert_eq!(r.phase(), DictationPhase::Listening);

    // With no warning standing it is a no-op that says nothing.
    let cleared = |r: &Rig| {
        r.events
            .notices()
            .iter()
            .filter(|n| n.kind == "silenceCleared")
            .count()
    };
    r.service.keep_recording().unwrap();
    assert_eq!(cleared(&r), 1);

    // The count started over: the warning comes back after another 60 ms.
    wait_for("a second warning", || {
        r.events
            .notices()
            .iter()
            .filter(|n| n.kind == "silenceWarning")
            .count()
            == 2
    });
}

// ---- countdowns ----

#[test]
fn a_warning_is_published_with_its_countdown_and_the_status_measures_it_as_of_now() {
    let r = rig_with(FakeTranscriber::says(&[]), true, silent_config());
    assert!(r.service.status().silence.is_none());
    r.listen();
    wait_for("the warning", || has_notice(&r, "silenceWarning"));

    let published = last_state(&r).silence.expect("the warning state");
    assert!(published.silent_ms >= 60, "{published:?}");
    let stop_in = published.stop_in_ms.expect("auto stop is on by default");
    assert!(stop_in + published.silent_ms <= 60_001);

    let first = r.service.status().silence.unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let second = r.service.status().silence.unwrap();
    assert!(
        second.silent_ms >= first.silent_ms + 25,
        "{first:?} {second:?}"
    );
    assert!(second.stop_in_ms.unwrap() + 25 <= first.stop_in_ms.unwrap());
}

#[test]
fn speech_clears_the_warning_in_the_state_too() {
    let r = rig_with(FakeTranscriber::says(&["hello"]), true, silent_config());
    r.listen();
    wait_for("the warning", || has_notice(&r, "silenceWarning"));
    r.capture.push(&speech(300));
    wait_for("the clear", || has_notice(&r, "silenceCleared"));
    assert!(r.service.status().silence.is_none());
    assert!(last_state(&r).silence.is_none());
}

#[test]
fn turning_the_automatic_stop_off_republishes_a_standing_warning_without_a_countdown() {
    let r = rig_with(FakeTranscriber::says(&[]), true, silent_config());
    r.listen();
    wait_for("the warning", || has_notice(&r, "silenceWarning"));
    assert!(last_state(&r).silence.unwrap().stop_in_ms.is_some());

    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert!(last_state(&r).silence.unwrap().stop_in_ms.is_none());
    assert!(r.service.status().silence.unwrap().stop_in_ms.is_none());

    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert!(last_state(&r).silence.unwrap().stop_in_ms.is_some());
}

#[test]
fn a_paused_session_counts_down_to_its_automatic_stop() {
    let r = rig_with(FakeTranscriber::says(&[]), true, silent_config());
    r.listen();
    assert_eq!(r.service.status().pause_stop_in_ms, None, "not paused");
    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);

    let published = last_state(&r).pause_stop_in_ms.expect("the countdown");
    assert!(published <= 30_000.0 && published > 29_000.0, "{published}");
    let first = r.service.status().pause_stop_in_ms.unwrap();
    std::thread::sleep(Duration::from_millis(30));
    let second = r.service.status().pause_stop_in_ms.unwrap();
    assert!(second <= first - 25.0, "{first} then {second}");

    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert_eq!(last_state(&r).pause_stop_in_ms, None);
    assert_eq!(r.service.status().pause_stop_in_ms, None);
    r.service
        .update_settings(DictationSettingsPatch {
            silence_auto_stop: Some(true),
            ..Default::default()
        })
        .unwrap();
    assert!(last_state(&r).pause_stop_in_ms.is_some());

    r.service.resume().unwrap();
    assert_eq!(r.service.status().pause_stop_in_ms, None);
    assert!(last_state(&r).pause_stop_in_ms.is_none());
}

// ---- levels ----

fn levels_of(r: &Rig) -> Vec<DictationLevels> {
    r.events.level_events()
}

/// Pushes steady audio until a level event satisfies `wanted`.
fn push_until_level(
    r: &Rig,
    frames: &[f32],
    system: Option<&[f32]>,
    wanted: impl Fn(&DictationLevels) -> bool,
) -> DictationLevels {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        r.capture.push(frames);
        if let Some(system) = system {
            r.system.push(system);
        }
        if let Some(found) = levels_of(r).into_iter().find(|l| wanted(l)) {
            return found;
        }
        assert!(Instant::now() < deadline, "no matching level event");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn steady(amplitude: f32, ms: usize) -> Vec<f32> {
    (0..ms * 16)
        .map(|i| if i % 2 == 0 { amplitude } else { -amplitude })
        .collect()
}

#[test]
fn levels_follow_the_loudness_of_the_microphone_in_plain_dictation() {
    let r = dictating();
    let quiet = push_until_level(&r, &steady(0.0005, 50), None, |l| l.me.is_some());
    assert!(quiet.me.unwrap() < 0.02, "a quiet room, got {quiet:?}");
    assert_eq!(quiet.them, None, "no system audio outside a meeting");
    assert_eq!(quiet.session_id, r.service.status().session_id);

    let spoken = push_until_level(&r, &steady(0.05, 50), None, |l| {
        l.me.is_some_and(|me| me > 0.2)
    });
    assert!((0.2..=0.8).contains(&spoken.me.unwrap()), "{spoken:?}");
}

#[test]
fn levels_in_a_meeting_carry_both_sources_and_no_microphone_while_muted() {
    let r = meeting();
    let both = push_until_level(&r, &steady(0.05, 50), Some(&steady(0.02, 50)), |l| {
        l.me.is_some_and(|me| me > 0.2) && l.them.is_some_and(|them| them > 0.1)
    });
    assert!(both.me.unwrap() > both.them.unwrap(), "{both:?}");

    r.service.set_mic_muted(true).unwrap();
    let seen = levels_of(&r).len();
    let muted = push_until_level_after(&r, seen, |l| l.me.is_none());
    assert!(muted.them.is_some(), "the call audio is still measured");
}

fn push_until_level_after(
    r: &Rig,
    seen: usize,
    wanted: impl Fn(&DictationLevels) -> bool,
) -> DictationLevels {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        r.system.push(&steady(0.02, 50));
        if let Some(found) = levels_of(r).into_iter().skip(seen).find(|l| wanted(l)) {
            return found;
        }
        assert!(Instant::now() < deadline, "no matching level event");
        std::thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn levels_come_about_six_times_a_second_and_only_while_listening() {
    let started = Instant::now();
    let r = dictating();
    wait_for("six level events", || levels_of(&r).len() >= 6);
    // A slow machine only makes them later, never closer together.
    assert!(
        started.elapsed() >= LEVELS_EVERY * 6,
        "six events took only {:?}",
        started.elapsed()
    );

    r.service.pause().unwrap();
    r.wait_phase(DictationPhase::Paused);
    let paused = levels_of(&r).len();
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(levels_of(&r).len(), paused, "none while paused");

    r.service.stop().unwrap();
    r.wait_phase(DictationPhase::Idle);
    let stopped = levels_of(&r).len();
    std::thread::sleep(Duration::from_millis(400));
    assert_eq!(levels_of(&r).len(), stopped, "none after the session ended");
}

#[test]
fn levels_never_enter_the_ordered_event_log() {
    let r = dictating();
    std::thread::sleep(Duration::from_millis(400));
    assert!(!levels_of(&r).is_empty());
    // Only the Starting and Listening states: nothing else was logged by the timer.
    assert_eq!(r.events.all().len(), 2);
}
