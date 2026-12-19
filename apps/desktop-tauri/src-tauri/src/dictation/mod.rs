//! Native dictation: the pieces between the microphone and the local speech-to-text engine.
//!
//! This file holds what every piece shares: [`DictationError`] and [`DictationResult`].
//!
//! - [`resample`] turns whatever the audio device delivers (any channel count and sample rate)
//!   into the 16 kHz mono `f32` stream the engine expects.
//! - [`segmenter`] cuts that stream into speech segments at pauses, with a hard cap so one
//!   decode never grows without bound.
//! - [`capture`] is the microphone seam (a trait plus a fake for tests); [`cpal_backend`] is the
//!   real backend on top of `cpal`.
//!
//! - [`settings`] is the opt-in switch (`dictation.json`); [`service`] ties capture, segmenter and
//!   engine together on one worker thread and publishes the typed [`events`]; [`commands`] is the
//!   whole surface the webview gets (settings, status, start, stop, cancel; never audio).
//!
//! - [`audio`] is the opt-in local recording: an Ogg Opus writer, the waveform peaks and the
//!   bounded recorder queue that keeps disk and encoding away from transcription.
//!
//! `resample` and `segmenter` are pure signal processing: no device, no thread, no Tauri. Audio
//! never leaves the Rust core; only the text that comes back from the engine is sent to the webview.

pub mod audio;
pub mod capture;
pub mod commands;
pub mod cpal_backend;
pub mod events;
pub mod resample;
pub mod segmenter;
pub mod service;
pub mod settings;
mod worker;

use thiserror::Error;

/// Everything that can go wrong while capturing or preparing dictation audio.
#[derive(Debug, Error)]
pub enum DictationError {
    /// The audio device is missing, refused access or reported an unsupported format.
    #[error("audio device: {0}")]
    Device(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    /// The audio store could not be read or written.
    #[allow(dead_code)] // 4.5: the audio recorder reports store failures with it
    #[error("storage error: {0}")]
    Storage(String),
}

pub type DictationResult<T> = Result<T, DictationError>;
