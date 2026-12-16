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

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, DragDropEvent, Manager, Window};
use tauri_specta::Event;

use crate::window::MAIN_WINDOW;

/// A file larger than this is cut here. The renderer's import limit is 512 KiB, so a cut file is
/// still reported as too large rather than read whole.
pub const MAX_READ_BYTES: u64 = 1_048_576;
/// More files than this in one drop are ignored; the dialog says so for its own limit.
pub const MAX_FILES: usize = 50;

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

/// Reads a dropped path. A directory or an unreadable file is skipped (`None`); a file that is not
/// Markdown is named but never opened. Invalid UTF-8 is replaced, so a binary file renamed to `.md`
/// reaches the renderer as text its parser then rejects.
pub fn read_dropped(path: &Path) -> Option<DroppedFile> {
    let name = path.file_name()?.to_string_lossy().into_owned();
    if !path.is_file() {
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
        .take(MAX_READ_BYTES)
        .read_to_end(&mut bytes)
        .ok()?;
    Some(DroppedFile {
        name,
        text: String::from_utf8_lossy(&bytes).into_owned(),
    })
}

/// The files of one drop, at most [`MAX_FILES`].
pub fn read_drop<P: AsRef<Path>>(paths: &[P]) -> Vec<DroppedFile> {
    paths
        .iter()
        .filter_map(|path| read_dropped(path.as_ref()))
        .take(MAX_FILES)
        .collect()
}

/// Window-event hook: turns the OS drag-drop events of the main window into [`MarkdownDrop`].
pub fn on_drag_drop(window: &Window, event: &DragDropEvent) {
    if window.label() != MAIN_WINDOW {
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
    fn cuts_a_huge_file_and_replaces_invalid_utf8() {
        let dir = temp_dir();
        fs::write(
            dir.join("big.md"),
            vec![b'a'; (MAX_READ_BYTES as usize) + 10],
        )
        .unwrap();
        fs::write(dir.join("bin.md"), [b'a', 0xff, b'b']).unwrap();
        let big = read_dropped(&dir.join("big.md")).unwrap();
        assert_eq!(big.text.len() as u64, MAX_READ_BYTES);
        let bin = read_dropped(&dir.join("bin.md")).unwrap();
        assert_eq!(bin.text, "a\u{fffd}b");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn caps_the_files_of_one_drop() {
        let dir = temp_dir();
        let paths: Vec<PathBuf> = (0..MAX_FILES + 5)
            .map(|index| {
                let path = dir.join(format!("{index}.md"));
                fs::write(&path, "x").unwrap();
                path
            })
            .collect();
        assert_eq!(read_drop(&paths).len(), MAX_FILES);
        fs::remove_dir_all(dir).unwrap();
    }
}
