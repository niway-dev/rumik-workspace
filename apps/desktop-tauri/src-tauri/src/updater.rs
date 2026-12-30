//! Background auto-update. Only release builds check.
//!
//! On launch the app asks the endpoint in `tauri.conf.json` (`plugins.updater`) for a newer
//! signed build. What happens next depends on how the app was installed ([`policy`]):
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
//! permission: it can only read the state and ask for the restart.
//!
//! The feed is `latest.json` on the fixed `desktop-tauri-latest` release, which moves only when a
//! desktop release is published. A failed check is logged, never fatal. See the README's
//! "Auto-update" section.

use std::path::PathBuf;
use std::str::FromStr;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_specta::Event;

use crate::tray;

/// How long the exit waits for an install that is running. It is long enough to replace the app or
/// for the package manager to finish, and ends a password prompt nobody answers.
const INSTALL_ON_EXIT_TIMEOUT: Duration = Duration::from_secs(10);
const INSTALL_POLL: Duration = Duration::from_millis(50);
/// Holds the version a Windows installer was started for, until the next start reads it.
const ATTEMPT_FILE: &str = "update-attempt.txt";

/// What the renderer shows about updates. Also the payload of [`UpdateStatusChanged`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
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
}

#[derive(Default)]
pub struct UpdateStore(Mutex<Inner>);

impl UpdateStore {
    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.0.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn ready(&self, version: String, package: Option<Package>) -> UpdateStatus {
        let mut inner = self.lock();
        inner.status = UpdateStatus {
            ready_version: Some(version),
            install_failed: std::mem::take(&mut inner.last_install_failed),
        };
        inner.package = package;
        inner.status.clone()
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
        inner.status.clone()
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

pub fn spawn_background_check(app: AppHandle) {
    // A debug build is not an installed app: it must not replace itself with a release.
    if cfg!(debug_assertions) {
        return;
    }
    if let Some(attempted) = take_attempt(&app) {
        let failed = is_older(&app.package_info().version, &attempted);
        app.state::<UpdateStore>().lock().last_install_failed = failed;
    }
    tauri::async_runtime::spawn(async move {
        if let Err(error) = check(&app).await {
            eprintln!("update check failed: {error}");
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

async fn check(app: &AppHandle) -> tauri_plugin_updater::Result<()> {
    let policy = policy(tauri::utils::platform::bundle_type());
    if policy == Policy::Never {
        eprintln!("update check skipped: this build was not installed from a published bundle");
        return Ok(());
    }
    let Some(update) = app.updater()?.check().await? else {
        return Ok(());
    };
    let bytes = update.download(|_chunk, _total| {}, || {}).await?;
    let version = update.version.clone();
    let store = app.state::<UpdateStore>();
    let package = if policy == Policy::InBackground {
        if !store.begin_install() {
            return Ok(());
        }
        let installed = update.install(&bytes);
        store.end_install();
        installed?;
        None
    } else {
        Some(Package { update, bytes })
    };
    let status = store.ready(version, package);
    publish(app, status);
    Ok(())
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
    store.lock().status.clone()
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

        assert!(store.begin_restart().is_some());
        assert!(!store.lock().status.install_failed);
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
        assert!(store.ready("999.0.0".into(), None).install_failed);
        assert!(!store.ready("999.0.0".into(), None).install_failed, "once");
    }

    #[test]
    fn the_ready_version_is_what_the_renderer_reads() {
        let store = UpdateStore::default();
        assert_eq!(store.lock().status, UpdateStatus::default());
        let status = store.ready("0.2.0".into(), None);
        assert_eq!(status, store.lock().status);
        assert_eq!(status.ready_version.as_deref(), Some("0.2.0"));
    }
}
