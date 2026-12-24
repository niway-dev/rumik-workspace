//! Live interim previews: emitted during an open phrase, cleared when it closes, and never
//! ahead of a committed phrase.

use super::meeting::allow_meetings;
use super::*;
use crate::dictation::meeting::{Speaker, SystemAudioSupport};

fn partial_config() -> ServiceConfig {
    ServiceConfig {
        partial_interval: Duration::from_millis(20),
        partial_min_new_samples: 3_200,
        ..ServiceConfig::default()
    }
}

fn wait_partials(r: &Rig, n: usize) {
    wait_for(&format!("{n} partials"), || r.events.partials().len() >= n);
}

#[test]
fn continuous_speech_emits_a_partial_before_the_phrase_closes() {
    let r = rig_with(
        FakeTranscriber::says(&["interim preview", "final phrase"]),
        true,
        partial_config(),
    );
    r.listen();
    // 1 s of speech is well below the 8 s hard cap and has no closing silence.
    r.capture.push(&speech(1_000));

    wait_partials(&r, 1);
    let partials = r.events.partials();
    assert_eq!(partials[0].text, "interim preview");
    assert_eq!(partials[0].speaker, None, "plain dictation has no speaker");
    assert_eq!(partials[0].note_id, NOTE);
    assert_eq!(partials[0].session_id, r.service.status().session_id);
    assert!(
        r.events.segments().is_empty(),
        "the phrase is still open, so no final segment yet"
    );
}

#[test]
fn the_preview_and_the_finished_phrase_carry_the_same_start_on_the_recording_clock() {
    let r = rig_with(
        FakeTranscriber::says(&["interim preview", "final phrase"]),
        true,
        partial_config(),
    );
    r.listen();
    r.capture.push(&silence(1_000));
    r.capture.push(&speech(700));
    wait_partials(&r, 1);
    let preview = r.events.partials()[0].start_ms;
    // One second in, minus the 200 ms of audio kept before the onset.
    assert_eq!(preview, Some(800.0));

    r.capture.push(&silence(1_000));
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].start_ms, preview);
    let cleared = r.events.partials().into_iter().last().unwrap();
    assert_eq!(cleared.text, "");
    assert_eq!(cleared.start_ms, None, "a cleared preview has no start");
}

#[test]
fn closing_the_phrase_emits_the_final_segment_and_clears_the_partial() {
    let r = rig_with(
        FakeTranscriber::says(&["interim preview", "final phrase"]),
        true,
        partial_config(),
    );
    r.listen();
    r.capture.push(&speech(700));
    wait_partials(&r, 1);
    assert_eq!(r.events.partials()[0].text, "interim preview");

    // Enough silence closes the phrase.
    r.capture.push(&silence(1_000));
    r.wait_segments(1);
    wait_partials(&r, 2);

    let segments = r.events.segments();
    assert_eq!(segments.len(), 1);
    assert_eq!(segments[0].text, "final phrase");
    let partials = r.events.partials();
    assert_eq!(partials.last().unwrap().text, "", "the preview is cleared");
    let events = r.events.all();
    let segment_at = events
        .iter()
        .position(|e| matches!(e, crate::dictation::events::fake::Recorded::Segment(_)))
        .unwrap();
    let clear_at = events
        .iter()
        .rposition(|e| matches!(e, crate::dictation::events::fake::Recorded::Partial(p) if p.text.is_empty()))
        .unwrap();
    assert!(segment_at < clear_at, "the final phrase clears the preview");
}

#[test]
fn queued_committed_segments_are_decoded_before_any_partial() {
    let gate = Arc::new(Gate::default());
    let r = rig_with(
        FakeTranscriber::blocked(&["one", "two", "interim"], &gate),
        true,
        partial_config(),
    );
    r.listen();
    r.capture.push(&burst());
    wait_for("the first committed decode", || r.stt.entered() == 1);
    // A second committed phrase waits behind the blocked one, and an open speech preview waits
    // too: it must not jump the queue.
    r.capture.push(&burst());
    r.capture.push(&speech(800));
    std::thread::sleep(Duration::from_millis(100));
    assert_eq!(
        r.stt.entered(),
        1,
        "no partial while committed segments wait"
    );

    gate.release();
    r.wait_segments(2);
    wait_partials(&r, 1);

    let segments: Vec<_> = r.events.segments().into_iter().map(|s| s.text).collect();
    assert_eq!(segments, ["one", "two"]);
    assert_eq!(r.events.partials()[0].text, "interim");
    let events = r.events.all();
    let last_segment = events
        .iter()
        .rposition(|e| matches!(e, crate::dictation::events::fake::Recorded::Segment(_)))
        .unwrap();
    let first_partial = events
        .iter()
        .position(|e| matches!(e, crate::dictation::events::fake::Recorded::Partial(p) if !p.text.is_empty()))
        .unwrap();
    assert!(
        last_segment < first_partial,
        "a partial never runs before a queued segment is decoded"
    );
}

#[test]
fn cancel_stops_a_late_partial_from_being_delivered() {
    let gate = Arc::new(Gate::default());
    let r = rig_with(
        FakeTranscriber::blocked(&["late preview"], &gate),
        true,
        partial_config(),
    );
    r.listen();
    r.capture.push(&speech(800));
    wait_for("the partial decode to start", || r.stt.entered() == 1);
    assert!(
        r.events.partials().is_empty(),
        "the decode is still blocked"
    );

    r.service.cancel();
    assert_eq!(r.phase(), DictationPhase::Idle);
    gate.release();
    r.wait_workers_gone();

    assert!(r.events.partials().is_empty(), "a late partial is dropped");
    assert!(r.events.segments().is_empty());
}

/// Long enough for several preview intervals, when the worker is free to decode.
fn some_intervals() {
    std::thread::sleep(Duration::from_millis(250));
}

#[test]
fn a_failed_preview_turns_previews_off_until_the_next_session() {
    let r = rig_with(
        FakeTranscriber::new(vec![
            Err("no memory".to_string()),
            ok("final phrase"),
            ok("next session preview"),
        ]),
        true,
        partial_config(),
    );
    r.listen();
    r.capture.push(&speech(800));
    wait_for("the failing preview", || r.stt.entered() == 1);
    r.capture.push(&speech(800));
    some_intervals();
    assert_eq!(r.stt.entered(), 1, "the preview is not retried");

    // The committed phrase is still decoded and delivered.
    r.capture.push(&silence(1_000));
    r.wait_segments(1);
    assert_eq!(r.events.segments()[0].text, "final phrase");
    r.capture.push(&speech(800));
    some_intervals();
    assert_eq!(r.stt.entered(), 2, "still off for the rest of the session");
    assert!(r.events.partials().is_empty());
    assert!(r.events.notices().is_empty(), "a failed preview is silent");

    r.service.cancel();
    r.wait_workers_gone();
    r.listen();
    r.capture.push(&speech(800));
    wait_partials(&r, 1);
    assert_eq!(r.events.partials()[0].text, "next session preview");
}

/// Both sides talk at once, in slices: one side far ahead would pad the other with silence.
fn both_speak(r: &Rig, ms: usize) {
    for _ in 0..ms / 100 {
        r.capture.push(&speech(100));
        r.system.push(&speech(100));
    }
}

#[test]
fn a_failed_preview_clears_both_speakers_of_a_meeting() {
    let r = rig_build_meeting(
        FakeTranscriber::new(vec![ok("mine"), ok("theirs"), Err("no memory".to_string())]),
        true,
        partial_config(),
        |_| None,
        Some(SystemAudioSupport::yes()),
    );
    allow_meetings(&r);
    r.service.start_meeting(NOTE, PROFILE).unwrap();
    both_speak(&r, 800);
    wait_partials(&r, 2);

    both_speak(&r, 400);
    wait_partials(&r, 4);
    some_intervals();
    assert_eq!(
        r.stt.entered(),
        3,
        "the other speaker is not decoded either"
    );
    let partials = r.events.partials();
    assert_eq!(partials.len(), 4);
    let cleared: Vec<_> = partials[2..]
        .iter()
        .map(|p| (p.speaker, p.text.as_str()))
        .collect();
    assert_eq!(
        cleared,
        [(Some(Speaker::Me), ""), (Some(Speaker::Them), "")]
    );
}
