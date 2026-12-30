//! Background auto-update. Only release builds check.
//!
//! On launch the app asks the endpoint in `tauri.conf.json` (`plugins.updater`) for a newer
//! signed build. What happens next depends on how the app was installed ([`policy`]):
//!
//! - **macOS app, Linux AppImage**: the file is replaced in place while the app runs, so it is
//!   installed at once and the new version runs from the next start.
//! - **Windows installer**: the updater starts the installer and ends this process, so nothing is
//!   installed until the member asks. The installer then starts from `RunEvent::Exit`
//!   ([`start_installer_on_exit`]), after the same cleanup as any other quit.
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

use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::utils::config::BundleType;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_specta::Event;

use crate::tray;

/// What the renderer shows about updates. Also the payload of [`UpdateStatusChanged`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    /// The version a restart brings, once it is ready.
    pub ready_version: Option<String>,
    /// True after an install the member asked for did not happen (a cancelled password).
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
            install_failed: false,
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

    /// The package to install while the app exits, only when the exit is the restart the member
    /// asked for. A plain quit or an OS shutdown must never start an installer.
    fn take_for_exit(&self) -> Option<Package> {
        let mut inner = self.lock();
        inner.restarting.then(|| inner.package.take()).flatten()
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
    tauri::async_runtime::spawn(async move {
        if let Err(error) = check(&app).await {
            eprintln!("update check failed: {error}");
        }
    });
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
    let package = if policy == Policy::InBackground {
        update.install(&bytes)?;
        None
    } else {
        Some(Package { update, bytes })
    };
    let status = app.state::<UpdateStore>().ready(version, package);
    publish(app, status);
    Ok(())
}

/// Installs the ready update if it still has to be, then restarts through the tray's quit flow,
/// which first stops and saves a recording.
pub fn restart_to_update(app: &AppHandle) {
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
        match package.update.install(&package.bytes) {
            Ok(()) => tray::restart_from_tray(&app),
            Err(error) => {
                eprintln!("could not install the update: {error}");
                let status = app.state::<UpdateStore>().restart_failed();
                // The tray menu has closed and the window may be hidden: say it where it is read.
                tray::show_main_window(&app);
                publish(&app, status);
            }
        }
    }));
}

/// Windows only: starts the installer of the update the member asked for, which ends the process
/// and opens the new version. Call it last in `RunEvent::Exit`. When the installer cannot start
/// this returns, and the restart opens the current version again.
pub fn start_installer_on_exit(app: &AppHandle) {
    if !cfg!(windows) {
        return;
    }
    let Some(package) = app
        .try_state::<UpdateStore>()
        .and_then(|store| store.take_for_exit())
    else {
        return;
    };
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
    fn the_ready_version_is_what_the_renderer_reads() {
        let store = UpdateStore::default();
        assert_eq!(store.lock().status, UpdateStatus::default());
        let status = store.ready("0.2.0".into(), None);
        assert_eq!(status, store.lock().status);
        assert_eq!(status.ready_version.as_deref(), Some("0.2.0"));
    }
}
