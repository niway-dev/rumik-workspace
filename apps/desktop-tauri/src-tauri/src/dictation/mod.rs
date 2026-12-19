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
//! `resample` and `segmenter` are pure signal processing: no device, no thread, no Tauri. Audio
//! never leaves the Rust core; only the text that comes back from the engine is sent to the webview.

pub mod capture;
pub mod cpal_backend;
pub mod resample;
pub mod segmenter;

use thiserror::Error;

/// Everything that can go wrong while capturing or preparing dictation audio.
#[derive(Debug, Error)]
#[allow(dead_code)] // wired by dictation service (layer 4.3)
pub enum DictationError {
    /// The audio device is missing, refused access or reported an unsupported format.
    #[error("audio device: {0}")]
    Device(String),
    /// Dictation is switched off in the settings.
    #[error("dictation is disabled")]
    Disabled,
    /// A prerequisite (such as the speech model) is not installed yet.
    #[error("dictation is not ready: {0}")]
    NotReady(String),
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    /// The settings or audio store could not be read or written.
    #[error("storage error: {0}")]
    Storage(String),
}

#[allow(dead_code)] // wired by dictation service (layer 4.3)
pub type DictationResult<T> = Result<T, DictationError>;
