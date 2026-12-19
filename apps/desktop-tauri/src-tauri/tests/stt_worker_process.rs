//! Starts the real executable as the speech-to-text worker. Proves the `--stt-worker` intercept
//! runs before Tauri: a Tauri start would need a display or hang.

use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use desktop_tauri_lib::stt_test_frames as frames;

fn spawn(args: &[&str]) -> std::process::Child {
    Command::new(env!("CARGO_BIN_EXE_desktop-tauri"))
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn the worker")
}

#[test]
fn the_worker_answers_two_frames_and_exits_zero_on_eof() {
    let dir = std::env::temp_dir();
    let mut child = spawn(&[
        "--stt-worker",
        "--adapter",
        "debug_echo",
        "--model-dir",
        dir.to_str().unwrap(),
    ]);
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(&frames::probe()).unwrap();
    stdin.write_all(&frames::decode(16_000)).unwrap();
    drop(stdin);

    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait().unwrap() {
            break status;
        }
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "worker did not exit"
        );
        std::thread::sleep(Duration::from_millis(20));
    };
    assert!(status.success(), "{status:?}");
    let mut stdout = Vec::new();
    child
        .stdout
        .take()
        .unwrap()
        .read_to_end(&mut stdout)
        .unwrap();
    let mut expected = Vec::new();
    for text in ["1600 samples", "16000 samples"] {
        let payload = format!("{{\"text\":\"{text}\"}}");
        expected.extend((payload.len() as u32).to_le_bytes());
        expected.extend(payload.as_bytes());
    }
    assert_eq!(stdout, expected, "stdout holds the two reply frames only");
}

#[test]
fn bad_arguments_exit_non_zero_with_empty_stdout() {
    let mut child = spawn(&["--stt-worker", "--bogus"]);
    drop(child.stdin.take());
    let output = child.wait_with_output().unwrap();
    assert!(!output.status.success());
    assert!(output.stdout.is_empty());
}
