//! Local speech-to-text: the pieces that download, verify, unpack and run the sherpa-onnx sidecar.
//!
//! This file holds what every piece shares: [`SttError`] and [`SttPaths`], the one place that
//! decides where runtimes, models and the pid record live under the app data directory.
//!
//! What it refuses, and why:
//!
//! - **A model id that is not a plain slug.** [`SttPaths::model_dir`] accepts only `[a-z0-9._-]`,
//!   never a leading dot and never `..`, so an id that reaches it from a catalog or a command can
//!   not name a directory outside `<root>/stt/models`.
//! - **Anything that reads its sources from outside the binary.** The runtime manifest is
//!   compiled in ([`manifest`]) and the archive reader rejects every path that would escape its
//!   destination ([`archive`]).

pub mod archive;
pub mod catalog;
pub mod download;
pub mod engine;
pub mod manifest;
pub mod process;
pub mod service;
pub mod wire;

pub mod commands;
#[cfg(test)]
mod test_support;

use std::path::PathBuf;

use thiserror::Error;

/// Everything that can go wrong while installing or running the local speech-to-text engine.
#[derive(Debug, Error)]
pub enum SttError {
    #[error("i/o error: {0}")]
    Io(#[from] std::io::Error),
    #[error("download failed: {0}")]
    Download(String),
    #[error("checksum mismatch for {file}: expected {expected}, got {actual}")]
    Checksum {
        file: String,
        expected: String,
        actual: String,
    },
    #[error("archive entry {entry:?} rejected: {reason}")]
    ArchiveRejected { entry: String, reason: String },
    #[error("model catalog error: {0}")]
    Catalog(String),
    #[error("sidecar error: {0}")]
    Sidecar(String),
    #[error("cancelled")]
    Cancelled,
    #[error("not enough disk space: {needed} bytes needed, {available} available")]
    DiskSpace { needed: u64, available: u64 },
}

pub type SttResult<T> = Result<T, SttError>;

/// Where speech-to-text files live, relative to the app data directory.
#[derive(Debug, Clone)]
pub struct SttPaths {
    pub root: PathBuf,
}

impl SttPaths {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// `<root>/runtimes/sherpa-onnx/<version>`.
    pub fn runtime_dir(&self, version: &str) -> PathBuf {
        self.root.join("runtimes").join("sherpa-onnx").join(version)
    }

    /// `<root>/stt/models`, the folder that holds one directory per model.
    pub fn models_root(&self) -> PathBuf {
        self.root.join("stt").join("models")
    }

    /// `<root>/stt/models/<id>`, or an error when `id` is not a plain slug.
    pub fn model_dir(&self, id: &str) -> SttResult<PathBuf> {
        validate_model_id(id)?;
        Ok(self.models_root().join(id))
    }

    /// `<root>/stt-pid.json`, the record the orphan reaper reads.
    pub fn pid_file(&self) -> PathBuf {
        self.root.join("stt-pid.json")
    }
}

/// Accepts only a plain slug (`[a-z0-9._-]`, no leading dot, no `..`).
pub(crate) fn validate_model_id(id: &str) -> SttResult<()> {
    let plain = !id.is_empty()
        && !id.starts_with('.')
        && !id.contains("..")
        && id.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-')
        });
    if plain {
        Ok(())
    } else {
        Err(SttError::Catalog(format!("invalid model id {id:?}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paths() -> SttPaths {
        SttPaths::new(PathBuf::from("/data/app"))
    }

    #[test]
    fn builds_the_documented_layout() {
        let p = paths();
        assert_eq!(
            p.runtime_dir("v1.13.8"),
            PathBuf::from("/data/app/runtimes/sherpa-onnx/v1.13.8")
        );
        assert_eq!(
            p.model_dir("parakeet-tdt-0.6b-v3-int8").unwrap(),
            PathBuf::from("/data/app/stt/models/parakeet-tdt-0.6b-v3-int8")
        );
        assert_eq!(p.pid_file(), PathBuf::from("/data/app/stt-pid.json"));
    }

    #[test]
    fn rejects_model_ids_that_are_not_plain_slugs() {
        for id in [
            "", ".", "..", "../x", "a/b", "a\\b", "/abs", "Upper", "a b", ".hidden", "a..b", "é",
            "a\0b",
        ] {
            assert!(
                matches!(paths().model_dir(id), Err(SttError::Catalog(_))),
                "id {id:?} should be rejected"
            );
        }
    }
}
