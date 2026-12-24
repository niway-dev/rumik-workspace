//! Moving a running session to a continuation note: text, status and saved audio.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use super::audio_rig::*;
use super::*;
use crate::dictation::service::lock;
use crate::dictation::worker::lock_slot;

const NEXT: &str = "note_2";

fn plain_ids_are_required(r: &Rig) {
    for bad in ["", "../escape", "a/b", "a.b"] {
        assert!(r.service.retarget(bad).is_err(), "{bad:?}");
    }
    assert!(r.service.retarget(&"n".repeat(65)).is_err());
}

#[test]
fn ids_that_are_not_plain_are_refused() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    plain_ids_are_required(&r);
    assert_eq!(r.service.session_info().unwrap().note_id, NOTE);
}

#[test]
fn it_is_refused_unless_the_session_is_listening() {
    let r = rig(FakeTranscriber::says(&[]));
    assert!(r.service.retarget(NEXT).is_err(), "idle");

    r.listen();
    r.service.stop().unwrap();
    // Draining or already idle again: either way the session left Listening.
    assert!(r.service.retarget(NEXT).is_err());
    r.wait_phase(DictationPhase::Idle);

    r.capture.fail_next_start("no microphone");
    assert!(r.service.start(NOTE, PROFILE).is_err());
    assert_eq!(r.phase(), DictationPhase::Error);
    assert!(r.service.retarget(NEXT).is_err(), "error");
    assert!(r.service.session_info().is_none());
}

#[test]
fn it_is_refused_while_a_drain_is_still_decoding() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["last"], &gate));
    r.listen();
    r.capture.push(&burst());
    wait_for("the decode", || r.stt.entered() == 1);
    r.service.stop().unwrap();
    assert_eq!(r.phase(), DictationPhase::Draining);
    assert!(r.service.retarget(NEXT).is_err());
    gate.release();
    r.wait_phase(DictationPhase::Idle);
    assert_eq!(r.events.segments()[0].note_id, NOTE);
}

#[test]
fn the_same_note_is_a_no_op() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    let before = r.events.all().len();
    r.service.retarget(NOTE).unwrap();
    assert_eq!(r.events.all().len(), before, "no event");
    assert_eq!(r.service.status().note_id.as_deref(), Some(NOTE));
}

#[test]
fn the_status_names_the_new_note_and_keeps_the_device() {
    let r = rig(FakeTranscriber::says(&[]));
    r.listen();
    let before = r.service.status();
    r.service.retarget(NEXT).unwrap();

    let after = r.service.status();
    assert_eq!(after.note_id.as_deref(), Some(NEXT));
    assert_eq!(after.phase, DictationPhase::Listening);
    assert_eq!(after.device, before.device);
    assert_eq!(after.session_id, before.session_id);
    assert_eq!(r.service.session_info().unwrap().note_id, NEXT);
    let last = r.events.all().into_iter().last().unwrap();
    let crate::dictation::events::fake::Recorded::State(published) = &last else {
        panic!("the last event is a state");
    };
    let mut normalized = after.clone();
    normalized.elapsed_ms = published.elapsed_ms;
    assert_eq!(
        last,
        crate::dictation::events::fake::Recorded::State(normalized)
    );
    assert!(
        after.elapsed_ms >= published.elapsed_ms,
        "status() reports the live elapsed clock at or after the published event"
    );
    assert_eq!(r.capture.starts(), 1, "the microphone was not reopened");
    assert_eq!(r.capture.stops(), 0);
}

#[test]
fn phrases_before_go_to_the_old_note_and_phrases_after_to_the_new_one_without_a_seq_gap() {
    let r = rig(FakeTranscriber::says(&["one", "two"]));
    r.listen();
    r.capture.push(&burst());
    r.wait_segments(1);
    r.service.retarget(NEXT).unwrap();
    r.capture.push(&burst());
    r.wait_segments(2);

    let got: Vec<_> = r
        .events
        .segments()
        .into_iter()
        .map(|s| (s.note_id, s.seq as u64, s.text))
        .collect();
    assert_eq!(
        got,
        [
            (NOTE.to_string(), 0, "one".to_string()),
            (NEXT.to_string(), 1, "two".to_string()),
        ]
    );
}

#[test]
fn phrases_queued_or_in_flight_at_the_call_are_delivered_to_the_new_note_in_order() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["a", "b", "c"], &gate));
    r.listen();
    r.capture.push(&burst());
    wait_for("the decode", || r.stt.entered() == 1);
    // Two more phrases wait behind the one being decoded.
    r.capture.push(&burst());
    r.capture.push(&burst());
    std::thread::sleep(Duration::from_millis(300));

    r.service.retarget(NEXT).unwrap();
    gate.release();
    r.wait_segments(3);

    let got: Vec<_> = r
        .events
        .segments()
        .into_iter()
        .map(|s| (s.note_id, s.seq as u64, s.text))
        .collect();
    let next = NEXT.to_string();
    assert_eq!(
        got,
        [
            (next.clone(), 0, "a".to_string()),
            (next.clone(), 1, "b".to_string()),
            (next, 2, "c".to_string()),
        ]
    );
}

#[test]
fn a_cancel_before_the_call_delivers_nothing_and_the_call_is_refused() {
    let gate = Arc::new(Gate::default());
    let r = rig(FakeTranscriber::blocked(&["late"], &gate));
    r.listen();
    r.capture.push(&burst());
    wait_for("the decode", || r.stt.entered() == 1);
    r.service.cancel();
    assert!(r.service.retarget(NEXT).is_err());
    gate.release();
    r.wait_workers_gone();
    assert!(r.events.segments().is_empty());
}

fn finished(a: &AudioRig) -> usize {
    a.catalog.finished.lock().unwrap().len()
}

#[test]
fn each_note_folder_holds_a_complete_part_and_the_saving_flag_stays_on() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.service.retarget(NEXT).unwrap();

    assert!(a.service.status().saving_audio);
    assert_eq!(
        finished(&a),
        1,
        "the old part is closed before the call returns"
    );
    let rows = a.catalog.rows();
    assert_eq!(rows.len(), 2);
    assert_eq!((rows[1].note_id.as_str(), rows[1].part_index), (NEXT, 0));
    assert_eq!(rows[1].rel_path, "note_2/part-0.ogg");
    assert_eq!(rows[1].expires_at, Some(CREATED_AT + 30 * DAY_MS));
    assert_ne!(rows[0].audio_id, rows[1].audio_id);
    assert!(rows[0].bytes > 0, "the old row is finalized");

    a.capture.push(&speech(1_500));
    a.wait_audio_written(NEXT, 0);
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    let rows = a.catalog.rows();
    assert!(a.ends_cleanly(NOTE, 0) && a.ends_cleanly(NEXT, 0));
    assert!(rows.iter().all(|r| r.bytes > 0 && r.duration_ms > 0));
    let total: u64 = rows.iter().map(|r| r.duration_ms).sum();
    assert!(
        (2_900..=3_100).contains(&total),
        "no sample is lost across the swap: {total} ms"
    );
    assert_eq!(finished(&a), 2);
    assert!(a.events.notices().is_empty());
    let flags: Vec<_> = a
        .states()
        .iter()
        .map(|s| {
            (
                s.phase,
                s.note_id.clone().unwrap_or_default(),
                s.saving_audio,
            )
        })
        .collect();
    let (n, m) = (NOTE.to_string(), NEXT.to_string());
    assert_eq!(
        flags,
        [
            (DictationPhase::Starting, n.clone(), false),
            (DictationPhase::Listening, n.clone(), true),
            (DictationPhase::Listening, m.clone(), true),
            (DictationPhase::Draining, m.clone(), true),
            (DictationPhase::Draining, m.clone(), false),
            (DictationPhase::Idle, String::new(), false),
        ]
    );
}

#[test]
fn a_session_that_does_not_save_audio_creates_no_part() {
    let a = audio_rig(Options {
        save_audio: false,
        ..Options::default()
    });
    a.listen();
    a.service.retarget(NEXT).unwrap();
    assert!(!a.service.status().saving_audio);
    assert!(a.catalog.rows().is_empty());
    assert!(!a.root.exists());
}

#[test]
fn a_new_recorder_that_cannot_start_ends_saving_with_a_notice_and_text_continues() {
    let a = audio_rig(Options {
        fs: FlakyFs {
            fail_create_dir_containing: Some(NEXT),
            ..FlakyFs::default()
        },
        texts: vec!["before", "after"],
        ..Options::default()
    });
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.service.retarget(NEXT).unwrap();

    assert!(!a.service.status().saving_audio);
    assert_eq!(a.service.status().note_id.as_deref(), Some(NEXT));
    assert_eq!(a.notice_kinds(), ["audio"]);
    assert_eq!(a.catalog.rows().len(), 1, "no row without a file");
    assert_eq!(finished(&a), 1, "the old part is still closed");

    a.capture.push(&burst());
    a.wait_segments(1);
    let seg = &a.events.segments()[0];
    assert_eq!((seg.note_id.as_str(), seg.seq as u64), (NEXT, 0));
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    assert!(a.ends_cleanly(NOTE, 0));
    assert_eq!(a.notice_kinds(), ["audio"], "nothing else to report");
}

#[test]
fn an_old_part_that_cannot_be_finished_still_lets_the_new_one_start_with_a_notice() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.catalog.fail_finish.store(true, Ordering::SeqCst);
    a.service.retarget(NEXT).unwrap();
    a.catalog.fail_finish.store(false, Ordering::SeqCst);

    assert!(a.service.status().saving_audio, "the new part runs");
    assert_eq!(a.catalog.rows().len(), 2);
    assert_eq!(a.notice_kinds(), ["audio"]);
    assert!(a.events.notices()[0]
        .message
        .contains("could not be finished"));

    a.capture.push(&speech(1_500));
    a.wait_audio_written(NEXT, 0);
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    assert!(a.ends_cleanly(NEXT, 0));
    assert!(a.catalog.rows()[1].bytes > 0);
}

#[test]
fn a_cancel_before_the_call_creates_no_new_part() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.service.cancel();
    assert!(a.service.retarget(NEXT).is_err());
    assert_eq!(a.catalog.rows().len(), 1);
    assert!(!a.part_path(NEXT, 0).exists());
}

#[test]
fn a_cancel_while_the_new_part_opens_wins_and_leaves_no_open_recorder() {
    let slot: Arc<std::sync::OnceLock<Arc<DictationService>>> = Arc::default();
    let hook_slot = Arc::clone(&slot);
    let a = audio_rig(Options {
        fs: FlakyFs {
            on_create_dir: Some(Arc::new(move |dir| {
                if dir.to_string_lossy().contains(NEXT) {
                    if let Some(service) = hook_slot.get() {
                        service.cancel();
                    }
                }
            })),
            ..FlakyFs::default()
        },
        texts: vec!["never"],
        ..Options::default()
    });
    slot.set(Arc::clone(&a.service)).ok();
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);

    assert!(a.service.retarget(NEXT).is_err());
    assert_eq!(a.phase(), DictationPhase::Idle);
    assert!(a.service.session_info().is_none());
    // The part that was opening is closed again, not left running; both rows are final.
    assert_eq!(finished(&a), a.catalog.rows().len());
    assert!(a.events.segments().is_empty());
    assert!(a
        .states()
        .iter()
        .all(|s| s.note_id.as_deref() != Some(NEXT)));
}

/// The worker holds the audio slot while it feeds the recorder, and a recorder gap report takes the
/// state lock from there. A retarget that took the two locks the other way round would wait on the
/// slot with the state lock in hand, while the worker waits on the state lock: a deadlock.
#[test]
fn a_gap_report_while_the_worker_holds_the_slot_does_not_deadlock_a_retarget() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);

    let shared = Arc::clone(&a.service.shared);
    let (generation, session_id, slot) = {
        let inner = lock(&shared.inner);
        let session = inner.session.as_ref().unwrap();
        (
            inner.generation,
            session.session_id.clone(),
            Arc::clone(&session.audio),
        )
    };

    // Thread H plays the worker: slot first, then the state lock, as the recorder's gap callback
    // does. Both threads are detached so a regression fails on the timeout, not by hanging the scope.
    let held = Arc::new(std::sync::Barrier::new(2));
    let (h_shared, h_held) = (Arc::clone(&shared), Arc::clone(&held));
    std::thread::spawn(move || {
        let _slot = lock_slot(&slot);
        h_held.wait();
        std::thread::sleep(Duration::from_millis(300));
        let inner = lock(&h_shared.inner);
        h_shared.notice_locked(&inner, generation, &session_id, "gap", "x");
    });
    held.wait();

    let (tx, rx) = std::sync::mpsc::channel();
    let service = Arc::clone(&a.service);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(100));
        tx.send(service.retarget(NEXT)).ok();
    });
    assert_eq!(
        rx.recv_timeout(Duration::from_secs(10)),
        Ok(Ok(())),
        "the retarget finished"
    );
    assert_eq!(a.service.status().note_id.as_deref(), Some(NEXT));
    assert!(a.notice_kinds().contains(&"gap".to_string()));
}
