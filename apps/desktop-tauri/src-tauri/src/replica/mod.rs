//! The desktop's per-profile SQLite replica: what `ILocalStore` keeps on disk.
//!
//! One file per profile (deployment, user, workspace) under `<app data>/replicas/`.
//! The TypeScript sync engine (`@rumik/application`) runs in the webview and drives it
//! through `TauriLocalStore`; each `ILocalStore` method is one command here. Every
//! statement is fixed and parameterized: the webview never sends SQL.

pub mod commands;
pub mod dto;
pub mod manifest;
pub mod note_audio;
mod schema;
pub mod store;

use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use sha2::{Digest, Sha256};

pub use store::ReplicaStore;

#[derive(Debug, thiserror::Error)]
pub enum ReplicaError {
    #[error("Replica is not open")]
    NotOpen,
    #[error("Replica was written by a newer version")]
    NewerSchema,
    #[error(transparent)]
    Db(#[from] rusqlite::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    /// Input that is well-typed but breaks a rule the store enforces itself.
    #[error("{0}")]
    Invalid(String),
    /// A recorded-audio path that is not a plain relative one (absolute, `..`, a backslash...).
    #[error("{0}")]
    UnsafePath(String),
}

/// The open profile's key and its store. One profile is open at a time. Clones share the same
/// connection, so the commands and the dictation audio catalog see one replica.
#[derive(Default, Clone)]
pub struct Replicas(Arc<Mutex<Option<(String, ReplicaStore)>>>);

impl Replicas {
    fn lock(&self) -> MutexGuard<'_, Option<(String, ReplicaStore)>> {
        // A panic inside a command must not lock the replica for the rest of the session.
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Opens `path` under `key`. The same key again reuses the connection; another key
    /// replaces it (the old file stays on disk). `on_opened` runs while the replica lock is
    /// still held, whenever `key` ends up as the open profile, so a caller keeping another
    /// process-wide state (the maintenance scheduler) in step with the open profile cannot race
    /// with a concurrent open or close.
    pub fn open_with(
        &self,
        key: &str,
        path: &Path,
        on_opened: impl FnOnce(&str),
    ) -> Result<String, ReplicaError> {
        let mut open = self.lock();
        if matches!(open.as_ref(), Some((current, _)) if current == key) {
            on_opened(key);
            return Ok(key.to_string());
        }
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let store = ReplicaStore::open(path)?;
        *open = Some((key.to_string(), store));
        on_opened(key);
        Ok(key.to_string())
    }

    /// Opens `path` under `key` without a state-change callback.
    #[cfg(test)]
    pub fn open(&self, key: &str, path: &Path) -> Result<String, ReplicaError> {
        self.open_with(key, path, |_| {})
    }

    /// Runs `f` on the store opened under `key`, or `NotOpen`.
    pub fn with<T>(
        &self,
        key: &str,
        f: impl FnOnce(&mut ReplicaStore) -> Result<T, ReplicaError>,
    ) -> Result<T, ReplicaError> {
        match self.lock().as_mut() {
            Some((current, store)) if current == key => f(store),
            _ => Err(ReplicaError::NotOpen),
        }
    }

    /// Runs `f` on whichever profile is open now, with its key, or `NotOpen`. For the audio
    /// playback protocol, which only ever serves the open profile and knows no key.
    pub fn with_open<T>(
        &self,
        f: impl FnOnce(&str, &mut ReplicaStore) -> Result<T, ReplicaError>,
    ) -> Result<T, ReplicaError> {
        match self.lock().as_mut() {
            Some((key, store)) => f(key, store),
            None => Err(ReplicaError::NotOpen),
        }
    }

    /// Drops the connection when `key` is the open one. Closing a profile that is not
    /// open is a no-op, so sign-out can always call it. `on_closed` runs under the replica lock
    /// only when `key` actually was the open profile.
    pub fn close_with(&self, key: &str, on_closed: impl FnOnce(&str)) {
        let mut open = self.lock();
        if matches!(open.as_ref(), Some((current, _)) if current == key) {
            *open = None;
            on_closed(key);
        }
    }

    /// Drops the connection when `key` is the open one.
    #[cfg(test)]
    pub fn close(&self, key: &str) {
        self.close_with(key, |_| {})
    }
}

/// The profile key and the file name are one string: the first 32 hex characters of
/// `sha256(deployment_url \n user_id \n workspace_id)` plus `.db`. A newline cannot
/// appear inside a URL or an id, so `("ab","c")` and `("a","bc")` never collide.
pub fn profile_file_name(deployment_url: &str, user_id: &str, workspace_id: &str) -> String {
    let digest = Sha256::digest(format!("{deployment_url}\n{user_id}\n{workspace_id}"));
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}.db", &hex[..32])
}

#[cfg(test)]
mod tests;
