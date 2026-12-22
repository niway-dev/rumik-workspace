//! Live interim previews: emitted during an open phrase, cleared when it closes, and never
//! ahead of a committed phrase.

use super::*;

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
