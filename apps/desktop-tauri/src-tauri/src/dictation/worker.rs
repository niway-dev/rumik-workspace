//! The `dictation-worker` thread of one session.
//!
//! It owns the [`Segmenter`] and does three things in a loop: take whatever audio the capture
//! thread queued, cut it into phrases, and transcribe the oldest phrase. Transcription happens
//! here, outside every lock of the service, so a slow engine delays text and never the audio
//! thread. While a decode runs the audio waits in the bounded channel; phrases that wait for the
//! decoder are capped (the oldest is dropped with a `backlog` notice).
//!
//! Delivery is the only thing that takes the service lock, and it re-checks the generation under
//! that lock, so a decode that finishes after `cancel` delivers nothing.

use std::collections::VecDeque;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, TryRecvError};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::audio::recorder::RecorderPusher;
use super::audio::recording::RecordingCell;
use super::events::{DictationNotice, SttTranscriptSegment};
use super::segmenter::{Segment, Segmenter};
use super::service::{lock, Shared, WorkerGuard};

/// How often an idle worker looks at the flags when no audio arrives.
const POLL: Duration = Duration::from_millis(100);

/// The saved recording of the session: every frame the worker receives is pushed into it too.
pub(super) struct WorkerAudio {
    pub pusher: RecorderPusher,
    pub cell: Arc<RecordingCell>,
}

/// The part being written, shared with the service: a retarget swaps it for a part in another
/// note's folder while the worker keeps feeding it, so no frame falls between the two parts.
pub(super) type AudioSlot = Mutex<Option<WorkerAudio>>;

/// The channel and flags the capture side shares with the worker.
pub(super) struct WorkerInput {
    pub rx: Receiver<Vec<f32>>,
    /// Set by `stop` after the capture ended: no more audio will arrive.
    pub finish: Arc<AtomicBool>,
    /// Set by the capture sink when the channel was full and a chunk was dropped.
    pub overflowed: Arc<AtomicBool>,
    /// Empty unless `saveAudio` was on and its recorder started.
    pub audio: Arc<AudioSlot>,
}

pub(super) fn lock_slot(slot: &AudioSlot) -> std::sync::MutexGuard<'_, Option<WorkerAudio>> {
    slot.lock().unwrap_or_else(|e| e.into_inner())
}

pub(super) struct Worker {
    shared: Arc<Shared>,
    generation: u64,
    session_id: String,
    model_id: String,
    input: WorkerInput,
    segmenter: Segmenter,
    queue: VecDeque<Segment>,
    /// The input is complete (stop, or the capture side went away).
    closed: bool,
    /// When a drain started, the time after which the rest is discarded.
    drain_until: Option<Instant>,
    seq: u64,
    decode_failing: bool,
}

impl Worker {
    pub fn new(
        shared: Arc<Shared>,
        generation: u64,
        session_id: String,
        model_id: String,
        input: WorkerInput,
    ) -> Self {
        let segmenter = Segmenter::new(shared.config.segmenter.clone());
        Self {
            shared,
            generation,
            session_id,
            model_id,
            input,
            segmenter,
            queue: VecDeque::new(),
            closed: false,
            drain_until: None,
            seq: 0,
            decode_failing: false,
        }
    }

    /// Thread body. A panic ends the session as an error instead of leaving it `Listening`.
    pub fn run(mut self, _guard: WorkerGuard) {
        let shared = Arc::clone(&self.shared);
        let generation = self.generation;
        let outcome = catch_unwind(AssertUnwindSafe(|| self.work()));
        if outcome.is_err() {
            let teardown = shared.fail_session(
                generation,
                "Dictation stopped unexpectedly. Start it again.".to_string(),
            );
            if let Some(teardown) = teardown {
                teardown.run(&shared);
            }
        }
    }

    fn current(&self) -> bool {
        lock(&self.shared.inner).generation == self.generation
    }

    fn work(&mut self) {
        loop {
            if !self.current() {
                return;
            }
            self.intake();
            if self.closed && self.drain_until.is_none() {
                self.drain_until = Some(Instant::now() + self.shared.config.drain_deadline);
                if let Some(segment) = self.segmenter.flush() {
                    self.enqueue(segment);
                }
                // Every frame of the session was pushed by now: the part ends here, and the
                // status stops saying audio is saved while the last phrases are still decoded.
                let cell = lock_slot(&self.input.audio)
                    .as_ref()
                    .map(|audio| Arc::clone(&audio.cell));
                if let Some(cell) = cell {
                    self.shared.finish_recording(self.generation, &cell);
                }
            }
            match self.queue.pop_front() {
                Some(segment) => {
                    if self
                        .drain_until
                        .is_some_and(|until| Instant::now() >= until)
                    {
                        let skipped = 1 + self.queue.len();
                        self.queue.clear();
                        self.notice(
                            "backlog",
                            format!(
                                "The speech engine was too slow: {skipped} phrase(s) at the end \
                                 were skipped."
                            ),
                        );
                        continue;
                    }
                    self.decode(segment);
                }
                None if self.closed => {
                    self.shared.finish_session(self.generation);
                    return;
                }
                None => match self.input.rx.recv_timeout(POLL) {
                    Ok(chunk) => self.feed(&chunk),
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => self.closed = true,
                },
            }
        }
    }

    /// Moves everything the capture thread queued into the segmenter, without waiting.
    fn intake(&mut self) {
        // Read before draining: everything sent before `stop` set the flag is already queued.
        let finished = self.input.finish.load(Ordering::SeqCst);
        loop {
            match self.input.rx.try_recv() {
                Ok(chunk) => self.feed(&chunk),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    self.closed = true;
                    break;
                }
            }
        }
        if finished {
            self.closed = true;
        }
        if self.input.overflowed.swap(false, Ordering::SeqCst) {
            self.notice(
                "backlog",
                "Dictation could not keep up and some audio was skipped.".to_string(),
            );
        }
    }

    fn feed(&mut self, chunk: &[f32]) {
        if let Some(audio) = lock_slot(&self.input.audio).as_ref() {
            // Never blocks: a slow disk becomes a gap in the file, not a wait here.
            audio.pusher.push(chunk);
        }
        for segment in self.segmenter.push(chunk) {
            self.enqueue(segment);
        }
    }

    fn enqueue(&mut self, segment: Segment) {
        self.queue.push_back(segment);
        while self.queue.len() > self.shared.config.max_queued_segments {
            self.queue.pop_front();
            self.notice(
                "backlog",
                "The speech engine is behind: the oldest phrase was skipped.".to_string(),
            );
        }
    }

    fn decode(&mut self, segment: Segment) {
        let result = self
            .shared
            .transcriber
            .transcribe(&self.model_id, &segment.samples);
        match result {
            Ok(out) => {
                self.decode_failing = false;
                let text = out.text.trim();
                if !out.dropped && !text.is_empty() {
                    self.deliver(text.to_string());
                }
            }
            Err(message) => {
                // One notice per run of failures, not one per phrase.
                if !self.decode_failing {
                    self.decode_failing = true;
                    self.notice(
                        "decode",
                        format!("A phrase could not be transcribed: {message}"),
                    );
                }
            }
        }
    }

    /// Publishes a phrase unless the session was cancelled meanwhile. The note is read here, under
    /// the state lock, so a phrase delivered after a retarget goes to the new note, whenever it
    /// was spoken or queued.
    fn deliver(&mut self, text: String) {
        let inner = lock(&self.shared.inner);
        if inner.generation != self.generation {
            return;
        }
        let Some(session) = inner.session.as_ref() else {
            return;
        };
        self.shared.events.segment(&SttTranscriptSegment {
            session_id: self.session_id.clone(),
            note_id: session.note_id.clone(),
            seq: self.seq as f64,
            text,
        });
        self.seq += 1;
    }

    fn notice(&self, kind: &str, message: String) {
        let inner = lock(&self.shared.inner);
        if inner.generation != self.generation {
            return;
        }
        self.shared.events.notice(&DictationNotice {
            session_id: self.session_id.clone(),
            kind: kind.to_string(),
            message,
        });
    }
}
