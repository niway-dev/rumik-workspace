//! The macOS application menu.
//!
//! Tauri's default menu binds `Cmd+W` to the predefined "close window" item,
//! which hides the window and so would close the whole window instead of a tab.
//! Replacing that one item means rebuilding the standard menu: macOS routes
//! `Cmd+C/V/X/A/Z` through the Edit menu, so it must keep those items or
//! clipboard and undo stop working in every text field.
//!
//! `Close Tab` (`Cmd+W`) emits [`CloseTabRequested`](crate::window::CloseTabRequested)
//! to the renderer, which owns the tabs. Windows and Linux have no app menu: the
//! webview handles `Ctrl+W` itself.
//!
//! `Check for Updates…` sits under the app's name, where macOS apps put it. The other systems find
//! it in Settings.

use tauri::menu::{Menu, MenuItemBuilder, SubmenuBuilder, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Wry};

use crate::error::Result;
use crate::settings::Locale;
use crate::tray::translate;
use crate::{updater, window};

const CLOSE_TAB_ID: &str = "close-tab";
const CHECK_FOR_UPDATES_ID: &str = "check-for-updates";

fn build(app: &AppHandle, locale: Locale) -> Result<Menu<Wry>> {
    let t = |key: &str| translate(locale, key);

    let check_for_updates =
        MenuItemBuilder::with_id(CHECK_FOR_UPDATES_ID, t("menu.checkForUpdates")).build(app)?;
    // macOS shows the first submenu under the app's name whatever its title is.
    let application = SubmenuBuilder::new(app, t("common.appName"))
        .about(None)
        .item(&check_for_updates)
        .separator()
        .services()
        .separator()
        .hide()
        .hide_others()
        .show_all()
        .separator()
        .quit()
        .build()?;

    let close_tab = MenuItemBuilder::with_id(CLOSE_TAB_ID, t("menu.closeTab"))
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let file = SubmenuBuilder::new(app, t("menu.file"))
        .item(&close_tab)
        .build()?;

    let edit = SubmenuBuilder::new(app, t("menu.edit"))
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let view = SubmenuBuilder::new(app, t("menu.view"))
        .fullscreen()
        .build()?;

    // No "close window" here either: it would take `Cmd+W` back from `Close Tab`.
    // Tauri registers the submenu with this id as macOS's Window menu when it installs the menu,
    // which has to happen after the menu is set, not while it is built.
    let window = SubmenuBuilder::with_id(app, WINDOW_SUBMENU_ID, t("menu.window"))
        .minimize()
        .maximize()
        .build()?;

    Ok(Menu::with_items(
        app,
        &[&application, &file, &edit, &view, &window],
    )?)
}

/// Install the menu and route its events. Called once from `setup`.
pub fn install(app: &AppHandle, locale: Locale) -> Result<()> {
    app.set_menu(build(app, locale)?)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        CLOSE_TAB_ID => window::request_close_tab(app),
        CHECK_FOR_UPDATES_ID => updater::check_from_menu(app),
        _ => {}
    });
    Ok(())
}

/// Rebuild the menu for a new locale — called on every settings change.
pub fn refresh(app: &AppHandle, locale: Locale) -> Result<()> {
    app.set_menu(build(app, locale)?)?;
    Ok(())
}
