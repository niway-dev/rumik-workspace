//! What differs between speech models (their worker arguments and files) and the one stdio link
//! every model is reached through.
//!
//! [`SttEngine`] describes one model family: how to start its worker, which files it needs, and how
//! to turn audio into a frame and a reply into text. [`SidecarLink`] and [`LinkConnector`] are the
//! seam the service talks through, so its tests run on a fake and never start a process.
//!
//! What it refuses, and why:
//!
//! - **An adapter without an engine.** [`engine_for`] returns `None` for every adapter the app cannot
//!   run (see `Adapter::is_implemented`), so the service has nothing to start for a catalog entry it
//!   merely knows about.
//! - **Any channel but anonymous pipes.** [`StdioLink`] speaks over the child's stdin and stdout
//!   only: no socket, no port, no address, so nothing outside the process pair can reach the
//!   worker or hear the audio.
//! - **A wait without a limit.** Every exchange carries a timeout, and writing happens on its own
//!   thread, so a worker that stops reading becomes an error the service can recover from instead
//!   of a frozen recording.
//! - **Reusing a link after a failure.** A timeout can leave half a frame in a pipe, so a link
//!   that failed once answers every later exchange with an error and must be replaced.

use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::mpsc;
use std::thread;
use std::time::Duration;

use super::catalog::Adapter;
use super::process::Pipes;
use super::wire::{self, Decoded, GateOutcome};
use super::{SttError, SttResult};

/// Worker threads handed to the sidecar unless the caller knows better.
pub const DEFAULT_THREADS: u32 = 4;

/// One model family: how to start its sidecar and how to speak to it.
pub trait SttEngine: Send + Sync {
    fn adapter(&self) -> Adapter;
    /// The sample rate the sidecar expects.
    // Layer 4 resamples the microphone to this rate before it calls `transcribe`.
    #[allow(dead_code)]
    fn sample_rate(&self) -> u32;
    /// Command-line arguments for the worker (without the program itself).
    fn worker_args(&self, model_dir: &Path, threads: u32) -> Vec<OsString>;
    /// File names that must exist in the model directory before a start is attempted.
    fn required_files(&self) -> &'static [&'static str];
    /// The frame sent to learn that the server is ready to decode.
    fn readiness_frame(&self) -> Vec<u8>;
    fn utterance_frame(&self, samples: &[f32]) -> SttResult<Vec<u8>>;
    fn parse_reply(&self, reply: &str) -> SttResult<Decoded>;
    /// The check before a decode: a silent utterance is dropped without any exchange.
    fn silence_gate(&self, samples: &[f32]) -> GateOutcome;
    /// The check after a decode: drops a filler word the model made up over little voice.
    fn gate(&self, samples: &[f32], decoded: &Decoded) -> GateOutcome;
}

/// NVIDIA Parakeet TDT models, run by `transcribe-rs` inside the app's own worker process.
pub struct ParakeetTdt;

/// The adapter name the worker's `--adapter` flag takes for this engine.
const ADAPTER_NAME: &str = "transcribe_rs_parakeet";

/// The files the Parakeet int8 loader reads. A legacy sherpa-onnx directory (`encoder.int8.onnx`,
/// `decoder.int8.onnx`, `joiner.int8.onnx`, `tokens.txt`) holds none of them, so it reads as not
/// installed and a reinstall replaces it.
const PARAKEET_REQUIRED_FILES: &[&str] = &[
    "encoder-model.int8.onnx",
    "decoder_joint-model.int8.onnx",
    "nemo128.onnx",
    "vocab.txt",
];

impl SttEngine for ParakeetTdt {
    fn adapter(&self) -> Adapter {
        Adapter::TranscribeRsParakeet
    }

    fn sample_rate(&self) -> u32 {
        wire::SAMPLE_RATE
    }

    fn worker_args(&self, model_dir: &Path, threads: u32) -> Vec<OsString> {
        vec![
            OsString::from("--stt-worker"),
            OsString::from("--adapter"),
            OsString::from(ADAPTER_NAME),
            OsString::from("--model-dir"),
            model_dir.as_os_str().to_owned(),
            OsString::from("--threads"),
            OsString::from(threads.max(1).to_string()),
        ]
    }

    fn required_files(&self) -> &'static [&'static str] {
        PARAKEET_REQUIRED_FILES
    }

    fn readiness_frame(&self) -> Vec<u8> {
        wire::silence_probe_frame()
    }

    fn utterance_frame(&self, samples: &[f32]) -> SttResult<Vec<u8>> {
        wire::encode_decode_request(samples)
    }

    fn parse_reply(&self, reply: &str) -> SttResult<Decoded> {
        wire::parse_reply(reply)
    }

    fn silence_gate(&self, samples: &[f32]) -> GateOutcome {
        wire::silence_gate(samples)
    }

    fn gate(&self, samples: &[f32], decoded: &Decoded) -> GateOutcome {
        wire::gate(samples, decoded)
    }
}

/// The engine for `adapter`, or `None` when the app cannot run that adapter yet.
pub fn engine_for(adapter: Adapter) -> Option<Box<dyn SttEngine>> {
    match adapter {
        Adapter::TranscribeRsParakeet if adapter.is_implemented() => Some(Box::new(ParakeetTdt)),
        Adapter::TranscribeRsParakeet
        | Adapter::TranscribeRsSenseVoice
        | Adapter::TranscribeRsMoonshine => None,
    }
}

/// One open link to a worker.
pub trait SidecarLink: Send {
    /// Send one whole frame and read one reply payload as text. Errors on timeout, on a closed
    /// pipe and on a protocol error; after any error every later exchange errors too.
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String>;
}

/// Builds a link from a worker's pipes.
pub trait LinkConnector: Send + Sync {
    fn connect(&self, pipes: Pipes) -> Box<dyn SidecarLink>;
}

/// The real connector: [`StdioLink`] over the child's anonymous pipes.
pub struct StdioConnector;

impl LinkConnector for StdioConnector {
    fn connect(&self, (stdin, stdout): Pipes) -> Box<dyn SidecarLink> {
        Box::new(StdioLink::new(Box::new(stdin), stdout))
    }
}

/// A [`SidecarLink`] over a worker's stdin and stdout.
///
/// Two threads keep every wait bounded: a writer takes frames from a channel (a worker that stops
/// reading blocks only that thread) and a reader loops `wire::read_frame` on stdout. Both report
/// into one channel the exchange waits on with a timeout. Both end with their pipe.
pub struct StdioLink {
    requests: Option<mpsc::Sender<Vec<u8>>>,
    replies: mpsc::Receiver<SttResult<String>>,
    broken: bool,
}

impl StdioLink {
    pub fn new(mut stdin: Box<dyn Write + Send>, mut stdout: Box<dyn Read + Send>) -> Self {
        let (reply_tx, replies) = mpsc::channel();
        let (requests, request_rx) = mpsc::channel::<Vec<u8>>();
        let write_errors = reply_tx.clone();
        let spawned = thread::Builder::new()
            .name("stt-link-writer".into())
            .spawn(move || {
                while let Ok(frame) = request_rx.recv() {
                    let written = stdin.write_all(&frame).and_then(|()| stdin.flush());
                    if let Err(error) = written {
                        let _ = write_errors.send(Err(SttError::Sidecar(format!(
                            "could not write to the worker: {error}"
                        ))));
                        return;
                    }
                }
            })
            .and_then(|_| {
                thread::Builder::new()
                    .name("stt-link-reader".into())
                    .spawn(move || loop {
                        let item = match wire::read_frame(&mut stdout, wire::MAX_REPLY_BYTES) {
                            Ok(Some(payload)) => String::from_utf8(payload).map_err(|_| {
                                SttError::Sidecar("the worker replied with invalid UTF-8".into())
                            }),
                            Ok(None) => {
                                Err(SttError::Sidecar("the worker closed its output".into()))
                            }
                            Err(error) => Err(error),
                        };
                        let stop = item.is_err();
                        if reply_tx.send(item).is_err() || stop {
                            return;
                        }
                    })
            });
        Self {
            requests: Some(requests),
            replies,
            // Without its threads the link can not work: it fails on first use.
            broken: spawned.is_err(),
        }
    }
}

impl SidecarLink for StdioLink {
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        if self.broken {
            return Err(SttError::Sidecar(
                "the link failed earlier and must be reopened".into(),
            ));
        }
        let result = self.exchange_inner(frame, timeout);
        if result.is_err() {
            self.broken = true;
            // Closing the request channel ends the writer thread.
            self.requests = None;
        }
        result
    }
}

impl StdioLink {
    fn exchange_inner(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        if timeout.is_zero() {
            return Err(timed_out());
        }
        let sent = self
            .requests
            .as_ref()
            .is_some_and(|requests| requests.send(frame.to_vec()).is_ok());
        if !sent {
            return Err(SttError::Sidecar("the worker is not reading".into()));
        }
        match self.replies.recv_timeout(timeout) {
            Ok(reply) => reply,
            Err(mpsc::RecvTimeoutError::Timeout) => Err(timed_out()),
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                Err(SttError::Sidecar("the worker closed its output".into()))
            }
        }
    }
}

fn timed_out() -> SttError {
    SttError::Sidecar("the sidecar did not answer in time".into())
}

#[cfg(test)]
mod tests;
