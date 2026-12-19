//! Customizable global shortcuts for Quick Notes, and the `rumik://notes/*` links behind them.
//!
//! Three actions (new note, toggle dictation, open Notes) each have an optional key combination
//! persisted in `shortcuts.json` beside `ade.json` and `mirror.json`, so [`AppSettings`] stays
//! `Copy`. This module owns the whole lifecycle in Rust, so the webview is granted no raw shortcut
//! permission (`capabilities/default.json` lists none):
//!
//! - **Defaults per OS**, at most three keys each, that avoid the macOS Look Up, Dock and
//!   screenshot chords, Show Desktop on KDE, Xfce and Cinnamon, and the in-app New Issue key
//!   (`Ctrl+N`) of Linux and Windows.
//! - **A press is a deep link.** The handler builds the action's `rumik://notes/<action>` URL and
//!   hands it to [`deep_link::handle_urls`], the same relay a browser or `xdg-open` uses. One path
//!   serves the shortcut, the Wayland fallback and a cold launch, and the renderer owns the only
//!   parser (`src/lib/deep-link.ts`).
//! - **Registration never fails startup.** A combination the OS refuses, a duplicate, a malformed
//!   hand edit or a session without X11 turns into a per-action status the Settings card shows,
//!   next to a copyable `xdg-open rumik://notes/new` for the compositor's own keyboard settings.
//!   The global-shortcut plugin is added at runtime for the same reason: its setup returns an
//!   error that, as a builder plugin, would abort the launch.

use std::path::{Path, PathBuf};
use std::str::FromStr;
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_global_shortcut::{
    GlobalShortcutExt, Modifiers, Shortcut, ShortcutState as KeyState,
};

use crate::deep_link;

/// Longest accelerator accepted: `Ctrl+Alt+Shift+Cmd+NumpadMultiply` is 35 bytes.
const MAX_ACCELERATOR_BYTES: usize = 64;

/// What a shortcut does. The wire name (`newNote`, …) is also the key in `shortcuts.json`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutAction {
    NewNote,
    ToggleRecord,
    OpenNotes,
}

impl ShortcutAction {
    pub const ALL: [ShortcutAction; 3] = [
        ShortcutAction::NewNote,
        ShortcutAction::ToggleRecord,
        ShortcutAction::OpenNotes,
    ];

    /// The `rumik://` link the renderer parses (`parseDeepLink`). A shortcut press and the
    /// Wayland fallback command both go through it.
    pub fn deep_link_url(self) -> &'static str {
        match self {
            ShortcutAction::NewNote => "rumik://notes/new",
            ShortcutAction::ToggleRecord => "rumik://notes/record",
            ShortcutAction::OpenNotes => "rumik://notes/open",
        }
    }

    fn key(self) -> &'static str {
        match self {
            ShortcutAction::NewNote => "newNote",
            ShortcutAction::ToggleRecord => "toggleRecord",
            ShortcutAction::OpenNotes => "openNotes",
        }
    }
}

/// Which family of defaults and modifier names applies.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Platform {
    Mac,
    Other,
}

impl Platform {
    pub fn current() -> Self {
        if cfg!(target_os = "macos") {
            Platform::Mac
        } else {
            Platform::Other
        }
    }
}

/// One optional key combination per action. `None` is "unassigned", which is a choice the member
/// can make, not a missing value.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Bindings {
    new_note: Option<String>,
    toggle_record: Option<String>,
    open_notes: Option<String>,
}

impl Bindings {
    pub fn get(&self, action: ShortcutAction) -> Option<&str> {
        match action {
            ShortcutAction::NewNote => self.new_note.as_deref(),
            ShortcutAction::ToggleRecord => self.toggle_record.as_deref(),
            ShortcutAction::OpenNotes => self.open_notes.as_deref(),
        }
    }

    fn set(&mut self, action: ShortcutAction, value: Option<String>) {
        match action {
            ShortcutAction::NewNote => self.new_note = value,
            ShortcutAction::ToggleRecord => self.toggle_record = value,
            ShortcutAction::OpenNotes => self.open_notes = value,
        }
    }

    /// The per-OS defaults, at most three keys each and clear of OS chords: `Cmd+Ctrl+N` /
    /// `Ctrl+Alt+D` (Ctrl+Option+D) on macOS, where `Cmd+Ctrl+D` is Look Up in Dictionary and
    /// `Cmd+Option+D` hides the Dock; `Ctrl+Alt+N` / `Alt+Shift+D` elsewhere, where `Ctrl+Alt+D` is
    /// Show Desktop on KDE, Xfce and Cinnamon and `Ctrl+N` is the in-app New Issue key. Open Notes
    /// has none: it is reachable from the sidebar and the deep link. A saved `shortcuts.json` keeps
    /// its own values; only a missing field, a new install and Reset use these.
    pub fn defaults(platform: Platform) -> Self {
        let (new_note, toggle_record) = match platform {
            Platform::Mac => ("Cmd+Ctrl+N", "Ctrl+Alt+D"),
            Platform::Other => ("Ctrl+Alt+N", "Alt+Shift+D"),
        };
        Self {
            new_note: Some(new_note.to_string()),
            toggle_record: Some(toggle_record.to_string()),
            open_notes: None,
        }
    }

    /// A missing, corrupt or hand-edited file must not stop the app from launching: fall back
    /// per field. A missing field is the default; `null` is "unassigned"; anything else that is
    /// not a string is the default. A string that is not a valid key combination is kept as
    /// written, so the Settings card can show it as invalid instead of silently replacing it.
    fn parse(text: &str, platform: Platform) -> Self {
        let defaults = Self::defaults(platform);
        let Ok(value) = serde_json::from_str::<serde_json::Value>(text) else {
            return defaults;
        };
        let mut bindings = defaults.clone();
        for action in ShortcutAction::ALL {
            match &value[action.key()] {
                serde_json::Value::Null if value.get(action.key()).is_some() => {
                    bindings.set(action, None);
                }
                serde_json::Value::String(raw) => {
                    let trimmed = raw.trim();
                    bindings.set(action, (!trimmed.is_empty()).then(|| trimmed.to_string()));
                }
                _ => {}
            }
        }
        bindings
    }

    fn to_json(&self) -> serde_json::Value {
        let mut map = serde_json::Map::new();
        for action in ShortcutAction::ALL {
            map.insert(
                action.key().to_string(),
                match self.get(action) {
                    Some(raw) => serde_json::Value::String(raw.to_string()),
                    None => serde_json::Value::Null,
                },
            );
        }
        serde_json::Value::Object(map)
    }
}

fn read_bindings(path: &Path, platform: Platform) -> Bindings {
    match std::fs::read_to_string(path) {
        Ok(text) => Bindings::parse(&text, platform),
        Err(_) => Bindings::defaults(platform),
    }
}

/// Write-then-rename: a crash mid-write leaves the previous file intact.
fn write_bindings(path: &Path, bindings: &Bindings) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = format!(
        "{}\n",
        serde_json::to_string_pretty(&bindings.to_json()).map_err(std::io::Error::other)?
    );
    {
        use std::io::Write;
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.sync_all()?;
    }
    std::fs::rename(tmp, path)
}

/// Parses `raw` and writes it in the one form stored and shown: modifiers in the order
/// `Ctrl+Alt+Shift+Super` (`Cmd+Ctrl+Alt+Shift` on macOS), then the key (`N`, `5`, `F5`, `ArrowUp`, …).
/// Accepts any spelling the plugin parser does (`ctrl+alt+KeyN`, `CmdOrCtrl+n`).
///
/// A combination needs Ctrl, Alt or Cmd/Super: a bare key or Shift plus a letter would take
/// ordinary typing away from every other app.
pub fn canonical(raw: &str, platform: Platform) -> Result<(String, Shortcut), String> {
    if raw.len() > MAX_ACCELERATOR_BYTES {
        return Err("That is not a valid key combination.".to_string());
    }
    let shortcut =
        Shortcut::from_str(raw).map_err(|_| "That is not a valid key combination.".to_string())?;
    let mods = shortcut.mods;
    if !mods.intersects(Modifiers::CONTROL | Modifiers::ALT | Modifiers::SUPER) {
        return Err("Use Ctrl, Alt or Cmd with a key.".to_string());
    }
    let super_name = match platform {
        Platform::Mac => "Cmd",
        Platform::Other => "Super",
    };
    let wanted = [
        (Modifiers::CONTROL, "Ctrl"),
        (Modifiers::ALT, "Alt"),
        (Modifiers::SHIFT, "Shift"),
        (Modifiers::SUPER, super_name),
    ];
    let mut parts: Vec<String> = wanted
        .into_iter()
        .filter(|(modifier, _)| mods.contains(*modifier))
        .map(|(_, name)| name.to_string())
        .collect();
    // macOS menus list Cmd first; the same order is what the defaults are written in.
    if platform == Platform::Mac {
        if let Some(position) = parts.iter().position(|part| part == "Cmd") {
            let cmd = parts.remove(position);
            parts.insert(0, cmd);
        }
    }
    let key = format!("{:?}", shortcut.key);
    let key = key
        .strip_prefix("Key")
        .filter(|rest| rest.len() == 1)
        .or_else(|| key.strip_prefix("Digit").filter(|rest| rest.len() == 1))
        .map(str::to_string)
        .unwrap_or(key);
    parts.push(key);
    Ok((parts.join("+"), shortcut))
}

/// Whether the session is Wayland, from `XDG_SESSION_TYPE`, or from `WAYLAND_DISPLAY` when the
/// session type is unset or `tty` (a launch from a terminal or a service). Global shortcuts go
/// through X11, which a Wayland compositor does not deliver to other apps (an XWayland grab fires
/// only while an X11 window has focus), so Wayland gets no registration and the link fallback.
pub fn is_wayland_session(session_type: Option<&str>, wayland_display: Option<&str>) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    let session = session_type.map(|value| value.trim().to_ascii_lowercase());
    match session.as_deref() {
        Some("wayland") => true,
        None | Some("") | Some("tty") => wayland_display.is_some_and(|d| !d.trim().is_empty()),
        Some(_) => false,
    }
}

/// What happened when the combination was registered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ShortcutRegistration {
    /// Registered with the OS.
    Active,
    /// The member cleared it.
    Unassigned,
    /// The stored text is not a usable key combination (a hand edit).
    Invalid,
    /// Another action holds the same combination.
    Duplicate,
    /// The OS or another app refused it.
    Conflict,
    /// This session has no global shortcuts (the plugin failed to start).
    Unavailable,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutEntry {
    pub action: ShortcutAction,
    /// Canonical when valid; the text as written when [`ShortcutRegistration::Invalid`].
    pub accelerator: Option<String>,
    pub default_accelerator: Option<String>,
    pub state: ShortcutRegistration,
    /// The OS error or the reason, for a tooltip. English; the card's own copy is localized.
    pub detail: Option<String>,
    /// The `rumik://notes/*` link that does the same thing without a shortcut.
    pub deep_link: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutsReport {
    pub entries: Vec<ShortcutEntry>,
    pub wayland: bool,
    /// Wayland, or any combination the OS would not take: the card then offers the
    /// `xdg-open rumik://notes/*` commands to bind in the desktop's own keyboard settings.
    pub fallback_recommended: bool,
}

/// Why a [`HotkeyBackend`] refused.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BackendError {
    /// Global shortcuts do not run in this session at all.
    Unavailable(String),
    /// This combination was refused (taken by the OS or another app).
    Rejected(String),
}

/// The OS side of registration, so the rest is testable without a window system.
pub trait HotkeyBackend: Send + Sync {
    fn unregister_all(&self) -> Result<(), BackendError>;
    fn register(&self, action: ShortcutAction, shortcut: Shortcut) -> Result<(), BackendError>;
}

struct Inner {
    /// Set by [`ShortcutService::pause`]; any registration pass clears it.
    paused: bool,
    bindings: Bindings,
    entries: Vec<ShortcutEntry>,
}

/// The persisted bindings, their registration and the status of each. Managed by Tauri.
pub struct ShortcutService {
    path: PathBuf,
    platform: Platform,
    wayland: bool,
    backend: Box<dyn HotkeyBackend>,
    inner: Mutex<Inner>,
}

impl ShortcutService {
    /// Loads `path` and registers what it holds. Never fails: every refusal is a status.
    pub fn new(
        path: PathBuf,
        platform: Platform,
        wayland: bool,
        backend: Box<dyn HotkeyBackend>,
    ) -> Self {
        let bindings = read_bindings(&path, platform);
        let service = Self {
            path,
            platform,
            wayland,
            backend,
            inner: Mutex::new(Inner {
                paused: false,
                bindings,
                entries: Vec::new(),
            }),
        };
        {
            let mut inner = service.lock();
            service.apply(&mut inner);
        }
        service
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The report. A pause that was never resumed (the window hid or the page reloaded while
    /// Settings was recording) is ended here, so asking again always leaves the shortcuts registered.
    pub fn report(&self) -> ShortcutsReport {
        let mut inner = self.lock();
        if inner.paused {
            self.apply(&mut inner);
        }
        self.build_report(&inner)
    }

    fn build_report(&self, inner: &Inner) -> ShortcutsReport {
        let fallback_recommended = self.wayland
            || inner.entries.iter().any(|entry| {
                matches!(
                    entry.state,
                    ShortcutRegistration::Conflict | ShortcutRegistration::Unavailable
                )
            });
        ShortcutsReport {
            entries: inner.entries.clone(),
            wayland: self.wayland,
            fallback_recommended,
        }
    }

    /// Sets (or, with `None`, clears) one action's combination, registers everything again and
    /// reports. Refuses a combination that is malformed or already held by another action before
    /// anything is written; one the OS refuses is saved and shown as a conflict, because it may
    /// well free up later.
    pub fn set(
        &self,
        action: ShortcutAction,
        accelerator: Option<&str>,
    ) -> Result<ShortcutsReport, String> {
        let mut inner = self.lock();
        let mut next = inner.bindings.clone();
        match accelerator.map(str::trim).filter(|raw| !raw.is_empty()) {
            None => next.set(action, None),
            Some(raw) => {
                let (text, shortcut) = canonical(raw, self.platform)?;
                for other in ShortcutAction::ALL.into_iter().filter(|a| *a != action) {
                    let holds = next
                        .get(other)
                        .and_then(|value| canonical(value, self.platform).ok())
                        .is_some_and(|(_, held)| held.id() == shortcut.id());
                    if holds {
                        return Err(format!(
                            "{text} is already used by another Quick Notes shortcut."
                        ));
                    }
                }
                next.set(action, Some(text));
            }
        }
        write_bindings(&self.path, &next).map_err(|error| error.to_string())?;
        inner.bindings = next;
        self.apply(&mut inner);
        Ok(self.build_report(&inner))
    }

    /// Hands every combination back to the OS while the member is pressing keys to choose a new
    /// one: a registered combination would fire its action instead of reaching the card.
    pub fn pause(&self) {
        let mut inner = self.lock();
        inner.paused = true;
        if let Err(error) = self.backend.unregister_all() {
            eprintln!("failed to pause the global shortcuts: {error:?}");
        }
    }

    /// Ends a pause nobody resumed; does nothing when none is open.
    pub fn end_pause(&self) {
        let mut inner = self.lock();
        if inner.paused {
            self.apply(&mut inner);
        }
    }

    /// Registers everything again after [`Self::pause`] and reports.
    pub fn resume(&self) -> ShortcutsReport {
        let mut inner = self.lock();
        self.apply(&mut inner);
        self.build_report(&inner)
    }

    /// Puts the action back on its default for this OS.
    pub fn reset(&self, action: ShortcutAction) -> Result<ShortcutsReport, String> {
        let default = Bindings::defaults(self.platform)
            .get(action)
            .map(str::to_string);
        self.set(action, default.as_deref())
    }

    /// Drops every registration and makes them again from `inner.bindings`, recording the status
    /// of each action. A combination that fails does not stop the next one.
    fn apply(&self, inner: &mut Inner) {
        inner.paused = false;
        if let Err(error) = self.backend.unregister_all() {
            eprintln!("failed to clear the global shortcuts: {error:?}");
        }
        let defaults = Bindings::defaults(self.platform);
        let mut taken: Vec<(u32, ShortcutAction)> = Vec::new();
        let mut entries = Vec::with_capacity(ShortcutAction::ALL.len());
        for action in ShortcutAction::ALL {
            let mut entry = ShortcutEntry {
                action,
                accelerator: inner.bindings.get(action).map(str::to_string),
                default_accelerator: defaults.get(action).map(str::to_string),
                state: ShortcutRegistration::Unassigned,
                detail: None,
                deep_link: action.deep_link_url().to_string(),
            };
            if let Some(raw) = inner.bindings.get(action) {
                match canonical(raw, self.platform) {
                    Err(reason) => {
                        entry.state = ShortcutRegistration::Invalid;
                        entry.detail = Some(reason);
                    }
                    Ok((text, shortcut)) => {
                        entry.accelerator = Some(text);
                        if let Some((_, holder)) = taken.iter().find(|(id, _)| *id == shortcut.id())
                        {
                            entry.state = ShortcutRegistration::Duplicate;
                            entry.detail = Some(format!("Same combination as {:?}.", holder));
                        } else if self.wayland {
                            // Not registered: an X11 grab under Wayland fires only while an X11
                            // window has focus, so "active" would be a lie. The link fallback is
                            // the way to bind it.
                            taken.push((shortcut.id(), action));
                            entry.state = ShortcutRegistration::Unavailable;
                            entry.detail = Some(
                                "Wayland gives apps no global shortcuts; bind the rumik:// link in your desktop's keyboard settings."
                                    .to_string(),
                            );
                        } else {
                            taken.push((shortcut.id(), action));
                            match self.backend.register(action, shortcut) {
                                Ok(()) => entry.state = ShortcutRegistration::Active,
                                Err(BackendError::Rejected(reason)) => {
                                    entry.state = ShortcutRegistration::Conflict;
                                    entry.detail = Some(reason);
                                }
                                Err(BackendError::Unavailable(reason)) => {
                                    entry.state = ShortcutRegistration::Unavailable;
                                    entry.detail = Some(reason);
                                }
                            }
                        }
                    }
                }
            }
            entries.push(entry);
        }
        inner.entries = entries;
    }
}

/// The real backend: the Tauri global-shortcut plugin, when it started.
pub struct PluginBackend {
    app: AppHandle,
    /// `Err` holds why the plugin could not start (no X11 on the session, for example).
    plugin: Result<(), String>,
}

impl PluginBackend {
    /// Adds the plugin to the running app. A failure is kept, not returned, so the app starts
    /// and Settings can say global shortcuts are unavailable.
    pub fn start(app: &AppHandle) -> Self {
        let plugin = app
            .plugin(tauri_plugin_global_shortcut::Builder::new().build())
            .map_err(|error| error.to_string());
        if let Err(reason) = &plugin {
            eprintln!("global shortcuts are unavailable: {reason}");
        }
        Self {
            app: app.clone(),
            plugin,
        }
    }
}

impl HotkeyBackend for PluginBackend {
    fn unregister_all(&self) -> Result<(), BackendError> {
        if self.plugin.is_err() {
            return Ok(());
        }
        self.app
            .global_shortcut()
            .unregister_all()
            .map_err(|error| BackendError::Rejected(error.to_string()))
    }

    fn register(&self, action: ShortcutAction, shortcut: Shortcut) -> Result<(), BackendError> {
        if let Err(reason) = &self.plugin {
            return Err(BackendError::Unavailable(reason.clone()));
        }
        let url = action.deep_link_url();
        self.app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, _shortcut, event| {
                // Releasing the key is not a second press.
                if event.state == KeyState::Pressed {
                    deep_link::handle_urls(app, [url.to_string()]);
                }
            })
            .map_err(|error| BackendError::Rejected(error.to_string()))
    }
}

/// The key combinations, their status per action, and whether the session needs the
/// `xdg-open rumik://notes/*` fallback.
#[tauri::command]
#[specta::specta]
pub fn shortcuts_get(service: State<'_, ShortcutService>) -> ShortcutsReport {
    service.report()
}

/// Sets one combination, or clears it with `null`. Rejects a malformed or duplicate one.
#[tauri::command]
#[specta::specta]
pub fn shortcuts_set(
    service: State<'_, ShortcutService>,
    action: ShortcutAction,
    accelerator: Option<String>,
) -> Result<ShortcutsReport, String> {
    service.set(action, accelerator.as_deref())
}

/// Ends a pause left open by a window that lost focus or hid to the tray, whatever the webview
/// did or did not dispatch. A no-op before the service is managed or when nothing is paused.
pub fn end_pause(app: &AppHandle) {
    if let Some(service) = app.try_state::<ShortcutService>() {
        service.end_pause();
    }
}

/// Unregisters every combination while Settings records a new one.
#[tauri::command]
#[specta::specta]
pub fn shortcuts_pause(service: State<'_, ShortcutService>) {
    service.pause();
}

/// Registers the combinations again once recording ends.
#[tauri::command]
#[specta::specta]
pub fn shortcuts_resume(service: State<'_, ShortcutService>) -> ShortcutsReport {
    service.resume()
}

/// Puts one action back on its default combination.
#[tauri::command]
#[specta::specta]
pub fn shortcuts_reset(
    service: State<'_, ShortcutService>,
    action: ShortcutAction,
) -> Result<ShortcutsReport, String> {
    service.reset(action)
}

#[cfg(test)]
mod tests;
