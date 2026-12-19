//! Window actions the webview and the native menu share: hiding the main window
//! to the tray, and asking the renderer to close its active tab.
//!
//! This module is cross-platform on purpose. The `CloseTabRequested` event type
//! must exist everywhere so the generated `src/bindings.ts` is the same on every
//! machine; only the macOS menu (`menu.rs`) ever emits it.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager};
use tauri_specta::Event;

pub const MAIN_WINDOW: &str = "main";

/// Emitted by the macOS `Close Tab` menu item (`Cmd+W`). The renderer closes the
/// active tab, or hides the window when it was the last one.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct CloseTabRequested;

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
}
