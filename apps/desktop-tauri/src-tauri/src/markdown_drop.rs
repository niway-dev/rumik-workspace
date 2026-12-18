//! Native file drop for the `.md` import.
//!
//! With Tauri's default drag-drop handling the webview never sees a dropped `File`: the OS hands
//! the paths to the window. Rust reads the files here and emits one typed event with their names
//! and text, so the renderer feeds them to the same dropzone the file picker uses. No path ever
//! reaches the renderer and no command takes one, so the webview cannot ask for an arbitrary file:
//! it only receives what the member dropped, and only Markdown files are read.

use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, DragDropEvent, Manager, Window};
use tauri_specta::Event;

use crate::window::MAIN_WINDOW;

/// The renderer's import limit (`MAX_IMPORT_BYTES` of `@rumik/markdown`). A bigger file is never
/// read whole: it reaches the renderer as a string just over the limit, which it reports as too
/// large, so a drop of 21 files is at most about 10 MiB of IPC payload.
pub const IMPORT_LIMIT_BYTES: usize = 512 * 1024;
/// Markdown files read from one drop: one more than the dialog accepts (20), so the dialog can name
/// the one it skips. Further files are ignored.
pub const MAX_FILES: usize = 21;
/// Paths looked at in one drop, so a huge selection of non-Markdown files stays cheap.
pub const MAX_PATHS: usize = 200;

/// Whether the dialog is open and wants the drop. The renderer arms it while the import dialog is
/// open, so a file dropped anywhere else in the window is never read.
static ARMED: AtomicBool = AtomicBool::new(false);

/// Arms or disarms the file drop. Takes no path: it only says whether a drop is wanted.
#[tauri::command]
#[specta::specta]
pub fn markdown_drop_arm(armed: bool) {
    ARMED.store(armed, Ordering::Relaxed);
}

/// One dropped file. A file that is not Markdown has an empty `text` and was never opened.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
pub struct DroppedFile {
    pub name: String,
    pub text: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum DropPhase {
    /// Files entered the window.
    Hover,
    /// They left without dropping.
    Leave,
    /// They were dropped; `files` and the position are set.
    Drop,
}

/// Emitted for every drag over the main window. `x` and `y` are physical pixels from the window's
/// top left, as the OS reports them; the renderer converts them to CSS pixels to hit-test its
/// dropzone.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownDrop {
    pub phase: DropPhase,
    pub files: Vec<DroppedFile>,
    pub x: f64,
    pub y: f64,
}

/// Whether the path names a Markdown file by its extension (any case).
pub fn is_markdown_path(path: &Path) -> bool {
    path.extension()
        .and_then(|extension| extension.to_str())
        .is_some_and(|extension| {
            matches!(
                extension.to_ascii_lowercase().as_str(),
                "md" | "markdown" | "mdown" | "mkd"
            )
        })
}

/// Reads a dropped path. A directory, a symlink or an unreadable file is skipped (`None`; a symlink
/// is never followed, so a link named `x.md` cannot expose another file); a file that is not
/// Markdown is named but never opened. Text that is not valid UTF-8 reaches the renderer as one
/// replacement character, which it reports as unreadable, and a file over the import limit as a
/// string just over it (see [`IMPORT_LIMIT_BYTES`]).
pub fn read_dropped(path: &Path) -> Option<DroppedFile> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    let metadata = std::fs::symlink_metadata(path).ok()?;
    if !metadata.is_file() {
        return None;
    }
    if !is_markdown_path(path) {
        return Some(DroppedFile {
            name,
            text: String::new(),
        });
    }
    let mut bytes = Vec::new();
    File::open(path)
        .ok()?
        .take(IMPORT_LIMIT_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    let text = if bytes.len() > IMPORT_LIMIT_BYTES {
        " ".repeat(IMPORT_LIMIT_BYTES + 1)
    } else {
        String::from_utf8(bytes).unwrap_or_else(|_| "\u{fffd}".to_string())
    };
    Some(DroppedFile { name, text })
}

/// The files of one drop: at most [`MAX_FILES`] Markdown files (other files are only named) out of
/// the first [`MAX_PATHS`] paths.
pub fn read_drop<P: AsRef<Path>>(paths: &[P]) -> Vec<DroppedFile> {
    let mut markdown = 0;
    let mut files = Vec::new();
    for path in paths.iter().take(MAX_PATHS) {
        let path = path.as_ref();
        if is_markdown_path(path) {
            if markdown == MAX_FILES {
                continue;
            }
            markdown += 1;
        }
        if let Some(file) = read_dropped(path) {
            files.push(file);
        }
    }
    files
}

/// Window-event hook: turns the OS drag-drop events of the main window into [`MarkdownDrop`].
pub fn on_drag_drop(window: &Window, event: &DragDropEvent) {
    if window.label() != MAIN_WINDOW || !ARMED.load(Ordering::Relaxed) {
        return;
    }
    let app = window.app_handle().clone();
    match event {
        // `Over` fires on every mouse move; the dropzone only needs to know a drag is above it.
        DragDropEvent::Enter { position, .. } => {
            emit(&app, DropPhase::Hover, Vec::new(), position.x, position.y)
        }
        DragDropEvent::Over { .. } => {}
        DragDropEvent::Leave => emit(&app, DropPhase::Leave, Vec::new(), 0.0, 0.0),
        DragDropEvent::Drop { paths, position } => {
            let paths = paths.clone();
            let (x, y) = (position.x, position.y);
            // Reading up to 50 files must not block the window thread.
            tauri::async_runtime::spawn_blocking(move || {
                emit(&app, DropPhase::Drop, read_drop(&paths), x, y)
            });
        }
        _ => {}
    }
}

fn emit(app: &AppHandle, phase: DropPhase, files: Vec<DroppedFile>, x: f64, y: f64) {
    let event = MarkdownDrop { phase, files, x, y };
    if let Err(error) = event.emit(app) {
        eprintln!("failed to emit the markdown drop: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rumik-drop-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn recognizes_markdown_extensions_in_any_case() {
        for name in ["a.md", "a.MD", "a.markdown", "a.Mdown", "a.mkd", "dir/a.md"] {
            assert!(is_markdown_path(Path::new(name)), "{name}");
        }
        for name in ["a.txt", "a", "a.md.txt", ".md", "a.mdx"] {
            assert!(!is_markdown_path(Path::new(name)), "{name}");
        }
    }

    #[test]
    fn reads_a_markdown_file_and_names_a_non_markdown_one_without_opening_it() {
        let dir = temp_dir();
        fs::write(dir.join("spec.md"), "# Spec\n").unwrap();
        fs::write(dir.join("secret.txt"), "do not read").unwrap();
        let files = read_drop(&[dir.join("spec.md"), dir.join("secret.txt")]);
        assert_eq!(
            files,
            vec![
                DroppedFile {
                    name: "spec.md".into(),
                    text: "# Spec\n".into()
                },
                DroppedFile {
                    name: "secret.txt".into(),
                    text: String::new()
                },
            ]
        );
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn skips_directories_and_missing_paths() {
        let dir = temp_dir();
        fs::create_dir(dir.join("folder.md")).unwrap();
        let files = read_drop(&[dir.join("folder.md"), dir.join("missing.md")]);
        assert!(files.is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn reports_a_huge_file_as_just_over_the_limit_and_invalid_utf8_as_one_replacement() {
        let dir = temp_dir();
        fs::write(dir.join("big.md"), vec![b'a'; IMPORT_LIMIT_BYTES * 3]).unwrap();
        fs::write(dir.join("edge.md"), vec![b'a'; IMPORT_LIMIT_BYTES]).unwrap();
        fs::write(dir.join("bin.md"), [b'a', 0xff, b'b']).unwrap();
        let big = read_dropped(&dir.join("big.md")).unwrap();
        assert_eq!(big.text.len(), IMPORT_LIMIT_BYTES + 1);
        let edge = read_dropped(&dir.join("edge.md")).unwrap();
        assert_eq!(edge.text.len(), IMPORT_LIMIT_BYTES);
        let bin = read_dropped(&dir.join("bin.md")).unwrap();
        assert_eq!(bin.text, "\u{fffd}");
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn never_follows_a_symlink() {
        let dir = temp_dir();
        fs::write(dir.join("secret.txt"), "do not read").unwrap();
        std::os::unix::fs::symlink(dir.join("secret.txt"), dir.join("note.md")).unwrap();
        assert!(read_drop(&[dir.join("note.md")]).is_empty());
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn caps_the_markdown_files_of_one_drop_and_does_not_count_other_files() {
        let dir = temp_dir();
        let mut paths: Vec<PathBuf> = (0..MAX_FILES + 5)
            .map(|index| {
                let path = dir.join(format!("{index}.md"));
                fs::write(&path, "x").unwrap();
                path
            })
            .collect();
        for index in 0..30 {
            let path = dir.join(format!("{index}.txt"));
            fs::write(&path, "x").unwrap();
            paths.insert(0, path);
        }
        let files = read_drop(&paths);
        let markdown = files
            .iter()
            .filter(|file| file.name.ends_with(".md"))
            .count();
        assert_eq!(markdown, MAX_FILES);
        assert_eq!(files.len(), MAX_FILES + 30);
        fs::remove_dir_all(dir).unwrap();
    }
}
