mod ade;
mod auth_session;
mod bindings;
mod deep_link;
mod error;
mod markdown_drop;
#[cfg(target_os = "macos")]
mod menu;
mod mirror;
mod oauth_loopback;
mod replica;
mod settings;
mod shortcuts;
mod tray;
#[cfg(not(debug_assertions))]
mod updater;
mod window;

use tauri::{Manager, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

/// Composition root. Everything the app depends on is constructed here — the
/// database, the settings store, the tray — and handed to Tauri as managed
/// state, so no command reaches for a global.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let bindings = bindings::builder();

    let builder = tauri::Builder::default();

    // A second launch (Windows/Linux deliver a `rumik://` URL as an argument to a new process)
    // forwards its arguments to the running instance instead of opening another window. Registered
    // first, as the plugin requires.
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
        if let Some(window) = app.get_webview_window(window::MAIN_WINDOW) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }));

    let app = builder
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(bindings.invoke_handler())
        .setup(move |app| {
            bindings.mount_events(app);

            let config_dir = app.path().app_config_dir()?;

            app.manage(replica::Replicas::default());
            app.manage(deep_link::DeepLinkInbox::default());
            app.manage(oauth_loopback::LoopbackListeners::default());
            // Debug builds keep sessions in a user-only file: a macOS keychain item is bound to the
            // signature of the binary that wrote it, so each unsigned dev rebuild asked for the
            // login password. Release builds use the OS keychain.
            #[cfg(debug_assertions)]
            app.manage(auth_session::AuthSessionStore::dev_file(
                app.path().app_data_dir()?.join("auth-sessions.dev.json"),
            ));
            #[cfg(not(debug_assertions))]
            app.manage(auth_session::AuthSessionStore::os_keyring());
            app.manage(ade::AdeStore::load(config_dir.join("ade.json")));
            app.manage(mirror::MirrorStore::load(config_dir.join("mirror.json")));

            let store = settings::SettingsStore::load(config_dir.join("settings.json"));
            let initial = store.get();
            app.manage(store);

            // `rumik://` URLs: the ones that launched the app, then the ones that arrive while it
            // runs. Linux and unbundled Windows builds register the scheme at runtime.
            #[cfg(any(target_os = "linux", all(debug_assertions, windows)))]
            if let Err(error) = app.deep_link().register_all() {
                eprintln!(
                    "failed to register the {} scheme: {error}",
                    deep_link::SCHEME
                );
            }
            if let Ok(Some(urls)) = app.deep_link().get_current() {
                deep_link::handle_urls(app.handle(), urls.into_iter().map(String::from));
            }
            let link_handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                deep_link::handle_urls(&link_handle, event.urls().into_iter().map(String::from));
            });

            // Quick Notes shortcuts, after the deep-link relay they press through. Never fatal: a
            // combination or a whole session the OS will not serve becomes a status in Settings.
            let hotkeys = shortcuts::PluginBackend::start(app.handle());
            app.manage(shortcuts::ShortcutService::new(
                config_dir.join("shortcuts.json"),
                shortcuts::Platform::current(),
                shortcuts::is_wayland_session(
                    std::env::var("XDG_SESSION_TYPE").ok().as_deref(),
                    std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
                ),
                Box::new(hotkeys),
            ));

            settings::apply_theme(app.handle(), initial.theme);
            tray::create(app.handle(), initial.locale)?;
            #[cfg(target_os = "macos")]
            menu::install(app.handle(), initial.locale)?;

            #[cfg(not(debug_assertions))]
            updater::spawn_background_check(app.handle().clone());

            Ok(())
        })
        // Closing the window hides it: the tray stays alive, which is what makes
        // this a background-capable desktop app. Quit lives in the tray menu.
        .on_window_event(|window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
                shortcuts::end_pause(window.app_handle());
            }
            WindowEvent::Focused(false) => shortcuts::end_pause(window.app_handle()),
            WindowEvent::DragDrop(drag) => markdown_drop::on_drag_drop(window, drag),
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("error while building the tauri application");

    app.run(|_app, _event| {
        // macOS: clicking the Dock icon brings the hidden window back. The path is
        // fully qualified because `RunEvent::Reopen` only exists on macOS: an
        // unconditional `use` is an unused import — a clippy error — everywhere else.
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = _event {
            tray::show_main_window(_app);
        }
    });
}
