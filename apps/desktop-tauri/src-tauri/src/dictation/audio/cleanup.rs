//! Audio goes when its owner goes: signing out, removing a server and losing the private scope
//! delete `<root>/<profile stem>/` with every recording in it.
//!
//! Order matters. A running dictation session is cancelled first (it would otherwise keep writing
//! into a folder that is being removed, and its `finish` writes a row), then the rows go with the
//! replica's own transaction, and the folder is removed last, best effort: it is tried a few times
//! (a virus scanner or an indexer can hold a file for a moment), and a folder that still cannot be
//! removed is a logged warning, never a failed sign-out. The retention sweep reads rows, so it
//! does not find those files again; only the next sign-out of the same profile removes them
//! (known limit, listed in the feature doc).

use std::io;
use std::path::Path;

use super::catalog::{profile_stem, AudioPaths};
use super::files::remove_profile_dir_with;
use crate::dictation::service::DictationService;
use crate::replica::note_audio::scope_purge_removes_audio;
use crate::replica::{ReplicaError, ReplicaStore, Replicas};

/// What cleanup needs from the dictation service.
pub trait SessionControl {
    /// The profile key of the live session, if any.
    fn session_profile(&self) -> Option<String>;
    fn cancel(&self);
}

impl SessionControl for DictationService {
    fn session_profile(&self) -> Option<String> {
        self.session_info().map(|info| info.profile_key)
    }

    fn cancel(&self) {
        DictationService::cancel(self);
    }
}

/// Cancels the live session when it records for `profile_key` (with or without `.db`).
pub fn cancel_session_of(control: &dyn SessionControl, profile_key: &str) {
    let Some(target) = profile_stem(profile_key) else {
        return;
    };
    let live = control.session_profile();
    if live.as_deref().and_then(profile_stem) == Some(target) {
        control.cancel();
    }
}

/// How many times the folder removal is tried, and the wait between tries.
const REMOVE_TRIES: u32 = 3;
const REMOVE_WAIT: std::time::Duration = std::time::Duration::from_millis(150);

/// Removes the profile's audio folder, retrying a few times. A failure is logged and swallowed.
pub fn remove_audio_dir(
    paths: &AudioPaths,
    profile_key: &str,
    remove: &dyn Fn(&Path) -> io::Result<()>,
) {
    for attempt in 1..=REMOVE_TRIES {
        match remove_profile_dir_with(paths, profile_key, remove) {
            Ok(_) => return,
            Err(error) if attempt == REMOVE_TRIES => {
                eprintln!("could not remove the recorded audio of a profile: {error}");
            }
            Err(_) => std::thread::sleep(REMOVE_WAIT),
        }
    }
}

/// `replica_clear`: end the session, remove the audio folder, then empty the replica (which
/// deletes the `local_note_audio` rows).
pub fn clear_profile(
    replicas: &Replicas,
    control: &dyn SessionControl,
    paths: &AudioPaths,
    profile_key: &str,
    remove: &dyn Fn(&Path) -> io::Result<()>,
) -> Result<(), ReplicaError> {
    cancel_session_of(control, profile_key);
    remove_audio_dir(paths, profile_key, remove);
    replicas.with(profile_key, |store| store.clear())
}

/// `replica_purge_scope`: runs `purge` under the replica's lock. When the scope is the member's
/// private one (`user:`) the session is ended first and the audio folder removed afterwards;
/// the rows go inside `purge_scope`'s own transaction. Any other scope leaves audio alone.
pub fn purge_scope<T>(
    replicas: &Replicas,
    control: &dyn SessionControl,
    paths: &AudioPaths,
    profile_key: &str,
    scope_key: &str,
    remove: &dyn Fn(&Path) -> io::Result<()>,
    purge: impl FnOnce(&mut ReplicaStore) -> Result<T, ReplicaError>,
) -> Result<T, ReplicaError> {
    let removes_audio = scope_purge_removes_audio(scope_key);
    if removes_audio {
        cancel_session_of(control, profile_key);
    }
    let result = replicas.with(profile_key, purge)?;
    if removes_audio {
        remove_audio_dir(paths, profile_key, remove);
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};

    use super::*;
    use crate::dictation::audio::files::part_file_names;
    use crate::dictation::audio::test_support::{part_row, temp_dir};

    const PROFILE: &str = "0123456789abcdef0123456789abcdef";
    const OTHER: &str = "fedcba9876543210fedcba9876543210";

    /// A session that records what happened to it, in order, with the folder state at that time.
    struct FakeControl {
        profile: Mutex<Option<String>>,
        events: Arc<Mutex<Vec<String>>>,
        watch: std::path::PathBuf,
    }

    impl SessionControl for FakeControl {
        fn session_profile(&self) -> Option<String> {
            self.profile.lock().unwrap().clone()
        }
        fn cancel(&self) {
            let folder_there = self.watch.exists();
            self.events
                .lock()
                .unwrap()
                .push(format!("cancel (folder present: {folder_there})"));
            *self.profile.lock().unwrap() = None;
        }
    }

    struct Rig {
        root: std::path::PathBuf,
        replicas: Replicas,
        paths: AudioPaths,
        control: FakeControl,
        events: Arc<Mutex<Vec<String>>>,
        key: String,
    }

    impl Rig {
        fn new(session_profile: Option<&str>) -> Self {
            let root = temp_dir("cleanup");
            let key = format!("{PROFILE}.db");
            let replicas = Replicas::default();
            replicas
                .open(&key, &root.join("replicas").join(&key))
                .unwrap();
            let events = Arc::new(Mutex::new(Vec::new()));
            let control = FakeControl {
                profile: Mutex::new(session_profile.map(str::to_string)),
                events: Arc::clone(&events),
                watch: root.join("note-audio").join(PROFILE),
            };
            let rig = Self {
                paths: AudioPaths::new(root.join("note-audio")),
                root,
                replicas,
                control,
                events,
                key,
            };
            for stem in [PROFILE, OTHER] {
                let row = part_row("n1", 0);
                for name in part_file_names(&row) {
                    let path = rig.root.join("note-audio").join(stem).join(name);
                    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
                    std::fs::write(path, b"x").unwrap();
                }
            }
            rig.replicas
                .with(&rig.key, |s| s.insert_note_audio(&part_row("n1", 0)))
                .unwrap();
            rig
        }

        fn rows(&self) -> usize {
            self.replicas
                .with(&self.key, |s| s.list_all_note_audio())
                .unwrap()
                .len()
        }

        fn dir(&self, stem: &str) -> std::path::PathBuf {
            self.root.join("note-audio").join(stem)
        }
    }

    impl Drop for Rig {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    fn real_remove(dir: &Path) -> io::Result<()> {
        std::fs::remove_dir_all(dir)
    }

    #[test]
    fn clear_removes_the_profile_folder_and_the_rows_but_not_another_profiles() {
        let rig = Rig::new(None);
        clear_profile(
            &rig.replicas,
            &rig.control,
            &rig.paths,
            &rig.key,
            &real_remove,
        )
        .unwrap();
        assert!(!rig.dir(PROFILE).exists());
        assert!(rig.dir(OTHER).exists());
        assert_eq!(rig.rows(), 0);
    }

    #[test]
    fn a_folder_that_cannot_be_removed_does_not_fail_the_clear() {
        let rig = Rig::new(None);
        let refuse = |_: &Path| Err(io::Error::other("injected removal failure"));
        clear_profile(&rig.replicas, &rig.control, &rig.paths, &rig.key, &refuse).unwrap();
        assert!(rig.dir(PROFILE).exists(), "the folder is still there");
        assert_eq!(rig.rows(), 0, "the replica is cleared all the same");
    }

    #[test]
    fn a_transient_removal_failure_is_retried() {
        let rig = Rig::new(None);
        let calls = AtomicUsize::new(0);
        let flaky = |dir: &Path| {
            if calls.fetch_add(1, Ordering::SeqCst) < 2 {
                Err(io::Error::other("injected transient failure"))
            } else {
                real_remove(dir)
            }
        };
        remove_audio_dir(&rig.paths, &rig.key, &flaky);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert!(!rig.dir(PROFILE).exists(), "the third try removed it");
        assert!(rig.dir(OTHER).exists());
    }

    #[test]
    fn a_removal_that_keeps_failing_is_swallowed_after_three_tries() {
        let rig = Rig::new(None);
        let calls = AtomicUsize::new(0);
        let refuse = |_: &Path| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err(io::Error::other("injected removal failure"))
        };
        remove_audio_dir(&rig.paths, &rig.key, &refuse);
        assert_eq!(calls.load(Ordering::SeqCst), 3);
        assert!(rig.dir(PROFILE).exists());
    }

    #[test]
    fn a_running_session_of_the_profile_is_cancelled_before_the_folder_goes() {
        let rig = Rig::new(Some(&format!("{PROFILE}.db")));
        clear_profile(
            &rig.replicas,
            &rig.control,
            &rig.paths,
            &rig.key,
            &real_remove,
        )
        .unwrap();
        assert_eq!(
            *rig.events.lock().unwrap(),
            ["cancel (folder present: true)"]
        );
    }

    #[test]
    fn a_session_of_another_profile_is_left_running() {
        let rig = Rig::new(Some(OTHER));
        clear_profile(
            &rig.replicas,
            &rig.control,
            &rig.paths,
            &rig.key,
            &real_remove,
        )
        .unwrap();
        assert!(rig.events.lock().unwrap().is_empty());
    }

    #[test]
    fn a_bad_profile_key_never_deletes_anything_outside_the_audio_root() {
        let rig = Rig::new(None);
        let outside = rig.root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        for key in ["..", "../outside", "a/b", ""] {
            remove_audio_dir(&rig.paths, key, &real_remove);
        }
        assert!(outside.exists() && rig.dir(PROFILE).exists() && rig.dir(OTHER).exists());
    }

    #[test]
    fn purging_the_private_scope_removes_all_audio_and_cancels_the_session() {
        let rig = Rig::new(Some(PROFILE));
        purge_scope(
            &rig.replicas,
            &rig.control,
            &rig.paths,
            &rig.key,
            "user:m1",
            &real_remove,
            |s| s.purge_scope("user:m1", 1),
        )
        .unwrap();
        assert_eq!(rig.rows(), 0);
        assert!(!rig.dir(PROFILE).exists());
        assert!(rig.dir(OTHER).exists());
        assert_eq!(
            *rig.events.lock().unwrap(),
            ["cancel (folder present: true)"]
        );
    }

    #[test]
    fn purging_a_team_or_workspace_scope_keeps_the_audio_and_the_session() {
        let rig = Rig::new(Some(PROFILE));
        for scope in ["team:t1", "ws", "workspace:w1", "users:x"] {
            purge_scope(
                &rig.replicas,
                &rig.control,
                &rig.paths,
                &rig.key,
                scope,
                &real_remove,
                |s| s.purge_scope(scope, 1),
            )
            .unwrap();
        }
        assert_eq!(rig.rows(), 1);
        assert!(rig.dir(PROFILE).exists());
        assert!(rig.events.lock().unwrap().is_empty());
    }

    #[test]
    fn a_failed_private_purge_keeps_the_folder() {
        let rig = Rig::new(None);
        let result: Result<(), _> = purge_scope(
            &rig.replicas,
            &rig.control,
            &rig.paths,
            &rig.key,
            "user:m1",
            &real_remove,
            |_| Err(ReplicaError::Invalid("injected".to_string())),
        );
        assert!(result.is_err());
        assert!(rig.dir(PROFILE).exists());
        assert_eq!(rig.rows(), 1);
    }
}
