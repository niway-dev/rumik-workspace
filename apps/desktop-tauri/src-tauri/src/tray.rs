//! The native tray menu and active-recording indicator.
//!
//! The menu is drawn by the OS, so React never sees it — which is why the Rust
//! core needs translations at all. The strings come from the very catalogs the
//! renderer uses (`packages/i18n/messages/*.json`), embedded at compile time.
//! There is no second copy to drift.
//!
//! While a session is active the tray shows the live clock (macOS menu bar title
//! and cross-platform tooltip) and the state drawn into the icon (`tray_icon`).
//! The 1-second ticker runs only while a shown time moves (`runs_a_clock`). Menu
//! items are rebuilt only when their content changes, because a rebuild closes
//! an open menu on some platforms.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuBuilder, MenuItem, SubmenuBuilder};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};
use tauri_specta::Event;

use crate::dictation::events::{DictationNotice, DictationPhase, DictationStateChanged};
use crate::dictation::meeting::SessionMode;
use crate::dictation::service::DictationService;
use crate::error::Result;
use crate::settings::{self, Locale, SettingsPatch};
use crate::tray_icon::{self, Glyph};

const TRAY_ID: &str = "main";
const STATUS_ID: &str = "status";
const SHOW_ID: &str = "show";
const QUIT_ID: &str = "quit";
const OPEN_NOTE_ID: &str = "open-note";
const OPEN_RECORDER_ID: &str = "open-recorder";
const PAUSE_ID: &str = "pause";
const RESUME_ID: &str = "resume";
const STOP_ID: &str = "stop";
const UPDATE_ID: &str = "update";
const LOCALE_PREFIX: &str = "locale:";

/// How often the active recording clock ticks while `Listening`.
const TICK: Duration = Duration::from_secs(1);
/// How long tray Quit waits for a stopped session to flush and go `Idle`.
const QUIT_FLUSH_TIMEOUT: Duration = Duration::from_secs(5);
const QUIT_POLL: Duration = Duration::from_millis(25);
/// As long as the recorder panel waits for the same controls (`REPLY_TIMEOUT_MS`).
const COMMAND_TIMEOUT: Duration = Duration::from_secs(6);
/// A notice without a message: the renderer says in the member's language that nothing answered.
const MSG_NO_ANSWER: &str = "";

const EN: &str = include_str!("../../../../packages/i18n/messages/en.json");
const ES: &str = include_str!("../../../../packages/i18n/messages/es.json");

fn catalog(locale: Locale) -> &'static Value {
    static EN_CATALOG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    static ES_CATALOG: std::sync::OnceLock<Value> = std::sync::OnceLock::new();
    let (cell, source) = match locale {
        Locale::En => (&EN_CATALOG, EN),
        Locale::Es => (&ES_CATALOG, ES),
    };
    cell.get_or_init(|| serde_json::from_str(source).expect("i18n catalog is valid JSON"))
}

/// Look up a dotted key ("tray.show"), falling back to English, then to the key.
pub fn translate(locale: Locale, key: &str) -> String {
    let lookup = |locale| {
        key.split('.')
            .try_fold(catalog(locale), |node, part| node.get(part))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    lookup(locale)
        .or_else(|| lookup(Locale::En))
        .unwrap_or_else(|| key.to_owned())
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|error| error.into_inner())
}

/// The tray's copy of the dictation state; never holds a service lock.
#[derive(Debug, Clone)]
struct TrayDictation {
    phase: DictationPhase,
    mode: SessionMode,
    note_id: Option<String>,
    elapsed_ms: f64,
    /// Wall-clock instant the elapsed offset was published, for extrapolating the live clock.
    updated_at: Instant,
    silence_warning: bool,
    session_id: String,
    mic_muted: bool,
    /// The no-speech guard, when the engine reports one. Present means "no speech for a while".
    silence: Option<SilenceNote>,
    /// Time left before a paused session is stopped and saved, as of `updated_at`.
    pause_stop_in_ms: Option<f64>,
}

/// What the tray needs from the engine's silence guard.
#[derive(Debug, Clone, Copy, PartialEq)]
struct SilenceNote {
    /// Time left before the session is stopped and saved, as of `updated_at`; `None` when
    /// auto-stop is off.
    stop_in_ms: Option<f64>,
}

impl TrayDictation {
    fn silence_active(&self) -> bool {
        self.silence.is_some() || self.silence_warning
    }

    fn idle(now: Instant) -> Self {
        Self {
            phase: DictationPhase::Idle,
            mode: SessionMode::Dictation,
            note_id: None,
            elapsed_ms: 0.0,
            updated_at: now,
            silence_warning: false,
            session_id: String::new(),
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct MenuKey {
    active: bool,
    phase: DictationPhase,
    mode: SessionMode,
    note_id: Option<String>,
    silence_warning: bool,
    locale: Locale,
    update: Option<String>,
}

impl MenuKey {
    fn of(dictation: &TrayDictation, locale: Locale, update: Option<&str>) -> Self {
        Self {
            active: is_active_phase(dictation.phase),
            phase: dictation.phase,
            mode: dictation.mode,
            note_id: dictation.note_id.clone(),
            silence_warning: dictation.silence_active(),
            locale,
            update: update.map(str::to_owned),
        }
    }
}

/// The shape the item shows next to the mark.
fn glyph_for(dictation: &TrayDictation) -> Glyph {
    match dictation.phase {
        DictationPhase::Listening if dictation.silence_active() => Glyph::Warn,
        DictationPhase::Listening if dictation.mic_muted => Glyph::MicOff,
        DictationPhase::Listening => Glyph::Dot,
        DictationPhase::Paused => Glyph::Pause,
        _ => Glyph::None,
    }
}

fn is_active_phase(phase: DictationPhase) -> bool {
    matches!(
        phase,
        DictationPhase::Listening | DictationPhase::Paused | DictationPhase::Draining
    )
}

/// `MM:SS` with total minutes (a long meeting reads `75:03`).
fn format_clock(elapsed_ms: f64) -> String {
    let millis = if elapsed_ms.is_finite() {
        elapsed_ms.max(0.0)
    } else {
        0.0
    };
    let total_seconds = (millis / 1_000.0).floor() as u64;
    let minutes = total_seconds / 60;
    let seconds = total_seconds % 60;
    format!("{minutes:02}:{seconds:02}")
}

/// Elapsed active time at `now`: frozen while paused/draining, live while listening.
fn elapsed_at(dictation: &TrayDictation, now: Instant) -> f64 {
    if dictation.phase != DictationPhase::Listening {
        return dictation.elapsed_ms;
    }
    let since = now.saturating_duration_since(dictation.updated_at);
    dictation.elapsed_ms + since.as_secs_f64() * 1_000.0
}

/// Whether a time the tray shows moves on its own: the clock while listening, or the countdown to
/// the stop of a recording paused for too long.
fn runs_a_clock(phase: DictationPhase, pause_stop_in_ms: Option<f64>) -> bool {
    match phase {
        DictationPhase::Listening => true,
        DictationPhase::Paused => pause_stop_in_ms.is_some(),
        _ => false,
    }
}

/// Time left before the engine stops and saves, as of `now`: the no-speech countdown while
/// listening, the paused-too-long one while paused. `None` when no countdown runs.
fn stop_in_at(dictation: &TrayDictation, now: Instant) -> Option<f64> {
    let base = match dictation.phase {
        DictationPhase::Listening => dictation.silence.and_then(|note| note.stop_in_ms),
        DictationPhase::Paused => dictation.pause_stop_in_ms,
        _ => None,
    }?;
    let since = now.saturating_duration_since(dictation.updated_at);
    Some((base - since.as_secs_f64() * 1_000.0).max(0.0))
}

fn fill_template(template: &str, pairs: &[(&str, &str)]) -> String {
    let mut filled = template.to_owned();
    for (name, value) in pairs {
        filled = filled.replace(&format!("{{{name}}}"), value);
    }
    filled
}

fn mode_label(locale: Locale, mode: SessionMode) -> String {
    match mode {
        SessionMode::Dictation => translate(locale, "tray.recordingVoice"),
        SessionMode::Meeting => translate(locale, "tray.recordingMeeting"),
    }
}

fn tooltip_text(locale: Locale, dictation: &TrayDictation, now: Instant) -> String {
    let clock = format_clock(elapsed_at(dictation, now));
    let base = match dictation.phase {
        DictationPhase::Listening | DictationPhase::Draining => fill_template(
            &translate(locale, "tray.tooltipRecording"),
            &[
                ("mode", &mode_label(locale, dictation.mode)),
                ("clock", &clock),
            ],
        ),
        DictationPhase::Paused => fill_template(
            &translate(locale, "tray.tooltipPaused"),
            &[("clock", &clock)],
        ),
        _ => return translate(locale, "common.appName"),
    };
    let mut notes = Vec::new();
    if dictation.phase == DictationPhase::Listening && dictation.mic_muted {
        notes.push(translate(locale, "recorder.source.micOff"));
    }
    if let Some(left) = stop_in_at(dictation, now) {
        notes.push(fill_template(
            &translate(locale, "recorder.stopsInShort"),
            &[("clock", &format_clock(left))],
        ));
    }
    if notes.is_empty() {
        base
    } else {
        format!("{base} · {}", notes.join(" · "))
    }
}

/// macOS menu bar title: the clock while recording (the stop countdown while no speech is heard
/// and auto-stop is on), the frozen clock while paused, "Saving" while finishing, none otherwise.
#[cfg_attr(not(any(target_os = "macos", test)), allow(dead_code))]
fn title_text(locale: Locale, dictation: &TrayDictation, now: Instant) -> Option<String> {
    match dictation.phase {
        DictationPhase::Listening => Some(format_clock(
            stop_in_at(dictation, now).unwrap_or_else(|| elapsed_at(dictation, now)),
        )),
        DictationPhase::Paused => Some(format_clock(elapsed_at(dictation, now))),
        DictationPhase::Draining => Some(translate(locale, "recorder.panel.saving")),
        _ => None,
    }
}

/// One row of the tray menu, before Tauri turns it into native menu items.
#[derive(Debug, PartialEq, Eq)]
enum MenuSlot {
    Status(String),
    Action { id: &'static str, label: String },
    Show,
    Language,
    Quit,
    Separator,
}

fn status_text(locale: Locale, dictation: &TrayDictation, now: Instant) -> Option<String> {
    if !is_active_phase(dictation.phase) {
        return None;
    }
    let t = |key: &str| translate(locale, key);
    let clock = format_clock(elapsed_at(dictation, now));
    Some(if dictation.phase == DictationPhase::Paused {
        format!("⏸ {} · {clock}", t("tray.paused"))
    } else if dictation.silence_active() {
        format!("⚠ {} · {clock}", t("tray.silenceWarning"))
    } else {
        format!("● {} · {clock}", mode_label(locale, dictation.mode))
    })
}

/// Where a left click on the item goes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Surface {
    /// The recorder panel opens on left click; the menu (right click) holds only the app entries.
    Panel,
    /// The platform delivers no tray click events (Linux appindicator), so the menu is the only
    /// surface: it keeps the recording controls and an entry that opens the panel.
    Menu,
}

fn surface() -> Surface {
    if cfg!(target_os = "linux") {
        Surface::Menu
    } else {
        Surface::Panel
    }
}

fn menu_slots(
    locale: Locale,
    dictation: &TrayDictation,
    now: Instant,
    surface: Surface,
    update: Option<&str>,
) -> Vec<MenuSlot> {
    let t = |key: &str| translate(locale, key);
    let mut slots = Vec::new();
    if surface == Surface::Menu {
        slots.push(MenuSlot::Action {
            id: OPEN_RECORDER_ID,
            label: t("tray.openRecorder"),
        });
        slots.push(MenuSlot::Separator);
    }
    let controls = surface == Surface::Menu;
    if let Some(status) = status_text(locale, dictation, now).filter(|_| controls) {
        slots.push(MenuSlot::Status(status));
        if dictation.note_id.is_some() {
            slots.push(MenuSlot::Action {
                id: OPEN_NOTE_ID,
                label: t("tray.openRecordingNote"),
            });
        }
        if dictation.phase == DictationPhase::Listening {
            slots.push(MenuSlot::Action {
                id: PAUSE_ID,
                label: t("tray.pauseRecording"),
            });
        } else if dictation.phase == DictationPhase::Paused {
            slots.push(MenuSlot::Action {
                id: RESUME_ID,
                label: t("tray.resumeRecording"),
            });
        }
        slots.push(MenuSlot::Action {
            id: STOP_ID,
            label: t("tray.stopRecording"),
        });
        slots.push(MenuSlot::Separator);
    }
    slots.extend([
        MenuSlot::Show,
        MenuSlot::Separator,
        MenuSlot::Language,
        MenuSlot::Separator,
    ]);
    if let Some(version) = update {
        slots.push(MenuSlot::Action {
            id: UPDATE_ID,
            label: fill_template(&t("tray.restartToUpdate"), &[("version", version)]),
        });
    }
    slots.push(MenuSlot::Quit);
    slots
}

fn build_menu(
    app: &AppHandle,
    locale: Locale,
    slots: &[MenuSlot],
) -> Result<(Menu<Wry>, Option<MenuItem<Wry>>)> {
    let t = |key: &str| translate(locale, key);
    let mut menu = MenuBuilder::new(app);
    let mut status_item = None;
    for slot in slots {
        menu = match slot {
            MenuSlot::Status(label) => {
                let item = MenuItem::with_id(app, STATUS_ID, label, false, None::<&str>)?;
                status_item = Some(item.clone());
                menu.item(&item)
            }
            MenuSlot::Action { id, label } => {
                menu.item(&MenuItem::with_id(app, *id, label, true, None::<&str>)?)
            }
            MenuSlot::Show => menu.item(&MenuItem::with_id(
                app,
                SHOW_ID,
                t("tray.show"),
                true,
                None::<&str>,
            )?),
            MenuSlot::Language => {
                let mut languages = SubmenuBuilder::new(app, t("language.label"));
                for candidate in Locale::ALL {
                    let item = CheckMenuItem::with_id(
                        app,
                        format!("{LOCALE_PREFIX}{}", candidate.code()),
                        t(&format!("language.{}", candidate.code())),
                        true,
                        candidate == locale,
                        None::<&str>,
                    )?;
                    languages = languages.item(&item);
                }
                menu.item(&languages.build()?)
            }
            MenuSlot::Quit => menu.item(&MenuItem::with_id(
                app,
                QUIT_ID,
                t("tray.quit"),
                true,
                None::<&str>,
            )?),
            MenuSlot::Separator => menu.separator(),
        };
    }
    Ok((menu.build()?, status_item))
}

/// The tray picture for a state: a template image on macOS, the colour icon plus a plate
/// elsewhere.
fn icon_for(base: &Image<'_>, glyph: Glyph) -> Image<'static> {
    let raster = if cfg!(target_os = "macos") {
        tray_icon::template_icon(glyph)
    } else {
        tray_icon::plated_icon(base.rgba(), base.width(), base.height(), glyph)
    };
    Image::new_owned(raster.rgba, raster.width, raster.height)
}

struct Rendered {
    menu_key: Option<MenuKey>,
    glyph: Option<Glyph>,
    status_item: Option<MenuItem<Wry>>,
    status_text: Option<String>,
}

struct TrayState {
    inner: Mutex<TrayInner>,
    rendered: Mutex<Rendered>,
    ticker: Mutex<Option<ActiveTicker>>,
    refresh_pending: AtomicBool,
    quitting: AtomicBool,
}

struct TrayInner {
    locale: Locale,
    dictation: TrayDictation,
    /// The version a restart brings, once an update is ready.
    update: Option<String>,
    next_ticker_id: u64,
    ticker_id: Option<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TickerChange {
    None,
    Start(u64),
    Stop,
}

impl TrayState {
    fn new(locale: Locale, now: Instant) -> Self {
        let dictation = TrayDictation::idle(now);
        let menu_key = MenuKey::of(&dictation, locale, None);
        Self {
            inner: Mutex::new(TrayInner {
                locale,
                dictation,
                update: None,
                next_ticker_id: 0,
                ticker_id: None,
            }),
            rendered: Mutex::new(Rendered {
                menu_key: Some(menu_key),
                glyph: Some(Glyph::None),
                status_item: None,
                status_text: None,
            }),
            ticker: Mutex::new(None),
            refresh_pending: AtomicBool::new(false),
            quitting: AtomicBool::new(false),
        }
    }

    fn snapshot(&self) -> (Locale, TrayDictation) {
        let inner = lock(&self.inner);
        (inner.locale, inner.dictation.clone())
    }

    fn update(&self) -> Option<String> {
        lock(&self.inner).update.clone()
    }

    fn set_locale(&self, locale: Locale) {
        lock(&self.inner).locale = locale;
    }

    /// Stores a published state and returns the ticker transition it requires.
    fn apply_dictation(&self, event: &DictationStateChanged, now: Instant) -> TickerChange {
        let mut inner = lock(&self.inner);
        let new_session =
            !event.session_id.is_empty() && event.session_id != inner.dictation.session_id;
        if new_session || event.phase != DictationPhase::Listening {
            inner.dictation.silence_warning = false;
        }
        let ticker = if runs_a_clock(event.phase, event.pause_stop_in_ms)
            && !self.quitting.load(Ordering::SeqCst)
        {
            if inner.ticker_id.is_some() {
                TickerChange::None
            } else {
                inner.next_ticker_id += 1;
                let id = inner.next_ticker_id;
                inner.ticker_id = Some(id);
                TickerChange::Start(id)
            }
        } else if inner.ticker_id.take().is_some() {
            TickerChange::Stop
        } else {
            TickerChange::None
        };
        let elapsed_ms = if event.elapsed_ms.is_finite() {
            event.elapsed_ms.max(0.0)
        } else {
            0.0
        };
        let silence_warning = inner.dictation.silence_warning;
        inner.dictation = TrayDictation {
            phase: event.phase,
            mode: event.mode,
            note_id: event.note_id.clone().filter(|id| !id.is_empty()),
            elapsed_ms,
            updated_at: now,
            silence_warning,
            session_id: event.session_id.clone(),
            mic_muted: event.mic_muted,
            silence: event.silence.as_ref().map(|guard| SilenceNote {
                stop_in_ms: guard.stop_in_ms.map(f64::from),
            }),
            pause_stop_in_ms: event.pause_stop_in_ms,
        };
        ticker
    }

    fn set_silence_warning(&self, active: bool) {
        let mut inner = lock(&self.inner);
        if active {
            if inner.dictation.phase == DictationPhase::Listening {
                inner.dictation.silence_warning = true;
            }
        } else {
            inner.dictation.silence_warning = false;
        }
    }

    fn ticker_is_current(&self, id: u64) -> bool {
        let inner = lock(&self.inner);
        tick_is_current(inner.ticker_id, &inner.dictation, id)
    }

    fn ensure_ticker(&self, app: &AppHandle, id: u64) {
        let mut slot = lock(&self.ticker);
        if slot.as_ref().is_some_and(|active| active.id == id) {
            return;
        }
        if let Some(old) = slot.take() {
            old.thread.stop();
        }
        let app_handle = app.clone();
        let thread = spawn_ticker(TICK, move || {
            let Some(state) = app_handle.try_state::<TrayState>() else {
                return false;
            };
            if !state.ticker_is_current(id) {
                return false;
            }
            request_render(&app_handle);
            true
        });
        match thread {
            Ok(thread) => *slot = Some(ActiveTicker { id, thread }),
            Err(error) => eprintln!("could not start the tray recording timer: {error}"),
        }
    }

    fn stop_ticker(&self) {
        let active = lock(&self.ticker).take();
        if let Some(active) = active {
            active.thread.stop();
        }
    }

    fn begin_quit(&self) -> bool {
        !self.quitting.swap(true, Ordering::SeqCst)
    }
}

struct ActiveTicker {
    id: u64,
    thread: ThreadTicker,
}

struct ThreadTicker {
    stop: Arc<(Mutex<bool>, Condvar)>,
    join: Option<JoinHandle<()>>,
}

impl ThreadTicker {
    fn stop(mut self) {
        {
            let (stopped, wake) = &*self.stop;
            *lock(stopped) = true;
            wake.notify_all();
        }
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}

fn spawn_ticker(
    interval: Duration,
    mut tick: impl FnMut() -> bool + Send + 'static,
) -> std::io::Result<ThreadTicker> {
    let stop = Arc::new((Mutex::new(false), Condvar::new()));
    let thread_stop = Arc::clone(&stop);
    let join = std::thread::Builder::new()
        .name("tray-ticker".into())
        .spawn(move || {
            let (stopped, wake) = &*thread_stop;
            loop {
                let guard = lock(stopped);
                let (guard, _) = wake
                    .wait_timeout_while(guard, interval, |stopped| !*stopped)
                    .unwrap_or_else(|error| error.into_inner());
                if *guard {
                    break;
                }
                drop(guard);
                if !tick() {
                    break;
                }
            }
        })?;
    Ok(ThreadTicker {
        stop,
        join: Some(join),
    })
}

fn tick_is_current(ticker_id: Option<u64>, dictation: &TrayDictation, id: u64) -> bool {
    ticker_id == Some(id) && runs_a_clock(dictation.phase, dictation.pause_stop_in_ms)
}

/// Schedules one tray render on the main thread, coalescing calls while one is queued.
/// Safe from any thread, including while the dictation service lock is held: the closure
/// reads the tray's own state and never calls back into the service.
fn request_render(app: &AppHandle) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    if state.refresh_pending.swap(true, Ordering::SeqCst) {
        return;
    }
    let app_handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || {
        let Some(state) = app_handle.try_state::<TrayState>() else {
            return;
        };
        state.refresh_pending.store(false, Ordering::SeqCst);
        render(&app_handle, &state);
    }) {
        state.refresh_pending.store(false, Ordering::SeqCst);
        eprintln!("could not schedule a tray update: {error}");
    }
}

fn render(app: &AppHandle, state: &TrayState) {
    let Some(tray) = app.tray_by_id(TRAY_ID) else {
        return;
    };
    let (locale, dictation) = state.snapshot();
    let update = state.update();
    let now = Instant::now();
    let menu_key = MenuKey::of(&dictation, locale, update.as_deref());
    let surface = surface();
    let slots = menu_slots(locale, &dictation, now, surface, update.as_deref());
    let status = status_text(locale, &dictation, now).filter(|_| surface == Surface::Menu);
    let glyph = glyph_for(&dictation);

    let current_key = lock(&state.rendered).menu_key.clone();
    if current_key.as_ref() != Some(&menu_key) {
        match build_menu(app, locale, &slots) {
            Ok((menu, status_item)) => match tray.set_menu(Some(menu)) {
                Ok(()) => {
                    let mut rendered = lock(&state.rendered);
                    rendered.menu_key = Some(menu_key);
                    rendered.status_item = status_item;
                    rendered.status_text = status.clone();
                }
                Err(error) => eprintln!("could not update the tray menu: {error}"),
            },
            Err(error) => eprintln!("could not build the tray menu: {error}"),
        }
    }

    let (status_item, shown_status) = {
        let rendered = lock(&state.rendered);
        (rendered.status_item.clone(), rendered.status_text.clone())
    };
    if let Some(item) = status_item {
        if shown_status != status {
            if let Some(text) = status {
                match item.set_text(&text) {
                    Ok(()) => lock(&state.rendered).status_text = Some(text),
                    Err(error) => eprintln!("could not update the tray status: {error}"),
                }
            }
        }
    }

    let current_glyph = lock(&state.rendered).glyph;
    if current_glyph != Some(glyph) {
        if let Some(base) = app.default_window_icon() {
            // Only macOS has template images; elsewhere this is a plain icon update.
            match tray.set_icon_templated(Some(icon_for(base, glyph))) {
                Ok(()) => lock(&state.rendered).glyph = Some(glyph),
                Err(error) => eprintln!("could not update the tray icon: {error}"),
            }
        } else if glyph == Glyph::None {
            lock(&state.rendered).glyph = Some(glyph);
        }
    }

    if let Err(error) = tray.set_tooltip(Some(tooltip_text(locale, &dictation, now))) {
        eprintln!("could not update the tray tooltip: {error}");
    }

    #[cfg(target_os = "macos")]
    {
        let title = title_text(locale, &dictation, now);
        if let Err(error) = tray.set_title(title.as_deref()) {
            eprintln!("could not update the tray title: {error}");
        }
    }
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TrayCommand {
    Pause,
    Resume,
    Stop,
}

impl TrayCommand {
    fn run(self, service: &DictationService) -> std::result::Result<(), String> {
        match self {
            Self::Pause => service.pause(),
            Self::Resume => service.resume(),
            Self::Stop => service.stop(),
        }
    }

    /// The notice kind the main window translates (`noticeText` in the renderer).
    fn notice_kind(self) -> &'static str {
        match self {
            Self::Pause => "pauseFailed",
            Self::Resume => "resumeFailed",
            Self::Stop => "stopFailed",
        }
    }

    /// Whether `phase` already is what the member asked for, so a refusal has nothing to tell: a
    /// menu opened a moment ago can offer Pause for a session that has just stopped by itself.
    fn is_satisfied_by(self, phase: DictationPhase) -> bool {
        let capturing = matches!(phase, DictationPhase::Starting | DictationPhase::Listening);
        match self {
            Self::Pause => !capturing,
            Self::Resume => capturing,
            Self::Stop => !capturing && phase != DictationPhase::Paused,
        }
    }
}

fn failure_notice(
    command: TrayCommand,
    session_id: String,
    outcome: std::result::Result<(), String>,
    phase_after: DictationPhase,
) -> Option<DictationNotice> {
    let message = outcome.err()?;
    eprintln!("a tray recording command failed ({command:?}): {message:?}");
    (!command.is_satisfied_by(phase_after)).then(|| DictationNotice {
        session_id,
        kind: command.notice_kind().to_owned(),
        message,
    })
}

/// Waits for `run` on its own thread, no longer than `timeout`. Every control takes the service's
/// serial lock, which a device that does not finish opening holds: Stop then never returns, and
/// that is its only way to fail.
fn run_with_timeout(
    timeout: Duration,
    run: impl FnOnce() -> std::result::Result<(), String> + Send + 'static,
) -> std::result::Result<(), String> {
    let (done, outcome) = std::sync::mpsc::channel();
    std::thread::Builder::new()
        .name("tray-command".into())
        .spawn(move || drop(done.send(run())))
        .map_err(|error| error.to_string())?;
    outcome
        .recv_timeout(timeout)
        .unwrap_or_else(|_| Err(MSG_NO_ANSWER.to_owned()))
}

/// Runs a recording control off the main thread. The menu has closed by the time it fails and the
/// main window may be hidden, so a failure opens that window with a notice: the member must not
/// believe the microphone is off while it still records.
fn run_dictation_command(app: &AppHandle, command: TrayCommand) {
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let Some(service) = app
            .try_state::<Arc<DictationService>>()
            .map(|service| Arc::clone(&service))
        else {
            eprintln!("a tray recording command failed ({command:?}): no dictation service");
            return;
        };
        let runner = Arc::clone(&service);
        let outcome = run_with_timeout(COMMAND_TIMEOUT, move || command.run(&runner));
        let after = service.status();
        if let Some(notice) = failure_notice(command, after.session_id, outcome, after.phase) {
            show_main_window(&app);
            if let Err(error) = notice.emit(&app) {
                eprintln!("could not show the failed tray command: {error}");
            }
        }
    }));
}

/// Polls `is_active` until false or `deadline`; returns whether it became inactive.
fn wait_for_idle_until(
    deadline: Instant,
    mut is_active: impl FnMut() -> bool,
    mut sleep: impl FnMut(Duration),
) -> bool {
    while is_active() {
        let now = Instant::now();
        if now >= deadline {
            return false;
        }
        sleep(QUIT_POLL.min(deadline.saturating_duration_since(now)));
    }
    true
}

/// Runs the blocking half of a tray Quit: `stop` runs on its own detached thread so a stalled
/// `stop()` (for example waiting on the serial lock held while a device opens) cannot hold the
/// deadline, then the wait ends when the session is inactive or `deadline` passes, and `exit`
/// runs once.
fn run_quit_sequence(
    deadline: Instant,
    is_active: impl Fn() -> bool,
    stop: impl FnOnce() + Send + 'static,
    exit: impl FnOnce(),
) {
    if is_active() {
        match std::thread::Builder::new()
            .name("tray-quit-stop".into())
            .spawn(stop)
        {
            Ok(stopper) => {
                drop(stopper);
                if !wait_for_idle_until(deadline, is_active, std::thread::sleep) {
                    eprintln!("dictation did not finish before the quit deadline; exiting anyway");
                }
            }
            Err(error) => {
                eprintln!("could not start stopping dictation before quitting: {error}");
            }
        }
    }
    exit();
}

/// How the app leaves once the recording is saved.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Leave {
    Quit,
    Restart,
}

fn exit_from_tray(app: &AppHandle, leave: Leave) {
    shutdown(app);
    match leave {
        Leave::Quit => app.exit(0),
        Leave::Restart => app.request_restart(),
    }
}

pub fn quit_from_tray(app: &AppHandle) {
    leave_from_tray(app, Leave::Quit);
}

/// Whether a quit or a restart is already on its way.
pub fn is_leaving(app: &AppHandle) -> bool {
    app.try_state::<TrayState>()
        .is_some_and(|state| state.quitting.load(Ordering::SeqCst))
}

/// Quits like [`quit_from_tray`], then opens the app again.
pub fn restart_from_tray(app: &AppHandle) {
    leave_from_tray(app, Leave::Restart);
}

fn leave_from_tray(app: &AppHandle, leave: Leave) {
    let deadline = Instant::now() + QUIT_FLUSH_TIMEOUT;
    let state = app.try_state::<TrayState>();
    if state.as_ref().is_some_and(|state| !state.begin_quit()) {
        return;
    }
    // Before anything can exit: only the request that got here first decides how the app leaves.
    if leave == Leave::Restart {
        crate::updater::restart_won(app);
    }
    if state.is_none() {
        exit_from_tray(app, leave);
        return;
    }
    // The clock stops at the click; the stop and the bounded wait run off the main thread.
    shutdown(app);
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        let Some(service) = app
            .try_state::<Arc<DictationService>>()
            .map(|service| Arc::clone(&service))
        else {
            exit_from_tray(&app, leave);
            return;
        };
        let wait_service = Arc::clone(&service);
        let stop_service = Arc::clone(&service);
        let exit_app = app.clone();
        run_quit_sequence(
            deadline,
            move || wait_service.is_active(),
            move || {
                if let Err(error) = stop_service.stop() {
                    eprintln!("could not stop dictation before quitting from the tray: {error}");
                }
            },
            move || exit_from_tray(&exit_app, leave),
        );
    }));
}

fn open_recording_note(app: &AppHandle) {
    let info = app
        .try_state::<Arc<DictationService>>()
        .and_then(|service| service.session_info());
    match info {
        Some(info) => {
            crate::window::open_note_in_main_window(app, &info.note_id, &info.profile_key)
        }
        None => {
            eprintln!("could not open the recording note from the tray: no note is active");
            show_main_window(app);
        }
    }
}

pub fn create(app: &AppHandle, locale: Locale) -> Result<()> {
    let state = TrayState::new(locale, Instant::now());
    let (_, dictation) = state.snapshot();
    let (menu, _) = build_menu(
        app,
        locale,
        &menu_slots(locale, &dictation, Instant::now(), surface(), None),
    )?;
    app.manage(state);
    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .tooltip(translate(locale, "common.appName"))
        .menu(&menu)
        .show_menu_on_left_click(surface() == Surface::Menu)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state,
                rect,
                ..
            } = event
            {
                if crate::recorder_panel::opens_on(button_state) {
                    crate::recorder_panel::toggle_from_tray(tray.app_handle(), rect);
                }
            }
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if id == OPEN_RECORDER_ID {
                crate::recorder_panel::open_from_menu(app);
            } else if id == SHOW_ID {
                show_main_window(app);
            } else if id == QUIT_ID {
                quit_from_tray(app);
            } else if id == UPDATE_ID {
                crate::updater::restart_to_update(app);
            } else if id == OPEN_NOTE_ID {
                open_recording_note(app);
            } else if id == PAUSE_ID {
                run_dictation_command(app, TrayCommand::Pause);
            } else if id == RESUME_ID {
                run_dictation_command(app, TrayCommand::Resume);
            } else if id == STOP_ID {
                run_dictation_command(app, TrayCommand::Stop);
            } else if let Some(code) = id.strip_prefix(LOCALE_PREFIX) {
                let patch = SettingsPatch {
                    locale: Some(Locale::normalize(code)),
                    ..Default::default()
                };
                if let Err(error) = settings::apply(app, patch) {
                    eprintln!("failed to change the locale from the tray: {error}");
                }
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon_templated(icon_for(icon, Glyph::None));
    }
    builder.build(app)?;
    Ok(())
}

/// Rebuilds the menu for the new locale, keeping the active recording menu while one runs.
/// Called on every settings change.
pub fn refresh(app: &AppHandle, locale: Locale) -> Result<()> {
    if let Some(state) = app.try_state::<TrayState>() {
        state.set_locale(locale);
    }
    request_render(app);
    Ok(())
}

/// Stores a published dictation state and updates the tray without blocking the caller.
/// Called while the dictation service lock is held (`TauriEvents::state`), so this never
/// calls into the service and never waits for the main thread.
pub fn sync_dictation(app: &AppHandle, event: &DictationStateChanged) {
    let Some(state) = app.try_state::<TrayState>() else {
        return;
    };
    match state.apply_dictation(event, Instant::now()) {
        TickerChange::Start(id) => state.ensure_ticker(app, id),
        TickerChange::Stop => state.stop_ticker(),
        TickerChange::None => {}
    }
    request_render(app);
}

/// Offers the restart that brings `version`, or takes the offer away.
pub fn sync_update(app: &AppHandle, version: Option<String>) {
    if let Some(state) = app.try_state::<TrayState>() {
        lock(&state.inner).update = version;
        request_render(app);
    }
}

/// Sets or clears the silence warning shown in the tray status line and badge.
pub fn sync_silence_warning(app: &AppHandle, active: bool) {
    if let Some(state) = app.try_state::<TrayState>() {
        state.set_silence_warning(active);
        request_render(app);
    }
}

/// Stops the ticker at exit so no tick can land while the process quits.
pub fn shutdown(app: &AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        state.quitting.store(true, Ordering::SeqCst);
        lock(&state.inner).ticker_id = None;
        state.stop_ticker();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::dictation::events::SilenceGuard;

    fn at(
        elapsed_ms: f64,
        phase: DictationPhase,
        mode: SessionMode,
        note: Option<&str>,
    ) -> TrayDictation {
        TrayDictation {
            phase,
            mode,
            note_id: note.map(str::to_owned),
            elapsed_ms,
            updated_at: Instant::now(),
            silence_warning: false,
            session_id: "s1".into(),
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        }
    }

    fn open_recorder() -> MenuSlot {
        MenuSlot::Action {
            id: OPEN_RECORDER_ID,
            label: "Open recorder".into(),
        }
    }

    fn state_event(
        phase: DictationPhase,
        session_id: &str,
        elapsed_ms: f64,
        note: Option<&str>,
    ) -> DictationStateChanged {
        DictationStateChanged {
            phase,
            mode: SessionMode::Dictation,
            session_id: session_id.into(),
            note_id: note.map(str::to_owned),
            device: None,
            saving_audio: false,
            error: None,
            elapsed_ms,
            mic_muted: false,
            silence: None,
            pause_stop_in_ms: None,
        }
    }

    #[test]
    fn translates_from_the_shared_catalogs() {
        assert_eq!(translate(Locale::En, "tray.quit"), "Quit");
        assert_ne!(translate(Locale::Es, "tray.quit"), "Quit");
    }

    #[test]
    fn falls_back_to_the_key_when_missing() {
        assert_eq!(translate(Locale::Es, "no.such.key"), "no.such.key");
    }

    /// The tray asks for every locale's label; a locale added to Rust but not to
    /// the catalogs would otherwise show a raw key.
    #[test]
    fn every_locale_has_the_tray_strings() {
        for locale in Locale::ALL {
            for key in [
                "tray.show",
                "tray.quit",
                "tray.openRecorder",
                "recorder.panel.saving",
                "recorder.stopsInShort",
                "recorder.source.micOff",
                "tray.recordingVoice",
                "tray.recordingMeeting",
                "tray.paused",
                "tray.silenceWarning",
                "tray.openRecordingNote",
                "tray.pauseRecording",
                "tray.resumeRecording",
                "tray.stopRecording",
                "tray.tooltipRecording",
                "tray.tooltipPaused",
                "tray.restartToUpdate",
                "language.label",
                "common.appName",
                "menu.checkForUpdates",
                "menu.file",
                "menu.edit",
                "menu.view",
                "menu.window",
                "menu.closeTab",
            ] {
                assert_ne!(
                    translate(locale, key),
                    key,
                    "{key} missing for {}",
                    locale.code()
                );
            }
            for template in ["tray.tooltipRecording", "tray.tooltipPaused"] {
                assert!(
                    translate(locale, template).contains("{clock}"),
                    "{template} lacks {{clock}} for {}",
                    locale.code()
                );
            }
            assert!(
                translate(locale, "tray.tooltipRecording").contains("{mode}"),
                "tray.tooltipRecording lacks {{mode}} for {}",
                locale.code()
            );
        }
    }

    #[test]
    fn formats_the_clock_as_total_minutes_and_seconds() {
        assert_eq!(format_clock(0.0), "00:00");
        assert_eq!(format_clock(-1_000.0), "00:00");
        assert_eq!(format_clock(f64::NAN), "00:00");
        assert_eq!(format_clock(59_999.0), "00:59");
        assert_eq!(format_clock(81_000.0), "01:21");
        assert_eq!(format_clock(75.0 * 60_000.0 + 3_000.0), "75:03");
    }

    #[test]
    fn extrapolates_the_clock_only_while_listening() {
        let start = Instant::now();
        let mut listening = at(
            1_000.0,
            DictationPhase::Listening,
            SessionMode::Dictation,
            Some("n1"),
        );
        listening.updated_at = start;
        let later = start + Duration::from_secs(80);
        assert_eq!(format_clock(elapsed_at(&listening, later)), "01:21");

        let paused = TrayDictation {
            phase: DictationPhase::Paused,
            ..listening
        };
        assert_eq!(format_clock(elapsed_at(&paused, later)), "00:01");
    }

    #[test]
    fn tooltips_and_titles_follow_the_phase() {
        let now = Instant::now();
        let listening = at(
            81_000.0,
            DictationPhase::Listening,
            SessionMode::Dictation,
            Some("n1"),
        );
        assert_eq!(
            tooltip_text(Locale::En, &listening, now),
            "Rumik — Recording Voice (01:21)"
        );
        assert_eq!(
            title_text(Locale::En, &listening, now).as_deref(),
            Some("01:21")
        );

        let meeting = TrayDictation {
            mode: SessionMode::Meeting,
            ..listening.clone()
        };
        assert_eq!(
            tooltip_text(Locale::En, &meeting, now),
            "Rumik — Recording Meeting (01:21)"
        );

        let paused = TrayDictation {
            phase: DictationPhase::Paused,
            ..listening
        };
        assert_eq!(
            tooltip_text(Locale::En, &paused, now),
            "Rumik — Paused (01:21)"
        );
        assert_eq!(
            title_text(Locale::En, &paused, now).as_deref(),
            Some("01:21")
        );

        for phase in [
            DictationPhase::Idle,
            DictationPhase::Error,
            DictationPhase::Starting,
        ] {
            let idle = at(0.0, phase, SessionMode::Dictation, None);
            assert_eq!(tooltip_text(Locale::En, &idle, now), "Rumik");
            assert_eq!(title_text(Locale::En, &idle, now), None);
        }
        let draining = at(
            81_000.0,
            DictationPhase::Draining,
            SessionMode::Dictation,
            Some("n1"),
        );
        assert_eq!(
            title_text(Locale::En, &draining, now).as_deref(),
            Some("Saving")
        );
        assert_eq!(
            title_text(Locale::Es, &draining, now).as_deref(),
            Some("Guardando")
        );
        assert_eq!(
            tooltip_text(Locale::En, &draining, now),
            "Rumik — Recording Voice (01:21)"
        );
    }

    #[test]
    fn idle_menu_keeps_the_existing_items_only() {
        let now = Instant::now();
        let slots = menu_slots(
            Locale::En,
            &at(0.0, DictationPhase::Idle, SessionMode::Dictation, None),
            now,
            Surface::Menu,
            None,
        );
        assert_eq!(
            slots,
            vec![
                open_recorder(),
                MenuSlot::Separator,
                MenuSlot::Show,
                MenuSlot::Separator,
                MenuSlot::Language,
                MenuSlot::Separator,
                MenuSlot::Quit,
            ]
        );
    }

    #[test]
    fn a_ready_update_is_offered_right_above_quit_on_every_surface() {
        let now = Instant::now();
        let idle = at(0.0, DictationPhase::Idle, SessionMode::Dictation, None);
        for surface in [Surface::Menu, Surface::Panel] {
            let slots = menu_slots(Locale::En, &idle, now, surface, Some("0.2.0"));
            assert_eq!(
                slots[slots.len() - 2..],
                [
                    MenuSlot::Action {
                        id: UPDATE_ID,
                        label: "Restart to update to 0.2.0".into(),
                    },
                    MenuSlot::Quit,
                ]
            );
        }
        // The menu is rebuilt only when its key changes, so the update has to be part of it.
        assert_ne!(
            MenuKey::of(&idle, Locale::En, None),
            MenuKey::of(&idle, Locale::En, Some("0.2.0"))
        );
    }

    #[test]
    fn listening_menu_shows_status_open_pause_stop_above_the_rest() {
        let now = Instant::now();
        let slots = menu_slots(
            Locale::En,
            &at(
                81_000.0,
                DictationPhase::Listening,
                SessionMode::Dictation,
                Some("n1"),
            ),
            now,
            Surface::Menu,
            None,
        );
        let summary: Vec<String> = slots
            .iter()
            .map(|slot| match slot {
                MenuSlot::Status(label) => format!("status:{label}"),
                MenuSlot::Action { id, label } => format!("{id}:{label}"),
                MenuSlot::Show => "show".into(),
                MenuSlot::Language => "language".into(),
                MenuSlot::Quit => "quit".into(),
                MenuSlot::Separator => "sep".into(),
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                "open-recorder:Open recorder",
                "sep",
                "status:● Voice · 01:21",
                "open-note:Open recording note",
                "pause:Pause recording",
                "stop:Stop recording",
                "sep",
                "show",
                "sep",
                "language",
                "sep",
                "quit",
            ]
        );
    }

    #[test]
    fn paused_menu_shows_resume_and_amber_status_and_draining_offers_stop_only() {
        let now = Instant::now();
        let paused = at(
            60_000.0,
            DictationPhase::Paused,
            SessionMode::Meeting,
            Some("n2"),
        );
        let slots = menu_slots(Locale::En, &paused, now, Surface::Menu, None);
        assert_eq!(slots[2], MenuSlot::Status("⏸ Paused · 01:00".into()));
        assert!(slots.contains(&MenuSlot::Action {
            id: RESUME_ID,
            label: "Resume recording".into(),
        }));
        assert!(!slots
            .iter()
            .any(|slot| matches!(slot, MenuSlot::Action { id: PAUSE_ID, .. })));

        let draining = at(
            60_000.0,
            DictationPhase::Draining,
            SessionMode::Meeting,
            Some("n2"),
        );
        let slots = menu_slots(Locale::En, &draining, now, Surface::Menu, None);
        assert_eq!(slots[2], MenuSlot::Status("● Meeting · 01:00".into()));
        assert!(slots.contains(&MenuSlot::Action {
            id: STOP_ID,
            label: "Stop recording".into(),
        }));
        assert!(!slots.iter().any(|slot| matches!(
            slot,
            MenuSlot::Action {
                id: PAUSE_ID | RESUME_ID,
                ..
            }
        )));
    }

    #[test]
    fn silent_listening_shows_the_warning_status_without_a_note_item_when_no_note() {
        let now = Instant::now();
        let mut warning = at(
            300_000.0,
            DictationPhase::Listening,
            SessionMode::Dictation,
            None,
        );
        warning.silence_warning = true;
        let slots = menu_slots(Locale::En, &warning, now, Surface::Menu, None);
        assert_eq!(slots[2], MenuSlot::Status("⚠ Silence · 05:00".into()));
        assert!(!slots.iter().any(|slot| matches!(
            slot,
            MenuSlot::Action {
                id: OPEN_NOTE_ID,
                ..
            }
        )));
    }

    #[test]
    fn menu_slots_translate_for_every_locale_while_active() {
        let now = Instant::now();
        let dictation = at(
            81_000.0,
            DictationPhase::Listening,
            SessionMode::Dictation,
            Some("n1"),
        );
        assert_eq!(
            menu_slots(Locale::Es, &dictation, now, Surface::Menu, None)[2],
            MenuSlot::Status("● Voz · 01:21".into())
        );
        assert_ne!(
            menu_slots(Locale::Es, &dictation, now, Surface::Menu, None),
            menu_slots(Locale::En, &dictation, now, Surface::Menu, None)
        );
    }

    #[test]
    fn a_refused_tray_command_becomes_a_notice_for_the_main_window() {
        let refused = || Err("the device is busy".to_string());
        for (command, phase_after, kind) in [
            (TrayCommand::Pause, DictationPhase::Listening, "pauseFailed"),
            (TrayCommand::Resume, DictationPhase::Paused, "resumeFailed"),
            // The device did not reopen, so the session ended.
            (TrayCommand::Resume, DictationPhase::Error, "resumeFailed"),
            // The member would think it records again, and it had ended.
            (TrayCommand::Resume, DictationPhase::Idle, "resumeFailed"),
            (TrayCommand::Stop, DictationPhase::Listening, "stopFailed"),
            (TrayCommand::Stop, DictationPhase::Paused, "stopFailed"),
            (TrayCommand::Pause, DictationPhase::Starting, "pauseFailed"),
            (TrayCommand::Stop, DictationPhase::Starting, "stopFailed"),
        ] {
            let notice = failure_notice(command, "s1".into(), refused(), phase_after)
                .unwrap_or_else(|| panic!("{command:?} in {phase_after:?} tells the member"));
            assert_eq!(notice.kind, kind);
            assert_eq!(notice.session_id, "s1");
            assert_eq!(notice.message, "the device is busy");
        }
    }

    #[test]
    fn a_command_that_never_returns_or_panics_counts_as_failed() {
        let (release, held) = std::sync::mpsc::channel::<()>();
        let stuck = run_with_timeout(Duration::from_millis(20), move || {
            let _ = held.recv();
            Ok(())
        });
        assert_eq!(stuck, Err(MSG_NO_ANSWER.to_owned()));
        drop(release);
        let wait = Duration::from_secs(5);
        assert_eq!(run_with_timeout(wait, || Ok(())), Ok(()));
        assert_eq!(
            run_with_timeout(wait, || Err("busy".into())),
            Err("busy".into())
        );
        assert!(run_with_timeout(wait, || panic!("expected in this test")).is_err());
    }

    #[test]
    fn a_tray_command_says_nothing_when_it_worked_or_was_already_done() {
        let quiet = |command, outcome, phase| {
            assert!(
                failure_notice(command, "s1".into(), outcome, phase).is_none(),
                "{command:?} in {phase:?}"
            );
        };
        quiet(TrayCommand::Stop, Ok(()), DictationPhase::Draining);
        let late = || Err("too late".to_string());
        quiet(TrayCommand::Pause, late(), DictationPhase::Paused);
        quiet(TrayCommand::Pause, late(), DictationPhase::Idle);
        quiet(TrayCommand::Resume, late(), DictationPhase::Listening);
        quiet(TrayCommand::Stop, late(), DictationPhase::Idle);
    }

    fn listening_with(edit: impl FnOnce(&mut TrayDictation)) -> TrayDictation {
        let mut state = at(
            81_000.0,
            DictationPhase::Listening,
            SessionMode::Meeting,
            Some("n1"),
        );
        edit(&mut state);
        state
    }

    #[test]
    fn the_glyph_follows_the_phase_the_mute_and_the_silence_guard() {
        assert_eq!(glyph_for(&listening_with(|_| {})), Glyph::Dot);
        assert_eq!(
            glyph_for(&listening_with(|state| state.mic_muted = true)),
            Glyph::MicOff
        );
        assert_eq!(
            glyph_for(&listening_with(|state| state.silence_warning = true)),
            Glyph::Warn
        );
        assert_eq!(
            glyph_for(&listening_with(|state| {
                state.silence = Some(SilenceNote { stop_in_ms: None })
            })),
            Glyph::Warn
        );
        // No speech outranks the mute: the member needs to act on it, a mute is deliberate.
        assert_eq!(
            glyph_for(&listening_with(|state| {
                state.mic_muted = true;
                state.silence_warning = true;
            })),
            Glyph::Warn
        );
        let paused = TrayDictation {
            phase: DictationPhase::Paused,
            ..listening_with(|_| {})
        };
        assert_eq!(glyph_for(&paused), Glyph::Pause);
        for phase in [
            DictationPhase::Idle,
            DictationPhase::Error,
            DictationPhase::Starting,
            DictationPhase::Draining,
        ] {
            let other = TrayDictation {
                phase,
                ..listening_with(|_| {})
            };
            assert_eq!(glyph_for(&other), Glyph::None, "{phase:?}");
        }
    }

    #[test]
    fn the_title_counts_the_stop_down_while_no_speech_is_heard() {
        let now = Instant::now();
        let silent = listening_with(|state| {
            state.silence = Some(SilenceNote {
                stop_in_ms: Some(272_000.0),
            })
        });
        assert_eq!(
            title_text(Locale::En, &silent, now).as_deref(),
            Some("04:32")
        );
        let later = now + Duration::from_secs(2);
        assert_eq!(
            title_text(Locale::En, &silent, later).as_deref(),
            Some("04:30")
        );
        let expired = now + Duration::from_secs(900);
        assert_eq!(
            title_text(Locale::En, &silent, expired).as_deref(),
            Some("00:00")
        );
        // Auto-stop off: there is nothing to count down, so the clock keeps running.
        let no_auto_stop =
            listening_with(|state| state.silence = Some(SilenceNote { stop_in_ms: None }));
        assert_eq!(
            title_text(Locale::En, &no_auto_stop, now).as_deref(),
            Some("01:21")
        );
    }

    #[test]
    fn the_tooltip_names_a_muted_microphone_and_a_pending_stop() {
        let now = Instant::now();
        let muted = listening_with(|state| state.mic_muted = true);
        assert_eq!(
            tooltip_text(Locale::En, &muted, now),
            "Rumik — Recording Meeting (01:21) · Microphone off"
        );
        let silent = listening_with(|state| {
            state.silence = Some(SilenceNote {
                stop_in_ms: Some(60_000.0),
            })
        });
        assert_eq!(
            tooltip_text(Locale::En, &silent, now),
            "Rumik — Recording Meeting (01:21) · stops in 01:00"
        );
        let paused = TrayDictation {
            phase: DictationPhase::Paused,
            pause_stop_in_ms: Some(90_000.0),
            ..listening_with(|_| {})
        };
        assert_eq!(
            tooltip_text(Locale::En, &paused, now),
            "Rumik — Paused (01:21) · stops in 01:30"
        );
    }

    #[test]
    fn the_panel_surface_keeps_only_the_app_entries_in_the_menu() {
        let now = Instant::now();
        for dictation in [
            at(0.0, DictationPhase::Idle, SessionMode::Dictation, None),
            listening_with(|_| {}),
            TrayDictation {
                phase: DictationPhase::Paused,
                ..listening_with(|_| {})
            },
        ] {
            assert_eq!(
                menu_slots(Locale::En, &dictation, now, Surface::Panel, None),
                vec![
                    MenuSlot::Show,
                    MenuSlot::Separator,
                    MenuSlot::Language,
                    MenuSlot::Separator,
                    MenuSlot::Quit,
                ]
            );
        }
    }

    #[test]
    fn the_menu_surface_always_offers_the_recorder_and_translates_it() {
        let now = Instant::now();
        let idle = at(0.0, DictationPhase::Idle, SessionMode::Dictation, None);
        assert_eq!(
            menu_slots(Locale::Es, &idle, now, Surface::Menu, None)[0],
            MenuSlot::Action {
                id: OPEN_RECORDER_ID,
                label: "Abrir grabadora".into(),
            }
        );
    }

    #[test]
    fn the_tray_state_stores_what_the_engine_publishes_and_clears_it_with_the_session() {
        let state = TrayState::new(Locale::En, Instant::now());
        let now = Instant::now();
        state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
            now,
        );
        assert_eq!(glyph_for(&state.snapshot().1), Glyph::Dot);
        state.set_silence_warning(true);
        assert_eq!(glyph_for(&state.snapshot().1), Glyph::Warn);
        state.apply_dictation(
            &state_event(DictationPhase::Paused, "s1", 5_000.0, None),
            now,
        );
        assert_eq!(glyph_for(&state.snapshot().1), Glyph::Pause);
        state.apply_dictation(&state_event(DictationPhase::Idle, "", 0.0, None), now);
        assert_eq!(glyph_for(&state.snapshot().1), Glyph::None);
    }

    #[test]
    fn a_published_state_carries_the_mute_the_silence_guard_and_the_pause_deadline() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        let mut event = state_event(DictationPhase::Listening, "s1", 0.0, None);
        event.mic_muted = true;
        event.silence = Some(SilenceGuard {
            silent_ms: 31_000,
            stop_in_ms: Some(29_000),
        });
        state.apply_dictation(&event, now);
        let stored = lock(&state.inner).dictation.clone();
        assert!(stored.mic_muted);
        assert_eq!(stop_in_at(&stored, now), Some(29_000.0));
        let mut paused = state_event(DictationPhase::Paused, "s1", 0.0, None);
        paused.pause_stop_in_ms = Some(120_000.0);
        state.apply_dictation(&paused, now);
        let stored = lock(&state.inner).dictation.clone();
        assert_eq!(stop_in_at(&stored, now), Some(120_000.0));
    }

    #[test]
    fn a_paused_countdown_keeps_the_one_ticker_until_it_ends() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        let listening = state_event(DictationPhase::Listening, "s1", 0.0, Some("n1"));
        assert_eq!(
            state.apply_dictation(&listening, now),
            TickerChange::Start(1)
        );
        let mut paused = state_event(DictationPhase::Paused, "s1", 500.0, Some("n1"));
        paused.pause_stop_in_ms = Some(90_000.0);
        assert_eq!(state.apply_dictation(&paused, now), TickerChange::None);
        assert!(state.ticker_is_current(1));
        // Auto-stop turned off while paused: nothing moves any more.
        paused.pause_stop_in_ms = None;
        assert_eq!(state.apply_dictation(&paused, now), TickerChange::Stop);
        assert!(!state.ticker_is_current(1));
    }

    #[test]
    fn exactly_one_ticker_runs_only_while_a_time_moves() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        assert_eq!(
            state.apply_dictation(&state_event(DictationPhase::Idle, "", 0.0, None), now),
            TickerChange::None
        );

        let start = state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
            now,
        );
        assert_eq!(start, TickerChange::Start(1));
        // Another Listening update keeps the same single ticker.
        assert_eq!(
            state.apply_dictation(
                &state_event(DictationPhase::Listening, "s1", 500.0, Some("n1")),
                now
            ),
            TickerChange::None
        );
        assert_eq!(
            state.apply_dictation(
                &state_event(DictationPhase::Paused, "s1", 500.0, Some("n1")),
                now
            ),
            TickerChange::Stop
        );

        // Resuming starts a fresh ticker; a stale id never passes the gate.
        let resumed = state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 500.0, Some("n1")),
            now,
        );
        assert_eq!(resumed, TickerChange::Start(2));
        assert!(state.ticker_is_current(2));
        assert!(!state.ticker_is_current(1));
        assert!(tick_is_current(Some(2), &state.snapshot().1, 2));
        assert!(!tick_is_current(Some(2), &TrayDictation::idle(now), 2));

        // Leaving Listening with no countdown stops the ticker, and no tick lands after Idle/Error.
        for phase in [
            DictationPhase::Draining,
            DictationPhase::Paused,
            DictationPhase::Idle,
            DictationPhase::Error,
        ] {
            let state = TrayState::new(Locale::En, now);
            let started = state.apply_dictation(
                &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
                now,
            );
            assert_eq!(started, TickerChange::Start(1));
            assert_eq!(
                state.apply_dictation(&state_event(phase, "s1", 0.0, Some("n1")), now),
                TickerChange::Stop
            );
            assert!(!state.ticker_is_current(1));
        }
    }

    #[test]
    fn ticker_fires_until_stopped_and_a_rejected_tick_ends_it() {
        let ticks = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&ticks);
        let ticker = spawn_ticker(Duration::from_millis(2), move || {
            counter.fetch_add(1, Ordering::SeqCst);
            true
        })
        .expect("ticker thread starts");
        let deadline = Instant::now() + Duration::from_secs(2);
        while ticks.load(Ordering::SeqCst) < 2 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(ticks.load(Ordering::SeqCst) >= 2);
        ticker.stop();
        let after_stop = ticks.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(10));
        assert_eq!(ticks.load(Ordering::SeqCst), after_stop);

        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counter = Arc::clone(&calls);
        let ticker = spawn_ticker(Duration::from_millis(1), move || {
            counter.fetch_add(1, Ordering::SeqCst);
            false
        })
        .expect("ticker thread starts");
        let deadline = Instant::now() + Duration::from_secs(2);
        while calls.load(Ordering::SeqCst) == 0 && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(1));
        }
        ticker.stop();
        std::thread::sleep(Duration::from_millis(10));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn silence_warning_clears_on_pause_idle_error_and_a_new_session() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
            now,
        );
        state.set_silence_warning(true);
        assert!(state.snapshot().1.silence_warning);

        // Paused clears a standing warning; a later silenceWarning notice while paused is ignored.
        state.apply_dictation(
            &state_event(DictationPhase::Paused, "s1", 0.0, Some("n1")),
            now,
        );
        assert!(!state.snapshot().1.silence_warning);
        state.set_silence_warning(true);
        assert!(!state.snapshot().1.silence_warning);

        // A new session clears it even when the phase stays Listening.
        state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
            now,
        );
        state.set_silence_warning(true);
        state.apply_dictation(
            &state_event(DictationPhase::Listening, "s2", 0.0, Some("n1")),
            now,
        );
        assert!(!state.snapshot().1.silence_warning);

        for phase in [DictationPhase::Idle, DictationPhase::Error] {
            state.apply_dictation(
                &state_event(DictationPhase::Listening, "s2", 0.0, Some("n1")),
                now,
            );
            state.set_silence_warning(true);
            state.apply_dictation(&state_event(phase, "s2", 0.0, Some("n1")), now);
            assert!(!state.snapshot().1.silence_warning);
        }
    }

    #[test]
    fn locale_refresh_keeps_the_active_dictation_state() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        state.apply_dictation(
            &state_event(DictationPhase::Listening, "s1", 81_000.0, Some("n1")),
            now,
        );
        state.set_locale(Locale::Es);
        let (locale, dictation) = state.snapshot();
        assert_eq!(locale, Locale::Es);
        assert_eq!(dictation.phase, DictationPhase::Listening);
        assert_eq!(dictation.note_id.as_deref(), Some("n1"));
        assert_eq!(
            menu_slots(locale, &dictation, now, Surface::Menu, None)[2],
            MenuSlot::Status("● Voz · 01:21".into())
        );
    }

    #[test]
    fn quitting_blocks_a_new_ticker_while_state_still_updates() {
        let now = Instant::now();
        let state = TrayState::new(Locale::En, now);
        assert!(state.begin_quit());
        assert_eq!(
            state.apply_dictation(
                &state_event(DictationPhase::Listening, "s1", 0.0, Some("n1")),
                now
            ),
            TickerChange::None
        );
        assert_eq!(state.snapshot().1.phase, DictationPhase::Listening);
        assert!(!state.ticker_is_current(1));
    }

    #[test]
    fn status_text_ticks_while_listening_without_a_phase_change() {
        let start = Instant::now();
        let mut listening = at(
            81_000.0,
            DictationPhase::Listening,
            SessionMode::Dictation,
            Some("n1"),
        );
        listening.updated_at = start;
        assert_eq!(
            status_text(Locale::En, &listening, start).as_deref(),
            Some("● Voice · 01:21")
        );
        assert_eq!(
            status_text(Locale::En, &listening, start + Duration::from_secs(1)).as_deref(),
            Some("● Voice · 01:22")
        );
        let paused = TrayDictation {
            phase: DictationPhase::Paused,
            ..listening.clone()
        };
        assert_eq!(
            status_text(Locale::En, &paused, start + Duration::from_secs(5)).as_deref(),
            Some("⏸ Paused · 01:21")
        );
        let mut warning = listening;
        warning.silence_warning = true;
        assert_eq!(
            status_text(Locale::En, &warning, start).as_deref(),
            Some("⚠ Silence · 01:21")
        );
        assert_eq!(
            status_text(
                Locale::En,
                &at(0.0, DictationPhase::Idle, SessionMode::Dictation, None),
                start
            ),
            None
        );
    }

    #[test]
    fn quit_exits_at_the_deadline_even_when_stop_blocks_past_it() {
        let active = Arc::new(AtomicBool::new(true));
        let wait_active = Arc::clone(&active);
        let stop_active = Arc::clone(&active);
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let release_stop = Arc::clone(&release);
        let (stop_started_tx, stop_started_rx) = std::sync::mpsc::channel();
        let (stop_done_tx, stop_done_rx) = std::sync::mpsc::channel();
        let exited = Arc::new(AtomicBool::new(false));
        let exit_flag = Arc::clone(&exited);
        let deadline = Instant::now() + Duration::from_millis(80);
        let started = Instant::now();

        run_quit_sequence(
            deadline,
            move || wait_active.load(Ordering::SeqCst),
            move || {
                stop_started_tx.send(()).unwrap();
                let (lock, wake) = &*release_stop;
                let guard = lock.lock().unwrap_or_else(|error| error.into_inner());
                let _ = wake
                    .wait_timeout_while(guard, Duration::from_secs(5), |released| !*released)
                    .unwrap_or_else(|error| error.into_inner());
                stop_active.store(false, Ordering::SeqCst);
                stop_done_tx.send(()).unwrap();
            },
            move || exit_flag.store(true, Ordering::SeqCst),
        );
        let elapsed = started.elapsed();

        assert!(exited.load(Ordering::SeqCst), "exit ran at the deadline");
        assert!(active.load(Ordering::SeqCst), "stop() is still blocked");
        assert!(
            elapsed >= Duration::from_millis(70),
            "waited for the deadline: {elapsed:?}"
        );
        assert!(elapsed < Duration::from_secs(1), "bounded: {elapsed:?}");
        stop_started_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("stop started off the waiting thread");
        assert!(
            stop_done_rx.try_recv().is_err(),
            "exit did not wait for the blocked stop()"
        );

        {
            let (lock, wake) = &*release;
            *lock.lock().unwrap_or_else(|error| error.into_inner()) = true;
            wake.notify_all();
        }
        stop_done_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("blocked stop() released after the test");
    }

    #[test]
    fn quit_waits_for_a_normal_flush_and_runs_stop_off_the_waiting_thread() {
        let active = Arc::new(AtomicBool::new(true));
        let wait_active = Arc::clone(&active);
        let stop_active = Arc::clone(&active);
        let (stop_tx, stop_rx) = std::sync::mpsc::channel();
        let (exit_tx, exit_rx) = std::sync::mpsc::channel();
        let started = Instant::now();
        run_quit_sequence(
            Instant::now() + Duration::from_secs(2),
            move || wait_active.load(Ordering::SeqCst),
            move || {
                stop_tx.send(std::thread::current().id()).unwrap();
                std::thread::sleep(Duration::from_millis(30));
                stop_active.store(false, Ordering::SeqCst);
            },
            move || exit_tx.send(Instant::now()).unwrap(),
        );

        let exited_at = exit_rx.try_recv().expect("exit ran");
        let stop_thread = stop_rx.try_recv().expect("stop ran");
        assert_ne!(stop_thread, std::thread::current().id());
        assert!(exited_at.duration_since(started) >= Duration::from_millis(25));
        assert!(!active.load(Ordering::SeqCst));
    }

    #[test]
    fn quit_sequence_stops_a_starting_session() {
        let active = Arc::new(AtomicBool::new(true));
        let wait_active = Arc::clone(&active);
        let stop_active = Arc::clone(&active);
        let stops = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let stop_count = Arc::clone(&stops);
        let (exit_tx, exit_rx) = std::sync::mpsc::channel();
        run_quit_sequence(
            Instant::now() + Duration::from_secs(2),
            move || wait_active.load(Ordering::SeqCst),
            move || {
                stop_count.fetch_add(1, Ordering::SeqCst);
                stop_active.store(false, Ordering::SeqCst);
            },
            move || exit_tx.send(()).unwrap(),
        );
        assert!(exit_rx.try_recv().is_ok());
        assert_eq!(stops.load(Ordering::SeqCst), 1);
        assert!(!active.load(Ordering::SeqCst));
    }

    #[test]
    fn quit_sequence_waits_for_a_paused_session_to_drain() {
        let active = Arc::new(AtomicBool::new(true));
        let wait_active = Arc::clone(&active);
        let worker_active = Arc::clone(&active);
        let started = Instant::now();
        let (exit_tx, exit_rx) = std::sync::mpsc::channel();
        run_quit_sequence(
            Instant::now() + Duration::from_secs(2),
            move || wait_active.load(Ordering::SeqCst),
            move || {
                std::thread::spawn(move || {
                    std::thread::sleep(Duration::from_millis(30));
                    worker_active.store(false, Ordering::SeqCst);
                });
            },
            move || exit_tx.send(()).unwrap(),
        );
        assert!(exit_rx.try_recv().is_ok());
        assert!(started.elapsed() >= Duration::from_millis(20));
        assert!(!active.load(Ordering::SeqCst));
    }

    #[test]
    fn quit_sequence_waits_for_a_draining_session() {
        let active = Arc::new(AtomicBool::new(true));
        let worker_active = Arc::clone(&active);
        std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            worker_active.store(false, Ordering::SeqCst);
        });
        let wait_active = Arc::clone(&active);
        let stops = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let stop_count = Arc::clone(&stops);
        let started = Instant::now();
        let (exit_tx, exit_rx) = std::sync::mpsc::channel();
        run_quit_sequence(
            Instant::now() + Duration::from_secs(2),
            move || wait_active.load(Ordering::SeqCst),
            move || {
                stop_count.fetch_add(1, Ordering::SeqCst);
            },
            move || exit_tx.send(()).unwrap(),
        );
        assert!(exit_rx.try_recv().is_ok());
        assert!(started.elapsed() >= Duration::from_millis(20));
        assert_eq!(stops.load(Ordering::SeqCst), 1);
        assert!(!active.load(Ordering::SeqCst));
    }

    #[test]
    fn quit_sequence_ignores_a_second_click_while_the_first_is_waiting() {
        let state = Arc::new(TrayState::new(Locale::En, Instant::now()));
        let active = Arc::new(AtomicBool::new(true));
        let stop_active = Arc::clone(&active);
        let stops = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let stop_count = Arc::clone(&stops);
        let exits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let exit_count = Arc::clone(&exits);
        let (started_tx, started_rx) = std::sync::mpsc::channel();
        let release = Arc::new((Mutex::new(false), Condvar::new()));
        let release_stop = Arc::clone(&release);

        let first_state = Arc::clone(&state);
        let handle = std::thread::spawn(move || {
            if !first_state.begin_quit() {
                return;
            }
            let wait_active = Arc::clone(&active);
            run_quit_sequence(
                Instant::now() + Duration::from_secs(2),
                move || wait_active.load(Ordering::SeqCst),
                move || {
                    stop_count.fetch_add(1, Ordering::SeqCst);
                    started_tx.send(()).unwrap();
                    let (lock, wake) = &*release_stop;
                    let guard = lock.lock().unwrap_or_else(|error| error.into_inner());
                    let _ = wake
                        .wait_timeout_while(guard, Duration::from_secs(5), |released| !*released)
                        .unwrap_or_else(|error| error.into_inner());
                    stop_active.store(false, Ordering::SeqCst);
                },
                move || {
                    exit_count.fetch_add(1, Ordering::SeqCst);
                },
            );
        });

        started_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("first quit is waiting");
        assert!(
            !state.begin_quit(),
            "a second click while the first is waiting is ignored"
        );
        {
            let (lock, wake) = &*release;
            *lock.lock().unwrap_or_else(|error| error.into_inner()) = true;
            wake.notify_all();
        }
        handle.join().expect("first quit finishes");
        assert_eq!(stops.load(Ordering::SeqCst), 1);
        assert_eq!(exits.load(Ordering::SeqCst), 1);
    }
}
