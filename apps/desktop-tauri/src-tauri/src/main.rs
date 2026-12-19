// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The speech-to-text worker is this same executable. It must never initialize Tauri, the
    // webview or the single-instance plugin, so the flag is checked before `run()` touches anything.
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--stt-worker")
    {
        std::process::exit(desktop_tauri_lib::stt_worker_main());
    }
    desktop_tauri_lib::run()
}
