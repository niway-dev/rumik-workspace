//! What differs between speech models (their server arguments and files) and the one loopback
//! websocket link every model is reached through.
//!
//! [`SttEngine`] describes one model family: how to start its sidecar, which files it needs, and how
//! to turn audio into a frame and a reply into text. [`SidecarLink`] and [`LinkConnector`] are the
//! seam the service talks through, so its tests run on a fake and never open a socket.
//!
//! What it refuses, and why:
//!
//! - **An adapter without an engine.** [`engine_for`] returns `None` for every adapter the app cannot
//!   run (see `Adapter::is_implemented`), so the service has nothing to start for a catalog entry it
//!   merely knows about.
//! - **Any address but `127.0.0.1`.** [`WsConnector`] builds its address from `Ipv4Addr::LOCALHOST`
//!   and a port, never from a hostname, so name resolution can not send audio anywhere else. Port 0
//!   is refused: it means "any port" to `bind`, and to `connect` it would hide a lost port number.
//!   This constrains the client only: the upstream sherpa-onnx server listens on every IPv4 interface and
//!   has no bind option (see docs/features/desktop-tauri.md, "open risk").
//! - **A wait without a limit.** Connecting, the handshake, sending and reading each carry a timeout;
//!   a stuck sidecar becomes an error the service can recover from instead of a frozen recording.
//! - **Reusing a link after a failure.** A timeout can leave half a message on the wire, so a link
//!   that failed once answers every later exchange with an error and must be replaced.
//! - **TLS and non-loopback schemes.** `tungstenite` is built without TLS and the URL is always
//!   `ws://`; the traffic never leaves the machine.

use std::ffi::OsString;
use std::io;
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpListener, TcpStream};
use std::path::Path;
use std::time::{Duration, Instant};

use tungstenite::error::Error as WsError;
use tungstenite::handshake::HandshakeError;
use tungstenite::{Message, WebSocket};

use super::catalog::Adapter;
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
    /// Command-line arguments for the server binary (without the program itself).
    fn server_args(&self, model_dir: &Path, port: u16, threads: u32) -> Vec<OsString>;
    /// File names that must exist in the model directory before a start is attempted.
    fn required_files(&self) -> &'static [&'static str];
    /// The frame sent to learn that the server is ready to decode.
    fn readiness_frame(&self) -> Vec<u8>;
    fn utterance_frame(&self, samples: &[f32]) -> SttResult<Vec<u8>>;
    fn parse_reply(&self, reply: &str) -> SttResult<Decoded>;
    fn confidence_gate(&self, decoded: &Decoded) -> GateOutcome;
}

/// NVIDIA NeMo transducer models (Parakeet) served by `sherpa-onnx-offline-websocket-server`.
pub struct SherpaNemoTransducer;

const NEMO_REQUIRED_FILES: &[&str] = &[
    "encoder.int8.onnx",
    "decoder.int8.onnx",
    "joiner.int8.onnx",
    "tokens.txt",
];

impl SttEngine for SherpaNemoTransducer {
    fn adapter(&self) -> Adapter {
        Adapter::SherpaNemoTransducer
    }

    fn sample_rate(&self) -> u32 {
        wire::SAMPLE_RATE
    }

    fn server_args(&self, model_dir: &Path, port: u16, threads: u32) -> Vec<OsString> {
        let flag = |name: &str, file: &str| {
            let mut arg = OsString::from(format!("--{name}="));
            arg.push(model_dir.join(file));
            arg
        };
        vec![
            OsString::from(format!("--port={port}")),
            // A server with zero workers would accept connections and never answer.
            OsString::from(format!("--num-work-threads={}", threads.max(1))),
            flag("tokens", "tokens.txt"),
            flag("encoder", "encoder.int8.onnx"),
            flag("decoder", "decoder.int8.onnx"),
            flag("joiner", "joiner.int8.onnx"),
            OsString::from("--model-type=nemo_transducer"),
        ]
    }

    fn required_files(&self) -> &'static [&'static str] {
        NEMO_REQUIRED_FILES
    }

    fn readiness_frame(&self) -> Vec<u8> {
        wire::silence_probe_frame()
    }

    fn utterance_frame(&self, samples: &[f32]) -> SttResult<Vec<u8>> {
        wire::encode_frame(samples)
    }

    fn parse_reply(&self, reply: &str) -> SttResult<Decoded> {
        wire::parse_reply(reply)
    }

    fn confidence_gate(&self, decoded: &Decoded) -> GateOutcome {
        wire::gate(decoded)
    }
}

/// The engine for `adapter`, or `None` when the app cannot run that adapter yet.
pub fn engine_for(adapter: Adapter) -> Option<Box<dyn SttEngine>> {
    match adapter {
        Adapter::SherpaNemoTransducer => Some(Box::new(SherpaNemoTransducer)),
        Adapter::SherpaWhisper | Adapter::SherpaSenseVoice | Adapter::SherpaMoonshine => None,
    }
}

/// A port the OS reports as free right now: bind `127.0.0.1:0`, read the port, release it.
///
/// The port can be taken by someone else before the sidecar binds it; the caller treats a sidecar
/// that never becomes ready as a failed start and tries again with a new port.
pub fn find_free_port() -> io::Result<u16> {
    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0))?;
    Ok(listener.local_addr()?.port())
}

/// One open connection to a sidecar.
pub trait SidecarLink: Send {
    /// Send one binary message and read one text reply. Errors on timeout, on a closed
    /// connection and on a binary (or any other non-text) reply.
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String>;
}

/// Opens links to a sidecar listening on a local port.
pub trait LinkConnector: Send + Sync {
    fn connect(&self, port: u16, timeout: Duration) -> SttResult<Box<dyn SidecarLink>>;
}

/// The real connector: a plain `ws://127.0.0.1:<port>/` websocket.
pub struct WsConnector;

impl LinkConnector for WsConnector {
    fn connect(&self, port: u16, timeout: Duration) -> SttResult<Box<dyn SidecarLink>> {
        if port == 0 {
            return Err(SttError::Sidecar("refusing to connect to port 0".into()));
        }
        if timeout.is_zero() {
            return Err(SttError::Sidecar("connect timeout must not be zero".into()));
        }
        let addr = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
        let started = std::time::Instant::now();
        let stream = TcpStream::connect_timeout(&addr, timeout)
            .map_err(|e| SttError::Sidecar(format!("cannot reach the sidecar on {addr}: {e}")))?;
        // The handshake runs on a blocking stream, so its reads and writes need limits too.
        // What the TCP connect used is not given to the handshake again. This bounds each socket
        // read and write, not the handshake as a whole: a peer that answers in small pieces could
        // stretch it. The peer is our own sidecar on loopback, so a hard bound is not worth a
        // deadline-tracking stream wrapper.
        let left = timeout
            .saturating_sub(started.elapsed())
            .max(Duration::from_millis(1));
        stream.set_read_timeout(Some(left))?;
        stream.set_write_timeout(Some(left))?;
        stream.set_nodelay(true)?;
        let url = format!("ws://{addr}/");
        let (socket, _response) =
            tungstenite::client(url.as_str(), stream).map_err(|e| match e {
                HandshakeError::Failure(e) => {
                    SttError::Sidecar(format!("websocket handshake: {e}"))
                }
                HandshakeError::Interrupted(_) => {
                    SttError::Sidecar("websocket handshake timed out".into())
                }
            })?;
        Ok(Box::new(WsLink {
            socket,
            broken: false,
        }))
    }
}

/// A [`SidecarLink`] over a blocking `tungstenite` socket.
pub struct WsLink {
    socket: WebSocket<TcpStream>,
    broken: bool,
}

impl WsLink {
    fn exchange_inner(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        let deadline = Instant::now() + timeout;
        self.socket.get_ref().set_write_timeout(Some(timeout))?;
        self.socket
            .send(Message::Binary(frame.to_vec().into()))
            .map_err(map_ws_error)?;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if remaining.is_zero() {
                return Err(timed_out());
            }
            self.socket.get_ref().set_read_timeout(Some(remaining))?;
            match self.socket.read().map_err(map_ws_error)? {
                Message::Text(text) => return Ok(text.as_str().to_owned()),
                Message::Binary(_) => {
                    return Err(SttError::Sidecar(
                        "the sidecar answered with a binary message".into(),
                    ))
                }
                Message::Close(_) => {
                    return Err(SttError::Sidecar(
                        "the sidecar closed the connection".into(),
                    ))
                }
                // Keep-alive traffic does not end the exchange; the deadline still applies.
                Message::Ping(_) | Message::Pong(_) | Message::Frame(_) => {}
            }
        }
    }
}

impl SidecarLink for WsLink {
    fn exchange(&mut self, frame: &[u8], timeout: Duration) -> SttResult<String> {
        if self.broken {
            return Err(SttError::Sidecar(
                "the link failed earlier and must be reopened".into(),
            ));
        }
        if timeout.is_zero() {
            return Err(timed_out());
        }
        let result = self.exchange_inner(frame, timeout);
        if result.is_err() {
            self.broken = true;
        }
        result
    }
}

fn timed_out() -> SttError {
    SttError::Sidecar("the sidecar did not answer in time".into())
}

fn map_ws_error(error: WsError) -> SttError {
    match error {
        WsError::Io(e)
            if matches!(
                e.kind(),
                io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
            ) =>
        {
            timed_out()
        }
        WsError::ConnectionClosed | WsError::AlreadyClosed => {
            SttError::Sidecar("the sidecar closed the connection".into())
        }
        other => SttError::Sidecar(format!("websocket error: {other}")),
    }
}

#[cfg(test)]
mod tests;
