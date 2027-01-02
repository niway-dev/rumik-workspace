//! Saving audio next to dictation: the recorder, its row and what the status says about them.
//! Files go to a temp folder through the real file system (some steps wrapped to fail or stall);
//! no microphone, no engine, no real replica.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use super::audio_rig::*;
use super::*;

#[test]
fn with_saving_off_nothing_is_created_and_the_status_never_says_saving() {
    let a = audio_rig(Options {
        save_audio: false,
        ..Options::default()
    });
    a.listen();
    assert!(!a.service.status().saving_audio);
    a.capture.push(&speech(800));
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    assert!(!a.root.exists(), "no folder, no file");
    assert!(a.catalog.rows().is_empty());
    assert!(a.catalog.index_calls.lock().unwrap().is_empty());
    assert!(a.states().iter().all(|s| !s.saving_audio));
    assert!(a.events.notices().is_empty());
}

#[test]
fn a_session_saves_a_part_with_a_row_from_the_start_and_the_real_size_at_the_end() {
    let a = audio_rig(Options::default());
    a.listen();
    assert!(a.service.status().saving_audio, "the recorder started");

    // The row exists before any audio: a crash now leaves something to recover.
    let rows = a.catalog.rows();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(
        (row.note_id.as_str(), row.part_index, row.rel_path.as_str()),
        (NOTE, 0, "note_1/part-0.ogg")
    );
    assert_eq!(row.channel_mode, "mono");
    assert_eq!((row.duration_ms, row.bytes), (0, 0));
    assert_eq!(row.created_at, CREATED_AT);
    assert_eq!(row.expires_at, Some(CREATED_AT + 30 * DAY_MS));
    assert_eq!(row.deleted_at, None);
    assert!(a.part_path(NOTE, 0).exists());

    a.capture.push(&speech(1_500));
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    let row = &a.catalog.rows()[0];
    assert!(row.bytes > 0, "the real size is stored");
    assert!(
        (1_400..=1_600).contains(&row.duration_ms),
        "duration {}",
        row.duration_ms
    );
    let finished = a.catalog.finished.lock().unwrap().clone();
    assert_eq!(finished, vec![row.audio_id.clone()]);
    assert!(a.ends_cleanly(NOTE, 0));

    let flags: Vec<_> = a
        .states()
        .iter()
        .map(|s| (s.phase, s.saving_audio))
        .collect();
    assert_eq!(
        flags,
        [
            (DictationPhase::Starting, false),
            (DictationPhase::Listening, true),
            (DictationPhase::Draining, true),
            (DictationPhase::Draining, false),
            (DictationPhase::Idle, false),
        ],
        "the flag drops when the file is closed, before the last phrases are done"
    );
    assert!(a.events.notices().is_empty());
}

#[test]
fn retention_maps_to_an_expiry_and_manual_stores_none() {
    for (retention, expires) in [
        (Retention::Days7, Some(CREATED_AT + 7 * DAY_MS)),
        (Retention::Days30, Some(CREATED_AT + 30 * DAY_MS)),
        (Retention::Days90, Some(CREATED_AT + 90 * DAY_MS)),
        (Retention::Manual, None),
    ] {
        let a = audio_rig(Options {
            retention,
            ..Options::default()
        });
        a.listen();
        assert_eq!(a.catalog.rows()[0].expires_at, expires, "{retention:?}");
    }
}

#[test]
fn two_sessions_on_one_note_write_part_0_and_part_1_and_changing_settings_keeps_old_rows() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(600));
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    a.service
        .update_settings(DictationSettingsPatch {
            retention: Some(Retention::Manual),
            ..Default::default()
        })
        .unwrap();
    a.listen();
    a.capture.push(&speech(600));
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    assert!(a.part_path(NOTE, 0).exists() && a.part_path(NOTE, 1).exists());
    let rows = a.catalog.rows();
    assert_eq!(
        rows.iter().map(|r| r.part_index).collect::<Vec<_>>(),
        [0, 1]
    );
    assert_eq!(
        rows[0].expires_at,
        Some(CREATED_AT + 30 * DAY_MS),
        "an old row keeps the retention it was recorded under"
    );
    assert_eq!(rows[1].expires_at, None);
    assert_ne!(rows[0].audio_id, rows[1].audio_id);
    assert!(rows.iter().all(|r| r.bytes > 0));
}

#[test]
fn a_recorder_that_cannot_start_leaves_dictation_working_with_a_notice() {
    let a = audio_rig(Options {
        fs: FlakyFs {
            fail_create_dir: true,
            ..FlakyFs::default()
        },
        texts: vec!["still dictating"],
        ..Options::default()
    });
    a.listen();
    assert!(!a.service.status().saving_audio);
    assert_eq!(a.notice_kinds(), ["audio"]);
    assert!(a.events.notices()[0]
        .message
        .contains("Audio could not be saved"));
    assert!(a.catalog.rows().is_empty(), "no row without a file");

    a.capture.push(&burst());
    a.wait_segments(1);
    assert_eq!(a.events.segments()[0].text, "still dictating");
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    assert!(a.states().iter().all(|s| !s.saving_audio));
}

#[test]
fn saving_audio_without_a_wired_store_says_so_instead_of_pretending() {
    let a = audio_rig(Options {
        store: false,
        ..Options::default()
    });
    a.listen();
    assert!(!a.service.status().saving_audio);
    assert_eq!(a.notice_kinds(), ["audio"]);
}

#[test]
fn a_row_that_cannot_be_stored_leaves_no_file_and_no_open_recorder() {
    let a = audio_rig(Options::default());
    a.catalog.fail_insert.store(true, Ordering::SeqCst);
    a.listen();
    assert!(!a.service.status().saving_audio);
    assert_eq!(a.notice_kinds(), ["audio"]);
    let dir = a.part_path(NOTE, 0).parent().unwrap().to_path_buf();
    let left: Vec<_> = std::fs::read_dir(&dir)
        .map(|d| d.map(|e| e.unwrap().file_name()).collect())
        .unwrap_or_default();
    assert!(left.is_empty(), "nothing is left behind: {left:?}");
    a.service.cancel();

    // The part number is free again, and a later session records normally.
    a.catalog.fail_insert.store(false, Ordering::SeqCst);
    a.listen();
    assert!(a.service.status().saving_audio);
    assert!(a.part_path(NOTE, 0).exists());
}

#[test]
fn a_disk_that_fails_mid_session_stops_the_saving_flag_and_not_the_text() {
    let a = audio_rig(Options {
        fs: FlakyFs {
            fail_after_headers: true,
            ..FlakyFs::default()
        },
        texts: vec!["after the failure"; 4],
        ..Options::default()
    });
    a.listen();
    assert!(a.service.status().saving_audio);
    // More than one page of audio makes the encoder write, and the write fails.
    for _ in 0..25 {
        a.capture.push(&speech(100));
    }
    a.wait_saving(false);
    assert_eq!(a.service.status().phase, DictationPhase::Listening);
    wait_for("the audio notice", || a.notice_kinds() == ["audio"]);

    a.capture.push(&burst());
    a.wait_segments(1);
    assert_eq!(a.events.segments()[0].text, "after the failure");

    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    assert_eq!(
        a.notice_kinds(),
        ["audio"],
        "one notice for the failure, none repeated when the file is closed"
    );
}

#[test]
fn a_mid_session_status_update_keeps_the_live_elapsed_clock() {
    // Turning saving off closes the part and republishes Listening; elapsed must stay live.
    let a = audio_rig(Options {
        texts: vec!["after the switch"; 3],
        ..Options::default()
    });
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    std::thread::sleep(Duration::from_millis(30));
    a.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(false),
            ..Default::default()
        })
        .unwrap();
    let status = a.service.status();
    assert!(!status.saving_audio);
    assert_eq!(status.phase, DictationPhase::Listening);
    assert!(
        status.elapsed_ms > 0.0,
        "closing the part must not reset elapsed_ms: {}",
        status.elapsed_ms
    );
    let before_stop = status.elapsed_ms;
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    let draining = a
        .states()
        .into_iter()
        .rfind(|state| state.phase == DictationPhase::Draining)
        .expect("stop published Draining");
    assert!(
        draining.elapsed_ms >= before_stop,
        "the clock kept moving after the setting change: {before_stop} -> {}",
        draining.elapsed_ms
    );
}

#[test]
fn a_recorder_failure_mid_session_keeps_the_live_elapsed_clock() {
    let a = audio_rig(Options {
        fs: FlakyFs {
            fail_after_headers: true,
            ..FlakyFs::default()
        },
        texts: vec!["after the failure"; 4],
        ..Options::default()
    });
    a.listen();
    assert!(a.service.status().saving_audio);
    std::thread::sleep(Duration::from_millis(30));
    for _ in 0..25 {
        a.capture.push(&speech(100));
    }
    a.wait_saving(false);
    assert_eq!(a.service.status().phase, DictationPhase::Listening);
    assert!(
        a.service.status().elapsed_ms > 0.0,
        "a recorder failure must not reset elapsed_ms: {}",
        a.service.status().elapsed_ms
    );
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
}

#[test]
fn a_slow_disk_raises_one_gap_notice_and_the_part_still_finishes() {
    let gate = Arc::new(Gate::default());
    let a = audio_rig(Options {
        fs: FlakyFs {
            stall_after_headers: Some(Arc::clone(&gate)),
            ..FlakyFs::default()
        },
        queue_samples: Some(16_000),
        ..Options::default()
    });
    a.listen();
    for _ in 0..60 {
        a.capture.push(&speech(100));
    }
    wait_for("the gap notice", || {
        a.notice_kinds().contains(&"gap".into())
    });
    gate.release();
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    let gaps = a.notice_kinds().iter().filter(|k| *k == "gap").count();
    assert_eq!(gaps, 1, "a gap notice is rate limited");
    assert!(a.catalog.rows()[0].bytes > 0);
    let json = std::fs::read_to_string(a.part_path(NOTE, 0).with_file_name("part-0.gaps.json"));
    assert!(json.unwrap().contains("startMs"));
}

#[test]
fn engine_stall_keeps_saved_audio() {
    let gate = Arc::new(Gate::default());
    let a = audio_rig(Options {
        engine_gate: Some(Arc::clone(&gate)),
        ..Options::default()
    });
    a.listen();
    a.capture.push(&burst());
    wait_for("the decode to start", || a.stt.entered() == 1);
    // Small chunks, as a sound card hands them over: 30 s wait for the decoding thread.
    for _ in 0..3_000 {
        a.capture.push(&speech(10));
    }
    gate.release();
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    assert!(!a.notice_kinds().contains(&"gap".into()));
    let gaps = std::fs::read_to_string(a.part_path(NOTE, 0).with_file_name("part-0.gaps.json"));
    assert_eq!(gaps.unwrap(), "[]");
    let saved_ms = a.catalog.rows()[0].duration_ms;
    assert!(saved_ms >= 31_000, "duration {saved_ms}");
}

#[test]
fn cancel_finishes_the_file_and_the_row() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.service.cancel();

    assert_eq!(a.phase(), DictationPhase::Idle);
    assert!(!a.service.status().saving_audio);
    assert!(a.ends_cleanly(NOTE, 0), "the part parses to its end");
    assert!(a.catalog.rows()[0].bytes > 0);
}

#[test]
fn shutdown_finishes_the_file_and_the_row() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.service.shutdown();

    assert!(a.ends_cleanly(NOTE, 0));
    assert!(a.catalog.rows()[0].bytes > 0);
    assert_eq!(a.service.live_workers(), 0);
}

#[test]
fn a_dead_device_finishes_the_file_off_the_capture_thread() {
    let a = audio_rig(Options::default());
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    a.capture.die("The microphone was unplugged");

    assert_eq!(a.phase(), DictationPhase::Error);
    assert!(!a.service.status().saving_audio);
    wait_for("the part to be finished", || {
        a.catalog.finished.lock().unwrap().len() == 1
    });
    assert!(a.ends_cleanly(NOTE, 0));
}

#[test]
fn an_old_session_never_touches_the_status_or_rows_of_a_newer_one() {
    let a = audio_rig(Options::default());
    a.listen();
    let old_generation = lock(&a.service.shared.inner).generation;
    let old_id = a.catalog.rows()[0].audio_id.clone();
    // The device dies: the first session ends and its part is closed on another thread.
    a.capture.die("The microphone was unplugged");
    // The fake capture shares one script, so the first handle must be gone before a new one opens.
    wait_for("the capture handle to drop", || a.capture.stops() == 1);
    a.listen();
    let new_status = a.service.status();
    assert!(new_status.saving_audio);

    // Late reports of the first session, whenever they arrive, change nothing.
    a.service
        .shared
        .recorder_failed(old_generation, "old-session", "late failure", None);
    wait_for("the old part to be finished", || {
        a.catalog.finished.lock().unwrap().contains(&old_id)
    });
    let after = a.service.status();
    // `status()` refreshes the live elapsed clock, so compare everything else and let the clock
    // advance rather than requiring a bit-identical timestamp.
    let mut normalized = after;
    normalized.elapsed_ms = new_status.elapsed_ms;
    assert_eq!(normalized, new_status);
    assert!(a.service.status().elapsed_ms >= new_status.elapsed_ms);
    assert_eq!(*a.catalog.finished.lock().unwrap(), [old_id]);
    assert!(a.events.notices().is_empty());
    let new_row = &a.catalog.rows()[1];
    assert_eq!(new_row.part_index, 1);
    assert_eq!(new_row.bytes, 0, "the new part is still being written");
    let after_new: Vec<_> = a
        .states()
        .into_iter()
        .skip_while(|s| s.phase != DictationPhase::Error)
        .collect();
    assert!(
        after_new
            .iter()
            .filter(|s| s.phase == DictationPhase::Listening)
            .all(|s| s.saving_audio),
        "no state event of the old session flipped the new one"
    );
}

#[test]
fn ids_that_are_not_plain_are_refused_before_any_path_is_built() {
    let a = audio_rig(Options::default());
    assert!(a
        .service
        .start(NOTE, "../0123456789abcdef0123456789abcdef")
        .is_err());
    assert!(a.service.start("../escape", PROFILE).is_err());
    assert!(a.service.start("a/b", PROFILE).is_err());
    assert!(!a.root.exists());
    assert!(a.catalog.index_calls.lock().unwrap().is_empty());
    assert_eq!(a.capture.starts(), 0);
}

#[test]
fn turning_save_audio_off_mid_session_closes_the_part_and_dictation_goes_on() {
    let a = audio_rig(Options {
        texts: vec!["after the switch"; 3],
        ..Options::default()
    });
    a.listen();
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 0);
    assert!(a.service.status().saving_audio);

    a.service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(false),
            ..Default::default()
        })
        .unwrap();

    assert!(!a.service.status().saving_audio);
    assert_eq!(a.service.status().phase, DictationPhase::Listening);
    let rows = a.catalog.rows();
    assert_eq!(rows.len(), 1);
    assert!(rows[0].bytes > 0, "the row has the real size");
    assert_eq!(a.catalog.finished.lock().unwrap().len(), 1);
    assert!(a.ends_cleanly(NOTE, 0));
    let before = std::fs::metadata(a.part_path(NOTE, 0)).unwrap().len();

    a.capture.push(&burst());
    a.wait_segments(1);
    assert_eq!(a.events.segments()[0].text, "after the switch");
    std::thread::sleep(Duration::from_millis(200));
    let after = std::fs::metadata(a.part_path(NOTE, 0)).unwrap().len();
    assert_eq!(before, after, "no frame reaches the closed part");

    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);
    assert_eq!(a.catalog.rows().len(), 1, "no second row");
    assert!(a.events.notices().is_empty());
}

#[test]
fn turning_save_audio_off_without_a_session_only_changes_the_setting() {
    let a = audio_rig(Options::default());
    let after = a
        .service
        .update_settings(DictationSettingsPatch {
            save_audio: Some(false),
            ..Default::default()
        })
        .unwrap();
    assert!(!after.save_audio);
    assert_eq!(a.service.status().phase, DictationPhase::Idle);
    assert!(a.catalog.rows().is_empty());
    assert!(a.events.all().is_empty());
}

#[test]
fn a_stray_part_file_without_a_row_is_stepped_over() {
    let a = audio_rig(Options::default());
    let stray = a.part_path(NOTE, 0);
    std::fs::create_dir_all(stray.parent().unwrap()).unwrap();
    std::fs::write(&stray, b"junk bytes").unwrap();

    a.listen();
    assert!(a.service.status().saving_audio);
    a.capture.push(&speech(1_500));
    a.wait_audio_written(NOTE, 1);
    a.service.stop().unwrap();
    a.wait_phase(DictationPhase::Idle);

    let rows = a.catalog.rows();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].part_index, 1);
    assert_eq!(rows[0].rel_path, "note_1/part-1.ogg");
    assert!(rows[0].bytes > 0);
    assert!(a.ends_cleanly(NOTE, 1));
    assert_eq!(std::fs::read(&stray).unwrap(), b"junk bytes");
    assert!(a.events.notices().is_empty());
}
