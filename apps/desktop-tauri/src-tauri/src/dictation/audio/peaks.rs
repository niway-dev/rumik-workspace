//! The waveform the player draws: 50 peaks per second, one per 20 ms window.
//!
//! A peak is the largest absolute sample of its window scaled to `0..=127` and stored as the
//! bytes of an `i8` (so the file is `peaks.bin`, one byte per window).

/// One 20 ms window at 16 kHz.
const WINDOW_SAMPLES: usize = 320;
/// Peaks per second of audio.
#[allow(dead_code)] // documents the rate the player draws at; Rust only writes peaks, tests read it
pub const PEAKS_PER_SECOND: usize = 50;

#[derive(Debug, Default)]
pub struct PeakTracker {
    peaks: Vec<u8>,
    window_max: f32,
    window_len: usize,
}

impl PeakTracker {
    pub fn new() -> Self {
        Self::default()
    }

    /// Adds samples. A NaN counts as silence; an infinity saturates the peak.
    pub fn push(&mut self, samples: &[f32]) {
        for &sample in samples {
            let level = sample.abs();
            // `NaN > x` is false, so a NaN never raises the window.
            if level > self.window_max {
                self.window_max = level;
            }
            self.window_len += 1;
            if self.window_len == WINDOW_SAMPLES {
                self.close_window();
            }
        }
    }

    fn close_window(&mut self) {
        // The float to integer cast saturates, and `min` caps it at the `i8` maximum.
        let scaled = (self.window_max * 127.0).round().min(127.0) as u8;
        self.peaks.push(scaled);
        self.window_max = 0.0;
        self.window_len = 0;
    }

    /// The peaks so far, a partial last window included.
    pub fn finish(mut self) -> Vec<u8> {
        if self.window_len > 0 {
            self.close_window();
        }
        self.peaks
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn constant_amplitude_gives_the_same_peak_per_window() {
        let mut tracker = PeakTracker::new();
        tracker.push(&vec![0.5; 16_000]);
        let peaks = tracker.finish();
        assert_eq!(peaks.len(), PEAKS_PER_SECOND);
        assert!(peaks.iter().all(|&p| p == 64), "{peaks:?}");
    }

    #[test]
    fn the_largest_absolute_sample_wins_whatever_its_sign() {
        let mut tracker = PeakTracker::new();
        let mut window = vec![0.1; 320];
        window[100] = -0.8;
        tracker.push(&window);
        assert_eq!(tracker.finish(), vec![102]);
    }

    #[test]
    fn silence_is_zero() {
        let mut tracker = PeakTracker::new();
        tracker.push(&vec![0.0; 3_200]);
        assert_eq!(tracker.finish(), vec![0; 10]);
    }

    #[test]
    fn a_partial_window_is_flushed_on_finish() {
        let mut tracker = PeakTracker::new();
        tracker.push(&vec![1.0; 330]);
        assert_eq!(tracker.finish(), vec![127, 127]);
    }

    #[test]
    fn values_beyond_full_scale_saturate_at_127() {
        let mut tracker = PeakTracker::new();
        tracker.push(&vec![9.0; 320]);
        tracker.push(&vec![f32::INFINITY; 320]);
        assert_eq!(tracker.finish(), vec![127, 127]);
    }

    #[test]
    fn nan_is_treated_as_zero() {
        let mut tracker = PeakTracker::new();
        tracker.push(&vec![f32::NAN; 320]);
        let mut mixed = vec![f32::NAN; 320];
        mixed[5] = 0.5;
        tracker.push(&mixed);
        assert_eq!(tracker.finish(), vec![0, 64]);
    }

    #[test]
    fn the_length_is_the_duration_in_windows_rounded_up() {
        for samples in [0usize, 1, 319, 320, 321, 16_000, 16_001, 48_000] {
            let mut tracker = PeakTracker::new();
            tracker.push(&vec![0.2; samples]);
            assert_eq!(tracker.finish().len(), samples.div_ceil(320), "{samples}");
        }
    }

    #[test]
    fn pushing_in_pieces_matches_pushing_at_once() {
        let input: Vec<f32> = (0..5_000).map(|i| ((i % 97) as f32) / 100.0).collect();
        let mut whole = PeakTracker::new();
        whole.push(&input);
        let mut pieces = PeakTracker::new();
        for piece in input.chunks(123) {
            pieces.push(piece);
        }
        assert_eq!(whole.finish(), pieces.finish());
    }
}
