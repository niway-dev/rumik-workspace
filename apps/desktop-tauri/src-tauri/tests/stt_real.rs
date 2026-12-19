//! The real-audio check of the speech engine: the real executable as `--stt-worker`, the real
//! Parakeet model and the app's own gate. Every test is `#[ignore]`d because it needs the
//! 670 MB model; `scripts/verify-stt-real.sh` downloads it, makes the speech and runs them.
//!
//! Environment (set by the script):
//!
//! - `RUMIK_STT_MODEL_DIR`: the verified model files.
//! - `RUMIK_STT_WAV_EN`, `RUMIK_STT_WAV_ES`, `RUMIK_STT_WAV_SHORT` (a spoken "Thanks."): 16-bit PCM mono WAV speech, any sample rate (the
//!   test resamples with the app's resampler). A test whose variable is unset skips and says so.
#![cfg(not(all(target_os = "macos", target_arch = "x86_64")))]

use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use desktop_tauri_lib::stt_test_frames as frames;

struct Worker {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: ChildStdout,
}

impl Worker {
    /// Starts the worker and waits for the readiness probe, like the app does.
    fn start(model_dir: &str) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_desktop-tauri"))
            .args([
                "--stt-worker",
                "--adapter",
                "transcribe_rs_parakeet",
                "--model-dir",
                model_dir,
                "--threads",
                "4",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .expect("spawn the worker");
        let stdin = child.stdin.take();
        let stdout = child.stdout.take().expect("stdout");
        let mut worker = Self {
            child,
            stdin,
            stdout,
        };
        let reply = worker.exchange(&frames::probe());
        assert!(reply.contains("text"), "the probe got {reply:?}");
        worker
    }

    fn exchange(&mut self, frame: &[u8]) -> String {
        let stdin = self.stdin.as_mut().expect("stdin open");
        stdin.write_all(frame).expect("write the frame");
        stdin.flush().expect("flush");
        let mut len = [0_u8; 4];
        self.stdout.read_exact(&mut len).expect("reply length");
        let mut payload = vec![0_u8; u32::from_le_bytes(len) as usize];
        self.stdout.read_exact(&mut payload).expect("reply payload");
        String::from_utf8(payload).expect("UTF-8 reply")
    }

    /// The app's path for one utterance: pre-decode gate, then decode.
    fn transcribe(&mut self, samples: &[f32]) -> Option<String> {
        if frames::dropped_before_decode(samples) {
            return None;
        }
        let reply = self.exchange(&frames::utterance(samples));
        frames::kept_text(&reply)
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        drop(self.stdin.take());
        let _ = self.child.wait();
    }
}

fn model_dir() -> String {
    std::env::var("RUMIK_STT_MODEL_DIR")
        .expect("set RUMIK_STT_MODEL_DIR (scripts/verify-stt-real.sh does)")
}

/// 16-bit PCM mono WAV to samples at 16 kHz.
fn read_wav(path: &PathBuf) -> Vec<f32> {
    let bytes = std::fs::read(path).expect("read the wav");
    assert!(bytes.len() > 44 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WAVE");
    let (mut rate, mut channels, mut bits, mut data) = (0_u32, 0_u16, 0_u16, None);
    let mut at = 12;
    while at + 8 <= bytes.len() {
        let id = &bytes[at..at + 4];
        let size = u32::from_le_bytes(bytes[at + 4..at + 8].try_into().unwrap()) as usize;
        let body = &bytes[at + 8..(at + 8 + size).min(bytes.len())];
        if id == b"fmt " {
            channels = u16::from_le_bytes(body[2..4].try_into().unwrap());
            rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
            bits = u16::from_le_bytes(body[14..16].try_into().unwrap());
        } else if id == b"data" {
            data = Some(body);
            break;
        }
        at += 8 + size + (size & 1);
    }
    assert_eq!((channels, bits), (1, 16), "mono 16-bit PCM only");
    let samples: Vec<f32> = data
        .expect("a data chunk")
        .chunks(2)
        .filter(|b| b.len() == 2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0)
        .collect();
    if rate == 16_000 {
        samples
    } else {
        frames::to_16k(&samples, rate)
    }
}

/// Deterministic white noise with the given RMS (xorshift, uniform in [-a, a]: RMS = a / sqrt 3).
fn noise(seconds: usize, rms: f32) -> Vec<f32> {
    let amplitude = rms * 3.0_f32.sqrt();
    let mut state = 0x2545_f491_4f6c_dd1d_u64;
    (0..seconds * 16_000)
        .map(|_| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            ((state >> 40) as f32 / (1_u64 << 24) as f32 * 2.0 - 1.0) * amplitude
        })
        .collect()
}

fn speech(variable: &str) -> Option<Vec<f32>> {
    match std::env::var_os(variable) {
        Some(path) => Some(read_wav(&PathBuf::from(path))),
        None => {
            eprintln!("SKIPPED: {variable} is not set (scripts/verify-stt-real.sh sets it)");
            None
        }
    }
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_digital_silence_yields_no_transcript() {
    let mut worker = Worker::start(&model_dir());
    let silence = vec![0.0_f32; 3 * 16_000];
    assert_eq!(worker.transcribe(&silence), None);
    // For the record: what the model alone says about the same zeros (the reason for the gate).
    let raw = worker.exchange(&frames::utterance(&silence));
    eprintln!("raw model reply for 3 s of zeros (not gated): {raw}");
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_low_white_noise_yields_no_transcript() {
    let mut worker = Worker::start(&model_dir());
    let hiss = noise(2, 0.003);
    let rms = (hiss.iter().map(|s| s * s).sum::<f32>() / hiss.len() as f32).sqrt();
    assert!((0.002..0.004).contains(&rms), "noise RMS {rms}");
    assert_eq!(worker.transcribe(&hiss), None);
    let raw = worker.exchange(&frames::utterance(&hiss));
    eprintln!("raw model reply for 2 s of noise (not gated): {raw}");
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_english_speech_is_transcribed() {
    let Some(samples) = speech("RUMIK_STT_WAV_EN") else {
        return;
    };
    let mut worker = Worker::start(&model_dir());
    let text = worker.transcribe(&samples).expect("speech is kept");
    eprintln!("english transcript: {text:?}");
    assert!(text.to_lowercase().contains("quick brown fox"), "{text:?}");
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_spanish_speech_is_transcribed() {
    let Some(samples) = speech("RUMIK_STT_WAV_ES") else {
        return;
    };
    let mut worker = Worker::start(&model_dir());
    let text = worker.transcribe(&samples).expect("speech is kept");
    eprintln!("spanish transcript: {text:?}");
    assert!(!text.is_empty());
    assert!(
        text.to_lowercase().contains("prueba"),
        "espeak Spanish may be too poor for exact words; the text was {text:?}"
    );
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_short_spoken_word_is_kept() {
    let Some(word) = speech("RUMIK_STT_WAV_SHORT") else {
        return;
    };
    // The segmenter hands the service whole utterances, with a little silence around the word.
    let mut samples = vec![0.0_f32; 8_000];
    samples.extend(word);
    samples.extend(vec![0.0_f32; 8_000]);
    let mut worker = Worker::start(&model_dir());
    let text = worker.transcribe(&samples).expect("a spoken word is kept");
    eprintln!("short word transcript: {text:?}");
    assert!(text.to_lowercase().contains("thanks"), "{text:?}");
}

#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
fn real_clicks_yield_no_transcript() {
    // Four 30-sample clicks (about 2 ms each) in 2 s: the model alone said "T" for this.
    let mut clicks = vec![0.0_f32; 2 * 16_000];
    for start in [4_000, 12_000, 20_000, 28_000] {
        for (i, sample) in clicks[start..start + 30].iter_mut().enumerate() {
            *sample = if i % 2 == 0 { 0.6 } else { -0.6 };
        }
    }
    let mut worker = Worker::start(&model_dir());
    assert_eq!(worker.transcribe(&clicks), None);
    let raw = worker.exchange(&frames::utterance(&clicks));
    eprintln!("raw model reply for 4 clicks (not gated): {raw}");
}
