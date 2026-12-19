//! Opt-in local audio: what the member's dictation sounded like, kept on this device only.
//!
//! - [`ogg_opus`] writes a mono Ogg Opus stream (RFC 7845) from the 16 kHz `f32` samples the
//!   capture already produces.
//! - [`peaks`] turns the same samples into the waveform the player draws (50 peaks per second).
//! - [`recorder`] is the bounded queue between the dictation worker and the encoder thread: a
//!   slow disk loses audio (recorded as a gap) but never stalls transcription. [`fs`] is the file
//!   seam it writes through.
//!
//! Nothing here touches Tauri, SQLite or the replica; a later unit stores the rows.

// 4.5 wires the recorder into the dictation service; until then only the tests call it.
#![allow(dead_code)]

pub mod fs;
pub mod ogg_opus;
pub mod peaks;
pub mod recorder;

#[cfg(test)]
pub(crate) mod test_support;
