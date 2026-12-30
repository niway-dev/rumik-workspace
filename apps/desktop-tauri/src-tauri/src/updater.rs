//! Auto-update. Only release builds check.
//!
//! On launch, every few hours ([`CHECK_EVERY`]: closing the window leaves the app in the tray, so a
//! launch can be days away) and when the member asks (the macOS app menu, or Settings), the app
//! asks the endpoint in `tauri.conf.json` (`plugins.updater`) for a newer signed build. What
//! happens next depends on how the app was installed ([`policy`]):
//!
//! - **macOS app, Linux AppImage**: the file is replaced in place while the app runs, so it is
//!   installed at once and the new version runs from the next start.
//! - **Windows installer**: the updater starts the installer and ends this process, so nothing is
//!   installed until the member asks. The installer then starts from `RunEvent::Exit`
//!   ([`finish_on_exit`]), after the same cleanup as any other quit.
//! - **`.deb` and `.rpm`**: the system asks for an administrator password, so this waits for the
//!   member too.
//!
//! In every case the tray gets a "Restart to update" entry and the main window a notice. Both end
//! in [`restart_to_update`]. The checks live here, in Rust, so the webview needs no updater
//! permission: it can only read the state, ask for a check and ask for the restart.
//!
//! The feed is `latest.json` on the fixed `desktop-tauri-latest` release, which moves only when a
//! desktop release is published. A failed check is logged, never fatal, and shown only to a member
//! who asked for it. See the README's "Auto-update" section.

use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_specta::Event;

use crate::tray;

/// How long after a check that worked the next one runs.
const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// The same after a check that failed: a computer that starts at login may not be online yet.
const RETRY_AFTER: Duration = Duration::from_secs(30 * 60);
/// How often the wall clock is read. A timer alone stops while the computer sleeps.
const CLOCK_POLL: Duration = Duration::from_secs(5 * 60);
/// The updater sets no limits of its own, and a check that never ends would block every later one.
const FEED_TIMEOUT: Duration = Duration::from_secs(30);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// How long the exit waits for an install that is running. It is long enough to replace the app or
/// for the package manager to finish, and ends a password prompt nobody answers.
const INSTALL_ON_EXIT_TIMEOUT: Duration = Duration::from_secs(10);
const INSTALL_POLL: Duration = Duration::from_millis(50);
/// Holds the version a Windows installer was started for, until the next start reads it.
const ATTEMPT_FILE: &str = "update-attempt.txt";

/// What the last check for updates came to.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum UpdateCheck {
    /// Nothing to say: not checked yet, or an update is ready.
    #[default]
    Idle,
    Checking,
    Downloading,
    UpToDate,
    /// A check the member asked for did not finish. A failed check on the timer goes back to `Idle`.
    Failed,
    /// This copy does not update itself: a debug build, or one with no published bundle.
    Unsupported,
}

/// What the renderer shows about updates. Also the payload of [`UpdateStatusChanged`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// The version that is running.
    pub current_version: String,
    pub check: UpdateCheck,
    /// The member asked and has no other place to read the answer, so the window says it now, even
    /// when nothing changed.
    pub announce: bool,
    /// The version a restart brings, once it is ready.
    pub ready_version: Option<String>,
    /// True after an install the member asked for did not happen (a cancelled password, or a
    /// Windows installer that did not finish before this start).
    pub install_failed: bool,
}

/// The update state changed.
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct UpdateStatusChanged(pub UpdateStatus);

/// When an update may be installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Policy {
    /// Installing does not disturb the running app.
    InBackground,
    /// Installing ends the app or asks for a password: only when the member asks.
    OnRestart,
    /// Not installed from a bundle this app publishes, so there is nothing to replace.
    Never,
}

fn policy(bundle: Option<BundleType>) -> Policy {
    match bundle {
        Some(BundleType::App | BundleType::AppImage) => Policy::InBackground,
        Some(BundleType::Nsis | BundleType::Msi | BundleType::Deb | BundleType::Rpm) => {
            Policy::OnRestart
        }
        _ => Policy::Never,
    }
}

/// Who asked for a check.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Trigger {
    Timer,
    /// Settings shows the answer in its own row.
    Settings,
    /// A menu shows no answer, so the window has to. Only macOS has an app menu.
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Menu,
}

type CheckResult = Result<UpdateCheck, Box<dyn std::error::Error + Send + Sync>>;

/// An update downloaded and verified, waiting for the member's restart.
#[derive(Clone)]
struct Package {
    update: Update,
    bytes: Vec<u8>,
}

#[derive(Default)]
struct Inner {
    status: UpdateStatus,
    /// `None` when the update is already in place and only a restart is missing.
    package: Option<Package>,
    /// The member asked for the restart; a second request is ignored until it fails.
    restarting: bool,
    /// The app is leaving through that restart, not through a quit that came first.
    restart_won: bool,
    /// The app or its package is being replaced on disk. The exit waits for it.
    installing: bool,
    /// The app is exiting: nothing may be installed from here on, except by the exit itself.
    exiting: bool,
    /// The last start asked a Windows installer for a newer version and this is still the old one.
    last_install_failed: bool,
    /// A member is waiting for the check that is running.
    asked: bool,
    /// The version that could not be installed. The timer leaves it alone: on macOS the install may
    /// have asked for a password that the member declined, and must not ask again by itself.
    refused_version: Option<String>,
}

#[derive(Default)]
pub struct UpdateStore(Mutex<Inner>);

impl UpdateStore {
    pub fn new(current_version: String) -> Self {
        let store = Self::default();
        {
            let mut inner = store.lock();
            inner.status.current_version = current_version;
            if !updates_itself() {
                inner.status.check = UpdateCheck::Unsupported;
            }
        }
        store
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn status(&self) -> UpdateStatus {
        self.lock().status.clone()
    }

    /// Claims the check: `true` when the caller has to run it. One runs at a time, and a member who
    /// asks while the timer's is running gets that one's answer.
    fn begin_check(&self, trigger: Trigger) -> (bool, UpdateStatus) {
        let mut inner = self.lock();
        let running = matches!(
            inner.status.check,
            UpdateCheck::Checking | UpdateCheck::Downloading
        );
        let start = !running && !inner.restarting && inner.status.check != UpdateCheck::Unsupported;
        if start {
            inner.status.check = UpdateCheck::Checking;
        }
        if start || running {
            inner.asked |= trigger != Trigger::Timer;
            inner.status.announce |= trigger == Trigger::Menu;
            return (start, inner.status.clone());
        }
        // Nothing will run, so this is the whole answer.
        let answer = UpdateStatus {
            announce: trigger == Trigger::Menu,
            ..inner.status.clone()
        };
        (false, answer)
    }

    /// Whether this version still has to be downloaded and installed.
    fn wants(&self, version: &str) -> bool {
        let inner = self.lock();
        let ready = inner.status.ready_version.as_deref() == Some(version);
        let refused = inner.refused_version.as_deref() == Some(version);
        !inner.restarting && !ready && (inner.asked || !refused)
    }

    fn downloading(&self) -> UpdateStatus {
        let mut inner = self.lock();
        inner.status.check = UpdateCheck::Downloading;
        inner.status.clone()
    }

    fn refused(&self, version: String) {
        self.lock().refused_version = Some(version);
    }

    /// Keeps the update for the member's restart, unless they already restarted into an earlier one.
    fn ready(&self, version: String, package: Option<Package>) {
        let mut inner = self.lock();
        if inner.restarting {
            return;
        }
        inner.status.ready_version = Some(version);
        inner.status.install_failed = std::mem::take(&mut inner.last_install_failed);
        inner.package = package;
    }

    /// Ends the check. The answer still carries `announce`; the stored status no longer does.
    fn end_check(&self, result: Option<UpdateCheck>) -> UpdateStatus {
        let mut inner = self.lock();
        inner.status.check = match result {
            Some(check) => check,
            None if inner.asked => UpdateCheck::Failed,
            None => UpdateCheck::Idle,
        };
        inner.asked = false;
        let answer = inner.status.clone();
        inner.status.announce = false;
        answer
    }

    /// Claims the restart. `None` when no update is ready or a restart is already on its way.
    fn begin_restart(&self) -> Option<Option<Package>> {
        let mut inner = self.lock();
        if inner.status.ready_version.is_none() || inner.restarting {
            return None;
        }
        inner.restarting = true;
        inner.status.install_failed = false;
        Some(inner.package.clone())
    }

    /// The install did not happen: the update stays ready, so the member can try again.
    fn restart_failed(&self) -> UpdateStatus {
        let mut inner = self.lock();
        inner.restarting = false;
        inner.status.install_failed = true;
        UpdateStatus {
            announce: true,
            ..inner.status.clone()
        }
    }

    /// Claims the replacement of the app on disk. `false` once the app is exiting.
    fn begin_install(&self) -> bool {
        let mut inner = self.lock();
        inner.installing = !inner.exiting;
        inner.installing
    }

    fn end_install(&self) {
        self.lock().installing = false;
    }

    /// Stops new installs and waits for the one that is running, so the exit never cuts it in half.
    /// `false` when it did not end in time.
    fn wait_for_install(&self, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        self.lock().exiting = true;
        while self.lock().installing {
            if Instant::now() >= deadline {
                return false;
            }
            std::thread::sleep(INSTALL_POLL);
        }
        true
    }

    /// The package to install while the app exits, only when the exit is the restart the member
    /// asked for. A plain quit or an OS shutdown must never start an installer.
    fn take_for_exit(&self) -> Option<Package> {
        let mut inner = self.lock();
        inner.restart_won.then(|| inner.package.take()).flatten()
    }
}

fn publish(app: &AppHandle, status: UpdateStatus) {
    tray::sync_update(app, status.ready_version.clone());
    if let Err(error) = UpdateStatusChanged(status).emit(app) {
        eprintln!("could not publish the update state: {error}");
    }
}

/// A debug build is not an installed app: it must not replace itself with a release.
fn updates_itself() -> bool {
    !cfg!(debug_assertions) && policy(tauri::utils::platform::bundle_type()) != Policy::Never
}

/// Whether the next check on the timer is due. A clock set back counts as due.
fn is_due(last: SystemTime, now: SystemTime, wait: Duration) -> bool {
    now.duration_since(last)
        .map_or(true, |elapsed| elapsed >= wait)
}

/// Checks now and then every few hours, for as long as the app runs.
pub fn spawn_background_checks(app: AppHandle) {
    if !updates_itself() {
        eprintln!("update checks are off: this build was not installed from a published bundle");
        return;
    }
    if let Some(attempted) = take_attempt(&app) {
        let failed = is_older(&app.package_info().version, &attempted);
        app.state::<UpdateStore>().lock().last_install_failed = failed;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            let last = SystemTime::now();
            let worked = run_check(&app, Trigger::Timer).await;
            let wait = if worked { CHECK_EVERY } else { RETRY_AFTER };
            while !is_due(last, SystemTime::now(), wait) {
                tokio::time::sleep(CLOCK_POLL).await;
            }
        }
    });
}

fn attempt_path(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_data_dir().ok()?.join(ATTEMPT_FILE))
}

/// The version the last exit started an installer for, once.
fn take_attempt(app: &AppHandle) -> Option<String> {
    let path = attempt_path(app)?;
    let attempted = std::fs::read_to_string(&path).ok()?;
    if let Err(error) = std::fs::remove_file(&path) {
        eprintln!("could not remove {}: {error}", path.display());
    }
    Some(attempted)
}

/// Whether `current` is older than the version in `other`. Text that is no version is not newer.
fn is_older<V: FromStr + PartialOrd>(current: &V, other: &str) -> bool {
    other
        .trim()
        .parse::<V>()
        .is_ok_and(|other| *current < other)
}

/// "Check for Updates…" in the macOS app menu. The answer is a notice in the main window, which may
/// be hidden.
#[cfg(target_os = "macos")]
pub fn check_from_menu(app: &AppHandle) {
    tray::show_main_window(app);
    spawn_check(app.clone(), Trigger::Menu);
}

fn spawn_check(app: AppHandle, trigger: Trigger) {
    drop(tauri::async_runtime::spawn(async move {
        run_check(&app, trigger).await;
    }));
}

/// Runs a check, unless one is running, and publishes each step. `false` when it failed.
async fn run_check(app: &AppHandle, trigger: Trigger) -> bool {
    let store = app.state::<UpdateStore>();
    let (start, status) = store.begin_check(trigger);
    publish(app, status);
    if !start {
        return true;
    }
    let result = fetch(app, &store)
        .await
        .inspect_err(|error| eprintln!("update check failed: {error}"))
        .ok();
    publish(app, store.end_check(result));
    result.is_some()
}

/// Asks the feed for a newer version, then downloads it and, where that is safe, installs it.
async fn fetch(app: &AppHandle, store: &UpdateStore) -> CheckResult {
    let updater = app.updater()?;
    let Some(update) = tokio::time::timeout(FEED_TIMEOUT, updater.check()).await?? else {
        return Ok(UpdateCheck::UpToDate);
    };
    let version = update.version.clone();
    if !store.wants(&version) {
        return Ok(UpdateCheck::Idle);
    }
    publish(app, store.downloading());
    let bytes = tokio::time::timeout(
        DOWNLOAD_TIMEOUT,
        update.download(|_chunk, _total| {}, || {}),
    )
    .await??;
    if policy(tauri::utils::platform::bundle_type()) != Policy::InBackground {
        store.ready(version, Some(Package { update, bytes }));
        return Ok(UpdateCheck::Idle);
    }
    // The app is exiting: leave it as it is.
    if !store.begin_install() {
        return Ok(UpdateCheck::Idle);
    }
    // It writes to disk and on macOS may wait for an administrator password.
    let installed = tauri::async_runtime::spawn_blocking(move || update.install(&bytes)).await;
    store.end_install();
    if !matches!(installed, Ok(Ok(()))) {
        store.refused(version.clone());
    }
    installed??;
    store.ready(version, None);
    Ok(UpdateCheck::Idle)
}

/// Installs the ready update if it still has to be, then restarts through the tray's quit flow,
/// which first stops and saves a recording.
pub fn restart_to_update(app: &AppHandle) {
    // A quit that is saving a recording is already on its way out.
    if tray::is_leaving(app) {
        return;
    }
    let Some(package) = app.state::<UpdateStore>().begin_restart() else {
        return;
    };
    // The Windows installer ends this process, so it is the last thing the exit does.
    let Some(package) = package.filter(|_| !cfg!(windows)) else {
        tray::restart_from_tray(app);
        return;
    };
    let app = app.clone();
    // The password prompt blocks until it is answered.
    drop(tauri::async_runtime::spawn_blocking(move || {
        let store = app.state::<UpdateStore>();
        if !store.begin_install() {
            return;
        }
        let installed = package.update.install(&package.bytes);
        store.end_install();
        match installed {
            Ok(()) => tray::restart_from_tray(&app),
            Err(error) => {
                eprintln!("could not install the update: {error}");
                let status = store.restart_failed();
                // The tray menu has closed and the window may be hidden: say it where it is read.
                tray::show_main_window(&app);
                publish(&app, status);
            }
        }
    }));
}

/// The tray's quit flow accepted the restart: a quit that came first would have refused it.
pub fn restart_won(app: &AppHandle) {
    if let Some(store) = app.try_state::<UpdateStore>() {
        store.lock().restart_won = true;
    }
}

/// Call it last in `RunEvent::Exit`. It waits for an install that is running. On Windows it then
/// starts the installer of the update the member asked for, which ends the process and opens the
/// new version. When the installer cannot start this returns, and the restart opens the current
/// version again, which says so ([`take_attempt`]).
pub fn finish_on_exit(app: &AppHandle) {
    let Some(store) = app.try_state::<UpdateStore>() else {
        return;
    };
    if !store.wait_for_install(INSTALL_ON_EXIT_TIMEOUT) {
        eprintln!("the update did not finish installing before the exit deadline; exiting anyway");
    }
    if !cfg!(windows) {
        return;
    }
    let Some(package) = store.take_for_exit() else {
        return;
    };
    // Written before, because a started installer ends this process.
    let written = attempt_path(app).map(|path| std::fs::write(path, &package.update.version));
    if let Some(Err(error)) = written {
        eprintln!("could not note the update attempt: {error}");
    }
    if let Err(error) = package.update.install(&package.bytes) {
        eprintln!("could not start the update installer: {error}");
    }
}

#[tauri::command]
#[specta::specta]
pub fn update_status(store: State<'_, UpdateStore>) -> UpdateStatus {
    store.status()
}

/// The "Check for updates" button in Settings. The answer comes as [`UpdateStatusChanged`].
#[tauri::command]
#[specta::specta]
pub fn update_check(app: AppHandle) {
    spawn_check(app, Trigger::Settings);
}

#[tauri::command]
#[specta::specta]
pub fn update_restart(app: AppHandle) {
    restart_to_update(&app);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_bundles_replaced_in_place_install_without_being_asked() {
        for bundle in [BundleType::App, BundleType::AppImage] {
            assert_eq!(policy(Some(bundle)), Policy::InBackground);
        }
        for bundle in [
            BundleType::Nsis,
            BundleType::Msi,
            BundleType::Deb,
            BundleType::Rpm,
        ] {
            assert_eq!(policy(Some(bundle)), Policy::OnRestart);
        }
        assert_eq!(policy(None), Policy::Never);
    }

    #[test]
    fn a_restart_needs_a_ready_update_and_happens_once() {
        let store = UpdateStore::default();
        assert!(store.begin_restart().is_none());

        store.ready("0.2.0".into(), None);
        assert!(store.begin_restart().is_some());
        assert!(store.begin_restart().is_none(), "already restarting");
    }

    #[test]
    fn a_failed_install_keeps_the_update_ready_for_another_try() {
        let store = UpdateStore::default();
        store.ready("0.2.0".into(), None);
        assert!(store.begin_restart().is_some());

        let status = store.restart_failed();
        assert_eq!(status.ready_version.as_deref(), Some("0.2.0"));
        assert!(status.install_failed);
        assert!(status.announce, "a second failure is said again");

        assert!(store.begin_restart().is_some());
        assert!(!store.status().install_failed);
    }

    #[test]
    fn the_exit_waits_for_a_running_install_and_allows_no_new_one() {
        let store = std::sync::Arc::new(UpdateStore::default());
        assert!(store.begin_install());
        assert!(!store.wait_for_install(Duration::ZERO), "still installing");

        let installer = std::sync::Arc::clone(&store);
        let install = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(100));
            installer.end_install();
        });
        assert!(store.wait_for_install(Duration::from_secs(10)));
        install.join().expect("installer thread");
        assert!(!store.begin_install(), "the app is exiting");
    }

    #[test]
    fn a_start_on_the_old_version_after_an_installer_offers_another_try() {
        // Any ordered type that parses from text; the app passes its semver version.
        assert!(is_older(&2_u32, "3\n"));
        assert!(!is_older(&2_u32, "2"));
        assert!(!is_older(&2_u32, "1"));
        assert!(!is_older(&2_u32, "not a version"));

        let store = UpdateStore::default();
        store.lock().last_install_failed = true;
        store.ready("999.0.0".into(), None);
        assert!(store.status().install_failed);
        store.ready("999.0.1".into(), None);
        assert!(!store.status().install_failed, "once");
    }

    #[test]
    fn a_newer_version_leaves_a_restart_on_its_way_alone() {
        let store = UpdateStore::default();
        store.ready("0.2.0".into(), None);
        assert!(store.begin_restart().is_some());

        store.ready("0.3.0".into(), None);
        assert_eq!(store.status().ready_version.as_deref(), Some("0.2.0"));
    }

    #[test]
    fn the_ready_version_is_what_the_renderer_reads() {
        let store = UpdateStore::default();
        assert_eq!(store.status(), UpdateStatus::default());
        store.ready("0.2.0".into(), None);
        assert_eq!(store.status().ready_version.as_deref(), Some("0.2.0"));
    }

    #[test]
    fn a_debug_build_says_its_version_and_never_checks() {
        let store = UpdateStore::new("0.1.0".into());
        assert_eq!(store.status().current_version, "0.1.0");

        let (start, answer) = store.begin_check(Trigger::Menu);
        assert!(!start);
        assert_eq!(answer.check, UpdateCheck::Unsupported);
        assert!(answer.announce, "the menu still gets an answer");
        assert!(!store.status().announce);
    }

    #[test]
    fn a_menu_check_joins_the_one_that_is_running() {
        let store = UpdateStore::default();
        let (start, status) = store.begin_check(Trigger::Timer);
        assert!(start);
        assert!(!status.announce);

        let (start, status) = store.begin_check(Trigger::Menu);
        assert!(!start, "one check at a time");
        assert!(status.announce);

        assert!(store.end_check(Some(UpdateCheck::UpToDate)).announce);
        assert!(!store.status().announce, "said once");
        assert!(store.begin_check(Trigger::Timer).0, "free again");
    }

    #[test]
    fn only_a_member_who_asked_reads_that_a_check_failed() {
        let store = UpdateStore::default();
        store.begin_check(Trigger::Timer);
        assert_eq!(store.end_check(None).check, UpdateCheck::Idle);

        store.begin_check(Trigger::Settings);
        let answer = store.end_check(None);
        assert_eq!(answer.check, UpdateCheck::Failed);
        assert!(!answer.announce, "Settings shows it in its own row");
    }

    #[test]
    fn a_ready_update_is_kept_and_not_downloaded_again() {
        let store = UpdateStore::default();
        store.begin_check(Trigger::Timer);
        assert!(store.wants("0.2.0"));
        store.ready("0.2.0".into(), None);
        store.end_check(Some(UpdateCheck::Idle));

        store.begin_check(Trigger::Menu);
        assert!(!store.wants("0.2.0"));
        assert!(store.wants("0.3.0"));
        let answer = store.end_check(Some(UpdateCheck::Idle));
        assert_eq!(answer.ready_version.as_deref(), Some("0.2.0"));
    }

    #[test]
    fn the_timer_does_not_retry_an_install_that_was_refused() {
        let store = UpdateStore::default();
        store.begin_check(Trigger::Timer);
        store.refused("0.2.0".into());
        store.end_check(None);

        store.begin_check(Trigger::Timer);
        assert!(!store.wants("0.2.0"));
        assert!(store.wants("0.3.0"));
        store.end_check(Some(UpdateCheck::Idle));

        store.begin_check(Trigger::Settings);
        assert!(store.wants("0.2.0"), "the member asked");
    }

    #[test]
    fn no_check_starts_while_the_app_restarts() {
        let store = UpdateStore::default();
        store.ready("0.2.0".into(), None);
        store.begin_restart();
        assert!(!store.begin_check(Trigger::Timer).0);
        assert!(!store.wants("0.3.0"));
    }

    #[test]
    fn the_timer_counts_the_time_the_computer_slept() {
        let last = SystemTime::UNIX_EPOCH + Duration::from_secs(100);
        assert!(!is_due(last, last + RETRY_AFTER, CHECK_EVERY));
        assert!(is_due(last, last + RETRY_AFTER, RETRY_AFTER));
        assert!(is_due(last, last + CHECK_EVERY, CHECK_EVERY));
        assert!(
            is_due(last, SystemTime::UNIX_EPOCH, CHECK_EVERY),
            "clock set back"
        );
    }
}
