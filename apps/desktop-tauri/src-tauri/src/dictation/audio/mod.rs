//! Opt-in local audio: what the member's dictation sounded like, kept on this device only.
//!
//! - [`ogg_opus`] writes a mono Ogg Opus stream (RFC 7845) from the 16 kHz `f32` samples the
//!   capture already produces.
//! - [`peaks`] turns the same samples into the waveform the player draws (50 peaks per second).
//! - [`recorder`] is the bounded queue between the dictation worker and the encoder thread: a
//!   slow disk loses audio (recorded as a gap) but never stalls transcription. [`fs`] is the file
//!   seam it writes through.
//!
//! - [`catalog`] lists each part in the replica's `local_note_audio` table and builds the folder
//!   it is written to; [`recording`] ties a recorder to its row for one dictation session.
//!
//! - [`protocol`] is the `rumik-audio:` scheme the player reads a part through, with HTTP Range.
//!
//! Nothing here touches Tauri apart from the protocol's response type; the dictation service decides when to record and what to say.

pub mod catalog;
pub mod cleanup;
// Rust 1.100 clippy refuses `chunks_exact(2)` here. Remove the allow once it uses `as_chunks`.
#[allow(clippy::chunks_exact_to_as_chunks)]
pub mod commands;
pub mod files;
pub mod fs;
pub mod maintenance;
// Rust 1.100 clippy refuses `chunks_exact(2)` here. Remove the allow once it uses `as_chunks`.
#[allow(clippy::chunks_exact_to_as_chunks)]
pub mod ogg_opus;
pub mod peaks;
pub mod protocol;
pub mod recorder;
pub mod recording;
pub mod scheduler;

#[cfg(test)]
pub(crate) mod test_support;
