//! Meeting mode: the pieces that make one dictation session carry two voices.
//!
//! A meeting session captures the microphone (`Me`, the left channel) and the operating system's
//! audio output (`Them`, the right channel). Each side is segmented and transcribed on its own, so
//! every phrase carries the [`Speaker`] it came from, and the two sides are interleaved into one
//! stereo stream for the optional local recording.
//!
//! - [`Chunk`] is what a capture sink queues for the worker: frames plus who said them and when
//!   they arrived on the monotonic clock.
//! - [`StereoAligner`] pairs the two sides into interleaved `L, R` frames. The microphone and the
//!   system stream start a little apart and deliver in different callbacks, and a system stream
//!   that has nothing playing may deliver nothing at all (WASAPI loopback does exactly that), so
//!   the aligner pads the quiet side with silence instead of waiting for it.
//!
//! Everything here is pure: no device, no thread, no Tauri. Audio never leaves the Rust core.

use std::collections::VecDeque;
use std::sync::Arc;
use std::time::Instant;

use serde::{Deserialize, Serialize};
use specta::Type;

use super::capture::CaptureBackend;

/// Sample rate of every frame in the pipeline (16 kHz mono per side).
const SAMPLE_RATE: u64 = 16_000;

/// How far one side may run ahead of the other before the quiet side is padded with silence:
/// 500 ms. It bounds both the memory held and how late recorded audio is written.
pub const MAX_SKEW_FRAMES: usize = (SAMPLE_RATE / 2) as usize;

/// Who is speaking. `Me` is the microphone, `Them` is whatever the system plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Speaker {
    Me,
    Them,
}

impl Speaker {
    pub(super) fn index(self) -> usize {
        match self {
            Self::Me => 0,
            Self::Them => 1,
        }
    }
}

/// What a running session captures.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum SessionMode {
    /// The microphone only: plain dictation.
    #[default]
    Dictation,
    /// The microphone and the system audio, labelled `Me` and `Them`.
    Meeting,
}

/// Whether this machine can capture system audio, and why not when it cannot. The reason is a
/// sentence for the member.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemAudioSupport {
    pub supported: bool,
    pub reason: Option<String>,
}

impl SystemAudioSupport {
    pub fn yes() -> Self {
        Self {
            supported: true,
            reason: None,
        }
    }

    pub fn no(reason: impl Into<String>) -> Self {
        Self {
            supported: false,
            reason: Some(reason.into()),
        }
    }
}

/// What a service needs to hold a meeting: the system-audio capture and the answer to "can this
/// machine capture it at all". Without it `meeting_start` is refused.
#[derive(Clone)]
pub struct MeetingBackends {
    pub system: Arc<dyn CaptureBackend>,
    pub support: Arc<dyn Fn() -> SystemAudioSupport + Send + Sync>,
}

/// One burst of 16 kHz mono frames from one side of the capture.
pub struct Chunk {
    pub speaker: Speaker,
    pub frames: Vec<f32>,
    /// When the sink received it, on the monotonic clock.
    pub at: Instant,
}

/// Pairs two mono streams into interleaved stereo (`Me` left, `Them` right) on one clock.
///
/// Rules, each covered by a test:
///
/// - Frames come out in pairs and never out of step: the n-th left frame always shares a pair
///   with the n-th right frame.
/// - A side that starts later than the other is given leading silence for the time it missed,
///   measured between the two first arrivals, so both sides begin at the same moment.
/// - A side that runs more than [`MAX_SKEW_FRAMES`] ahead makes the quiet side pad silence up to
///   it, so a stream that stalls neither blocks the other nor drifts later.
/// - [`Self::finish`] pads the shorter side so no frame of either is lost.
pub struct StereoAligner {
    sides: [Side; 2],
    max_skew: usize,
}

#[derive(Default)]
struct Side {
    queue: VecDeque<f32>,
    /// Frames ever put in this side, padding included.
    written: u64,
    first_at: Option<Instant>,
}

impl Side {
    fn put(&mut self, frames: &[f32]) {
        self.queue.extend(frames.iter().copied());
        self.written += frames.len() as u64;
    }

    fn pad(&mut self, frames: usize) {
        self.queue.extend(std::iter::repeat_n(0.0, frames));
        self.written += frames as u64;
    }
}

impl Default for StereoAligner {
    fn default() -> Self {
        Self::new()
    }
}

impl StereoAligner {
    pub fn new() -> Self {
        Self::with_max_skew(MAX_SKEW_FRAMES)
    }

    pub fn with_max_skew(max_skew: usize) -> Self {
        Self {
            sides: [Side::default(), Side::default()],
            max_skew,
        }
    }

    /// Queues `frames` from one side. Call [`Self::drain`] afterwards to collect what is ready.
    pub fn push(&mut self, speaker: Speaker, frames: &[f32], at: Instant) {
        let (this, other) = split(&mut self.sides, speaker.index());
        if this.first_at.is_none() {
            this.first_at = Some(at);
            if let Some(origin) = other.first_at {
                // This side missed the time since the other one started: begin it in step.
                let late = at.saturating_duration_since(origin);
                let offset = (late.as_secs_f64() * SAMPLE_RATE as f64).round() as u64;
                let missing = offset.saturating_sub(this.written);
                // Never more than the skew bound: a first arrival that far apart is a start-up
                // stall, and padding the whole of it would delay the recording for nothing.
                this.pad((missing as usize).min(self.max_skew));
            }
        }
        this.put(frames);
    }

    /// Appends every complete pair, interleaved `L, R, L, R, ...`, to `out`.
    pub fn drain(&mut self, out: &mut Vec<f32>) {
        let [me, them] = &mut self.sides;
        let (ahead, behind) = if me.queue.len() >= them.queue.len() {
            (me.queue.len(), &mut *them)
        } else {
            (them.queue.len(), &mut *me)
        };
        let lead = ahead - behind.queue.len();
        if lead > self.max_skew {
            behind.pad(lead);
        }
        self.emit(out);
    }

    /// Ends the stream: the shorter side is padded with silence and everything is emitted.
    pub fn finish(&mut self, out: &mut Vec<f32>) {
        let [me, them] = &mut self.sides;
        let (me_len, them_len) = (me.queue.len(), them.queue.len());
        match me_len.cmp(&them_len) {
            std::cmp::Ordering::Less => me.pad(them_len - me_len),
            std::cmp::Ordering::Greater => them.pad(me_len - them_len),
            std::cmp::Ordering::Equal => {}
        }
        self.emit(out);
    }

    fn emit(&mut self, out: &mut Vec<f32>) {
        let [me, them] = &mut self.sides;
        let pairs = me.queue.len().min(them.queue.len());
        out.reserve(pairs * 2);
        for _ in 0..pairs {
            // Both queues hold at least `pairs` frames, so neither pop is `None`.
            out.push(me.queue.pop_front().unwrap_or(0.0));
            out.push(them.queue.pop_front().unwrap_or(0.0));
        }
    }
}

/// Borrows side `index` and the other side at once.
fn split(sides: &mut [Side; 2], index: usize) -> (&mut Side, &mut Side) {
    let [first, second] = sides;
    if index == 0 {
        (first, second)
    } else {
        (second, first)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn frames(value: f32, count: usize) -> Vec<f32> {
        vec![value; count]
    }

    fn drained(aligner: &mut StereoAligner) -> Vec<f32> {
        let mut out = Vec::new();
        aligner.drain(&mut out);
        out
    }

    fn ms(base: Instant, millis: u64) -> Instant {
        base + Duration::from_millis(millis)
    }

    #[test]
    fn pairs_each_left_frame_with_the_right_frame_of_the_same_index() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        aligner.push(Speaker::Me, &[1.0, 2.0, 3.0], base);
        aligner.push(Speaker::Them, &[-1.0, -2.0], base);
        assert_eq!(drained(&mut aligner), vec![1.0, -1.0, 2.0, -2.0]);
        // The unmatched left frame waits for its partner.
        aligner.push(Speaker::Them, &[-3.0], ms(base, 10));
        assert_eq!(drained(&mut aligner), vec![3.0, -3.0]);
    }

    #[test]
    fn a_side_that_starts_later_gets_leading_silence_for_the_time_it_missed() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        // The microphone starts at 0 ms and delivers 400 ms; the system stream starts at 300 ms.
        aligner.push(Speaker::Me, &frames(0.5, 6400), base);
        aligner.push(Speaker::Them, &frames(0.25, 160), ms(base, 300));
        let out = drained(&mut aligner);
        // 300 ms of silence (4800 frames) then 160 frames of signal on the right channel.
        assert_eq!(out.len(), (4800 + 160) * 2);
        assert!(out.chunks(2).take(4800).all(|pair| pair[1] == 0.0));
        assert!(out.chunks(2).skip(4800).all(|pair| pair[1] == 0.25));
        assert!(out.chunks(2).all(|pair| pair[0] == 0.5));
    }

    #[test]
    fn a_stalled_side_is_padded_once_the_other_runs_past_the_skew_bound() {
        let base = Instant::now();
        let mut aligner = StereoAligner::with_max_skew(1600);
        aligner.push(Speaker::Me, &frames(1.0, 1000), base);
        aligner.push(Speaker::Them, &frames(0.5, 10), base);
        assert_eq!(drained(&mut aligner).len(), 20);
        // The system side says nothing while the microphone keeps coming.
        aligner.push(Speaker::Me, &frames(1.0, 500), ms(base, 60));
        assert!(drained(&mut aligner).is_empty(), "within the bound: wait");
        aligner.push(Speaker::Me, &frames(1.0, 500), ms(base, 120));
        let out = drained(&mut aligner);
        // Everything the microphone delivered so far is out, paired with silence on the right.
        assert_eq!(out.len(), (990 + 500 + 500) * 2);
        assert!(out.chunks(2).all(|pair| pair[1] == 0.0));
    }

    #[test]
    fn audio_that_resumes_after_a_stall_stays_in_step() {
        let base = Instant::now();
        let mut aligner = StereoAligner::with_max_skew(100);
        aligner.push(Speaker::Me, &frames(1.0, 300), base);
        aligner.push(Speaker::Them, &[], base);
        let first = drained(&mut aligner);
        assert_eq!(first.len(), 600);
        aligner.push(Speaker::Them, &frames(0.5, 50), ms(base, 20));
        aligner.push(Speaker::Me, &frames(1.0, 50), ms(base, 20));
        let second = drained(&mut aligner);
        assert_eq!(second.len(), 100);
        assert!(second.chunks(2).all(|pair| pair == [1.0, 0.5]));
    }

    #[test]
    fn finish_pads_the_shorter_side_and_loses_no_frame() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        aligner.push(Speaker::Me, &frames(1.0, 7), base);
        aligner.push(Speaker::Them, &frames(0.5, 3), base);
        let mut out = drained(&mut aligner);
        aligner.finish(&mut out);
        assert_eq!(out.len(), 14);
        let right: Vec<f32> = out.chunks(2).map(|pair| pair[1]).collect();
        assert_eq!(right, vec![0.5, 0.5, 0.5, 0.0, 0.0, 0.0, 0.0]);
        let mut again = Vec::new();
        aligner.finish(&mut again);
        assert!(again.is_empty());
    }

    #[test]
    fn a_first_arrival_far_after_the_other_is_padded_only_up_to_the_skew_bound() {
        let base = Instant::now();
        let mut aligner = StereoAligner::with_max_skew(800);
        aligner.push(Speaker::Me, &frames(1.0, 100), base);
        aligner.push(Speaker::Them, &frames(0.5, 100), ms(base, 5_000));
        let out = drained(&mut aligner);
        // 800 frames of padding on the right, then the microphone's 100 are all that is paired.
        assert_eq!(out.len(), 200);
        assert!(out.chunks(2).all(|pair| pair == [1.0, 0.0]));
    }

    #[test]
    fn the_speaker_labels_use_the_wire_names() {
        assert_eq!(serde_json::to_string(&Speaker::Me).unwrap(), "\"me\"");
        assert_eq!(serde_json::to_string(&Speaker::Them).unwrap(), "\"them\"");
        assert_eq!(
            serde_json::to_string(&SessionMode::Meeting).unwrap(),
            "\"meeting\""
        );
    }
}
