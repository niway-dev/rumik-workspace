mod ade;
mod agent_links;
mod ai;
mod auth_session;
mod bindings;
#[cfg(test)]
mod bundle_config_tests;
mod deep_link;
mod dictation;
mod error;
mod markdown_drop;
#[cfg(target_os = "macos")]
mod menu;
mod mirror;
mod oauth_loopback;
mod recorder_panel;
mod replica;
mod settings;
mod shortcuts;
mod stt;
mod tray;
mod tray_icon;
mod updater;
mod window;

use std::sync::Arc;

use tauri::{Manager, RunEvent, WindowEvent};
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
        // `<audio>` reads saved dictation audio here, with HTTP Range; the asset protocol stays
        // off. The state is managed in `setup`; until then every request is a 404.
        .register_asynchronous_uri_scheme_protocol(
            dictation::audio::protocol::SCHEME,
            |ctx, request, responder| {
                let app = ctx.app_handle().clone();
                dictation::audio::protocol::serve_off_thread(
                    move || {
                        let state = app.try_state::<dictation::audio::protocol::AudioProtocol>();
                        dictation::audio::protocol::serve(state.as_deref(), &request)
                    },
                    move |response| responder.respond(response),
                );
            },
        )
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(bindings.invoke_handler())
        .setup(move |app| {
            bindings.mount_events(app);

            let config_dir = app.path().app_config_dir()?;

            // One replica connection, shared with dictation's audio catalog through a clone.
            let replicas = replica::Replicas::default();
            app.manage(replicas.clone());
            app.manage(deep_link::DeepLinkInbox::default());
            app.manage(window::OpenNoteInbox::default());
            app.manage(recorder_panel::PanelState::default());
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
            app.manage(updater::UpdateStore::new(
                app.package_info().version.to_string(),
            ));
            // Bring-your-own-key AI: the provider list holds no secret; each key is its own keychain
            // item (a user-only file in debug builds, like the sessions above).
            #[cfg(debug_assertions)]
            let ai_keys = ai::store::AiKeyStore::dev_file(
                app.path().app_data_dir()?.join("ai-keys.dev.json"),
            );
            #[cfg(not(debug_assertions))]
            let ai_keys = ai::store::AiKeyStore::os_keyring();
            app.manage(std::sync::Arc::new(ai::service::AiService::new(
                ai::store::ProviderStore::load(config_dir.join("ai-providers.json")),
                ai_keys,
                std::sync::Arc::new(ai::transport::ReqwestTransport),
            )));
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

            // Local speech-to-text. Building the service reads the catalog file and nothing else:
            // no download and no process until the user installs and starts a model. The idle
            // monitor and the reap of a sidecar a crashed run left behind run on their own threads.
            let stt = Arc::new(stt::service::SttService::system(
                stt::SttPaths::new(app.path().app_data_dir()?),
                &config_dir.join("stt-catalog.json"),
            ));
            app.manage(Arc::clone(&stt));
            let dictation_transcriber: Arc<dyn dictation::events::Transcriber> = stt.clone();
            stt::service::SttService::spawn_idle_monitor(Arc::clone(&stt));
            if let Err(error) = std::thread::Builder::new()
                .name("stt-reap-orphans".into())
                .spawn(move || stt.reap_orphans())
            {
                eprintln!("could not start the speech-to-text orphan reap: {error}");
            }

            // Native dictation: off until the member turns it on. Building the service opens no
            // device and starts no thread; the microphone is read from Rust only. Saved audio (off
            // until the member opts in) goes under `<app data>/note-audio`, listed in the replica.
            let audio_paths = dictation::audio::catalog::AudioPaths::new(
                app.path().app_data_dir()?.join("note-audio"),
            );
            app.manage(audio_paths.clone());
            app.manage(dictation::audio::protocol::AudioProtocol::new(
                Arc::new(dictation::audio::protocol::ReplicaLookup::new(
                    replicas.clone(),
                )),
                audio_paths.clone(),
                Arc::new(dictation::audio::recording::now_ms),
            ));
            let audio_saving = dictation::audio::recording::AudioSaving::system(
                Arc::new(dictation::audio::catalog::ReplicaCatalog::new(
                    replicas.clone(),
                )),
                audio_paths.clone(),
            );
            // Meeting mode reads the system audio through a second backend; it is opt-in twice
            // (dictation on, then meeting mode after the participant consent) and opens nothing
            // until a meeting starts.
            let meeting_backends = dictation::meeting::MeetingBackends {
                system: Arc::new(dictation::cpal_backend::CpalBackend::system()),
                support: Arc::new(dictation::system_capture::support),
            };
            let dictation_service = Arc::new(dictation::service::DictationService::with_meeting(
                Arc::new(dictation::settings::DictationSettingsStore::load(
                    config_dir.join("dictation.json"),
                )),
                Arc::new(dictation::cpal_backend::CpalBackend::new()),
                dictation_transcriber,
                Arc::new(dictation::commands::TauriEvents::new(app.handle().clone())),
                dictation::service::ServiceConfig::default(),
                Some(audio_saving),
                meeting_backends,
            ));
            app.manage(Arc::clone(&dictation_service));

            // Retention sweep and crash recovery of the saved audio: once when a profile opens,
            // then daily, on its own thread (started by the first `replica_open`).
            let maintenance = dictation::audio::maintenance::Maintenance {
                replicas,
                paths: audio_paths,
                fs: Arc::new(dictation::audio::fs::StdAudioFs),
                clock: Arc::new(dictation::audio::recording::now_ms),
                active_note: Arc::new(move |profile_key| {
                    dictation_service
                        .session_info()
                        .filter(|info| {
                            dictation::audio::catalog::profile_stem(&info.profile_key)
                                == dictation::audio::catalog::profile_stem(profile_key)
                        })
                        .map(|info| info.note_id)
                }),
            };
            app.manage(Arc::new(
                dictation::audio::scheduler::MaintenanceScheduler::new(
                    Arc::new(move |profile_key| {
                        let report = maintenance.run(profile_key);
                        if report != dictation::audio::maintenance::SweepReport::default() {
                            eprintln!("audio maintenance: {report:?}");
                        }
                    }),
                    dictation::audio::scheduler::DAILY,
                ),
            ));

            settings::apply_theme(app.handle(), initial.theme);
            tray::create(app.handle(), initial.locale)?;
            recorder_panel::prewarm(app.handle());
            #[cfg(target_os = "macos")]
            menu::install(app.handle(), initial.locale)?;

            updater::spawn_background_checks(app.handle().clone());

            Ok(())
        })
        // Closing the window hides it: the tray stays alive, which is what makes
        // this a background-capable desktop app. Quit lives in the tray menu.
        .on_window_event(|window, event| {
            // The recorder panel has its own rules (hide on blur, never quit): it must not reach
            // the main window's close-to-tray and drop handling.
            if window.label() == recorder_panel::PANEL_WINDOW {
                recorder_panel::on_window_event(window, event);
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    let _ = window.hide();
                    shortcuts::end_pause(window.app_handle());
                }
                WindowEvent::Focused(false) => shortcuts::end_pause(window.app_handle()),
                WindowEvent::DragDrop(drag) => markdown_drop::on_drag_drop(window, drag),
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building the tauri application");

    app.run(|app, event| {
        // `Exit` is the last event, after every window is gone and on every way out (the tray's
        // Quit, the OS shutting down, `app.exit`); `ExitRequested` can still be vetoed, so it is
        // not the place to kill the sidecar. A crash skips both: the sidecar's own guards and the
        // next start's orphan reap cover that.
        if let RunEvent::Exit = event {
            // No tick may land once exit begins; the tray timer is cancelled first.
            tray::shutdown(app);
            // The member's AI CLI first: it is a process of its own that nothing else stops.
            if let Some(ade) = app.try_state::<ade::AdeStore>() {
                ade.shutdown();
            }
            // Dictation next: it feeds the sidecar, which goes after it.
            if let Some(sweep) =
                app.try_state::<Arc<dictation::audio::scheduler::MaintenanceScheduler>>()
            {
                sweep.shutdown();
            }
            if let Some(dictation) = app.try_state::<Arc<dictation::service::DictationService>>() {
                dictation.shutdown();
            }
            if let Some(stt) = app.try_state::<Arc<stt::service::SttService>>() {
                stt.shutdown();
            }
            // Last, because on Windows the installer it may start ends the process.
            updater::finish_on_exit(app);
        }
        // macOS: clicking the Dock icon brings the hidden window back. `RunEvent::Reopen` only
        // exists on macOS, so the match stays behind the cfg.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            tray::show_main_window(app);
        }
    });
}

/// The entry point of `desktop-tauri --stt-worker`: returns the process exit code.
pub fn stt_worker_main() -> i32 {
    stt::worker::worker_main(std::env::args_os())
}

/// Frame builders for the worker process test.
#[doc(hidden)]
pub mod stt_test_frames {
    pub fn probe() -> Vec<u8> {
        crate::stt::wire::silence_probe_frame()
    }

    pub fn decode(samples: usize) -> Vec<u8> {
        crate::stt::wire::encode_decode_request(&vec![0.1_f32; samples]).unwrap()
    }

    /// The request frame for real samples (the real-audio check in `tests/stt_real.rs`).
    pub fn utterance(samples: &[f32]) -> Vec<u8> {
        crate::stt::wire::encode_decode_request(samples).unwrap()
    }

    /// The pre-decode gate: true when the service would drop `samples` (silent or too short) without any decode.
    pub fn dropped_before_decode(samples: &[f32]) -> bool {
        use crate::stt::wire::{silence_gate, GateOutcome};
        matches!(silence_gate(samples), GateOutcome::Drop { .. })
    }

    /// The kept transcript of a worker reply (every reply to an utterance that passed the
    /// pre-decode gate is kept).
    pub fn kept_text(reply: &str) -> Option<String> {
        let decoded = crate::stt::wire::parse_reply(reply).expect("a valid worker reply");
        Some(decoded.text.trim().to_string())
    }

    /// Mono samples at `in_rate` resampled to 16 kHz with the app's own resampler.
    pub fn to_16k(samples: &[f32], in_rate: u32) -> Vec<f32> {
        let mut resampler = crate::dictation::resample::Resampler::new(in_rate, 1)
            .expect("a supported sample rate");
        let mut out = Vec::new();
        resampler.process(samples, &mut out);
        resampler.flush(&mut out);
        out
    }
}

/// The real process stack (spawner, pid record, stdio link) without the model, for the
/// `--adapter debug_echo` end-to-end test. Debug builds only: `debug_echo` is not in release.
#[cfg(debug_assertions)]
#[doc(hidden)]
pub mod stt_test_stack {
    use std::path::Path;
    use std::time::Duration;

    use crate::stt::download::FsSyncer;
    use crate::stt::engine::{LinkConnector, SidecarLink, StdioConnector};
    use crate::stt::process::{
        read_record, SidecarProcess, SpawnSpec, SystemInspector, SystemSpawner,
    };

    pub struct Stack {
        process: SidecarProcess,
        link: Box<dyn SidecarLink>,
    }

    impl Stack {
        /// Starts `program --stt-worker --adapter debug_echo` the way the service does.
        pub fn launch(program: &Path, model_dir: &Path, record: &Path) -> Result<Self, String> {
            let args = ["--stt-worker", "--adapter", "debug_echo", "--model-dir"]
                .iter()
                .map(Into::into)
                .chain([model_dir.as_os_str().to_owned()])
                .collect();
            let spec = SpawnSpec {
                binary: program.to_path_buf(),
                args,
                env: Vec::new(),
                cwd: model_dir.to_path_buf(),
            };
            let mut process =
                SidecarProcess::launch(&SystemSpawner, &SystemInspector, &FsSyncer, &spec, record)
                    .map_err(|e| e.to_string())?;
            let pipes = process.take_pipes().ok_or("no pipes")?;
            let link = StdioConnector.connect(pipes);
            Ok(Self { process, link })
        }

        pub fn pid(&self) -> u32 {
            self.process.pid_for_tests()
        }

        pub fn exchange(&mut self, frame: &[u8]) -> Result<String, String> {
            self.link
                .exchange(frame, Duration::from_secs(10))
                .map_err(|e| e.to_string())
        }

        /// The graceful stop (close stdin, wait, kill) and whether the pid record is gone.
        pub fn stop(&mut self, record: &Path) -> bool {
            self.process.stop();
            read_record(record).is_none()
        }
    }
}
