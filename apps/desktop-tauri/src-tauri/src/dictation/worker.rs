//! The `dictation-worker` thread of one session.
//!
//! It owns one [`Segmenter`] per speaker and does three things in a loop: take whatever audio the
//! capture threads queued, cut it into phrases, and transcribe the oldest phrase. In a meeting the
//! microphone (`Me`) and the system audio (`Them`) are segmented apart, each phrase keeps its
//! speaker, and the two sides are also paired into one stereo stream for the saved recording. Transcription happens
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
use super::events::{DictationNotice, SttTranscriptPartial, SttTranscriptSegment};
use super::meeting::{Chunk, SessionMode, Speaker, StereoAligner};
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
    pub rx: Receiver<Chunk>,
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

/// Live preview bookkeeping for one speaker's open phrase.
#[derive(Default)]
struct PartialState {
    /// Samples in the buffer the last preview decode saw.
    last_samples: usize,
    /// When the last preview decode ran (even a failed one).
    last_at: Option<Instant>,
    /// Text of the last preview sent, so an unchanged hypothesis is not resent.
    last_text: String,
    /// A non-empty preview is currently shown for this speaker.
    active: bool,
}

pub(super) struct Worker {
    shared: Arc<Shared>,
    generation: u64,
    session_id: String,
    model_id: String,
    input: WorkerInput,
    mode: SessionMode,
    /// Indexed by [`Speaker::index`]; the `Them` one stays unused in plain dictation.
    segmenters: [Segmenter; 2],
    /// Pairs the two sides into stereo for the recording; present in a meeting only.
    aligner: Option<StereoAligner>,
    /// Scratch for the aligner's output.
    stereo: Vec<f32>,
    queue: VecDeque<(Speaker, Segment)>,
    /// The input is complete (stop, or the capture side went away).
    closed: bool,
    /// When a drain started, the time after which the rest is discarded.
    drain_until: Option<Instant>,
    seq: u64,
    decode_failing: bool,
    /// Indexed by [`Speaker::index`]: live preview throttling per speaker.
    partials: [PartialState; 2],
    /// Set by the first preview that fails to decode: no more previews in this session.
    partials_off: bool,
}

impl Worker {
    pub fn new(
        shared: Arc<Shared>,
        generation: u64,
        session_id: String,
        model_id: String,
        mode: SessionMode,
        input: WorkerInput,
    ) -> Self {
        let segmenters = [
            Segmenter::new(shared.config.segmenter.clone()),
            Segmenter::new(shared.config.segmenter.clone()),
        ];
        let aligner = (mode == SessionMode::Meeting).then(StereoAligner::new);
        Self {
            shared,
            generation,
            session_id,
            model_id,
            input,
            mode,
            segmenters,
            aligner,
            stereo: Vec::new(),
            queue: VecDeque::new(),
            closed: false,
            drain_until: None,
            seq: 0,
            decode_failing: false,
            partials: [PartialState::default(), PartialState::default()],
            partials_off: false,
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
                for speaker in [Speaker::Me, Speaker::Them] {
                    if let Some(segment) = self.segmenters[speaker.index()].flush() {
                        self.enqueue(speaker, segment);
                    }
                }
                self.finish_stereo();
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
                Some((speaker, segment)) => {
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
                    self.decode(speaker, segment);
                }
                None if self.closed => {
                    self.shared.finish_session(self.generation);
                    return;
                }
                None => {
                    if self.partials() {
                        continue;
                    }
                    match self.input.rx.recv_timeout(POLL) {
                        Ok(chunk) => self.feed(chunk),
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => self.closed = true,
                    }
                }
            }
        }
    }

    /// Moves everything the capture thread queued into the segmenter, without waiting.
    fn intake(&mut self) {
        // Read before draining: everything sent before `stop` set the flag is already queued.
        let finished = self.input.finish.load(Ordering::SeqCst);
        loop {
            match self.input.rx.try_recv() {
                Ok(chunk) => self.feed(chunk),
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

    fn feed(&mut self, chunk: Chunk) {
        let speaker = chunk.speaker;
        // The silence each side owes the shared clock: the aligner pads it into the recording and
        // it must reach the speech segmenters too, or a source that goes quiet (a loopback that
        // omits packets while nothing plays) would never end the phrase it was in.
        let (before, after) = match self.aligner.as_mut() {
            Some(aligner) => {
                aligner.push(speaker, &chunk.frames, chunk.at);
                aligner.drain(&mut self.stereo);
                let owed = (
                    aligner.take_silence(speaker),
                    aligner.take_silence(speaker.other()),
                );
                self.push_stereo();
                owed
            }
            None => {
                self.push_audio(&chunk.frames);
                (0, 0)
            }
        };
        self.segment_silence(speaker, before);
        for segment in self.segmenters[speaker.index()].push(&chunk.frames) {
            self.enqueue(speaker, segment);
        }
        self.segment_silence(speaker.other(), after);
    }

    /// Lets `frames` of silence pass in the speech segmenter of `speaker`.
    fn segment_silence(&mut self, speaker: Speaker, frames: usize) {
        if frames == 0 {
            return;
        }
        // In slices of at most a second, so a long gap never allocates the whole of it.
        const SLICE: usize = 16_000;
        let silence = [0.0_f32; SLICE];
        let mut left = frames;
        while left > 0 {
            let take = left.min(SLICE);
            for segment in self.segmenters[speaker.index()].push(&silence[..take]) {
                self.enqueue(speaker, segment);
            }
            left -= take;
        }
    }

    /// Pushes interleaved frames to the saved recording, when there is one. Never blocks: a slow
    /// disk becomes a gap in the file, not a wait here.
    fn push_audio(&self, frames: &[f32]) {
        if frames.is_empty() {
            return;
        }
        if let Some(audio) = lock_slot(&self.input.audio).as_ref() {
            audio.pusher.push(frames);
        }
    }

    fn push_stereo(&mut self) {
        let stereo = std::mem::take(&mut self.stereo);
        self.push_audio(&stereo);
        self.stereo = stereo;
        self.stereo.clear();
    }

    /// The input is complete: the shorter side is padded and the last pairs reach the recording
    /// before it is closed.
    fn finish_stereo(&mut self) {
        if let Some(aligner) = self.aligner.as_mut() {
            aligner.finish(&mut self.stereo);
            self.push_stereo();
        }
    }

    fn enqueue(&mut self, speaker: Speaker, segment: Segment) {
        self.queue.push_back((speaker, segment));
        while self.queue.len() > self.shared.config.max_queued_segments {
            self.queue.pop_front();
            self.notice(
                "backlog",
                "The speech engine is behind: the oldest phrase was skipped.".to_string(),
            );
        }
    }

    /// Publishes a live preview for open phrases and clears previews for speakers that stopped.
    /// Called only with no committed segment queued and the input still open: committed phrases
    /// always win. Returns true when it decoded something, so the loop re-checks the queue first.
    fn partials(&mut self) -> bool {
        if self.partials_off {
            return false;
        }
        let mut decoded = false;
        for speaker in [Speaker::Me, Speaker::Them] {
            let Some(samples) = self.segmenters[speaker.index()].live_snapshot() else {
                self.reset_partial_state(speaker);
                continue;
            };
            if samples.is_empty() {
                continue;
            }
            let idx = speaker.index();
            let state = &self.partials[idx];
            let enough = !state.active
                || samples.len()
                    >= state
                        .last_samples
                        .saturating_add(self.shared.config.partial_min_new_samples);
            let due = state
                .last_at
                .is_none_or(|at| at.elapsed() >= self.shared.config.partial_interval);
            if !enough || !due {
                continue;
            }
            let buf = samples.to_vec();
            let result = self.shared.transcriber.transcribe(&self.model_id, &buf);
            decoded = true;
            let state = &mut self.partials[idx];
            state.last_samples = buf.len();
            state.last_at = Some(Instant::now());
            match result {
                Ok(out) => {
                    if !out.dropped {
                        let text = out.text.trim();
                        if !text.is_empty() && text != state.last_text {
                            let text = text.to_string();
                            state.active = true;
                            state.last_text = text.clone();
                            self.emit_partial(speaker, text);
                        }
                    }
                }
                // An engine that fails one peek would fail each retry, several times a second. The
                // previews stop without a notice; committed phrases still report errors.
                Err(_) => {
                    self.partials_off = true;
                    for shown in [Speaker::Me, Speaker::Them] {
                        self.reset_partial_state(shown);
                    }
                    break;
                }
            }
        }
        decoded
    }

    /// Forgets the speaker's preview bookkeeping and clears any shown preview.
    fn reset_partial_state(&mut self, speaker: Speaker) {
        let state = std::mem::take(&mut self.partials[speaker.index()]);
        if state.active {
            self.emit_partial(speaker, String::new());
        }
    }

    fn emit_partial(&self, speaker: Speaker, text: String) {
        let inner = lock(&self.shared.inner);
        if inner.generation != self.generation {
            return;
        }
        let Some(session) = inner.session.as_ref() else {
            return;
        };
        self.shared.events.partial(&SttTranscriptPartial {
            session_id: self.session_id.clone(),
            note_id: session.note_id.clone(),
            text,
            speaker: (self.mode == SessionMode::Meeting).then_some(speaker),
        });
    }

    fn decode(&mut self, speaker: Speaker, segment: Segment) {
        let result = self
            .shared
            .transcriber
            .transcribe(&self.model_id, &segment.samples);
        match result {
            Ok(out) => {
                self.decode_failing = false;
                let text = out.text.trim();
                if !out.dropped && !text.is_empty() {
                    self.deliver(speaker, text.to_string());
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
        self.reset_partial_state(speaker);
    }

    /// Publishes a phrase unless the session was cancelled meanwhile. The note is read here, under
    /// the state lock, so a phrase delivered after a retarget goes to the new note, whenever it
    /// was spoken or queued.
    fn deliver(&mut self, speaker: Speaker, text: String) {
        {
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
                speaker: (self.mode == SessionMode::Meeting).then_some(speaker),
            });
            self.seq += 1;
        }
        self.reset_partial_state(speaker);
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
