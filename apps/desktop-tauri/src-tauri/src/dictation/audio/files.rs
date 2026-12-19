//! Reading and deleting the files of a recorded part without ever leaving the profile's folder.
//!
//! A row's relative path is plain text from the replica, so it is checked again here, and the
//! file it names is canonicalized and must sit inside `<root>/<profile stem>/` before anything is
//! read or removed. A symlink (the file, a folder on the way, or the profile folder itself) is
//! refused: the app never creates one, so one means somebody else put it there.

use std::io;
use std::path::{Path, PathBuf};

use super::catalog::AudioPaths;
use super::fs::AudioFileSystem;
use crate::dictation::{DictationError, DictationResult};
use crate::replica::note_audio::NoteAudioRow;

fn refuse(message: impl Into<String>) -> DictationError {
    DictationError::Storage(message.into())
}

/// `a/b/c`: non-empty names joined by `/`, none of them `.`, `..`, or holding a backslash, a
/// colon (a drive prefix) or a NUL.
fn plain_rel_path(rel: &str) -> bool {
    !rel.is_empty()
        && rel.split('/').all(|segment| {
            !segment.is_empty()
                && segment != "."
                && segment != ".."
                && !segment.contains(['\\', ':', '\0'])
        })
}

/// The files one part owns, relative to the profile folder: the Ogg file, its peaks and its gap
/// list. The last two are derived from the Ogg name when the row does not name them.
pub fn part_file_names(row: &NoteAudioRow) -> Vec<String> {
    let mut names = vec![row.rel_path.clone()];
    let base = row.rel_path.strip_suffix(".ogg");
    let peaks = row
        .peaks_rel_path
        .clone()
        .or_else(|| base.map(|b| format!("{b}.peaks.bin")));
    names.extend(peaks);
    names.extend(base.map(|b| format!("{b}.gaps.json")));
    names.dedup();
    names
}

/// The peaks file of a part: the row's, or the one next to the Ogg file.
pub fn peaks_file_name(row: &NoteAudioRow) -> Option<String> {
    row.peaks_rel_path.clone().or_else(|| {
        row.rel_path
            .strip_suffix(".ogg")
            .map(|b| format!("{b}.peaks.bin"))
    })
}

/// The canonical path of the regular file `rel` under the profile folder: `Ok(None)` when it is
/// not there, an error when it (or anything on the way) is a symlink, is not a plain file, or
/// resolves outside the profile folder.
pub fn resolve_existing(
    paths: &AudioPaths,
    profile_key: &str,
    rel: &str,
) -> DictationResult<Option<PathBuf>> {
    if !plain_rel_path(rel) {
        return Err(refuse(format!("{rel:?} is not a safe audio path")));
    }
    let dir = paths.profile_dir(profile_key)?;
    match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_dir() => {
            return Err(refuse("the profile audio folder is not a plain folder"));
        }
        Ok(_) => {}
    }
    let path = dir.join(rel);
    match std::fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
        Ok(meta) if meta.file_type().is_symlink() || !meta.is_file() => {
            return Err(refuse(format!("{rel:?} is not a plain file")));
        }
        Ok(_) => {}
    }
    let canonical_dir = std::fs::canonicalize(&dir)?;
    let canonical = std::fs::canonicalize(&path)?;
    if !canonical.starts_with(&canonical_dir) {
        return Err(refuse(format!("{rel:?} resolves outside the audio folder")));
    }
    Ok(Some(canonical))
}

/// Removes every file of the part. A file that is not there is fine; the others are still
/// attempted when one fails, and the first failure is returned (the caller leaves the row live
/// so the next sweep tries again).
pub fn delete_part_files(
    fs: &dyn AudioFileSystem,
    paths: &AudioPaths,
    profile_key: &str,
    row: &NoteAudioRow,
) -> DictationResult<()> {
    let mut first_error = None;
    for name in part_file_names(row) {
        let result = resolve_existing(paths, profile_key, &name).and_then(|found| match found {
            Some(path) => fs.remove_file(&path).or_else(|e| {
                if e.kind() == io::ErrorKind::NotFound {
                    Ok(())
                } else {
                    Err(e.into())
                }
            }),
            None => Ok(()),
        });
        if let Err(error) = result {
            first_error.get_or_insert(error);
        }
    }
    first_error.map_or(Ok(()), Err)
}

/// Removes `<root>/<profile stem>` and everything in it. A symlink in its place is only
/// unlinked, never followed; a profile key that is not plain is refused before any path exists.
#[cfg(test)]
pub fn remove_profile_dir(paths: &AudioPaths, profile_key: &str) -> DictationResult<()> {
    remove_profile_dir_with(paths, profile_key, &|dir| std::fs::remove_dir_all(dir))
}

/// [`remove_profile_dir`] with the recursive removal injected, so a test can make it fail.
pub fn remove_profile_dir_with(
    paths: &AudioPaths,
    profile_key: &str,
    remove_dir_all: &dyn Fn(&Path) -> io::Result<()>,
) -> DictationResult<()> {
    let dir = paths.profile_dir(profile_key)?;
    let meta = match std::fs::symlink_metadata(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e.into()),
        Ok(meta) => meta,
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        // A link (or a stray file) is removed as an entry; what a link points at is not touched.
        return std::fs::remove_file(&dir)
            .or_else(|_| std::fs::remove_dir(&dir))
            .map_err(Into::into);
    }
    remove_dir_all(&dir).map_err(Into::into)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::audio::fs::StdAudioFs;
    use crate::dictation::audio::test_support::{part_row, temp_dir};

    const PROFILE: &str = "0123456789abcdef0123456789abcdef";

    fn write_part(root: &Path, row: &NoteAudioRow) {
        for name in part_file_names(row) {
            let path = root.join(PROFILE).join(name);
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"x").unwrap();
        }
    }

    #[test]
    fn a_part_owns_its_ogg_peaks_and_gaps_files() {
        let mut row = part_row("n1", 2);
        assert_eq!(
            part_file_names(&row),
            [
                "n1/part-2.ogg",
                "n1/part-2.peaks.bin",
                "n1/part-2.gaps.json"
            ]
        );
        row.peaks_rel_path = None;
        assert_eq!(part_file_names(&row).len(), 3, "the peaks name is derived");
        assert_eq!(peaks_file_name(&row).unwrap(), "n1/part-2.peaks.bin");
    }

    #[test]
    fn deleting_a_part_removes_its_files_and_tolerates_missing_ones() {
        let root = temp_dir("files-delete");
        let paths = AudioPaths::new(root.clone());
        let row = part_row("n1", 0);
        write_part(&root, &row);
        std::fs::remove_file(root.join(PROFILE).join("n1/part-0.gaps.json")).unwrap();
        delete_part_files(&StdAudioFs, &paths, PROFILE, &row).unwrap();
        assert_eq!(
            std::fs::read_dir(root.join(PROFILE).join("n1"))
                .unwrap()
                .count(),
            0
        );
        // Nothing left at all: still fine, and so is a profile folder that never existed.
        delete_part_files(&StdAudioFs, &paths, PROFILE, &row).unwrap();
        delete_part_files(
            &StdAudioFs,
            &paths,
            "fedcba9876543210fedcba9876543210",
            &row,
        )
        .unwrap();
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn an_unsafe_row_path_is_refused_and_nothing_outside_is_touched() {
        let root = temp_dir("files-unsafe");
        let paths = AudioPaths::new(root.join("note-audio"));
        std::fs::create_dir_all(root.join("note-audio").join(PROFILE)).unwrap();
        let outside = root.join("secret.ogg");
        std::fs::write(&outside, b"keep").unwrap();
        for rel in [
            "../../secret.ogg",
            "/etc/passwd",
            "a/../../x",
            "",
            "a\\b",
            "C:/x",
            "a//b",
        ] {
            assert!(resolve_existing(&paths, PROFILE, rel).is_err(), "{rel:?}");
        }
        let mut row = part_row("n1", 0);
        row.rel_path = "../../secret.ogg".to_string();
        assert!(delete_part_files(&StdAudioFs, &paths, PROFILE, &row).is_err());
        assert!(outside.exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_file_or_folder_is_refused_and_its_target_survives() {
        use std::os::unix::fs::symlink;
        let root = temp_dir("files-symlink");
        let paths = AudioPaths::new(root.join("note-audio"));
        let profile = root.join("note-audio").join(PROFILE);
        std::fs::create_dir_all(profile.join("n1")).unwrap();
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("part-0.ogg"), b"keep").unwrap();
        // The file itself is a link to a file outside.
        symlink(outside.join("part-0.ogg"), profile.join("n1/part-0.ogg")).unwrap();
        assert!(resolve_existing(&paths, PROFILE, "n1/part-0.ogg").is_err());
        // A folder on the way is a link to a folder outside.
        symlink(&outside, profile.join("n2")).unwrap();
        assert!(resolve_existing(&paths, PROFILE, "n2/part-0.ogg").is_err());
        let mut row = part_row("n2", 0);
        row.rel_path = "n2/part-0.ogg".to_string();
        assert!(delete_part_files(&StdAudioFs, &paths, PROFILE, &row).is_err());
        assert_eq!(std::fs::read(outside.join("part-0.ogg")).unwrap(), b"keep");
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn removing_a_profile_folder_deletes_it_and_refuses_a_bad_key() {
        let root = temp_dir("files-profile");
        let paths = AudioPaths::new(root.join("note-audio"));
        let other = "fedcba9876543210fedcba9876543210";
        for stem in [PROFILE, other] {
            let dir = root.join("note-audio").join(stem).join("n1");
            std::fs::create_dir_all(&dir).unwrap();
            std::fs::write(dir.join("part-0.ogg"), b"x").unwrap();
        }
        remove_profile_dir(&paths, PROFILE).unwrap();
        assert!(!root.join("note-audio").join(PROFILE).exists());
        assert!(root.join("note-audio").join(other).exists());
        remove_profile_dir(&paths, PROFILE).unwrap();
        let outside = root.join("secret");
        std::fs::create_dir_all(&outside).unwrap();
        for key in ["..", "../secret", "", "a/b"] {
            assert!(remove_profile_dir(&paths, key).is_err(), "{key:?}");
        }
        assert!(outside.exists() && root.join("note-audio").exists());
        let _ = std::fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn a_symlinked_profile_folder_is_unlinked_not_followed() {
        let root = temp_dir("files-profile-link");
        let paths = AudioPaths::new(root.join("note-audio"));
        std::fs::create_dir_all(root.join("note-audio")).unwrap();
        let outside = root.join("outside");
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("keep.ogg"), b"keep").unwrap();
        std::os::unix::fs::symlink(&outside, root.join("note-audio").join(PROFILE)).unwrap();
        remove_profile_dir(&paths, PROFILE).unwrap();
        assert!(std::fs::symlink_metadata(root.join("note-audio").join(PROFILE)).is_err());
        assert_eq!(std::fs::read(outside.join("keep.ogg")).unwrap(), b"keep");
        let _ = std::fs::remove_dir_all(root);
    }
}
