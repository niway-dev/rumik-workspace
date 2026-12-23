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
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;

use super::capture::CaptureBackend;

/// Sample rate of every frame in the pipeline (16 kHz mono per side).
const SAMPLE_RATE: u64 = 16_000;

/// How far one side may run ahead of the other before the quiet side is padded with silence:
/// 500 ms. It bounds both the memory held and how late recorded audio is written.
pub const MAX_SKEW_FRAMES: usize = (SAMPLE_RATE / 2) as usize;

/// How far a side may fall behind the clock before the missing time is filled with silence:
/// 200 ms. Capture callbacks arrive in bursts, so a smaller bound would turn ordinary jitter into
/// inserted silence; a source that omits packets while nothing plays is silent for far longer.
const GAP_TOLERANCE_FRAMES: u64 = SAMPLE_RATE / 5;

/// Who is speaking. `Me` is the microphone, `Them` is whatever the system plays.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum Speaker {
    Me,
    Them,
}

impl Speaker {
    /// The other side of the meeting.
    pub(super) fn other(self) -> Self {
        match self {
            Self::Me => Self::Them,
            Self::Them => Self::Me,
        }
    }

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
/// - One clock rules both sides: it starts when the first chunk began, and a chunk's arrival time
///   says how much audio is due by then. A side that holds less than that by more than
///   [`GAP_TOLERANCE_FRAMES`] is given silence for the difference, wherever the gap is: at the
///   start, or in the middle when a source omits packets while nothing plays. A side that is quiet
///   while the other speaks is filled up the same way, so neither side waits for the other.
/// - A side that runs more than [`MAX_SKEW_FRAMES`] ahead makes the quiet side pad silence up to
///   it, so a stream that stalls neither blocks the other nor drifts later.
/// - [`Self::finish`] pads the shorter side so no frame of either is lost.
/// - A side closed with [`Self::close_side`] is padded to match every chunk of the other one, so
///   nothing that side captured is held back for it. A chunk from it reopens it.
pub struct StereoAligner {
    sides: [Side; 2],
    max_skew: usize,
    /// When the first chunk of either side began.
    origin: Option<Instant>,
    /// A side whose capture was closed on purpose (a muted microphone): it is silence on the
    /// shared clock, matched to the other side as that one arrives instead of waited for.
    absent: [bool; 2],
}

#[derive(Default)]
struct Side {
    queue: VecDeque<f32>,
    /// Frames ever put in this side, padding included.
    written: u64,
    /// Padding added since [`StereoAligner::take_silence`] last asked: silence the transcription
    /// side has to be told about, because no chunk carried it.
    silence: usize,
}

impl Side {
    fn put(&mut self, frames: &[f32]) {
        self.queue.extend(frames.iter().copied());
        self.written += frames.len() as u64;
    }

    fn pad(&mut self, frames: usize) {
        self.queue.extend(std::iter::repeat_n(0.0, frames));
        self.written += frames as u64;
        self.silence += frames;
    }

    /// Silence this side owes the clock at `at` when it holds `have` frames, or 0 within the
    /// tolerance.
    fn missing(origin: Instant, at: Instant, have: u64) -> usize {
        let due = (at.saturating_duration_since(origin).as_secs_f64() * SAMPLE_RATE as f64) as u64;
        let gap = due.saturating_sub(have);
        if gap > GAP_TOLERANCE_FRAMES {
            gap as usize
        } else {
            0
        }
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
            origin: None,
            absent: [false; 2],
        }
    }

    /// Queues `frames` from one side. Call [`Self::drain`] afterwards to collect what is ready.
    pub fn push(&mut self, speaker: Speaker, frames: &[f32], at: Instant) {
        let length = frames.len();
        let origin = *self.origin.get_or_insert_with(|| {
            let covered = Duration::from_secs_f64(length as f64 / SAMPLE_RATE as f64);
            at.checked_sub(covered).unwrap_or(at)
        });
        self.absent[speaker.index()] = false;
        let other_absent = self.absent[speaker.other().index()];
        let (this, other) = split(&mut self.sides, speaker.index());
        // The chunk ends at `at`: whatever it does not cover of the time since the origin is a gap.
        this.pad(Side::missing(origin, at, this.written + length as u64));
        this.put(frames);
        other.pad(Side::missing(origin, at, other.written));
        if other_absent {
            other.pad(this.queue.len().saturating_sub(other.queue.len()));
        }
    }

    /// Marks `speaker`'s capture as closed: pads it to match what the other side already holds
    /// and emits every pair, so the open side is never held back. Later chunks of the other side
    /// keep it matched until a chunk of its own arrives.
    pub fn close_side(&mut self, speaker: Speaker, out: &mut Vec<f32>) {
        self.absent[speaker.index()] = true;
        let (this, other) = split(&mut self.sides, speaker.index());
        this.pad(other.queue.len().saturating_sub(this.queue.len()));
        self.emit(out);
    }

    /// The silence added to `speaker` since the last call, in frames. It has no chunk of its
    /// own, so the speech segmenter of that side must be fed it to see time pass: without it a
    /// phrase that ends in a source that then goes quiet would never end.
    pub fn take_silence(&mut self, speaker: Speaker) -> usize {
        std::mem::take(&mut self.sides[speaker.index()].silence)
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

    /// Ends the current stretch before a pause: emits what is queued, drops the wall-clock anchor
    /// and forgets the silence counters. The next [`Self::push`] after a resume starts a fresh
    /// clock, so the paused interval is never filled with synthetic silence.
    pub fn suspend(&mut self, out: &mut Vec<f32>) {
        self.finish(out);
        self.sides = [Side::default(), Side::default()];
        self.origin = None;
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

    #[test]
    fn a_closed_side_never_holds_the_other_one_back_and_reopens_on_its_own_chunk() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        aligner.push(Speaker::Me, &frames(0.5, 320), base);
        aligner.push(Speaker::Them, &frames(0.25, 320), base);
        assert_eq!(drained(&mut aligner).len(), 640);

        let mut out = Vec::new();
        aligner.close_side(Speaker::Me, &mut out);
        assert!(out.is_empty());
        // 20 ms of system audio, well inside the clock tolerance: it still comes out at once.
        aligner.push(Speaker::Them, &frames(0.75, 320), ms(base, 40));
        let out = drained(&mut aligner);
        assert_eq!(out.len(), 640, "no system frame is held back");
        assert!(out.chunks(2).all(|pair| pair[0] == 0.0 && pair[1] == 0.75));

        // The microphone comes back: its frames pair with the system ones again.
        aligner.push(Speaker::Me, &frames(0.5, 160), ms(base, 50));
        aligner.push(Speaker::Them, &frames(0.25, 160), ms(base, 50));
        let out = drained(&mut aligner);
        assert_eq!(out.len(), 320);
        assert!(out.chunks(2).all(|pair| pair[0] == 0.5 && pair[1] == 0.25));
    }

    #[test]
    fn closing_a_side_emits_what_the_other_side_already_held() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        aligner.push(Speaker::Them, &frames(0.25, 100), base);
        let mut out = Vec::new();
        aligner.close_side(Speaker::Me, &mut out);
        assert_eq!(out.len(), 200);
        assert!(out.chunks(2).all(|pair| pair[0] == 0.0 && pair[1] == 0.25));
    }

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
        // The microphone delivers 20 ms at 0 ms; the system stream's first 20 ms arrive at 1 s.
        aligner.push(Speaker::Me, &frames(0.5, 320), base);
        aligner.push(Speaker::Them, &frames(0.25, 320), ms(base, 1000));
        let out = drained(&mut aligner);
        let right: Vec<f32> = out.chunks(2).map(|pair| pair[1]).collect();
        // The system stream began 1 s after the microphone: 16000 frames of silence, then its own.
        assert_eq!(right.len(), 16_320);
        assert!(right[..16_000].iter().all(|&v| v == 0.0));
        assert!(right[16_000..].iter().all(|&v| v == 0.25));
        // The microphone is silent for that second too, so the pair stays in step at the end.
        let left: Vec<f32> = out.chunks(2).map(|pair| pair[0]).collect();
        assert!(left[..320].iter().all(|&v| v == 0.5));
        assert!(left[320..].iter().all(|&v| v == 0.0));
    }

    #[test]
    fn a_gap_in_the_middle_of_a_side_is_filled_where_it_happened() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        // The system side delivers 100 ms, goes quiet for 300 ms (a loopback that omits packets
        // while nothing plays) and then delivers again at 420 ms.
        aligner.push(Speaker::Them, &frames(0.25, 1600), ms(base, 100));
        aligner.push(Speaker::Them, &frames(0.75, 320), ms(base, 420));
        let out = drained(&mut aligner);
        let right: Vec<f32> = out.chunks(2).map(|pair| pair[1]).collect();
        assert_eq!(right.len(), 6720);
        assert!(right[..1600].iter().all(|&v| v == 0.25));
        // 300 ms of silence in the middle, not at the end: the late audio stays at its own time.
        assert!(right[1600..6400].iter().all(|&v| v == 0.0));
        assert!(right[6400..].iter().all(|&v| v == 0.75));
    }

    #[test]
    fn a_quiet_side_is_filled_while_the_other_speaks_and_the_silence_is_reported_once() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        let mut out = Vec::new();
        for step in 1..=50 {
            aligner.push(Speaker::Me, &frames(1.0, 320), ms(base, step * 20));
            aligner.drain(&mut out);
        }
        // One second of microphone and nothing from the system side: nearly all of it is out
        // already, paired with silence, instead of waiting for the quiet side.
        assert!(out.len() / 2 >= 16_000 - 3200 - 320, "{}", out.len() / 2);
        let owed = aligner.take_silence(Speaker::Them);
        assert!(owed >= 16_000 - 3200 - 320, "{owed}");
        assert_eq!(aligner.take_silence(Speaker::Them), 0, "reported once");
        assert_eq!(aligner.take_silence(Speaker::Me), 0);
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
    fn suspending_and_resuming_starts_a_fresh_clock_with_no_pause_silence() {
        let base = Instant::now();
        let mut aligner = StereoAligner::new();
        aligner.push(Speaker::Me, &frames(1.0, 160), base);
        aligner.push(Speaker::Them, &frames(0.5, 160), base);
        let mut out = drained(&mut aligner);
        assert_eq!(out.len(), 320);

        aligner.suspend(&mut out);
        assert_eq!(out.len(), 320, "everything before the pause was emitted");

        // Ten minutes later the member resumes: the next chunk starts a new clock.
        let resume = ms(base, 600_000);
        aligner.push(Speaker::Me, &frames(0.75, 160), resume);
        aligner.push(Speaker::Them, &frames(0.25, 160), resume);
        let resumed = drained(&mut aligner);
        assert_eq!(
            resumed.len(),
            320,
            "no silence was backfilled for the paused interval"
        );
        assert_eq!(resumed[0], 0.75);
        assert_eq!(resumed[1], 0.25);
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
