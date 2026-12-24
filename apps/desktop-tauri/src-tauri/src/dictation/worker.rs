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
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use super::audio::recorder::RecorderPusher;
use super::audio::recording::RecordingCell;
use super::events::{
    DictationLevels, DictationNotice, DictationPhase, SttTranscriptPartial, SttTranscriptSegment,
};
use super::meeting::{Chunk, SessionMode, Speaker, StereoAligner};
use super::segmenter::{sample_to_ms, Segment, Segmenter};
use super::service::{lock, Shared, WorkerGuard};

/// How often an idle worker looks at the flags when no audio arrives.
const POLL: Duration = Duration::from_millis(100);

/// How often the loudness of each source is published: about six times a second.
pub(super) const LEVELS_EVERY: Duration = Duration::from_millis(166);

/// The RMS of the received audio, in dBFS, that reads as 0.0 and as 1.0 on the level meter.
const LEVEL_FLOOR_DB: f64 = -54.0;
const LEVEL_CEILING_DB: f64 = -14.0;

/// Loudness of the audio received since the last published level: a running sum of squares, so
/// feeding it neither allocates nor keeps the samples.
#[derive(Default)]
struct Meter {
    sum_squares: f64,
    count: u64,
}

impl Meter {
    fn add(&mut self, frames: &[f32]) {
        self.sum_squares += frames
            .iter()
            .map(|&f| f64::from(f) * f64::from(f))
            .sum::<f64>();
        self.count += frames.len() as u64;
    }

    /// 0..1 from the RMS in dBFS (see [`DictationLevels`]); a window with no audio is 0.0.
    fn take_level(&mut self) -> f64 {
        let meter = std::mem::take(self);
        if meter.count == 0 {
            return 0.0;
        }
        let rms = (meter.sum_squares / meter.count as f64).sqrt();
        let db = 20.0 * rms.max(1e-9).log10();
        ((db - LEVEL_FLOOR_DB) / (LEVEL_CEILING_DB - LEVEL_FLOOR_DB)).clamp(0.0, 1.0)
    }
}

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
    /// Pause, resume and stop control shared with the service.
    pub control: Arc<WorkerControl>,
}

/// Pause/resume control between the service and the worker. The service sets a request and wakes
/// the worker; the worker marks itself paused after flushing and waits without spinning until a
/// resume, stop, cancel or paused-timeout wakes it.
pub(super) struct WorkerControl {
    state: Mutex<ControlState>,
    cv: Condvar,
    /// Test-only rendezvous called just before the paused worker reads the status phase, so a
    /// regression test can hold `inner` while the worker performs that read.
    #[cfg(test)]
    phase_check_hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
    /// Test-only rendezvous called after `mark_paused` publishes `Paused`, before the worker
    /// checks its local paused state.
    #[cfg(test)]
    after_mark_paused_hook: Mutex<Option<Arc<dyn Fn() + Send + Sync>>>,
}

#[derive(Default)]
struct ControlState {
    pause_requested: bool,
    paused: bool,
    /// The service closed the microphone (mute): the worker closes the `Me` side.
    mic_close_requested: bool,
}

impl WorkerControl {
    pub fn new() -> Self {
        Self {
            state: Mutex::new(ControlState::default()),
            cv: Condvar::new(),
            #[cfg(test)]
            phase_check_hook: Mutex::new(None),
            #[cfg(test)]
            after_mark_paused_hook: Mutex::new(None),
        }
    }

    #[cfg(test)]
    pub fn set_phase_check_hook(&self, hook: Arc<dyn Fn() + Send + Sync>) {
        *self
            .phase_check_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(hook);
    }

    #[cfg(test)]
    fn run_phase_check_hook(&self) {
        let hook = self
            .phase_check_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(hook) = hook {
            hook();
        }
    }

    #[cfg(test)]
    pub fn set_after_mark_paused_hook(&self, hook: Arc<dyn Fn() + Send + Sync>) {
        *self
            .after_mark_paused_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(hook);
    }

    #[cfg(test)]
    fn run_after_mark_paused_hook(&self) {
        let hook = self
            .after_mark_paused_hook
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take();
        if let Some(hook) = hook {
            hook();
        }
    }

    fn state(&self) -> std::sync::MutexGuard<'_, ControlState> {
        self.state.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn request_pause(&self) {
        self.state().pause_requested = true;
        self.cv.notify_all();
    }

    pub fn request_mic_close(&self) {
        self.state().mic_close_requested = true;
        self.cv.notify_all();
    }

    fn take_mic_close(&self) -> bool {
        std::mem::take(&mut self.state().mic_close_requested)
    }

    pub fn pause_requested(&self) -> bool {
        self.state().pause_requested
    }

    pub fn clear_pause_request(&self) {
        self.state().pause_requested = false;
    }

    pub fn set_paused(&self) {
        self.state().paused = true;
    }

    pub fn clear_paused(&self) {
        self.state().paused = false;
    }

    #[cfg(test)]
    pub fn is_paused(&self) -> bool {
        self.state().paused
    }

    pub fn request_resume(&self) {
        let mut state = self.state();
        state.pause_requested = false;
        state.paused = false;
        self.cv.notify_all();
    }

    pub fn wake(&self) {
        self.cv.notify_all();
    }

    /// Waits up to `timeout` while paused. Returns true when still paused, false when resumed.
    fn wait_still_paused(&self, timeout: Duration) -> bool {
        let state = self.state();
        if !state.paused {
            return false;
        }
        let (state, _) = self
            .cv
            .wait_timeout(state, timeout)
            .unwrap_or_else(|e| e.into_inner());
        state.paused
    }
}

pub(super) fn lock_slot(slot: &AudioSlot) -> std::sync::MutexGuard<'_, Option<WorkerAudio>> {
    slot.lock().unwrap_or_else(|e| e.into_inner())
}

/// What happened while the worker was paused.
enum PausedWait {
    /// The service reopened capture and resumed the session.
    Resumed,
    /// Stop, cancel or the paused timeout ended the session; finish the normal drain.
    Close,
    /// The session's generation is gone; leave without delivering anything.
    Ended,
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
    /// The worker itself entered `Paused` and must wait for a resume or stop, independent of
    /// whether `control.paused` was already cleared by a fast resume.
    paused: bool,
    /// When a drain started, the time after which the rest is discarded.
    drain_until: Option<Instant>,
    seq: u64,
    decode_failing: bool,
    /// Loudness since the last published level, indexed by [`Speaker::index`].
    meters: [Meter; 2],
    /// When the levels were last published.
    levels_at: Instant,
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
            paused: false,
            drain_until: None,
            seq: 0,
            decode_failing: false,
            meters: [Meter::default(), Meter::default()],
            levels_at: Instant::now(),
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
            if self.input.control.take_mic_close() {
                self.close_mic_side();
            }
            self.publish_levels();
            if self.input.control.pause_requested() {
                self.begin_pause();
                if !self.current() {
                    return;
                }
            }
            if self.paused {
                match self.wait_while_paused() {
                    PausedWait::Resumed => {
                        self.paused = false;
                        self.input.control.clear_paused();
                        self.on_resumed();
                        continue;
                    }
                    PausedWait::Close => {
                        self.paused = false;
                        self.input.control.clear_paused();
                        // The session is stopping or draining; fall through into the normal drain
                        // and finalize path. The session holds its own sender, so dropping the
                        // capture handles does not close the channel; the drain ends on the finish
                        // flag once the dropped handles' resampler tails have arrived.
                    }
                    PausedWait::Ended => return,
                }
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
            if self.check_silence() {
                continue;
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
                    let until_levels = LEVELS_EVERY
                        .saturating_sub(self.levels_at.elapsed())
                        .max(Duration::from_millis(1));
                    match self.input.rx.recv_timeout(POLL.min(until_levels)) {
                        Ok(chunk) => self.feed(chunk),
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => self.closed = true,
                    }
                }
            }
        }
    }

    /// Hardware pause as seen by the worker: drains the queued audio (including the resampler
    /// tails delivered when the service dropped the capture handles), flushes every open phrase
    /// and transcribes it, clears the live previews and suspends the stereo clock. Only then does
    /// the service publish `Paused`.
    fn begin_pause(&mut self) {
        self.input.control.clear_pause_request();
        if self.input.finish.load(Ordering::SeqCst) {
            return;
        }
        {
            let inner = lock(&self.shared.inner);
            if inner.generation != self.generation
                || inner.status.phase != DictationPhase::Listening
            {
                return;
            }
        }
        self.intake();
        if self.closed || self.input.finish.load(Ordering::SeqCst) {
            return;
        }
        // End the stereo stretch that was already captured: emit whatever pairs are queued and
        // drop the wall-clock anchor, so resuming never pads the paused interval with silence.
        if let Some(aligner) = self.aligner.as_mut() {
            aligner.suspend(&mut self.stereo);
            self.push_stereo();
        }
        for speaker in [Speaker::Me, Speaker::Them] {
            if let Some(segment) = self.segmenters[speaker.index()].flush() {
                self.enqueue(speaker, segment);
            }
            self.reset_partial_state(speaker);
        }
        // Deliver the flushed phrases before reporting Paused; a cancel in between drops them.
        while let Some((speaker, segment)) = self.queue.pop_front() {
            if !self.current() {
                return;
            }
            self.decode(speaker, segment);
        }
        if !self.current() {
            return;
        }
        self.input.control.set_paused();
        if self.shared.mark_paused(self.generation) {
            self.paused = true;
            #[cfg(test)]
            self.input.control.run_after_mark_paused_hook();
        } else {
            self.input.control.clear_paused();
        }
    }

    /// Holds a paused worker without spinning until the service resumes, stops, cancels or the
    /// paused-timeout auto-stops the session.
    fn wait_while_paused(&mut self) -> PausedWait {
        let paused_since = Instant::now();
        loop {
            #[cfg(test)]
            self.input.control.run_phase_check_hook();
            if !self.current() {
                return PausedWait::Ended;
            }
            if self.input.finish.load(Ordering::SeqCst) {
                return PausedWait::Close;
            }
            // `Listening` for this generation means `resume` published the reopened session; the
            // worker may observe it before `request_resume` clears the paused flag, so it must
            // resume rather than treat the session as over. Only `Idle`/`Error` (or a new
            // generation, checked above) ends a paused worker; `Draining` is a stop to finish.
            match lock(&self.shared.inner).status.phase {
                DictationPhase::Paused => {}
                DictationPhase::Listening => return PausedWait::Resumed,
                DictationPhase::Draining => return PausedWait::Close,
                DictationPhase::Starting | DictationPhase::Idle | DictationPhase::Error => {
                    return PausedWait::Ended;
                }
            }
            let auto_stop = self.shared.silence_auto_stop();
            let deadline = self.shared.config.paused_auto_stop;
            if auto_stop && paused_since.elapsed() >= deadline {
                if let Some(stop) = self.shared.worker_stop_paused(self.generation) {
                    drop(stop.handle);
                    drop(stop.system_handle);
                    stop.finish.store(true, Ordering::SeqCst);
                    stop.control.wake();
                    self.input.control.clear_paused();
                    self.notice(
                        "autoStopped",
                        "Dictation stopped automatically after being paused too long.".to_string(),
                    );
                    return PausedWait::Close;
                }
                continue;
            }
            let timeout = if auto_stop {
                deadline
                    .saturating_sub(paused_since.elapsed())
                    .min(POLL)
                    .max(Duration::from_millis(1))
            } else {
                POLL
            };
            if !self.input.control.wait_still_paused(timeout) {
                return PausedWait::Resumed;
            }
        }
    }

    /// After a resume the silence watchdog and the loudness window start fresh.
    fn on_resumed(&mut self) {
        // The silence count restarts when the worker handles the resume, whenever that is.
        self.shared.silence_reset(self.generation, "");
        self.meters = [Meter::default(), Meter::default()];
        self.levels_at = Instant::now();
    }

    /// Checks the prolonged-silence guard while actively listening. Returns true when it
    /// triggered a clean auto-stop, so the loop drains the capture tails first.
    fn check_silence(&mut self) -> bool {
        if self.closed {
            return false;
        }
        let (warn, stop) = self.shared.silence_limits(self.mode);
        let Some(silent) = self.shared.silence_check(self.generation, warn) else {
            return false;
        };
        if silent >= stop && self.shared.silence_auto_stop() {
            if let Some(stop) = self.shared.worker_stop(self.generation) {
                // Dropping the handles delivers the resampler tails into the channel first.
                drop(stop.handle);
                drop(stop.system_handle);
                stop.finish.store(true, Ordering::SeqCst);
                stop.control.wake();
                self.notice(
                    "autoStopped",
                    "Dictation stopped automatically after prolonged silence.".to_string(),
                );
                return true;
            }
        }
        false
    }

    /// A chunk reported speech: reset the silence anchor and clear a standing warning.
    fn on_speech(&mut self) {
        self.shared.silence_reset(
            self.generation,
            "Speech resumed; the silence warning was cleared.",
        );
    }

    /// The microphone was closed on purpose: the audio it delivered before is taken in, its open
    /// phrase ends and its live preview clears, and the recording keeps the `Me` channel as
    /// silence on the shared clock so no `Them` audio waits for it.
    fn close_mic_side(&mut self) {
        let still_muted = {
            let inner = lock(&self.shared.inner);
            inner.generation == self.generation
                && inner.session.as_ref().is_some_and(|s| s.mic_muted)
        };
        if !still_muted {
            return;
        }
        self.intake();
        if let Some(segment) = self.segmenters[Speaker::Me.index()].flush() {
            self.enqueue(Speaker::Me, segment);
        }
        self.reset_partial_state(Speaker::Me);
        self.meters[Speaker::Me.index()] = Meter::default();
        if let Some(aligner) = self.aligner.as_mut() {
            aligner.close_side(Speaker::Me, &mut self.stereo);
            self.push_stereo();
        }
    }

    /// Publishes how loud each source was since the last time, about six times a second while
    /// listening. Computed here, never in the audio callback.
    fn publish_levels(&mut self) {
        if self.levels_at.elapsed() < LEVELS_EVERY || self.closed {
            return;
        }
        self.levels_at = Instant::now();
        let me = self.meters[Speaker::Me.index()].take_level();
        let them = self.meters[Speaker::Them.index()].take_level();
        let inner = lock(&self.shared.inner);
        if inner.generation != self.generation || inner.status.phase != DictationPhase::Listening {
            return;
        }
        let Some(session) = inner.session.as_ref() else {
            return;
        };
        let meeting = self.mode == SessionMode::Meeting;
        self.shared.events.levels(&DictationLevels {
            session_id: self.session_id.clone(),
            me: (!session.mic_muted).then_some(me),
            them: meeting.then_some(them),
        });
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
        self.meters[speaker.index()].add(&chunk.frames);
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
        let mut spoke = false;
        for segment in self.segmenters[speaker.index()].push(&chunk.frames) {
            spoke = true;
            self.enqueue(speaker, segment);
        }
        if self.segmenters[speaker.index()].is_speaking() {
            spoke = true;
        }
        self.segment_silence(speaker.other(), after);
        if spoke {
            self.on_speech();
        }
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
        let start_ms = if text.is_empty() {
            None
        } else {
            self.segmenters[speaker.index()]
                .live_start_sample()
                .map(sample_to_ms)
        };
        self.shared.events.partial(&SttTranscriptPartial {
            session_id: self.session_id.clone(),
            note_id: session.note_id.clone(),
            text,
            start_ms,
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
                    self.deliver(speaker, text.to_string(), segment.start_sample);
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
    fn deliver(&mut self, speaker: Speaker, text: String, start_sample: u64) {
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
                start_ms: Some(sample_to_ms(start_sample)),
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

#[cfg(test)]
mod tests {
    use super::Meter;

    fn level(amplitude: f32, frames: usize) -> f64 {
        let mut meter = Meter::default();
        meter.add(&vec![amplitude; frames]);
        meter.take_level()
    }

    #[test]
    fn a_window_with_no_audio_reads_zero() {
        assert_eq!(Meter::default().take_level(), 0.0);
    }

    #[test]
    fn a_quiet_room_stays_under_the_quiet_threshold() {
        assert!(level(0.0005, 2_000) < 0.02);
        assert!(level(0.002, 2_000) < 0.02);
    }

    #[test]
    fn ordinary_speech_lands_between_a_fifth_and_four_fifths() {
        for rms in [0.03_f32, 0.05, 0.07] {
            let value = level(rms, 2_000);
            assert!((0.2..=0.8).contains(&value), "{rms} read {value}");
        }
    }

    #[test]
    fn full_scale_audio_is_clamped_to_one_and_the_window_restarts() {
        let mut meter = Meter::default();
        meter.add(&[1.0; 100]);
        assert_eq!(meter.take_level(), 1.0);
        assert_eq!(meter.take_level(), 0.0, "taking a level empties the window");
    }
}
