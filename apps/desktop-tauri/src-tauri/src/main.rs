// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // The speech-to-text worker is this same executable. Until its stdio loop exists, answer the
    // flag with an error exit so a start can never open a second app window.
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--stt-worker")
    {
        eprintln!("the speech-to-text worker is not available yet");
        std::process::exit(2);
    }
    desktop_tauri_lib::run()
}
