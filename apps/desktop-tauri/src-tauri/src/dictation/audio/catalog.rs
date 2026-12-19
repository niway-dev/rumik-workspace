//! Where recorded parts are listed and where their files go.
//!
//! - [`AudioCatalog`] is the service's view of the `local_note_audio` table: the next free part
//!   number, the row a recording inserts when it starts (so a crash leaves something to recover)
//!   and the real size written when it ends. [`ReplicaCatalog`] implements it over the open
//!   profile's replica; the service tests use an in-memory fake.
//! - [`AudioPaths`] builds `<root>/<profile stem>/<noteId>`, the folder a part is written to. The
//!   ids come from the webview, so both are validated before any path is built.

use std::path::PathBuf;

use crate::dictation::{DictationError, DictationResult};
use crate::replica::note_audio::NoteAudioRow;
use crate::replica::{ReplicaError, Replicas};

/// `[A-Za-z0-9_-]{1,64}`: what a note id may be once it names a folder.
pub fn valid_note_id(note_id: &str) -> bool {
    (1..=64).contains(&note_id.len())
        && note_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The 32 lowercase hex digits of a profile key, without a trailing `.db`; `None` for anything
/// else (a path, another length, upper case).
pub fn profile_stem(profile_key: &str) -> Option<&str> {
    let stem = profile_key.strip_suffix(".db").unwrap_or(profile_key);
    let hex = stem.len() == 32 && stem.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    hex.then_some(stem)
}

/// The key `Replicas` knows a profile by (its 32 hex digits plus `.db`), or `None` when
/// `profile_key` is not a plain profile key.
pub fn replica_key(profile_key: &str) -> Option<String> {
    profile_stem(profile_key).map(|stem| format!("{stem}.db"))
}

fn storage(error: impl std::fmt::Display) -> DictationError {
    DictationError::Storage(error.to_string())
}

/// The root of every recording: `<app data>/note-audio`.
#[derive(Debug, Clone)]
pub struct AudioPaths {
    root: PathBuf,
}

impl AudioPaths {
    pub fn new(root: PathBuf) -> Self {
        Self { root }
    }

    /// `<root>/<profile stem>`: the folder that holds every part of one profile.
    pub fn profile_dir(&self, profile_key: &str) -> DictationResult<PathBuf> {
        let stem = profile_stem(profile_key)
            .ok_or_else(|| DictationError::Storage("the profile key is not valid".to_string()))?;
        Ok(self.root.join(stem))
    }

    /// `<root>/<profile stem>/<note id>`, or an error when either id is not plain.
    pub fn part_dir(&self, profile_key: &str, note_id: &str) -> DictationResult<PathBuf> {
        let stem = profile_stem(profile_key)
            .ok_or_else(|| DictationError::Storage("the profile key is not valid".to_string()))?;
        if !valid_note_id(note_id) {
            return Err(DictationError::Storage(
                "the note id is not valid".to_string(),
            ));
        }
        Ok(self.root.join(stem).join(note_id))
    }
}

pub trait AudioCatalog: Send + Sync {
    /// One more than the highest part number the note ever had, deleted parts included.
    fn next_part_index(&self, profile_key: &str, note_id: &str) -> DictationResult<u32>;
    fn insert_part(&self, profile_key: &str, row: &NoteAudioRow) -> DictationResult<()>;
    /// Stores the size and length the finished file really has.
    fn finish_part(
        &self,
        profile_key: &str,
        audio_id: &str,
        duration_ms: u64,
        bytes: u64,
    ) -> DictationResult<()>;
}

/// The catalog over the open profile's replica. A profile that is not the open one is an error
/// (the member signed out meanwhile), never a write to another profile's file.
pub struct ReplicaCatalog {
    replicas: Replicas,
}

impl ReplicaCatalog {
    pub fn new(replicas: Replicas) -> Self {
        Self { replicas }
    }

    /// The key `Replicas` knows the profile by: its 32 hex digits plus `.db`.
    fn replica_key(profile_key: &str) -> DictationResult<String> {
        let stem = profile_stem(profile_key)
            .ok_or_else(|| DictationError::Storage("the profile key is not valid".to_string()))?;
        Ok(format!("{stem}.db"))
    }

    fn with<T>(
        &self,
        profile_key: &str,
        f: impl FnOnce(&mut crate::replica::ReplicaStore) -> Result<T, ReplicaError>,
    ) -> DictationResult<T> {
        let key = Self::replica_key(profile_key)?;
        self.replicas.with(&key, f).map_err(storage)
    }
}

impl AudioCatalog for ReplicaCatalog {
    fn next_part_index(&self, profile_key: &str, note_id: &str) -> DictationResult<u32> {
        self.with(profile_key, |store| {
            store.next_note_audio_part_index(note_id)
        })
    }

    fn insert_part(&self, profile_key: &str, row: &NoteAudioRow) -> DictationResult<()> {
        self.with(profile_key, |store| store.insert_note_audio(row))
    }

    fn finish_part(
        &self,
        profile_key: &str,
        audio_id: &str,
        duration_ms: u64,
        bytes: u64,
    ) -> DictationResult<()> {
        self.with(profile_key, |store| {
            store.finish_note_audio(audio_id, duration_ms, bytes)
        })
    }
}

#[cfg(test)]
pub(crate) mod fake {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    use super::*;

    /// An in-memory catalog that can be made to fail, and remembers every call.
    #[derive(Clone, Default)]
    pub struct FakeCatalog {
        pub rows: Arc<Mutex<Vec<NoteAudioRow>>>,
        pub fail_insert: Arc<AtomicBool>,
        pub fail_finish: Arc<AtomicBool>,
        /// `(profile key, note id)` of every `next_part_index` call.
        pub index_calls: Arc<Mutex<Vec<(String, String)>>>,
        /// Audio ids passed to `finish_part`, in order.
        pub finished: Arc<Mutex<Vec<String>>>,
    }

    impl FakeCatalog {
        pub fn rows(&self) -> Vec<NoteAudioRow> {
            self.rows.lock().unwrap().clone()
        }
    }

    impl AudioCatalog for FakeCatalog {
        fn next_part_index(&self, profile_key: &str, note_id: &str) -> DictationResult<u32> {
            self.index_calls
                .lock()
                .unwrap()
                .push((profile_key.to_string(), note_id.to_string()));
            let next = self
                .rows
                .lock()
                .unwrap()
                .iter()
                .filter(|r| r.note_id == note_id)
                .map(|r| r.part_index + 1)
                .max()
                .unwrap_or(0);
            Ok(next)
        }

        fn insert_part(&self, _profile_key: &str, row: &NoteAudioRow) -> DictationResult<()> {
            if self.fail_insert.load(Ordering::SeqCst) {
                return Err(storage("injected insert failure"));
            }
            self.rows.lock().unwrap().push(row.clone());
            Ok(())
        }

        fn finish_part(
            &self,
            _profile_key: &str,
            audio_id: &str,
            duration_ms: u64,
            bytes: u64,
        ) -> DictationResult<()> {
            self.finished.lock().unwrap().push(audio_id.to_string());
            if self.fail_finish.load(Ordering::SeqCst) {
                return Err(storage("injected finish failure"));
            }
            let mut rows = self.rows.lock().unwrap();
            let row = rows
                .iter_mut()
                .find(|r| r.audio_id == audio_id)
                .ok_or_else(|| storage("no such row"))?;
            row.duration_ms = duration_ms;
            row.bytes = bytes;
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::replica::note_audio::note_audio_rel_path;

    const PROFILE: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn the_part_folder_is_root_profile_stem_note() {
        let paths = AudioPaths::new(PathBuf::from("/data/note-audio"));
        let expected = PathBuf::from("/data/note-audio")
            .join(PROFILE)
            .join("n_1-x");
        assert_eq!(paths.part_dir(PROFILE, "n_1-x").unwrap(), expected);
        assert_eq!(
            paths.part_dir(&format!("{PROFILE}.db"), "n_1-x").unwrap(),
            expected,
            "the .db suffix is not part of the folder name"
        );
    }

    #[test]
    fn a_bad_profile_key_or_note_id_is_refused_before_a_path_exists() {
        let paths = AudioPaths::new(PathBuf::from("/data/note-audio"));
        let long = "a".repeat(65);
        for note in [
            "",
            "..",
            "../x",
            "a/b",
            "a\\b",
            "a b",
            "a\0",
            "é",
            long.as_str(),
        ] {
            assert!(paths.part_dir(PROFILE, note).is_err(), "note {note:?}");
        }
        for profile in [
            "",
            "..",
            "../0123456789abcdef0123456789abcdef",
            "0123456789ABCDEF0123456789abcdef",
            "0123456789abcdef0123456789abcde",
            "0123456789abcdef0123456789abcdefg",
            "0123456789abcdef0123456789abcdef.sqlite",
            "0123456789abcdef0123456789abcdef.db.db",
        ] {
            assert!(
                paths.part_dir(profile, "n1").is_err(),
                "profile {profile:?}"
            );
        }
    }

    fn row(audio_id: &str, note_id: &str, part_index: u32) -> NoteAudioRow {
        NoteAudioRow {
            audio_id: audio_id.to_string(),
            note_id: note_id.to_string(),
            part_index,
            rel_path: note_audio_rel_path(note_id, part_index),
            channel_mode: "mono".to_string(),
            duration_ms: 0,
            bytes: 0,
            peaks_rel_path: None,
            created_at: 1,
            expires_at: None,
            deleted_at: None,
        }
    }

    #[test]
    fn the_replica_catalog_writes_to_the_open_profile_only() {
        let dir = std::env::temp_dir().join(format!("rumik-catalog-{}", uuid::Uuid::new_v4()));
        let replicas = Replicas::default();
        let catalog = ReplicaCatalog::new(replicas.clone());
        let key = format!("{PROFILE}.db");

        // Nothing is open: a typed error, no panic.
        assert!(catalog.next_part_index(PROFILE, "n1").is_err());

        replicas.open(&key, &dir.join(&key)).unwrap();
        assert_eq!(catalog.next_part_index(PROFILE, "n1").unwrap(), 0);
        catalog.insert_part(PROFILE, &row("a0", "n1", 0)).unwrap();
        assert_eq!(
            catalog.next_part_index(&key, "n1").unwrap(),
            1,
            "with or without .db it is the same profile"
        );
        catalog.finish_part(PROFILE, "a0", 3_000, 1_234).unwrap();
        let stored = replicas
            .with(&key, |store| store.get_note_audio("a0"))
            .unwrap()
            .unwrap();
        assert_eq!((stored.duration_ms, stored.bytes), (3_000, 1_234));

        // Another profile is not open, so it is refused rather than redirected.
        let other = "fedcba9876543210fedcba9876543210";
        assert!(catalog.insert_part(other, &row("b0", "n1", 0)).is_err());
        // A path that is not a plain relative one never reaches a file operation.
        let mut bad = row("a1", "n1", 1);
        bad.rel_path = "../escape.ogg".to_string();
        assert!(catalog.insert_part(PROFILE, &bad).is_err());
        assert!(catalog.next_part_index("../x", "n1").is_err());
        let _ = std::fs::remove_dir_all(dir);
    }
}
