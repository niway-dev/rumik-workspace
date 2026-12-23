//! Pause-based speech segmentation on a 16 kHz mono `f32` stream.
//!
//! The stream is cut into 20 ms frames and each frame's RMS is compared with two thresholds that
//! follow an adaptive noise floor (hysteresis, so one noisy frame cannot flip the state):
//!
//! - **Start** when `rms > max(floor * start_ratio, start_threshold)`, defaults `floor * 3` and
//!   `0.01`.
//! - **Stop counting** speech once `rms <= max(floor * stop_ratio, stop_threshold)`, defaults
//!   `floor * 2` and `0.006`. The segment closes after `end_silence_ms` of such frames.
//! - **Noise floor**: an average of the RMS of the frames that are not speech, clamped to
//!   `floor_min` (`1e-4`). It falls fast (25% per frame) and rises slowly (2% per frame), so a
//!   short noise never raises it and a quiet room recovers within a few frames. It also falls
//!   while speaking, but never rises then, so a long utterance cannot teach it to ignore speech.
//!   Limit: a sustained noise above the start threshold is speech to this module; it comes out
//!   as segments cut at the hard cap.
//!
//! What a segment holds:
//!
//! - `pre_roll_ms` of audio before the onset, so a soft first consonant is kept.
//! - Up to `post_roll_ms` of the closing silence; the rest of the pause is dropped.
//! - Bursts with less than `min_speech_ms` of speech are discarded as clicks.
//! - At `hard_cap_ms` the segment is cut (`forced_split`) and the next one continues at the very
//!   next sample, so a cut loses and duplicates nothing. A continuation is exempt from the
//!   `min_speech_ms` rule (it is a tail, not a burst) but is dropped if it holds no speech at all.
//!
//! Non-finite input samples count as silence.

use std::collections::VecDeque;

/// Sample rate the segmenter works at.
const RATE: usize = 16_000;

/// Milliseconds on the recording clock of an absolute 16 kHz sample index.
pub fn sample_to_ms(sample: u64) -> f64 {
    sample as f64 * 1000.0 / RATE as f64
}

/// Tuning of a [`Segmenter`]; durations are in milliseconds.
#[derive(Debug, Clone, PartialEq)]
pub struct SegmenterConfig {
    pub frame_ms: u32,
    pub end_silence_ms: u32,
    pub min_speech_ms: u32,
    pub pre_roll_ms: u32,
    pub post_roll_ms: u32,
    pub hard_cap_ms: u32,
    pub start_threshold: f32,
    pub stop_threshold: f32,
    pub start_ratio: f32,
    pub stop_ratio: f32,
    pub floor_min: f32,
}

impl Default for SegmenterConfig {
    fn default() -> Self {
        Self {
            frame_ms: 20,
            end_silence_ms: 500,
            min_speech_ms: 300,
            pre_roll_ms: 200,
            post_roll_ms: 200,
            hard_cap_ms: 8_000,
            start_threshold: 0.01,
            stop_threshold: 0.006,
            start_ratio: 3.0,
            stop_ratio: 2.0,
            floor_min: 1e-4,
        }
    }
}

impl SegmenterConfig {
    /// Short timings for tests that would otherwise need many seconds of audio.
    #[cfg(test)]
    pub fn fast_test() -> Self {
        Self {
            end_silence_ms: 100,
            min_speech_ms: 60,
            pre_roll_ms: 40,
            post_roll_ms: 40,
            hard_cap_ms: 400,
            ..Self::default()
        }
    }
}

/// One stretch of speech, ready for the engine.
#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub samples: Vec<f32>,
    /// Absolute 16 kHz sample index of `samples[0]` since the last `reset`.
    pub start_sample: u64,
    /// True when the segment was cut at the hard cap, not at a pause.
    pub forced_split: bool,
    /// Largest absolute sample value.
    pub peak: f32,
}

pub struct Segmenter {
    cfg: SegmenterConfig,
    frame_len: usize,
    end_silence: usize,
    min_speech: usize,
    pre_roll: usize,
    post_roll: usize,
    hard_cap: usize,
    /// Samples of the frame being filled.
    partial: Vec<f32>,
    /// Absolute index of the first sample of the next frame.
    pos: u64,
    floor: f32,
    level: f32,
    /// Audio before the onset (while idle) or after a close, newest last.
    ring: VecDeque<f32>,
    speaking: bool,
    continuation: bool,
    cur: Vec<f32>,
    cur_start: u64,
    /// Samples in `cur` whose frame was above the stop threshold.
    speech_samples: usize,
    /// Consecutive trailing samples at or below the stop threshold.
    trailing: usize,
}

fn ms_to_samples(ms: u32) -> usize {
    ms as usize * RATE / 1000
}

impl Segmenter {
    pub fn new(cfg: SegmenterConfig) -> Self {
        let frame_len = ms_to_samples(cfg.frame_ms).max(1);
        Self {
            frame_len,
            end_silence: ms_to_samples(cfg.end_silence_ms).max(1),
            min_speech: ms_to_samples(cfg.min_speech_ms),
            pre_roll: ms_to_samples(cfg.pre_roll_ms),
            post_roll: ms_to_samples(cfg.post_roll_ms),
            hard_cap: ms_to_samples(cfg.hard_cap_ms).max(frame_len),
            partial: Vec::with_capacity(frame_len),
            pos: 0,
            floor: cfg.floor_min,
            level: 0.0,
            ring: VecDeque::new(),
            speaking: false,
            continuation: false,
            cur: Vec::new(),
            cur_start: 0,
            speech_samples: 0,
            trailing: 0,
            cfg,
        }
    }

    /// Latest frame RMS, for a level meter.
    #[allow(dead_code)] // no caller yet: a level meter or a reuse of the segmenter
    pub fn level(&self) -> f32 {
        self.level
    }

    #[allow(dead_code)] // no caller yet: a level meter or a reuse of the segmenter
    pub fn is_speaking(&self) -> bool {
        self.speaking
    }

    /// The speech collected for the phrase still open, when there is enough of it to preview.
    /// Read-only: the caller can decode a copy without disturbing segmentation.
    pub fn live_snapshot(&self) -> Option<&[f32]> {
        (self.speaking && self.speech_samples >= self.min_speech && !self.cur.is_empty())
            .then_some(self.cur.as_slice())
    }

    /// Absolute 16 kHz sample index where the open phrase begins (pre-roll included), the same
    /// value its [`Segment::start_sample`] will carry. `None` while not speaking.
    pub fn live_start_sample(&self) -> Option<u64> {
        self.speaking.then_some(self.cur_start)
    }

    /// Samples currently held for the open phrase; zero while not speaking.
    #[allow(dead_code)] // covered by the segmenter tests; useful for a level meter later
    pub fn live_len(&self) -> usize {
        if self.speaking {
            self.cur.len()
        } else {
            0
        }
    }

    /// Current noise floor estimate.
    #[allow(dead_code)] // no caller yet: a level meter or a reuse of the segmenter
    pub fn noise_floor(&self) -> f32 {
        self.floor
    }

    /// Forgets everything, including the noise floor and the sample counter.
    #[allow(dead_code)] // no caller yet: a level meter or a reuse of the segmenter
    pub fn reset(&mut self) {
        *self = Self::new(self.cfg.clone());
    }

    /// Feeds samples of any length; returns the segments that closed.
    pub fn push(&mut self, samples: &[f32]) -> Vec<Segment> {
        let mut out = Vec::new();
        let mut rest = samples;
        while !rest.is_empty() {
            let take = (self.frame_len - self.partial.len()).min(rest.len());
            let (head, tail) = rest.split_at(take);
            self.partial
                .extend(head.iter().map(|&s| if s.is_finite() { s } else { 0.0 }));
            rest = tail;
            if self.partial.len() == self.frame_len {
                let frame = std::mem::take(&mut self.partial);
                self.process_frame(&frame, &mut out);
                self.partial = frame;
                self.partial.clear();
            }
        }
        out
    }

    /// Ends the stream: the buffered partial frame joins the open segment, which closes under the
    /// usual rules. Returns `None` when nothing is open or the burst was too short.
    pub fn flush(&mut self) -> Option<Segment> {
        let mut out = Vec::new();
        if !self.partial.is_empty() {
            let frame = std::mem::take(&mut self.partial);
            self.process_frame(&frame, &mut out);
        }
        if self.speaking {
            out.extend(self.close(false));
        }
        self.ring.clear();
        debug_assert!(out.len() <= 1);
        out.pop()
    }

    fn push_ring(&mut self, samples: &[f32]) {
        self.ring.extend(samples.iter().copied());
        let extra = self.ring.len().saturating_sub(self.pre_roll);
        self.ring.drain(..extra);
    }

    fn process_frame(&mut self, frame: &[f32], out: &mut Vec<Segment>) {
        let start = self.pos;
        self.pos += frame.len() as u64;
        let rms = (frame.iter().map(|s| s * s).sum::<f32>() / frame.len() as f32).sqrt();
        self.level = rms;
        let start_thr = (self.floor * self.cfg.start_ratio).max(self.cfg.start_threshold);
        let stop_thr = (self.floor * self.cfg.stop_ratio).max(self.cfg.stop_threshold);
        // The floor moves with this frame only after the thresholds above were taken from it.
        if rms < self.floor {
            self.floor += 0.25 * (rms - self.floor);
        } else if !self.speaking && rms <= start_thr {
            self.floor += 0.02 * (rms - self.floor);
        }
        self.floor = self.floor.max(self.cfg.floor_min);

        if !self.speaking {
            if rms > start_thr {
                self.speaking = true;
                self.continuation = false;
                self.cur_start = start - self.ring.len() as u64;
                self.cur.clear();
                self.cur.extend(self.ring.drain(..));
                self.cur.extend_from_slice(frame);
                self.speech_samples = frame.len();
                self.trailing = 0;
            } else {
                self.push_ring(frame);
            }
            return;
        }
        self.cur.extend_from_slice(frame);
        if rms > stop_thr {
            self.speech_samples += frame.len();
            self.trailing = 0;
        } else {
            self.trailing += frame.len();
        }
        if self.trailing >= self.end_silence {
            out.extend(self.close(false));
        } else if self.cur.len() >= self.hard_cap {
            let samples = std::mem::take(&mut self.cur);
            out.push(make_segment(samples, self.cur_start, true));
            self.cur_start = self.pos;
            self.continuation = true;
            self.speech_samples = 0;
        }
    }

    /// Closes the open segment at a pause or at the end of the stream.
    fn close(&mut self, forced: bool) -> Option<Segment> {
        let drop = self
            .trailing
            .saturating_sub(self.post_roll)
            .min(self.cur.len());
        let keep = self.cur.len() - drop;
        let wanted = if self.continuation {
            self.speech_samples > 0
        } else {
            self.speech_samples >= self.min_speech
        };
        // What is left after the segment is the start of the next pre-roll.
        let from = if wanted {
            keep
        } else {
            self.cur.len().saturating_sub(self.pre_roll)
        };
        let tail = self.cur[from..].to_vec();
        self.ring.clear();
        self.push_ring(&tail);
        self.speaking = false;
        self.trailing = 0;
        self.speech_samples = 0;
        let mut samples = std::mem::take(&mut self.cur);
        samples.truncate(keep);
        wanted.then(|| make_segment(samples, self.cur_start, forced))
    }
}

fn make_segment(samples: Vec<f32>, start_sample: u64, forced_split: bool) -> Segment {
    let peak = samples.iter().fold(0.0f32, |m, s| m.max(s.abs()));
    Segment {
        samples,
        start_sample,
        forced_split,
        peak,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const MS: usize = 16; // samples per millisecond

    fn noise(ms: usize, amp: f32, seed: &mut u64) -> Vec<f32> {
        (0..ms * MS)
            .map(|_| {
                *seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                if (*seed >> 40) & 1 == 0 {
                    amp
                } else {
                    -amp
                }
            })
            .collect()
    }

    fn tone(ms: usize) -> Vec<f32> {
        (0..ms * MS)
            .map(|i| 0.3 * (2.0 * std::f32::consts::PI * 440.0 * i as f32 / 16_000.0).sin())
            .collect()
    }

    /// `parts`: positive = speech of that many ms, negative = quiet of that many ms.
    fn signal(parts: &[i64]) -> Vec<f32> {
        let mut seed = 7;
        parts
            .iter()
            .flat_map(|&p| {
                if p > 0 {
                    tone(p as usize)
                } else {
                    noise((-p) as usize, 0.001, &mut seed)
                }
            })
            .collect()
    }

    fn run(cfg: SegmenterConfig, input: &[f32]) -> Vec<Segment> {
        let mut seg = Segmenter::new(cfg);
        let mut out = seg.push(input);
        out.extend(seg.flush());
        out
    }

    #[test]
    fn two_bursts_a_second_apart_make_two_segments() {
        let out = run(Default::default(), &signal(&[-500, 600, -1000, 600, -1000]));
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|s| !s.forced_split));
        assert!(out[0].peak > 0.29 && out[0].peak <= 0.3);
        // 200 ms pre-roll + 600 ms speech + 200 ms post-roll.
        assert_eq!(out[0].start_sample as usize, 300 * MS);
        assert_eq!(out[0].samples.len(), 1000 * MS);
        assert_eq!(out[1].start_sample as usize, (500 + 600 + 1000 - 200) * MS);
    }

    #[test]
    fn a_short_pause_does_not_split() {
        let out = run(Default::default(), &signal(&[-300, 500, -400, 500, -1000]));
        assert_eq!(out.len(), 1);
        assert_eq!(out[0].samples.len(), (200 + 500 + 400 + 500 + 200) * MS);
    }

    #[test]
    fn a_click_is_discarded() {
        assert!(run(Default::default(), &signal(&[-500, 100, -1500])).is_empty());
    }

    #[test]
    fn continuous_speech_splits_at_the_cap_without_loss() {
        let out = run(Default::default(), &signal(&[-1000, 30_000, -1000]));
        assert_eq!(out.len(), 4);
        assert!(out.iter().all(|s| s.samples.len() <= 8_000 * MS));
        assert!(out[..3].iter().all(|s| s.forced_split));
        assert!(!out[3].forced_split);
        assert_eq!(out[0].start_sample as usize, 800 * MS); // pre-roll
        for pair in out.windows(2) {
            assert_eq!(
                pair[0].start_sample + pair[0].samples.len() as u64,
                pair[1].start_sample
            );
        }
        let total: usize = out.iter().map(|s| s.samples.len()).sum();
        assert_eq!(total, (200 + 30_000 + 200) * MS);
    }

    #[test]
    fn the_end_of_a_forced_split_keeps_a_short_tail() {
        // 8 s + 100 ms: the 100 ms continuation is a tail, not a click.
        let out = run(Default::default(), &signal(&[-500, 8_100, -1000]));
        assert_eq!(out.len(), 2);
        assert!(out[1].samples.len() >= 100 * MS);
    }

    #[test]
    fn chunk_size_does_not_change_the_result() {
        let input = signal(&[-400, 900, -900, 1_500, -900, 300, -200]);
        let whole = run(Default::default(), &input);
        let mut seg = Segmenter::new(Default::default());
        let mut one = Vec::new();
        for s in &input {
            one.extend(seg.push(std::slice::from_ref(s)));
        }
        one.extend(seg.flush());
        assert_eq!(whole.len(), 3);
        assert_eq!(whole, one);
    }

    #[test]
    fn flush_returns_the_open_tail() {
        let mut seg = Segmenter::new(Default::default());
        let input = signal(&[-300, 500]); // stream stops mid-speech
        assert!(seg.push(&input).is_empty());
        assert!(seg.is_speaking());
        let tail = seg.flush().expect("open segment");
        assert_eq!(tail.samples.len(), (200 + 500) * MS);
        assert!(!seg.is_speaking());
        assert!(seg.flush().is_none());
    }

    #[test]
    fn flush_applies_the_minimum_speech_rule() {
        let mut seg = Segmenter::new(Default::default());
        seg.push(&signal(&[-300, 100]));
        assert!(seg.flush().is_none());
    }

    #[test]
    fn silence_yields_nothing_and_the_floor_follows_the_room() {
        let mut seg = Segmenter::new(Default::default());
        let mut seed = 3;
        assert!(seg.push(&noise(3000, 0.001, &mut seed)).is_empty());
        assert!(seg.push(&noise(5000, 0.005, &mut seed)).is_empty());
        let loud = seg.noise_floor();
        assert!(loud > 0.003, "floor {loud}");
        seg.push(&noise(1000, 0.001, &mut seed));
        assert!(seg.noise_floor() < 0.0015, "floor {}", seg.noise_floor());
        assert!(!seg.is_speaking());
        assert!((seg.level() - 0.001).abs() < 1e-4);
        assert!(seg.flush().is_none());
    }

    #[test]
    fn the_fast_test_config_scales_every_duration() {
        let out = run(
            SegmenterConfig::fast_test(),
            &signal(&[-200, 150, -300, 1_000, -300]),
        );
        assert!(out.len() >= 3, "{}", out.len());
        assert!(out.iter().all(|s| s.samples.len() <= 400 * MS));
    }

    #[test]
    fn live_snapshot_appears_after_minimum_speech_and_clears_on_close() {
        let mut seg = Segmenter::new(SegmenterConfig::fast_test());
        assert!(seg.live_snapshot().is_none());
        assert_eq!(seg.live_len(), 0);

        // Below the minimum speech the preview stays empty.
        seg.push(&signal(&[-200, 40]));
        assert!(seg.live_snapshot().is_none());
        assert!(seg.live_len() > 0, "the open burst is buffered");

        // Enough speech: the preview exposes the open phrase without consuming it.
        seg.push(&signal(&[200]));
        let snap = seg.live_snapshot().expect("enough speech");
        let len = snap.len();
        assert!(len > 0);
        assert_eq!(seg.live_len(), len);
        assert!(seg.push(&signal(&[100])).is_empty());

        // Closing the phrase clears the preview and returns the whole segment.
        let closed = seg.push(&signal(&[-300]));
        assert_eq!(closed.len(), 1);
        assert!(closed[0].samples.len() > len);
        assert!(seg.live_snapshot().is_none());
        assert_eq!(seg.live_len(), 0);
    }

    #[test]
    fn empty_nan_infinite_and_huge_input_do_not_panic() {
        let mut seg = Segmenter::new(Default::default());
        assert!(seg.push(&[]).is_empty());
        assert!(seg
            .push(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY])
            .is_empty());
        assert!(seg.level().is_finite());
        let huge = signal(&[-1000, 600_000, -1000]);
        let out = seg.push(&huge);
        assert!(out.len() >= 50);
        assert!(out.iter().all(|s| s.peak.is_finite()));
        seg.reset();
        assert!(!seg.is_speaking());
        assert_eq!(seg.noise_floor(), SegmenterConfig::default().floor_min);
    }
}
