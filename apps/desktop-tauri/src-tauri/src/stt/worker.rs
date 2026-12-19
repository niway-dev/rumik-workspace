//! The speech-to-text worker: the loop that runs inside `desktop-tauri --stt-worker`.
//!
//! The app starts its own executable with `--stt-worker` and talks to it over the worker's stdin
//! and stdout (see [`super::wire`] for the frames). This file holds the pure loop ([`serve`]) and
//! the entry point that parses arguments and loads a model ([`worker_main`]).
//!
//! What it refuses, and why:
//!
//! - **Writing anything but frames to stdout.** The protocol shares stdout with nothing: every
//!   diagnostic goes to stderr, and no log or tracing subscriber is installed.
//! - **Continuing after a protocol error.** A bad length or a truncated frame leaves the stream out
//!   of sync, so the loop writes nothing more and the process exits with code 2; the app starts a
//!   fresh worker on the next call.
//! - **Dying on a decode error.** A decoder failure is a normal reply (`{"error": ...}`); the
//!   loop keeps serving.
//! - **An unknown argument or adapter.** Exit code 2, so a typo can never start a half-configured
//!   worker.
//! - **The test adapter in a release build.** `debug_echo` exists under `debug_assertions` only.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;

use super::wire;

/// Exit code: clean end of input.
const EXIT_OK: i32 = 0;
/// Exit code: bad arguments or a protocol error.
const EXIT_USAGE: i32 = 2;
/// Exit code: the model failed to load.
const EXIT_LOAD: i32 = 3;

/// Turns 16 kHz mono samples into text.
pub trait Decoder {
    fn decode(&mut self, samples: &[f32]) -> Result<String, String>;
}

/// Why [`serve`] returned.
#[derive(Debug, PartialEq, Eq)]
pub enum ServeEnd {
    /// The app closed the pipe between frames.
    Eof,
    /// The stream is out of sync or unwritable; nothing was written after it.
    Protocol(String),
}

/// Answer requests until the input ends or the protocol breaks.
pub fn serve(
    input: &mut impl Read,
    output: &mut impl Write,
    decoder: &mut dyn Decoder,
) -> ServeEnd {
    loop {
        let payload = match wire::read_frame(input, wire::MAX_REQUEST_BYTES) {
            Ok(Some(payload)) => payload,
            Ok(None) => return ServeEnd::Eof,
            Err(e) => return ServeEnd::Protocol(e.to_string()),
        };
        let samples = match wire::parse_decode_request(&payload) {
            Ok(samples) => samples,
            Err(e) => return ServeEnd::Protocol(e.to_string()),
        };
        let reply = match decoder.decode(&samples) {
            Ok(text) => wire::text_reply(&text),
            Err(message) => wire::error_reply(&message),
        };
        if let Err(e) = wire::write_frame(output, &reply) {
            return ServeEnd::Protocol(e.to_string());
        }
    }
}

struct Args {
    adapter: String,
    model_dir: PathBuf,
}

fn parse_args(args: impl Iterator<Item = OsString>) -> Result<Args, String> {
    let mut args = args.skip(1);
    if args.next().is_none_or(|a| a != "--stt-worker") {
        return Err("the first argument must be --stt-worker".into());
    }
    let (mut adapter, mut model_dir) = (None, None);
    while let Some(flag) = args.next() {
        let value = args
            .next()
            .ok_or_else(|| format!("{} needs a value", flag.to_string_lossy()))?;
        match flag.to_str() {
            Some("--adapter") => adapter = Some(value.to_string_lossy().into_owned()),
            Some("--model-dir") => model_dir = Some(PathBuf::from(value)),
            // transcribe-rs 0.3.12 exposes no thread option, so the value is accepted and ignored.
            Some("--threads") => {
                if value.to_string_lossy().parse::<u32>().is_err() {
                    return Err("--threads needs a number".into());
                }
            }
            _ => return Err(format!("unknown argument {}", flag.to_string_lossy())),
        }
    }
    Ok(Args {
        adapter: adapter.ok_or("--adapter is required")?,
        model_dir: model_dir.ok_or("--model-dir is required")?,
    })
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
pub(crate) struct ParakeetDecoder(transcribe_rs::onnx::parakeet::ParakeetModel);

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
impl ParakeetDecoder {
    pub(crate) fn load(model_dir: &std::path::Path) -> Result<Self, String> {
        use transcribe_rs::onnx::{parakeet::ParakeetModel, Quantization};
        ParakeetModel::load(model_dir, &Quantization::Int8)
            .map(Self)
            .map_err(|e| e.to_string())
    }
}

#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
impl Decoder for ParakeetDecoder {
    fn decode(&mut self, samples: &[f32]) -> Result<String, String> {
        use transcribe_rs::{SpeechModel, TranscribeOptions};
        self.0
            .transcribe(samples, &TranscribeOptions::default())
            .map(|result| result.text)
            .map_err(|e| e.to_string())
    }
}

#[cfg(debug_assertions)]
struct EchoDecoder;

#[cfg(debug_assertions)]
impl Decoder for EchoDecoder {
    fn decode(&mut self, samples: &[f32]) -> Result<String, String> {
        Ok(format!("{} samples", samples.len()))
    }
}

fn load_decoder(args: &Args) -> Result<Box<dyn Decoder>, (i32, String)> {
    match args.adapter.as_str() {
        #[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
        "transcribe_rs_parakeet" => ParakeetDecoder::load(&args.model_dir)
            .map(|d| Box::new(d) as Box<dyn Decoder>)
            .map_err(|e| (EXIT_LOAD, format!("could not load the model: {e}"))),
        #[cfg(debug_assertions)]
        "debug_echo" => Ok(Box::new(EchoDecoder)),
        other => Err((EXIT_USAGE, format!("unknown adapter {other:?}"))),
    }
}

/// Run the worker with the process arguments and return its exit code.
pub fn worker_main(args: impl Iterator<Item = OsString>) -> i32 {
    let args = match parse_args(args) {
        Ok(args) => args,
        Err(message) => {
            eprintln!("stt-worker: {message}");
            return EXIT_USAGE;
        }
    };
    let mut decoder = match load_decoder(&args) {
        Ok(decoder) => decoder,
        Err((code, message)) => {
            eprintln!("stt-worker: {message}");
            return code;
        }
    };
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let (mut input, mut output) = (stdin.lock(), stdout.lock());
    match serve(&mut input, &mut output, decoder.as_mut()) {
        ServeEnd::Eof => EXIT_OK,
        ServeEnd::Protocol(message) => {
            eprintln!("stt-worker: protocol error: {message}");
            EXIT_USAGE
        }
    }
}

#[cfg(test)]
mod tests;
