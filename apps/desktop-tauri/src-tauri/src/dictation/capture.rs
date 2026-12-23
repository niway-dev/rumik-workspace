//! The microphone seam: what the dictation service needs from an audio device, with no device.
//!
//! A [`CaptureBackend`] starts a capture and hands the caller a [`CaptureHandle`]. While the
//! handle lives, 16 kHz mono `f32` frames (already resampled) flow into the [`FrameSink`];
//! dropping the handle stops the capture. The real backend is `cpal_backend`; tests use
//! [`fake::FakeCapture`], so no test touches a microphone.

use super::DictationResult;

/// Receives 16 kHz mono `f32` frames, possibly from an audio thread. Never log or store them.
pub type FrameSink = Box<dyn FnMut(&[f32]) + Send>;

/// Called, possibly from an audio thread, when a capture that already started dies (device
/// unplugged, permission revoked). The message is member-readable.
pub type ErrorSink = Box<dyn FnMut(String) + Send>;

/// A running capture. Dropping it stops the capture and joins its thread; `Drop` must not block
/// longer than about one second.
pub trait CaptureHandle: Send {
    /// Name of the device being captured, for display.
    fn device_name(&self) -> String;
}

/// Starts microphone captures.
pub trait CaptureBackend: Send + Sync {
    /// Returns once the stream is playing, or `Err(DictationError::Device(..))` with a
    /// member-readable message (no device, permission denied, unsupported format).
    fn start(
        &self,
        sink: FrameSink,
        on_error: ErrorSink,
    ) -> DictationResult<Box<dyn CaptureHandle>>;
}

/// A scripted microphone for tests.
#[cfg(test)]
pub mod fake {
    use super::*;
    use crate::dictation::DictationError;
    use std::sync::{Arc, Mutex, MutexGuard};

    #[derive(Default)]
    struct Live {
        sink: Option<FrameSink>,
        on_error: Option<ErrorSink>,
    }

    #[derive(Default)]
    struct State {
        starts: usize,
        stops: usize,
        fail_next: Option<String>,
        /// Runs once, right after the next `start` opened, while no lock is held.
        after_start: Option<Arc<dyn Fn() + Send + Sync>>,
        /// Runs once, inside the next handle drop, while no lock is held.
        on_stop: Option<Arc<dyn Fn() + Send + Sync>>,
        live: Live,
        /// The error sink of the last handle that was dropped: what a late error from a capture
        /// thread that outlived its handle would call.
        retired_on_error: Option<ErrorSink>,
    }

    /// Clones share one script, so a test keeps a clone while the code under test owns another.
    #[derive(Clone, Default)]
    pub struct FakeCapture {
        state: Arc<Mutex<State>>,
    }

    fn lock(state: &Mutex<State>) -> MutexGuard<'_, State> {
        state.lock().unwrap_or_else(|e| e.into_inner())
    }

    impl FakeCapture {
        pub fn new() -> Self {
            Self::default()
        }

        /// The next `start` fails with `DictationError::Device(message)`.
        pub fn fail_next_start(&self, message: &str) {
            lock(&self.state).fail_next = Some(message.to_string());
        }

        /// Reports a dead stream to the error sink of the handle that was dropped last, as a
        /// capture thread that outlived its handle would. Returns false when there is none.
        pub fn die_after_stop(&self, message: &str) -> bool {
            let mut state = lock(&self.state);
            match state.retired_on_error.as_mut() {
                Some(on_error) => {
                    on_error(message.to_string());
                    true
                }
                None => false,
            }
        }

        /// Delivers `frames` to the live sink. Returns false when no capture is running.
        pub fn push(&self, frames: &[f32]) -> bool {
            let mut state = lock(&self.state);
            match state.live.sink.as_mut() {
                Some(sink) => {
                    sink(frames);
                    true
                }
                None => false,
            }
        }

        /// Reports a dead stream to the live error sink. Returns false when nothing is running.
        pub fn die(&self, message: &str) -> bool {
            let mut state = lock(&self.state);
            match state.live.on_error.as_mut() {
                Some(on_error) => {
                    on_error(message.to_string());
                    true
                }
                None => false,
            }
        }

        /// Runs `hook` once, inside the next successful `start`, after the device opened: a
        /// test uses it to act while a capture is still being opened.
        pub fn after_next_start(&self, hook: impl Fn() + Send + Sync + 'static) {
            lock(&self.state).after_start = Some(Arc::new(hook));
        }

        /// Runs `hook` once, inside the next stop: a test uses it to hold a teardown open.
        pub fn on_next_stop(&self, hook: impl Fn() + Send + Sync + 'static) {
            lock(&self.state).on_stop = Some(Arc::new(hook));
        }

        pub fn starts(&self) -> usize {
            lock(&self.state).starts
        }

        pub fn stops(&self) -> usize {
            lock(&self.state).stops
        }

        pub fn is_live(&self) -> bool {
            lock(&self.state).live.sink.is_some()
        }
    }

    struct FakeHandle {
        state: Arc<Mutex<State>>,
    }

    impl CaptureHandle for FakeHandle {
        fn device_name(&self) -> String {
            "Fake microphone".to_string()
        }
    }

    impl Drop for FakeHandle {
        fn drop(&mut self) {
            let hook = {
                let mut state = lock(&self.state);
                state.retired_on_error = state.live.on_error.take();
                state.live = Live::default();
                state.stops += 1;
                state.on_stop.take()
            };
            if let Some(hook) = hook {
                hook();
            }
        }
    }

    impl CaptureBackend for FakeCapture {
        fn start(
            &self,
            sink: FrameSink,
            on_error: ErrorSink,
        ) -> DictationResult<Box<dyn CaptureHandle>> {
            let mut state = lock(&self.state);
            if let Some(message) = state.fail_next.take() {
                return Err(DictationError::Device(message));
            }
            state.starts += 1;
            state.live = Live {
                sink: Some(sink),
                on_error: Some(on_error),
            };
            let hook = state.after_start.take();
            drop(state);
            let handle = FakeHandle {
                state: Arc::clone(&self.state),
            };
            if let Some(hook) = hook {
                hook();
            }
            Ok(Box::new(handle))
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        type Received = Arc<Mutex<Vec<f32>>>;
        type Errors = Arc<Mutex<Vec<String>>>;

        fn sinks() -> (FrameSink, ErrorSink, Received, Errors) {
            let received: Received = Arc::default();
            let errors: Errors = Arc::default();
            let (r, e) = (Arc::clone(&received), Arc::clone(&errors));
            (
                Box::new(move |frames| r.lock().unwrap().extend_from_slice(frames)),
                Box::new(move |message| e.lock().unwrap().push(message)),
                received,
                errors,
            )
        }

        #[test]
        fn delivers_pushed_frames_to_the_live_sink() {
            let fake = FakeCapture::new();
            let (sink, on_error, received, _) = sinks();
            let handle = fake.start(sink, on_error).unwrap();
            assert_eq!(handle.device_name(), "Fake microphone");
            assert!(fake.push(&[0.1, 0.2]));
            assert!(fake.push(&[0.3]));
            assert_eq!(*received.lock().unwrap(), vec![0.1, 0.2, 0.3]);
            assert_eq!(fake.starts(), 1);
            assert!(fake.is_live());
        }

        #[test]
        fn dropping_the_handle_records_the_stop_and_silences_the_sink() {
            let fake = FakeCapture::new();
            let (sink, on_error, received, errors) = sinks();
            let handle = fake.start(sink, on_error).unwrap();
            drop(handle);
            assert_eq!(fake.stops(), 1);
            assert!(!fake.is_live());
            assert!(!fake.push(&[0.5]));
            assert!(!fake.die("late"));
            assert!(received.lock().unwrap().is_empty());
            assert!(errors.lock().unwrap().is_empty());
        }

        #[test]
        fn fail_next_start_fails_once_and_counts_no_start() {
            let fake = FakeCapture::new();
            fake.fail_next_start("No microphone was found");
            let (sink, on_error, _, _) = sinks();
            match fake.start(sink, on_error) {
                Err(DictationError::Device(message)) => {
                    assert_eq!(message, "No microphone was found")
                }
                other => panic!("expected a device error, got ok={}", other.is_ok()),
            }
            assert_eq!(fake.starts(), 0);
            assert!(!fake.is_live());

            let (sink, on_error, _, _) = sinks();
            assert!(fake.start(sink, on_error).is_ok());
            assert_eq!(fake.starts(), 1);
        }

        #[test]
        fn die_calls_the_error_sink_while_capture_is_live() {
            let fake = FakeCapture::new();
            let (sink, on_error, _, errors) = sinks();
            let _handle = fake.start(sink, on_error).unwrap();
            assert!(fake.die("The microphone was unplugged"));
            assert_eq!(
                *errors.lock().unwrap(),
                vec!["The microphone was unplugged"]
            );
        }

        #[test]
        fn works_as_a_trait_object_shared_across_threads() {
            let fake = FakeCapture::new();
            let backend: Arc<dyn CaptureBackend> = Arc::new(fake.clone());
            let (sink, on_error, received, _) = sinks();
            let handle = std::thread::spawn(move || backend.start(sink, on_error).unwrap())
                .join()
                .unwrap();
            fake.push(&[1.0]);
            assert_eq!(*received.lock().unwrap(), vec![1.0]);
            drop(handle);
            assert_eq!(fake.stops(), 1);
        }
    }
}
