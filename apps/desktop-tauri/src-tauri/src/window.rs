//! Window actions the webview and the native menu share: hiding the main window
//! to the tray, asking the renderer to close its active tab, and asking it to open
//! the note being recorded.
//!
//! This module is cross-platform on purpose. The `CloseTabRequested` and
//! `OpenNoteRequested` event types must exist everywhere so the generated
//! `src/bindings.ts` is the same on every machine; only the macOS menu
//! (`menu.rs`) ever emits `CloseTabRequested`, and the tray and floating widget
//! emit `OpenNoteRequested`.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

pub const MAIN_WINDOW: &str = "main";

/// Emitted by the macOS `Close Tab` menu item (`Cmd+W`). The renderer closes the
/// active tab, or hides the window when it was the last one.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct CloseTabRequested;

/// Ask the renderer to show the main window and open this note.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct OpenNoteRequested {
    pub note_id: String,
}

/// The last open-note request. It stays parked until the renderer drains it, so a
/// tray click before the webview subscribed cannot be lost. The renderer drains it
/// once on mount and clears it again after each delivered event.
#[derive(Default)]
pub struct OpenNoteInbox {
    pending: Mutex<Option<String>>,
}

/// Drains the parked open-note request, if any. Called once when the renderer
/// starts listening for `OpenNoteRequested`.
#[tauri::command]
#[specta::specta]
pub fn open_note_take_pending(inbox: State<'_, OpenNoteInbox>) -> Option<String> {
    inbox
        .pending
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .take()
}

/// `Cmd+W` is a menu item on macOS, so it fires even when the window is hidden to
/// the tray or another window has focus. It must only reach the renderer when the
/// member can see the window and is typing in it: closing a tab nobody can see
/// would lose it silently.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))] // only the macOS menu asks
pub fn should_request_close_tab(visible: bool, focused: bool) -> bool {
    visible && focused
}

/// Hide the main window to the tray, which stays alive. This is what the close
/// button does too; the renderer calls it when the last tab is closed.
#[tauri::command]
#[specta::specta]
pub fn hide_main_window(app: AppHandle) -> std::result::Result<(), String> {
    let window = app
        .get_webview_window(MAIN_WINDOW)
        .ok_or_else(|| format!("window `{MAIN_WINDOW}` does not exist"))?;
    let hidden = window.hide().map_err(|error| error.to_string());
    crate::shortcuts::end_pause(&app);
    hidden
}

/// Tell the renderer the member asked to close the active tab, if they can see
/// and are using the window.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
pub fn request_close_tab(app: &AppHandle) {
    let Some(window) = app.get_webview_window(MAIN_WINDOW) else {
        return;
    };
    let visible = window.is_visible().unwrap_or(false);
    let focused = window.is_focused().unwrap_or(false);
    if !should_request_close_tab(visible, focused) {
        return;
    }
    if let Err(error) = CloseTabRequested.emit(app) {
        eprintln!("failed to request closing the active tab: {error}");
    }
}

/// Show and focus the main window and ask the renderer to open `note_id`. The
/// request is parked in [`OpenNoteInbox`] before it is emitted so a renderer that
/// has not subscribed yet still receives it.
pub fn open_note_in_main_window(app: &AppHandle, note_id: &str) {
    if note_id.is_empty() {
        eprintln!("refusing to open a recording note with an empty id");
        return;
    }
    if let Some(inbox) = app.try_state::<OpenNoteInbox>() {
        *inbox
            .pending
            .lock()
            .unwrap_or_else(|error| error.into_inner()) = Some(note_id.to_owned());
    }
    crate::tray::show_main_window(app);
    if let Err(error) = (OpenNoteRequested {
        note_id: note_id.to_owned(),
    })
    .emit(app)
    {
        eprintln!("failed to request opening note {note_id}: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn closes_a_tab_only_for_a_visible_focused_window() {
        assert!(should_request_close_tab(true, true));
        assert!(!should_request_close_tab(false, true));
        assert!(!should_request_close_tab(true, false));
        assert!(!should_request_close_tab(false, false));
    }

    #[test]
    fn open_note_requested_serializes_the_note_id_as_camel_case() {
        let value = serde_json::to_value(OpenNoteRequested {
            note_id: "note-1".into(),
        })
        .expect("serializes");
        assert_eq!(value, serde_json::json!({ "noteId": "note-1" }));
    }

    #[test]
    fn the_inbox_parks_the_latest_note_until_drained() {
        let inbox = OpenNoteInbox::default();
        *inbox.pending.lock().unwrap() = Some("n1".into());
        *inbox.pending.lock().unwrap() = Some("n2".into());
        assert_eq!(
            inbox
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take(),
            Some("n2".into())
        );
        assert_eq!(
            inbox
                .pending
                .lock()
                .unwrap_or_else(|error| error.into_inner())
                .take(),
            None
        );
    }
}
