//! The recorder panel: a small undecorated window that opens under the tray item.
//!
//! The panel is a thin view. The main window owns the notes, the sync engine and the dictation
//! controller and stays alive while hidden; it pushes snapshots to the panel and validates the
//! panel's intents (`apps/desktop-tauri/src/features/recorder-panel`). This module only owns the
//! native side: loading the window hidden after the start, placing it on screen, and hiding it on
//! blur, Escape and a second click on the item.
//!
//! On macOS the window is a non-activating `NSPanel` (`recorder_panel_macos.rs`), so opening and
//! closing it never brings the main window forward.
//!
//! How it opens at once: "Opens at once" in docs/features/desktop-tauri.md.

use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder, WindowEvent,
};
use tauri_specta::Event;

#[cfg(target_os = "macos")]
#[path = "recorder_panel_macos.rs"]
mod macos;

pub const PANEL_WINDOW: &str = "recorder";
/// Logical width of the panel; the board draws it at 344px.
pub const PANEL_WIDTH: f64 = 344.0;
const INITIAL_HEIGHT: f64 = 260.0;
/// Space between the item and the panel, in logical pixels.
const GAP: f64 = 6.0;
/// Space kept between the panel and the edge of the work area, in logical pixels.
const MARGIN: f64 = 8.0;
/// How long after the start the panel is loaded, hidden, so the first click finds it ready.
const PREWARM_AFTER: Duration = Duration::from_secs(2);
/// If a panel that was not loaded yet has not reported a height by then, it is shown anyway.
const REVEAL_FALLBACK: Duration = Duration::from_millis(400);
/// A click on the item right after the panel lost focus is the click that took the focus away:
/// the panel is already closed by the blur and that same click must not open it again.
const BLUR_REOPEN_GUARD: Duration = Duration::from_millis(350);

/// Emitted whenever the panel starts opening or is hidden. The main window sends its snapshots
/// only while the panel is open, and sends one at once when it opens.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type, Event)]
#[serde(rename_all = "camelCase")]
pub struct RecorderPanelVisibility {
    pub visible: bool,
}

/// The app-level entries of the panel's footer, which only Rust can perform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum PanelAction {
    ShowWindow,
    Quit,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Rect {
    fn right(&self) -> f64 {
        self.x + self.width
    }

    fn bottom(&self) -> f64 {
        self.y + self.height
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub x: f64,
    pub y: f64,
    pub height: f64,
}

/// Places a `width` x `height` panel next to `anchor`, inside `area` (all physical pixels):
/// centred on the item, below it when the item is in the top half of the area (a menu bar) and
/// above it otherwise (a bottom taskbar), then clamped so no edge leaves the area. A panel taller
/// than the area is cut to fit.
pub fn place_panel(
    anchor: Rect,
    width: f64,
    height: f64,
    area: Rect,
    gap: f64,
    margin: f64,
) -> Placement {
    let height = height.min((area.height - 2.0 * margin).max(0.0));
    let min_x = area.x + margin;
    let max_x = (area.right() - margin - width).max(min_x);
    let x = (anchor.x + anchor.width / 2.0 - width / 2.0).clamp(min_x, max_x);
    let in_top_half = anchor.y + anchor.height / 2.0 < area.y + area.height / 2.0;
    let wanted_y = if in_top_half {
        anchor.bottom() + gap
    } else {
        anchor.y - gap - height
    };
    let min_y = area.y + margin;
    let max_y = (area.bottom() - margin - height).max(min_y);
    Placement {
        x,
        y: wanted_y.clamp(min_y, max_y),
        height,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Toggle {
    Show,
    Hide,
    Ignore,
}

/// What a click on the item does. `open` covers a panel that is visible or still opening;
/// `since_blur_hide` is the time since a blur last hid it.
pub fn decide_toggle(open: bool, since_blur_hide: Option<Duration>) -> Toggle {
    if open {
        Toggle::Hide
    } else if since_blur_hide.is_some_and(|elapsed| elapsed < BLUR_REOPEN_GUARD) {
        Toggle::Ignore
    } else {
        Toggle::Show
    }
}

/// Where the panel opens from.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Anchor {
    /// The item's rectangle, from the click event.
    Item(Rect),
    /// No item rectangle (the Linux menu entry): the pointer, or the top-right of the screen.
    Pointer,
}

#[derive(Default)]
struct Inner {
    visible: bool,
    /// Set while the window is created and waiting for the panel's first height.
    opening: Option<Anchor>,
    generation: u64,
    anchor: Option<Anchor>,
    height: f64,
    focused_once: bool,
    last_blur_hide: Option<Instant>,
}

#[derive(Default)]
pub struct PanelState {
    inner: Mutex<Inner>,
    /// Held while the window is looked up and created, so two quick opens never create it twice.
    /// Only the opening threads take it, never the main thread, which they wait for.
    creating: Mutex<()>,
}

impl Inner {
    /// Gives up the opening of `generation`; false when a later open or close replaced it.
    fn abandon(&mut self, generation: u64) -> bool {
        self.generation == generation && self.opening.take().is_some()
    }
}

fn lock(state: &PanelState) -> std::sync::MutexGuard<'_, Inner> {
    state
        .inner
        .lock()
        .unwrap_or_else(|error| error.into_inner())
}

/// The colour behind the panel's webview. The webview draws the panel itself, rounded corners and
/// border included, so nothing may be painted behind it: on macOS a clear colour (a `None` would
/// put back the opaque default window colour), elsewhere none, as the window is transparent.
pub fn background(_theme: Option<tauri::Theme>) -> Option<tauri::window::Color> {
    cfg!(target_os = "macos").then_some(tauri::window::Color(0, 0, 0, 0))
}

fn create_window(app: &AppHandle) -> tauri::Result<WebviewWindow> {
    let url = format!("index.html?window={PANEL_WINDOW}");
    let mut builder = WebviewWindowBuilder::new(app, PANEL_WINDOW, WebviewUrl::App(url.into()))
        .title("Rumik recorder")
        .inner_size(PANEL_WIDTH, INITIAL_HEIGHT)
        .decorations(false)
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .visible(false)
        .focused(false)
        .visible_on_all_workspaces(true)
        .shadow(cfg!(target_os = "macos"));
    #[cfg(not(target_os = "macos"))]
    {
        builder = builder.transparent(true);
    }
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .accept_first_mouse(true)
            .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled);
    }
    let window = builder.build()?;
    #[cfg(target_os = "macos")]
    macos::make_panel(&window);
    let theme = app
        .try_state::<crate::settings::SettingsStore>()
        .map(|settings| settings.get().theme);
    if let Some(theme) = theme {
        crate::settings::apply_theme(app, theme);
    }
    Ok(window)
}

fn panel_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(PANEL_WINDOW)
}

fn emit_visibility(app: &AppHandle, visible: bool) {
    if let Err(error) = (RecorderPanelVisibility { visible }).emit(app) {
        eprintln!("could not tell the app the recorder panel changed: {error}");
    }
}

fn item_rect(app: &AppHandle, rect: &tauri::Rect) -> Rect {
    let scale = app
        .primary_monitor()
        .ok()
        .flatten()
        .map_or(1.0, |monitor| monitor.scale_factor());
    let position = rect.position.to_physical::<f64>(scale);
    let size = rect.size.to_physical::<f64>(scale);
    Rect {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }
}

fn work_area_of(monitor: &tauri::Monitor) -> Rect {
    let area = monitor.work_area();
    Rect {
        x: f64::from(area.position.x),
        y: f64::from(area.position.y),
        width: f64::from(area.size.width),
        height: f64::from(area.size.height),
    }
}

/// The anchor rectangle, the monitor it is on and that monitor's work area.
fn resolve(app: &AppHandle, anchor: Anchor) -> Option<(Rect, f64, Rect)> {
    let point = match anchor {
        Anchor::Item(rect) => (rect.x + rect.width / 2.0, rect.y + rect.height / 2.0),
        Anchor::Pointer => app
            .cursor_position()
            .map(|cursor| (cursor.x, cursor.y))
            .ok()?,
    };
    let monitor = app
        .monitor_from_point(point.0, point.1)
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())?;
    let area = work_area_of(&monitor);
    let rect = match anchor {
        Anchor::Item(rect) => rect,
        Anchor::Pointer => Rect {
            x: point.0,
            y: point.1,
            width: 1.0,
            height: 1.0,
        },
    };
    Some((rect, monitor.scale_factor(), area))
}

/// Sizes and places the window for the stored anchor and height.
fn position(app: &AppHandle, window: &WebviewWindow, anchor: Anchor, height: f64) {
    let resolved = resolve(app, anchor).or_else(|| {
        let monitor = app.primary_monitor().ok().flatten()?;
        let area = work_area_of(&monitor);
        let corner = Rect {
            x: area.right() - 1.0,
            y: area.y,
            width: 1.0,
            height: 1.0,
        };
        Some((corner, monitor.scale_factor(), area))
    });
    let Some((rect, scale, area)) = resolved else {
        return;
    };
    let placement = place_panel(
        rect,
        PANEL_WIDTH * scale,
        height * scale,
        area,
        GAP * scale,
        MARGIN * scale,
    );
    let _ = window.set_size(PhysicalSize::new(
        (PANEL_WIDTH * scale).round() as u32,
        placement.height.round() as u32,
    ));
    let _ = window.set_position(PhysicalPosition::new(
        placement.x.round() as i32,
        placement.y.round() as i32,
    ));
}

fn reveal(app: &AppHandle, state: &PanelState, generation: u64) {
    let (anchor, height) = {
        let mut inner = lock(state);
        if inner.generation != generation {
            return;
        }
        let Some(anchor) = inner.opening.take() else {
            return;
        };
        inner.anchor = Some(anchor);
        inner.visible = true;
        inner.focused_once = false;
        (
            anchor,
            if inner.height > 0.0 {
                inner.height
            } else {
                INITIAL_HEIGHT
            },
        )
    };
    let Some(window) = panel_window(app) else {
        return;
    };
    // A reopen during the fade-out gets no new `Focused(true)`; see the `NSPanel` decision in
    // docs/features/desktop-tauri.md.
    if window.is_focused().unwrap_or(false) {
        lock(state).focused_once = true;
    }
    position(app, &window, anchor, height);
    #[cfg(target_os = "macos")]
    macos::show(&window);
    #[cfg(not(target_os = "macos"))]
    {
        let _ = window.show();
        let _ = window.set_focus();
    }
}

fn ensure_window(app: &AppHandle, state: &PanelState) -> tauri::Result<()> {
    let _creating = state
        .creating
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if panel_window(app).is_none() {
        create_window(app)?;
    }
    Ok(())
}

fn abandon(app: &AppHandle, state: &PanelState, generation: u64) {
    let abandoned = lock(state).abandon(generation);
    if abandoned {
        emit_visibility(app, false);
    }
}

/// Loads the panel, hidden, soon after the start. Without tray clicks (Linux) it waits for its
/// menu entry instead.
pub fn prewarm(app: &AppHandle) {
    if cfg!(target_os = "linux") {
        return;
    }
    let handle = app.clone();
    let loader = std::thread::Builder::new()
        .name("recorder-panel-prewarm".into())
        .spawn(move || {
            std::thread::sleep(PREWARM_AFTER);
            if let Some(state) = handle.try_state::<PanelState>() {
                if let Err(error) = ensure_window(&handle, &state) {
                    eprintln!("could not load the recorder panel ahead of time: {error}");
                }
            }
        });
    if let Err(error) = loader {
        eprintln!("could not start loading the recorder panel: {error}");
    }
}

/// Runs in tray handlers, which are on the main thread. A loaded panel is shown at once with what
/// it last rendered; the snapshot asked for here refreshes it. The window is created on a thread of its
/// own: on Windows, building one inside an event handler deadlocks (see `WebviewWindowBuilder`).
fn open(app: &AppHandle, anchor: Anchor) {
    let Some(state) = app.try_state::<PanelState>() else {
        return;
    };
    let (generation, loaded) = {
        let mut inner = lock(&state);
        inner.generation += 1;
        inner.opening = Some(anchor);
        (inner.generation, inner.height > 0.0)
    };
    if loaded && panel_window(app).is_some() {
        reveal(app, &state, generation);
        emit_visibility(app, true);
        return;
    }
    emit_visibility(app, true);
    let handle = app.clone();
    let opener = std::thread::Builder::new()
        .name("recorder-panel-open".into())
        .spawn(move || {
            let Some(state) = handle.try_state::<PanelState>() else {
                return;
            };
            if let Err(error) = ensure_window(&handle, &state) {
                eprintln!("could not create the recorder panel: {error}");
                abandon(&handle, &state, generation);
                return;
            }
            std::thread::sleep(REVEAL_FALLBACK);
            reveal(&handle, &state, generation);
        });
    if let Err(error) = opener {
        eprintln!("could not start opening the recorder panel: {error}");
        abandon(app, &state, generation);
    }
}

fn close(app: &AppHandle, by_blur: bool) {
    let Some(state) = app.try_state::<PanelState>() else {
        return;
    };
    let (was_open, generation) = {
        let mut inner = lock(&state);
        let was_open = inner.visible || inner.opening.is_some();
        inner.visible = false;
        inner.opening = None;
        inner.generation += 1;
        if was_open && by_blur {
            inner.last_blur_hide = Some(Instant::now());
        }
        (was_open, inner.generation)
    };
    if let Some(window) = panel_window(app) {
        hide_window(app, &window, generation);
    }
    if was_open {
        emit_visibility(app, false);
    }
}

/// Takes the window off screen: at once, or on macOS after a short fade. A click that reopens the
/// panel during the fade moves `generation` on, and the window then stays on screen.
fn hide_window(app: &AppHandle, window: &WebviewWindow, generation: u64) {
    #[cfg(target_os = "macos")]
    {
        let handle = app.clone();
        let target = window.clone();
        macos::fade_out(window, move || {
            let still_closed = handle.try_state::<PanelState>().is_some_and(|state| {
                let inner = lock(&state);
                inner.generation == generation && !inner.visible && inner.opening.is_none()
            });
            if still_closed {
                let _ = target.hide();
            }
        });
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, generation);
        let _ = window.hide();
    }
}

/// Whether the panel is on screen or about to be; the level feed goes to it only then.
pub fn is_open(app: &AppHandle) -> bool {
    app.try_state::<PanelState>().is_some_and(|state| {
        let inner = lock(&state);
        inner.visible || inner.opening.is_some()
    })
}

/// Which half of a left click acts: the press on macOS, like native menu bar items (a Control-press
/// asks for the menu), and the release elsewhere.
pub fn opens_on(button_state: tauri::tray::MouseButtonState) -> bool {
    use tauri::tray::MouseButtonState;
    #[cfg(target_os = "macos")]
    {
        button_state == MouseButtonState::Down && !macos::control_held()
    }
    #[cfg(not(target_os = "macos"))]
    {
        button_state == MouseButtonState::Up
    }
}

/// A left click on the tray item: opens the panel under it, or closes it.
pub fn toggle_from_tray(app: &AppHandle, rect: tauri::Rect) {
    let Some(state) = app.try_state::<PanelState>() else {
        return;
    };
    let decision = {
        let inner = lock(&state);
        decide_toggle(
            inner.visible || inner.opening.is_some(),
            inner.last_blur_hide.map(|at| at.elapsed()),
        )
    };
    match decision {
        Toggle::Show => open(app, Anchor::Item(item_rect(app, &rect))),
        Toggle::Hide => close(app, false),
        Toggle::Ignore => {}
    }
}

/// The "Open recorder" menu entry, the only way in on platforms without tray click events.
pub fn open_from_menu(app: &AppHandle) {
    open(app, Anchor::Pointer);
}

/// The window events of the panel; `lib.rs` routes them here before the main window's handlers.
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    match event {
        WindowEvent::Focused(true) => {
            if let Some(state) = app.try_state::<PanelState>() {
                lock(&state).focused_once = true;
            }
        }
        WindowEvent::Focused(false) => {
            let hide = app.try_state::<PanelState>().is_some_and(|state| {
                let inner = lock(&state);
                inner.visible && inner.focused_once
            });
            if hide {
                close(app, true);
            }
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            close(app, false);
        }
        _ => {}
    }
}

/// The panel reports its content height after rendering a snapshot, also while it is hidden. A
/// report while the window is waiting shows it; one while it is on screen resizes it in place.
#[tauri::command]
#[specta::specta]
pub fn recorder_panel_fit(app: AppHandle, state: tauri::State<'_, PanelState>, height: f64) {
    if !height.is_finite() || height < 1.0 {
        return;
    }
    let (generation, opening, anchor, first) = {
        let mut inner = lock(&state);
        let first = inner.height <= 0.0;
        inner.height = height;
        (inner.generation, inner.opening, inner.anchor, first)
    };
    // A panel opened before its webview was listening missed the event that says so.
    if first && is_open(&app) {
        emit_visibility(&app, true);
    }
    if opening.is_some() {
        reveal(&app, &state, generation);
    } else if let (true, Some(anchor), Some(window)) =
        (lock(&state).visible, anchor, panel_window(&app))
    {
        position(&app, &window, anchor, height);
        #[cfg(target_os = "macos")]
        macos::refresh_shadow(&window);
    }
}

#[tauri::command]
#[specta::specta]
pub fn recorder_panel_hide(app: AppHandle) {
    close(&app, false);
}

#[tauri::command]
#[specta::specta]
pub fn recorder_panel_action(app: AppHandle, action: PanelAction) {
    close(&app, false);
    match action {
        PanelAction::ShowWindow => crate::tray::show_main_window(&app),
        PanelAction::Quit => crate::tray::quit_from_tray(&app),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect {
        x: 0.0,
        y: 25.0,
        width: 1920.0,
        height: 1055.0,
    };

    fn item(x: f64, y: f64) -> Rect {
        Rect {
            x,
            y,
            width: 60.0,
            height: 24.0,
        }
    }

    #[test]
    fn the_panel_hangs_centred_below_an_item_in_a_top_menu_bar() {
        let placement = place_panel(item(1000.0, 0.0), 344.0, 300.0, AREA, 6.0, 8.0);
        assert_eq!(placement.x, 1030.0 - 172.0);
        // The gap would put it at 30, inside the margin the work area keeps clear.
        assert_eq!(placement.y, 25.0 + 8.0);
        assert_eq!(placement.height, 300.0);
    }

    #[test]
    fn the_panel_sits_above_an_item_in_a_bottom_taskbar() {
        let taskbar = Rect {
            y: 1056.0,
            ..item(1500.0, 0.0)
        };
        let placement = place_panel(taskbar, 344.0, 300.0, AREA, 6.0, 8.0);
        assert_eq!(placement.y, 1056.0 - 6.0 - 300.0);
    }

    #[test]
    fn the_panel_stays_inside_the_work_area_next_to_a_screen_edge() {
        let right = place_panel(item(1900.0, 0.0), 344.0, 300.0, AREA, 6.0, 8.0);
        assert_eq!(right.x, 1920.0 - 8.0 - 344.0);
        let left = place_panel(item(0.0, 0.0), 344.0, 300.0, AREA, 6.0, 8.0);
        assert_eq!(left.x, 8.0);
    }

    #[test]
    fn a_secondary_monitor_with_negative_coordinates_is_respected() {
        let left_screen = Rect {
            x: -1920.0,
            y: 0.0,
            width: 1920.0,
            height: 1080.0,
        };
        let placement = place_panel(item(-100.0, 0.0), 344.0, 300.0, left_screen, 6.0, 8.0);
        assert_eq!(placement.x, -8.0 - 344.0);
        assert!(placement.y >= left_screen.y + 8.0);
    }

    #[test]
    fn a_panel_taller_than_the_area_is_cut_and_still_fits() {
        let short = Rect {
            height: 400.0,
            ..AREA
        };
        let placement = place_panel(item(1000.0, 0.0), 344.0, 900.0, short, 6.0, 8.0);
        assert_eq!(placement.height, 384.0);
        assert!(placement.y + placement.height <= short.bottom() - 8.0);
        assert!(placement.y >= short.y + 8.0);
    }

    #[test]
    fn a_scaled_screen_scales_the_gap_and_the_margin_with_the_pixels() {
        let retina = Rect {
            x: 0.0,
            y: 50.0,
            width: 3000.0,
            height: 1900.0,
        };
        let anchor = Rect {
            x: 2900.0,
            y: 0.0,
            width: 120.0,
            height: 48.0,
        };
        let placement = place_panel(anchor, 344.0 * 2.0, 300.0 * 2.0, retina, 12.0, 16.0);
        assert_eq!(placement.x, 3000.0 - 16.0 - 688.0);
        // The gap would put it at 60, inside the scaled margin below the area's top.
        assert_eq!(placement.y, 50.0 + 16.0);
    }

    #[test]
    fn a_click_closes_an_open_panel_opens_a_closed_one_and_ignores_the_click_that_blurred_it() {
        assert_eq!(decide_toggle(true, None), Toggle::Hide);
        assert_eq!(decide_toggle(false, None), Toggle::Show);
        assert_eq!(
            decide_toggle(false, Some(Duration::from_millis(40))),
            Toggle::Ignore
        );
        assert_eq!(
            decide_toggle(false, Some(Duration::from_secs(5))),
            Toggle::Show
        );
        assert_eq!(
            decide_toggle(true, Some(Duration::from_millis(40))),
            Toggle::Hide
        );
    }

    #[test]
    fn a_failed_opening_is_given_up_unless_a_later_one_replaced_it() {
        let mut inner = Inner {
            opening: Some(Anchor::Pointer),
            generation: 2,
            ..Inner::default()
        };
        assert!(!inner.abandon(1), "an older opening leaves the current one");
        assert_eq!(inner.opening, Some(Anchor::Pointer));
        assert!(inner.abandon(2));
        assert_eq!(inner.opening, None);
        assert!(!inner.abandon(2), "nothing is left to give up");
    }

    #[test]
    fn nothing_is_painted_behind_the_panel_webview() {
        let on_macos = cfg!(target_os = "macos");
        for theme in [None, Some(tauri::Theme::Light), Some(tauri::Theme::Dark)] {
            let color = background(theme);
            assert_eq!(color.is_some(), on_macos);
            assert!(
                color.is_none_or(|color| color.3 == 0),
                "the colour behind the webview is clear"
            );
        }
    }
}
