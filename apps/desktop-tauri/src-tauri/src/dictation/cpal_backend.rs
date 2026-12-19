//! The real capture backend, on top of `cpal`: the microphone, or (meeting mode) the system audio.
//!
//! Why native capture: WebKitGTK has no reliable `getUserMedia`, and audio must never reach the
//! webview anyway.
//!
//! - A [`Source::Microphone`] opens the default input device with its default input config; a
//!   [`Source::System`] opens the loopback device that `system_capture` picks. Any channel count
//!   and rate is fine because every chunk goes through a [`Resampler`] before the [`FrameSink`].
//! - Some platforms' `cpal::Stream` is not `Send`, so one thread named `dictation-capture`
//!   builds, plays and owns it. `start` waits (up to 5 s) for that thread to report that the
//!   stream plays or why it could not.
//! - Dropping the handle tells the thread to stop. The thread drops the stream first (no more
//!   callbacks), then flushes the resampler tail into the sink. `Drop` waits at most about one
//!   second for that; a thread that is stuck is detached instead of blocking the caller.
//! - A stream error that is not a transient glitch is reported once through the [`ErrorSink`].
//!
//! Samples are never logged or stored here.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::JoinHandle;
use std::time::Duration;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{ErrorKind, SampleFormat, SizedSample, Stream, StreamConfig, SupportedStreamConfig};

use super::capture::{CaptureBackend, CaptureHandle, ErrorSink, FrameSink};
use super::resample::Resampler;
use super::system_capture;
use super::{DictationError, DictationResult};

const START_TIMEOUT: Duration = Duration::from_secs(5);
const STOP_TIMEOUT: Duration = Duration::from_secs(1);

/// What a backend captures. It picks the device and the words of every error message.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub enum Source {
    /// The default input device: what the member says.
    #[default]
    Microphone,
    /// What the computer plays: what the other participants say.
    System,
}

impl Source {
    fn noun(self) -> &'static str {
        match self {
            Source::Microphone => "microphone",
            Source::System => "system audio",
        }
    }

    fn thread_name(self) -> &'static str {
        match self {
            Source::Microphone => "dictation-capture",
            Source::System => "dictation-system-capture",
        }
    }
}

/// Captures one [`Source`] with `cpal`.
#[derive(Debug, Default, Clone, Copy)]
pub struct CpalBackend {
    source: Source,
}

impl CpalBackend {
    /// The microphone.
    pub fn new() -> Self {
        Self::default()
    }

    /// The system audio (loopback).
    pub fn system() -> Self {
        Self {
            source: Source::System,
        }
    }
}

impl CaptureBackend for CpalBackend {
    fn start(
        &self,
        sink: FrameSink,
        on_error: ErrorSink,
    ) -> DictationResult<Box<dyn CaptureHandle>> {
        let (ready_tx, ready_rx) = mpsc::sync_channel::<DictationResult<String>>(1);
        let (stop_tx, stop_rx) = mpsc::channel::<()>();
        let (done_tx, done_rx) = mpsc::channel::<()>();
        let source = self.source;
        let noun = source.noun();
        let join = std::thread::Builder::new()
            .name(source.thread_name().to_string())
            .spawn(move || {
                run_capture(source, sink, on_error, ready_tx, stop_rx);
                let _ = done_tx.send(());
            })
            .map_err(|e| DictationError::Device(format!("The {noun} failed: {e}")))?;
        match ready_rx.recv_timeout(START_TIMEOUT) {
            Ok(Ok(device_name)) => Ok(Box::new(CpalHandle {
                device_name,
                stop_tx: Some(stop_tx),
                done_rx,
                join: Some(join),
            })),
            Ok(Err(e)) => {
                // The thread is already finishing; it joins itself below.
                let _ = join.join();
                Err(e)
            }
            Err(RecvTimeoutError::Timeout) => {
                // Dropping `stop_tx` makes a late thread tear its stream down as soon as it can.
                drop(stop_tx);
                Err(DictationError::Device(format!(
                    "The {noun} did not start in time"
                )))
            }
            Err(RecvTimeoutError::Disconnected) => Err(DictationError::Device(format!(
                "The {noun} failed to start"
            ))),
        }
    }
}

struct CpalHandle {
    device_name: String,
    stop_tx: Option<Sender<()>>,
    done_rx: Receiver<()>,
    join: Option<JoinHandle<()>>,
}

impl CaptureHandle for CpalHandle {
    fn device_name(&self) -> String {
        self.device_name.clone()
    }
}

impl Drop for CpalHandle {
    fn drop(&mut self) {
        // Closing the channel is the stop signal.
        drop(self.stop_tx.take());
        match self.done_rx.recv_timeout(STOP_TIMEOUT) {
            Ok(()) | Err(RecvTimeoutError::Disconnected) => {
                if let Some(join) = self.join.take() {
                    let _ = join.join();
                }
            }
            // Detach a stuck thread rather than block the caller.
            Err(RecvTimeoutError::Timeout) => drop(self.join.take()),
        }
    }
}

/// Everything the audio callback touches: the format chain and the sink.
struct Pipeline {
    resampler: Resampler,
    sink: FrameSink,
    interleaved: Vec<f32>,
    mono: Vec<f32>,
}

impl Pipeline {
    fn new(resampler: Resampler, sink: FrameSink) -> Self {
        Self {
            resampler,
            sink,
            interleaved: Vec::new(),
            mono: Vec::new(),
        }
    }

    fn push<T: ToF32>(&mut self, chunk: &[T]) {
        to_f32_interleaved(chunk, &mut self.interleaved);
        self.mono.clear();
        self.resampler.process(&self.interleaved, &mut self.mono);
        self.deliver();
    }

    /// Ends the capture: the resampler tail goes to the sink.
    fn finish(&mut self) {
        self.mono.clear();
        self.resampler.flush(&mut self.mono);
        self.deliver();
    }

    fn deliver(&mut self) {
        if !self.mono.is_empty() {
            (self.sink)(&self.mono);
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

/// Forwards a fatal stream error to the caller, once.
struct ErrorGate {
    source: Source,
    fired: AtomicBool,
    sink: Mutex<ErrorSink>,
}

impl ErrorGate {
    fn report(&self, error: &cpal::Error) {
        if let Some(message) = fatal_stream_message(self.source, error) {
            if !self.fired.swap(true, Ordering::SeqCst) {
                (lock(&self.sink))(message);
            }
        }
    }
}

fn run_capture(
    source: Source,
    sink: FrameSink,
    on_error: ErrorSink,
    ready: SyncSender<DictationResult<String>>,
    stop: Receiver<()>,
) {
    let gate = Arc::new(ErrorGate {
        source,
        fired: AtomicBool::new(false),
        sink: Mutex::new(on_error),
    });
    let (stream, pipeline, device_name) = match open(source, sink, &gate) {
        Ok(opened) => opened,
        Err(e) => {
            let _ = ready.send(Err(e));
            return;
        }
    };
    let _ = ready.send(Ok(device_name));
    // Returns on a stop signal and, just as well, when the handle is gone.
    let _ = stop.recv();
    // No callback runs after the stream is dropped, so the flush below cannot race one.
    drop(stream);
    lock(&pipeline).finish();
}

fn open(
    source: Source,
    sink: FrameSink,
    gate: &Arc<ErrorGate>,
) -> DictationResult<(Stream, Arc<Mutex<Pipeline>>, String)> {
    let device_error = |e: cpal::Error| DictationError::Device(device_error_message(source, &e));
    let (device, supported) = match source {
        Source::Microphone => {
            let device = cpal::default_host()
                .default_input_device()
                .ok_or_else(|| DictationError::Device("No microphone was found".to_string()))?;
            let supported = device.default_input_config().map_err(device_error)?;
            (device, supported)
        }
        Source::System => {
            let device = system_capture::pick_device()?;
            let supported = system_capture::stream_config(&device).map_err(device_error)?;
            (device, supported)
        }
    };
    let device_name = device
        .description()
        .map(|d| d.name().to_string())
        .unwrap_or_else(|_| match source {
            Source::Microphone => "Microphone".to_string(),
            Source::System => "System audio".to_string(),
        });
    let resampler = Resampler::new(supported.sample_rate(), supported.channels())?;
    let pipeline = Arc::new(Mutex::new(Pipeline::new(resampler, sink)));
    let stream = build_stream(&device, &supported, &pipeline, gate).map_err(device_error)?;
    stream.play().map_err(device_error)?;
    Ok((stream, pipeline, device_name))
}

fn build_stream(
    device: &cpal::Device,
    supported: &SupportedStreamConfig,
    pipeline: &Arc<Mutex<Pipeline>>,
    gate: &Arc<ErrorGate>,
) -> Result<Stream, cpal::Error> {
    let config = supported.config();
    match supported.sample_format() {
        SampleFormat::F32 => build::<f32>(device, config, pipeline, gate),
        SampleFormat::I16 => build::<i16>(device, config, pipeline, gate),
        SampleFormat::U16 => build::<u16>(device, config, pipeline, gate),
        SampleFormat::I32 => build::<i32>(device, config, pipeline, gate),
        SampleFormat::I8 => build::<i8>(device, config, pipeline, gate),
        other => Err(cpal::Error::with_message(
            ErrorKind::UnsupportedConfig,
            format!("sample format {other}"),
        )),
    }
}

fn build<T>(
    device: &cpal::Device,
    config: StreamConfig,
    pipeline: &Arc<Mutex<Pipeline>>,
    gate: &Arc<ErrorGate>,
) -> Result<Stream, cpal::Error>
where
    T: SizedSample + ToF32 + 'static,
{
    let (pipeline, gate) = (Arc::clone(pipeline), Arc::clone(gate));
    device.build_input_stream(
        config,
        move |chunk: &[T], _: &cpal::InputCallbackInfo| lock(&pipeline).push(chunk),
        move |error| gate.report(&error),
        None,
    )
}

/// Member-readable message for an error while opening the device.
fn device_error_message(source: Source, error: &cpal::Error) -> String {
    let noun = source.noun();
    match error.kind() {
        ErrorKind::DeviceNotAvailable | ErrorKind::HostUnavailable => match source {
            Source::Microphone => "No microphone was found".to_string(),
            Source::System => "No system audio output was found".to_string(),
        },
        ErrorKind::PermissionDenied => match source {
            Source::Microphone => "Microphone access was denied".to_string(),
            Source::System => "System audio access was denied".to_string(),
        },
        ErrorKind::DeviceBusy => format!("The {noun} is in use by another application"),
        ErrorKind::UnsupportedConfig => format!("The {noun} format is not supported"),
        _ => format!("The {noun} failed: {error}"),
    }
}

/// The message for a stream error that ends the capture, or `None` for a transient glitch
/// (a buffer over/underrun, a reroute to another device, a refused realtime priority).
fn fatal_stream_message(source: Source, error: &cpal::Error) -> Option<String> {
    match error.kind() {
        ErrorKind::Xrun | ErrorKind::DeviceChanged | ErrorKind::RealtimeDenied => None,
        ErrorKind::DeviceNotAvailable | ErrorKind::HostUnavailable => {
            Some(format!("The {} was disconnected", source.noun()))
        }
        _ => Some(device_error_message(source, error)),
    }
}

/// A device sample type that maps to `f32` in `-1.0..=1.0`.
pub trait ToF32: Copy {
    fn to_f32(self) -> f32;
}

impl ToF32 for f32 {
    fn to_f32(self) -> f32 {
        self
    }
}

impl ToF32 for i16 {
    fn to_f32(self) -> f32 {
        f32::from(self) / 32_768.0
    }
}

impl ToF32 for u16 {
    fn to_f32(self) -> f32 {
        (f32::from(self) - 32_768.0) / 32_768.0
    }
}

impl ToF32 for i32 {
    fn to_f32(self) -> f32 {
        (f64::from(self) / 2_147_483_648.0) as f32
    }
}

impl ToF32 for i8 {
    fn to_f32(self) -> f32 {
        f32::from(self) / 128.0
    }
}

/// Replaces the contents of `out` with `input` converted to `f32`, keeping the interleaving.
/// An odd length (a partial frame) is kept as is; the resampler carries it to the next chunk.
pub fn to_f32_interleaved<T: ToF32>(input: &[T], out: &mut Vec<f32>) {
    out.clear();
    out.extend(input.iter().map(|s| s.to_f32()));
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert<T: ToF32>(input: &[T]) -> Vec<f32> {
        let mut out = vec![9.0];
        to_f32_interleaved(input, &mut out);
        out
    }

    #[test]
    fn f32_passes_through_unchanged() {
        assert_eq!(
            convert(&[0.0f32, 0.5, -1.0, 1.0]),
            vec![0.0, 0.5, -1.0, 1.0]
        );
    }

    #[test]
    fn i16_maps_silence_and_full_scale() {
        assert_eq!(convert(&[0i16, i16::MIN]), vec![0.0, -1.0]);
        let max = convert(&[i16::MAX])[0];
        assert!((0.9999..1.0).contains(&max));
        assert_eq!(convert(&[16_384i16]), vec![0.5]);
    }

    #[test]
    fn u16_centers_silence_at_the_midpoint() {
        assert_eq!(convert(&[32_768u16, 0]), vec![0.0, -1.0]);
        let max = convert(&[u16::MAX])[0];
        assert!((0.9999..1.0).contains(&max));
        assert_eq!(convert(&[49_152u16]), vec![0.5]);
    }

    #[test]
    fn i32_maps_silence_and_full_scale() {
        assert_eq!(convert(&[0i32, i32::MIN]), vec![0.0, -1.0]);
        let max = convert(&[i32::MAX])[0];
        assert!(max <= 1.0 && max > 0.9999);
        assert_eq!(convert(&[1 << 30]), vec![0.5]);
    }

    #[test]
    fn i8_maps_silence_and_full_scale() {
        assert_eq!(convert(&[0i8, i8::MIN, 64]), vec![0.0, -1.0, 0.5]);
        assert!(convert(&[i8::MAX])[0] < 1.0);
    }

    #[test]
    fn empty_input_clears_the_output() {
        assert!(convert::<i16>(&[]).is_empty());
    }

    #[test]
    fn odd_lengths_keep_every_sample_in_order() {
        // Three samples of a stereo stream: one full frame and half of the next.
        assert_eq!(convert(&[-32_768i16, 0, 16_384]), vec![-1.0, 0.0, 0.5]);
        assert_eq!(convert(&[7i16]).len(), 1);
    }

    #[test]
    fn output_is_cleared_before_each_conversion() {
        let mut out = Vec::new();
        to_f32_interleaved(&[1i16, 2, 3], &mut out);
        to_f32_interleaved(&[4i16], &mut out);
        assert_eq!(out.len(), 1);
    }

    #[test]
    fn pipeline_delivers_resampled_audio_then_the_flushed_tail() {
        let received: Arc<Mutex<Vec<f32>>> = Arc::default();
        let r = Arc::clone(&received);
        let sink: FrameSink = Box::new(move |frames| lock(&r).extend_from_slice(frames));
        // 32 kHz stereo -> 16 kHz mono: two input frames per output sample.
        let mut pipeline = Pipeline::new(Resampler::new(32_000, 2).unwrap(), sink);
        let chunk = vec![1000i16; 2 * 3_200];
        pipeline.push(&chunk);
        let before_flush = lock(&received).len();
        assert!(before_flush > 0 && before_flush < 1_600);
        pipeline.finish();
        let total = lock(&received).len();
        assert_eq!(total, 1_600, "the flush delivers the rest of the 100 ms");
    }

    #[test]
    fn pipeline_with_a_16k_mono_device_passes_frames_straight_through() {
        let received: Arc<Mutex<Vec<f32>>> = Arc::default();
        let r = Arc::clone(&received);
        let sink: FrameSink = Box::new(move |frames| lock(&r).extend_from_slice(frames));
        let mut pipeline = Pipeline::new(Resampler::new(16_000, 1).unwrap(), sink);
        pipeline.push(&[16_384i16, -16_384]);
        pipeline.finish();
        assert_eq!(*lock(&received), vec![0.5, -0.5]);
    }

    #[test]
    fn transient_stream_errors_are_not_fatal() {
        for kind in [
            ErrorKind::Xrun,
            ErrorKind::DeviceChanged,
            ErrorKind::RealtimeDenied,
        ] {
            assert_eq!(
                fatal_stream_message(Source::Microphone, &cpal::Error::new(kind)),
                None
            );
        }
    }

    #[test]
    fn fatal_stream_errors_get_member_readable_messages() {
        let msg = |kind| fatal_stream_message(Source::Microphone, &cpal::Error::new(kind)).unwrap();
        assert_eq!(
            msg(ErrorKind::DeviceNotAvailable),
            "The microphone was disconnected"
        );
        assert_eq!(
            msg(ErrorKind::PermissionDenied),
            "Microphone access was denied"
        );
        assert!(msg(ErrorKind::BackendError).starts_with("The microphone failed: "));
    }

    #[test]
    fn open_errors_map_to_short_messages() {
        let msg = |kind| device_error_message(Source::Microphone, &cpal::Error::new(kind));
        assert_eq!(msg(ErrorKind::HostUnavailable), "No microphone was found");
        assert_eq!(
            msg(ErrorKind::PermissionDenied),
            "Microphone access was denied"
        );
        assert_eq!(
            msg(ErrorKind::UnsupportedConfig),
            "The microphone format is not supported"
        );
        assert!(msg(ErrorKind::Other).starts_with("The microphone failed: "));
    }

    #[test]
    fn the_gate_reports_a_fatal_error_once_and_ignores_glitches() {
        let seen: Arc<Mutex<Vec<String>>> = Arc::default();
        let s = Arc::clone(&seen);
        let gate = ErrorGate {
            source: Source::Microphone,
            fired: AtomicBool::new(false),
            sink: Mutex::new(Box::new(move |m| lock(&s).push(m))),
        };
        gate.report(&cpal::Error::new(ErrorKind::Xrun));
        assert!(lock(&seen).is_empty());
        gate.report(&cpal::Error::new(ErrorKind::DeviceNotAvailable));
        gate.report(&cpal::Error::new(ErrorKind::BackendError));
        assert_eq!(lock(&seen).len(), 1);
    }

    #[test]
    fn system_audio_errors_name_the_system_audio_not_the_microphone() {
        let fatal = |kind| fatal_stream_message(Source::System, &cpal::Error::new(kind)).unwrap();
        assert_eq!(
            fatal(ErrorKind::DeviceNotAvailable),
            "The system audio was disconnected"
        );
        let open = |kind| device_error_message(Source::System, &cpal::Error::new(kind));
        assert_eq!(
            open(ErrorKind::HostUnavailable),
            "No system audio output was found"
        );
        assert_eq!(
            open(ErrorKind::PermissionDenied),
            "System audio access was denied"
        );
        assert_eq!(
            open(ErrorKind::UnsupportedConfig),
            "The system audio format is not supported"
        );
        assert!(open(ErrorKind::Other).starts_with("The system audio failed: "));
        assert_eq!(
            fatal_stream_message(Source::System, &cpal::Error::new(ErrorKind::Xrun)),
            None
        );
    }

    #[test]
    fn the_system_backend_is_a_different_source_from_the_default_one() {
        assert_eq!(CpalBackend::new().source, Source::Microphone);
        assert_eq!(CpalBackend::system().source, Source::System);
        assert_ne!(
            Source::Microphone.thread_name(),
            Source::System.thread_name()
        );
    }

    /// Needs a running sound server with something playing; run by hand:
    /// `cargo test --lib real_system_audio -- --ignored --nocapture`.
    #[test]
    #[ignore = "captures the real system audio of this machine"]
    fn real_system_audio_capture_delivers_frames() {
        let received: Arc<Mutex<usize>> = Arc::default();
        let r = Arc::clone(&received);
        let sink: FrameSink = Box::new(move |frames| *lock(&r) += frames.len());
        let handle = CpalBackend::system()
            .start(sink, Box::new(|message| panic!("capture died: {message}")))
            .expect("system audio capture starts");
        println!("capturing {}", handle.device_name());
        std::thread::sleep(Duration::from_secs(2));
        drop(handle);
        assert!(
            *lock(&received) > 16_000,
            "about two seconds of 16 kHz audio"
        );
    }

    #[test]
    fn backend_is_send_sync_and_usable_as_a_trait_object() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<CpalBackend>();
        let backend: Box<dyn CaptureBackend> = Box::new(CpalBackend::new());
        let shared: Arc<dyn CaptureBackend> = Arc::from(backend);
        let _ = shared;
    }
}
