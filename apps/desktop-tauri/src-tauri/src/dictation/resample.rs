//! Streaming conversion of interleaved device audio to 16 kHz mono `f32`.
//!
//! The channels of each frame are averaged, then the mono stream is resampled with a
//! windowed-sinc (Kaiser) low-pass FIR evaluated at the exact fractional input position of every
//! output sample.
//!
//! - **Exact positions.** Output sample `k` sits at input position `k * in_rate / 16000`, kept as
//!   an integer numerator, so there is no drift however long the stream runs.
//! - **Chunk invariance.** Every sum runs in a fixed order, so any split of the input into
//!   `process` calls produces bit-identical output.
//! - **Cutoff.** `min(7.1 kHz, 0.45 * in_rate)`: the output is anti-aliased right below the
//!   16 kHz Nyquist (8 kHz), which is what speech recognition needs.
//! - **Latency.** The kernel is symmetric, so output `k` needs [`Resampler::latency_samples`]
//!   input samples after its position. [`Resampler::flush`] pads that tail with zeros when the
//!   stream ends and resets the state.
//! - **Rate 16 kHz** skips the filter: the downmixed samples pass straight through.

use super::{DictationError, DictationResult};

/// Output rate expected by the speech engine.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
pub const OUT_RATE: u32 = 16_000;
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const MIN_IN_RATE: u32 = 8_000;
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const MAX_IN_RATE: u32 = 192_000;
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const MAX_CHANNELS: u16 = 8;
/// Upper edge of the pass band, in Hz.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const CUTOFF_HZ: f64 = 7_100.0;
/// Zero crossings of the sinc kept on each side of the center.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const LOBES: usize = 20;
/// Kaiser window shape: about 60 dB of stop-band rejection.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const KAISER_BETA: f64 = 6.0;
/// Kernel table resolution, in entries per lobe.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const TABLE_RES: usize = 256;
/// Dropped from the front of the history once this many samples are stale.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
const TRIM_THRESHOLD: usize = 8_192;

/// Converts interleaved audio of any channel count and rate to 16 kHz mono.
#[allow(dead_code)] // wired by dictation service (layer 4.3)
pub struct Resampler {
    in_rate: u32,
    channels: usize,
    passthrough: bool,
    /// Half-width of the kernel in input samples.
    half_width: usize,
    /// Kernel scale: `2 * cutoff / in_rate`, input samples per lobe is `1 / scale`.
    scale: f32,
    /// `kernel[i]` is the windowed sinc at `u = i / TABLE_RES` lobes (plus one guard entry).
    kernel: Vec<f32>,
    /// Partial interleaved frame carried between calls.
    acc: f32,
    acc_n: usize,
    /// Mono history; `hist[0]` is input sample number `base`.
    hist: Vec<f32>,
    base: u64,
    /// Index of the next output sample.
    next_out: u64,
}

#[allow(dead_code)] // wired by dictation service (layer 4.3)
fn bessel_i0(x: f64) -> f64 {
    let (mut sum, mut term) = (1.0, 1.0);
    for k in 1..40 {
        term *= (x / (2.0 * k as f64)).powi(2);
        sum += term;
    }
    sum
}

#[allow(dead_code)] // wired by dictation service (layer 4.3)
fn sinc(x: f64) -> f64 {
    if x.abs() < 1e-12 {
        1.0
    } else {
        (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
    }
}

#[allow(dead_code)] // wired by dictation service (layer 4.3)
impl Resampler {
    /// `in_rate` must be 8000..=192000 Hz and `channels` 1..=8.
    pub fn new(in_rate: u32, channels: u16) -> DictationResult<Self> {
        if !(MIN_IN_RATE..=MAX_IN_RATE).contains(&in_rate) {
            return Err(DictationError::Device(format!(
                "unsupported sample rate {in_rate} Hz"
            )));
        }
        if channels == 0 || channels > MAX_CHANNELS {
            return Err(DictationError::Device(format!(
                "unsupported channel count {channels}"
            )));
        }
        let cutoff = CUTOFF_HZ.min(0.45 * f64::from(in_rate));
        let scale = 2.0 * cutoff / f64::from(in_rate);
        let kaiser_norm = bessel_i0(KAISER_BETA);
        let kernel = (0..=LOBES * TABLE_RES + 1)
            .map(|i| {
                let u = i as f64 / TABLE_RES as f64;
                let r = (u / LOBES as f64).min(1.0);
                let window = bessel_i0(KAISER_BETA * (1.0 - r * r).sqrt()) / kaiser_norm;
                (scale * sinc(u) * window) as f32
            })
            .collect();
        Ok(Self {
            in_rate,
            channels: usize::from(channels),
            passthrough: in_rate == OUT_RATE,
            half_width: (LOBES as f64 / scale).ceil() as usize,
            scale: scale as f32,
            kernel,
            acc: 0.0,
            acc_n: 0,
            hist: Vec::new(),
            base: 0,
            next_out: 0,
        })
    }

    /// Input samples (at the device rate) that must follow a position before its output exists.
    #[allow(dead_code)] // wired by dictation service (layer 4.3)
    pub fn latency_samples(&self) -> usize {
        if self.passthrough {
            0
        } else {
            self.half_width
        }
    }

    /// Downmixes `interleaved` and appends every output sample that is complete to `out`.
    /// A trailing partial frame is kept for the next call. Non-finite input counts as silence.
    pub fn process(&mut self, interleaved: &[f32], out: &mut Vec<f32>) {
        for &s in interleaved {
            self.acc += if s.is_finite() { s } else { 0.0 };
            self.acc_n += 1;
            if self.acc_n == self.channels {
                let mono = self.acc / self.channels as f32;
                self.acc = 0.0;
                self.acc_n = 0;
                if self.passthrough {
                    out.push(mono);
                } else {
                    self.hist.push(mono);
                }
            }
        }
        if !self.passthrough {
            self.emit(out, None);
        }
    }

    /// Ends the stream: emits the outputs still waiting for samples (padded with zeros) and
    /// resets the resampler so it can start a new stream.
    pub fn flush(&mut self, out: &mut Vec<f32>) {
        if !self.passthrough {
            let total = self.base + self.hist.len() as u64;
            self.emit(out, Some(total));
        }
        self.acc = 0.0;
        self.acc_n = 0;
        self.hist.clear();
        self.base = 0;
        self.next_out = 0;
    }

    /// Emits every output whose kernel is fully inside the history, or, with `end = Some(total)`,
    /// every output positioned before the end of a stream of `total` samples.
    fn emit(&mut self, out: &mut Vec<f32>, end: Option<u64>) {
        let rate = u64::from(self.in_rate);
        let hw = self.half_width as u64;
        let have = self.base + self.hist.len() as u64;
        loop {
            let num = self.next_out * rate;
            let center = num / u64::from(OUT_RATE);
            match end {
                Some(total) if center >= total => break,
                None if center + hw >= have => break,
                _ => {}
            }
            let frac = (num % u64::from(OUT_RATE)) as f32 / OUT_RATE as f32;
            out.push(self.convolve(center, frac));
            self.next_out += 1;
        }
        // Forget the history no later output can reach.
        let next_center = self.next_out * rate / u64::from(OUT_RATE);
        let keep_from = (next_center + 1).saturating_sub(hw);
        let stale = keep_from.saturating_sub(self.base) as usize;
        if stale >= TRIM_THRESHOLD {
            self.hist.drain(..stale);
            self.base += stale as u64;
        }
    }

    fn convolve(&self, center: u64, frac: f32) -> f32 {
        let hw = self.half_width as i64;
        let first = (center as i64 - hw + 1).max(self.base as i64);
        let last = (center as i64 + hw).min((self.base + self.hist.len() as u64) as i64 - 1);
        let res = TABLE_RES as f32;
        let mut sum = 0.0f32;
        for n in first..=last {
            let u = ((n - center as i64) as f32 - frac).abs() * self.scale * res;
            let idx = u as usize;
            if idx >= LOBES * TABLE_RES {
                continue;
            }
            let t = u - idx as f32;
            let k = self.kernel[idx] * (1.0 - t) + self.kernel[idx + 1] * t;
            sum += k * self.hist[(n as u64 - self.base) as usize];
        }
        sum
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sine(freq: f64, rate: u32, secs: f64) -> Vec<f32> {
        (0..(f64::from(rate) * secs) as usize)
            .map(|i| (2.0 * std::f64::consts::PI * freq * i as f64 / f64::from(rate)).sin() as f32)
            .collect()
    }

    fn interleave(mono: &[f32], channels: usize) -> Vec<f32> {
        mono.iter()
            .flat_map(|&s| std::iter::repeat_n(s, channels))
            .collect()
    }

    fn run(rate: u32, channels: u16, input: &[f32]) -> Vec<f32> {
        let mut r = Resampler::new(rate, channels).unwrap();
        let mut out = Vec::new();
        r.process(input, &mut out);
        r.flush(&mut out);
        out
    }

    /// Goertzel power of `freq` over `x` sampled at 16 kHz.
    fn goertzel(x: &[f32], freq: f64) -> f64 {
        let w = 2.0 * std::f64::consts::PI * freq / 16_000.0;
        let c = 2.0 * w.cos();
        let (mut s1, mut s2) = (0.0f64, 0.0f64);
        for &v in x {
            let s = f64::from(v) + c * s1 - s2;
            s2 = s1;
            s1 = s;
        }
        (s1 * s1 + s2 * s2 - c * s1 * s2) / x.len() as f64
    }

    fn rms(x: &[f32]) -> f64 {
        (x.iter().map(|&v| f64::from(v).powi(2)).sum::<f64>() / x.len() as f64).sqrt()
    }

    #[test]
    fn stereo_48k_sine_keeps_its_frequency_and_length() {
        let mono = sine(1000.0, 48_000, 1.0);
        let out = run(48_000, 2, &interleave(&mono, 2));
        assert!((out.len() as i64 - mono.len() as i64 / 3).abs() <= 2);
        let mid = &out[500..out.len() - 500];
        assert!(goertzel(mid, 1000.0) > 100.0 * goertzel(mid, 3000.0));
        assert!((rms(mid) - std::f64::consts::FRAC_1_SQRT_2).abs() < 0.02);
    }

    #[test]
    fn length_ratio_holds_for_44_1k_mono() {
        let out = run(44_100, 1, &sine(440.0, 44_100, 1.0));
        assert!((out.len() as i64 - 16_000).abs() <= 2, "{}", out.len());
    }

    #[test]
    fn upsampling_8k_reaches_16k() {
        let out = run(8_000, 1, &sine(500.0, 8_000, 1.0));
        assert!((out.len() as i64 - 16_000).abs() <= 2, "{}", out.len());
        let mid = &out[500..out.len() - 500];
        assert!((rms(mid) - std::f64::consts::FRAC_1_SQRT_2).abs() < 0.02);
    }

    #[test]
    fn chunked_processing_is_identical_to_one_shot() {
        let input = interleave(&sine(700.0, 48_000, 2.0), 2);
        let expected = run(48_000, 2, &input);
        let mut r = Resampler::new(48_000, 2).unwrap();
        let mut out = Vec::new();
        let (mut pos, mut seed) = (0usize, 12_345u64);
        while pos < input.len() {
            seed = seed
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            let n = 1 + (seed >> 33) as usize % 4_000; // odd sizes split frames
            let end = (pos + n).min(input.len());
            r.process(&input[pos..end], &mut out);
            pos = end;
        }
        r.flush(&mut out);
        assert_eq!(out, expected);
    }

    #[test]
    fn tone_near_nyquist_is_attenuated() {
        let out = run(48_000, 1, &sine(7_500.0, 48_000, 1.0));
        let mid = &out[500..out.len() - 500];
        let db = 20.0 * (rms(mid) / std::f64::consts::FRAC_1_SQRT_2).log10();
        assert!(db < -20.0, "7.5 kHz attenuated only {db} dB");
    }

    #[test]
    fn invalid_arguments_are_rejected() {
        assert!(Resampler::new(48_000, 0).is_err());
        assert!(Resampler::new(48_000, 9).is_err());
        assert!(Resampler::new(7_999, 1).is_err());
        assert!(Resampler::new(192_001, 1).is_err());
        assert!(Resampler::new(8_000, 1).is_ok());
        assert!(Resampler::new(192_000, 8).is_ok());
    }

    #[test]
    fn sixteen_khz_passes_through_after_downmix() {
        let mut r = Resampler::new(16_000, 2).unwrap();
        let mut out = Vec::new();
        r.process(&[1.0, 0.0, 0.5, 0.5, 0.2], &mut out); // last frame is partial
        assert_eq!(out, vec![0.5, 0.5]);
        r.process(&[0.4, f32::NAN], &mut out);
        assert_eq!(out, vec![0.5, 0.5, 0.3]);
    }

    #[test]
    fn long_streams_do_not_drift_or_grow() {
        let mut r = Resampler::new(44_100, 1).unwrap();
        let mut out = Vec::new();
        let chunk = sine(300.0, 44_100, 1.0);
        for _ in 0..30 {
            r.process(&chunk, &mut out);
        }
        assert!(r.hist.len() < 4 * TRIM_THRESHOLD);
        r.flush(&mut out);
        assert_eq!(out.len(), 30 * 16_000);
    }
}
