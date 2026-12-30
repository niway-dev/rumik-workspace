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

/// Signal 0 only checks existence. The stack reaped the child, so a zombie can not answer.
#[cfg(unix)]
fn process_exists(pid: u32) -> bool {
    // SAFETY: `kill` with signal 0 takes plain integers and sends nothing.
    unsafe { libc::kill(pid as i32, 0) == 0 }
}

#[test]
fn the_real_stack_probes_decodes_and_stops_gracefully() {
    use desktop_tauri_lib::stt_test_stack::Stack;

    let dir = std::env::temp_dir().join(format!("rumik-stt-stack-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let record = dir.join("stt-pid.json");
    let program = std::path::Path::new(env!("CARGO_BIN_EXE_desktop-tauri"));

    let mut stack = Stack::launch(program, &dir, &record).expect("launch the worker");
    #[cfg(unix)]
    let pid = stack.pid();
    assert!(record.exists(), "the pid record is written on launch");

    assert_eq!(
        stack.exchange(&frames::probe()).unwrap(),
        r#"{"text":"1600 samples"}"#
    );
    assert_eq!(
        stack.exchange(&frames::decode(16_000)).unwrap(),
        r#"{"text":"16000 samples"}"#
    );

    let started = Instant::now();
    let record_gone = stack.stop(&record);
    assert!(
        started.elapsed() < Duration::from_secs(3),
        "stop took {:?}",
        started.elapsed()
    );
    assert!(record_gone, "the pid record is removed");
    #[cfg(unix)]
    assert!(!process_exists(pid), "pid {pid} is still there");
    // Closing stdin must have been enough: the worker left by itself, well inside the grace.
    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "the worker needed a kill, not an end of input: {:?}",
        started.elapsed()
    );
    let _ = std::fs::remove_dir_all(&dir);
}
