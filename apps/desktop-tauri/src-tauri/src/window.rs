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
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_specta::Event;

pub const MAIN_WINDOW: &str = "main";

/// How long a parked or emitted open-note request stays valid from its creation.
const OPEN_NOTE_TTL_MS: f64 = 30_000.0;

/// Emitted by the macOS `Close Tab` menu item (`Cmd+W`). The renderer closes the
/// active tab, or hides the window when it was the last one.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct CloseTabRequested;

/// Ask the renderer to show the main window and open this note. `request_id` identifies
/// one request across its event and its parked inbox copy; `expires_at_ms` is fixed at
/// creation so the Rust inbox and the renderer bus share one deadline.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct OpenNoteRequested {
    pub request_id: f64,
    pub note_id: String,
    pub profile_key: String,
    pub expires_at_ms: f64,
}

#[derive(Default)]
struct InboxInner {
    next_id: u64,
    pending: Option<OpenNoteRequested>,
}

/// The last open-note request. It stays parked until acknowledged by its own id, so a
/// tray click before the renderer subscribed is not lost and an old acknowledgement can
/// never clear a newer request.
#[derive(Default)]
pub struct OpenNoteInbox {
    inner: Mutex<InboxInner>,
}

fn unix_ms() -> f64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as f64)
        .unwrap_or(0.0)
}

impl OpenNoteInbox {
    fn park(&self, note_id: &str, profile_key: &str, now_ms: f64) -> OpenNoteRequested {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        inner.next_id += 1;
        let request = OpenNoteRequested {
            request_id: inner.next_id as f64,
            note_id: note_id.to_owned(),
            profile_key: profile_key.to_owned(),
            expires_at_ms: now_ms + OPEN_NOTE_TTL_MS,
        };
        inner.pending = Some(request.clone());
        request
    }

    fn peek(&self, now_ms: f64) -> Option<OpenNoteRequested> {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if inner
            .pending
            .as_ref()
            .is_some_and(|pending| now_ms >= pending.expires_at_ms)
        {
            inner.pending = None;
        }
        inner.pending.clone()
    }

    fn acknowledge(&self, request_id: f64) -> bool {
        let mut inner = self.inner.lock().unwrap_or_else(|error| error.into_inner());
        if inner
            .pending
            .as_ref()
            .is_some_and(|pending| pending.request_id == request_id)
        {
            inner.pending = None;
            true
        } else {
            false
        }
    }
}

/// Returns the parked open-note request, if any, without consuming it. The renderer
/// acknowledges the exact request id after delivering it.
#[tauri::command]
#[specta::specta]
pub fn open_note_peek_pending(inbox: State<'_, OpenNoteInbox>) -> Option<OpenNoteRequested> {
    inbox.peek(unix_ms())
}

/// Clears the parked open-note request only when its id is still the current one.
#[tauri::command]
#[specta::specta]
pub fn open_note_ack_pending(inbox: State<'_, OpenNoteInbox>, request_id: f64) -> bool {
    inbox.acknowledge(request_id)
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

/// Show and focus the main window and ask the renderer to open `note_id` of the recording
/// running in `profile_key`. The request is parked in [`OpenNoteInbox`] before it is
/// emitted so a renderer that has not subscribed yet still receives it.
pub fn open_note_in_main_window(app: &AppHandle, note_id: &str, profile_key: &str) {
    if note_id.is_empty() || profile_key.is_empty() {
        eprintln!("refusing to open a recording note without a note id and profile key");
        return;
    }
    let now = unix_ms();
    let request = match app.try_state::<OpenNoteInbox>() {
        Some(inbox) => inbox.park(note_id, profile_key, now),
        None => OpenNoteRequested {
            request_id: 0.0,
            note_id: note_id.to_owned(),
            profile_key: profile_key.to_owned(),
            expires_at_ms: now + OPEN_NOTE_TTL_MS,
        },
    };
    crate::tray::show_main_window(app);
    if let Err(error) = request.emit(app) {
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
    fn open_note_requested_serializes_its_profile_and_expiry() {
        let value = serde_json::to_value(OpenNoteRequested {
            request_id: 7.0,
            note_id: "note-1".into(),
            profile_key: "profile-1".into(),
            expires_at_ms: 1_800_000_000_000.0,
        })
        .expect("serializes");
        assert_eq!(
            value,
            serde_json::json!({
                "requestId": 7.0,
                "noteId": "note-1",
                "profileKey": "profile-1",
                "expiresAtMs": 1_800_000_000_000.0,
            })
        );
    }

    #[test]
    fn the_inbox_parks_the_latest_note_and_an_old_ack_never_clears_a_newer_request() {
        let inbox = OpenNoteInbox::default();
        let first = inbox.park("n1", "profile-1", 1_000.0);
        let second = inbox.park("n2", "profile-2", 2_000.0);
        assert_ne!(first.request_id, second.request_id);
        assert_eq!(inbox.peek(2_001.0).as_ref(), Some(&second));
        assert!(!inbox.acknowledge(first.request_id));
        assert_eq!(inbox.peek(2_001.0).as_ref(), Some(&second));
        assert!(inbox.acknowledge(second.request_id));
        assert_eq!(inbox.peek(2_001.0), None);
    }

    #[test]
    fn the_inbox_keeps_the_original_expiry_and_drops_expired_requests() {
        let inbox = OpenNoteInbox::default();
        let request = inbox.park("n1", "profile-1", 1_000.0);
        assert_eq!(request.expires_at_ms, 31_000.0);
        assert_eq!(inbox.peek(30_999.0).as_ref(), Some(&request));
        assert_eq!(inbox.peek(31_000.0), None);
        assert!(!inbox.acknowledge(request.request_id));
    }
}
