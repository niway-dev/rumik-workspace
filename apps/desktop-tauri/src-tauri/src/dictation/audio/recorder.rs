//! The bounded queue between the dictation worker and the audio encoder.
//!
//! Transcription must never wait for the disk. [`AudioRecorder::push`] copies the chunk into a
//! queue that holds at most two minutes of audio and returns at once. When the encoder thread
//! falls more than that behind, the chunk is dropped instead and recorded as a gap; the encoder
//! writes silence for the gap, so the file's timeline still matches the dictation's.
//!
//! A recorder is mono or stereo ([`AudioChannels`]); stereo chunks are interleaved (L, R, ...).
//! Every size, position and gap below is in sample-frames (one sample per channel), so a stereo
//! gap is as long in milliseconds as a mono one, and its silence fills both channels. A stereo
//! chunk of odd length loses its last value (half a frame): keeping it would swap the channels
//! for the rest of the file.
//!
//! A part is three files in one directory: `part-<n>.ogg` (created, never overwritten),
//! `part-<n>.peaks.bin` and `part-<n>.gaps.json` (each written to a temporary name, fsynced and
//! renamed, so a reader never sees half of one).

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread::{self, JoinHandle};
use std::time::Duration;

use serde::Serialize;

use super::fs::{AudioFileSystem, AudioSink};
use super::ogg_opus::{random_serial, AudioChannels, OggOpusWriter, WriterStats, SAMPLE_RATE};
use super::peaks::PeakTracker;
use crate::dictation::{DictationError, DictationResult};

/// How much audio may wait for the encoder before chunks are dropped. The thread that feeds the
/// recorder also decodes speech, so after a busy engine (a cold model load, a slow decode) the
/// whole backlog arrives at once, much faster than it can be encoded. The queue must hold all of
/// it; at worst this is about 8 MB mono and 15 MB stereo, and only during such a burst.
const QUEUE_SECONDS: usize = 120;
/// Upper bound on queued chunks, whatever their size: more than the capture channel can hand over.
const QUEUE_CHUNKS: usize = 8_192;
/// Sample-frames per ms, for gap arithmetic.
const SAMPLES_PER_MS: u64 = SAMPLE_RATE as u64 / 1000;
/// Silence is encoded in pieces of this many frames, so a long gap never allocates its whole length.
const SILENCE_PIECE: usize = SAMPLE_RATE as usize;
/// How long dropping a recorder waits for the encoder: quitting must not hang on a stuck disk.
const DROP_TIMEOUT: Duration = Duration::from_secs(2);

/// Called with `(startMs, durationMs)` when a new gap opens.
pub type GapCallback = Arc<dyn Fn(u64, u64) + Send + Sync>;

/// Called once, from the encoder thread, with why the file stopped growing (a full disk, a
/// revoked folder). The capture side keeps pushing; `finish` reports the same failure.
pub type FailureCallback = Arc<dyn Fn(String) + Send + Sync>;

pub struct RecorderConfig {
    /// Most sample-frames that may wait in the queue. Two minutes by default.
    pub queue_samples: usize,
    /// The channel layout of the pushed chunks. Mono by default.
    pub channels: AudioChannels,
    /// How long `finish` waits for the encoder thread.
    pub finish_timeout: Duration,
    /// A fixed Ogg serial number, for tests; random when `None`.
    pub serial: Option<u32>,
    /// Fires once per new gap (a drop right after another one extends it silently).
    pub on_gap: Option<GapCallback>,
    /// Fires once, on the first write error of the encoder.
    pub on_failure: Option<FailureCallback>,
}

impl Default for RecorderConfig {
    fn default() -> Self {
        Self {
            queue_samples: QUEUE_SECONDS * SAMPLE_RATE as usize,
            channels: AudioChannels::Mono,
            finish_timeout: Duration::from_secs(10),
            serial: None,
            on_gap: None,
            on_failure: None,
        }
    }
}

/// A stretch of the recording that was not captured, in milliseconds from its start.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Gap {
    pub start_ms: u64,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RecordedPart {
    pub duration_ms: u64,
    pub bytes: u64,
    pub gaps: Vec<Gap>,
    pub channels: AudioChannels,
    pub file_name: String,
    pub peaks_file_name: String,
    pub gaps_file_name: String,
}

/// A gap in sample-frames, before it is rounded to milliseconds.
#[derive(Debug, Clone, Copy)]
struct SampleGap {
    start: u64,
    len: u64,
}

impl SampleGap {
    fn to_gap(self) -> Gap {
        let start_ms = self.start / SAMPLES_PER_MS;
        let end_ms = (self.start + self.len).div_ceil(SAMPLES_PER_MS);
        Gap {
            start_ms,
            duration_ms: end_ms - start_ms,
        }
    }
}

struct Message {
    /// Frames dropped just before this chunk, written as silence first.
    silence_before: u64,
    /// Interleaved when stereo, always a whole number of frames.
    samples: Vec<f32>,
    frames: usize,
}

struct Producer {
    /// `None` once the recorder is closed: later pushes are ignored.
    tx: Option<SyncSender<Message>>,
    /// Frames pushed so far, dropped ones included.
    position: u64,
    /// Dropped frames the encoder has not been told about yet.
    pending_silence: u64,
    gaps: Vec<SampleGap>,
}

struct Shared {
    producer: Mutex<Producer>,
    channels: AudioChannels,
    /// Frames sent to the encoder and not yet taken by it.
    queued: AtomicUsize,
    queue_limit: usize,
    /// Dropped frames at the very end, which no later chunk carries to the encoder.
    tail_silence: Mutex<u64>,
    on_gap: Option<GapCallback>,
    on_failure: Option<FailureCallback>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

impl Shared {
    fn push(&self, samples: &[f32]) {
        let per_frame = self.channels.count();
        // Drop a half frame at the end rather than let it shift the channels of what follows.
        let samples = &samples[..samples.len() / per_frame * per_frame];
        if samples.is_empty() {
            return;
        }
        let frames = samples.len() / per_frame;
        let len = frames as u64;
        let mut opened = None;
        {
            let mut producer = lock(&self.producer);
            let Some(tx) = producer.tx.as_ref() else {
                return;
            };
            let start = producer.position;
            let mut accepted = false;
            if self.queued.load(Ordering::SeqCst) + frames <= self.queue_limit {
                self.queued.fetch_add(frames, Ordering::SeqCst);
                let message = Message {
                    silence_before: producer.pending_silence,
                    samples: samples.to_vec(),
                    frames,
                };
                match tx.try_send(message) {
                    Ok(()) => accepted = true,
                    Err(_) => {
                        self.queued.fetch_sub(frames, Ordering::SeqCst);
                    }
                }
            }
            producer.position += len;
            if accepted {
                producer.pending_silence = 0;
            } else {
                producer.pending_silence += len;
                match producer.gaps.last_mut() {
                    Some(last) if last.start + last.len == start => last.len += len,
                    _ => {
                        let gap = SampleGap { start, len };
                        producer.gaps.push(gap);
                        opened = Some(gap.to_gap());
                    }
                }
            }
        }
        if let (Some(gap), Some(callback)) = (opened, &self.on_gap) {
            callback(gap.start_ms, gap.duration_ms);
        }
    }
}

/// A cloneable handle that only pushes audio; it keeps working (as a no-op) after the recorder
/// finished.
#[derive(Clone)]
pub struct RecorderPusher {
    shared: Arc<Shared>,
}

impl RecorderPusher {
    pub fn push(&self, samples: &[f32]) {
        self.shared.push(samples);
    }
}

/// What the encoder thread hands back.
struct Encoded {
    stats: WriterStats,
    peaks: Vec<u8>,
}

pub struct AudioRecorder {
    shared: Arc<Shared>,
    fs: Arc<dyn AudioFileSystem>,
    dir: PathBuf,
    names: PartNames,
    channels: AudioChannels,
    finish_timeout: Duration,
    /// `None` once the recorder was closed (by `finish` or by dropping it).
    result: Option<Receiver<DictationResult<Encoded>>>,
    thread: Option<JoinHandle<()>>,
}

#[derive(Clone)]
struct PartNames {
    ogg: String,
    peaks: String,
    gaps: String,
}

impl AudioRecorder {
    /// Creates `<dir>/part-<part_index>.ogg` and starts the encoder thread, on the real disk.
    #[cfg(test)]
    pub fn start(dir: PathBuf, part_index: u32, config: RecorderConfig) -> DictationResult<Self> {
        Self::start_with(Arc::new(super::fs::StdAudioFs), dir, part_index, config)
    }

    pub fn start_with(
        fs: Arc<dyn AudioFileSystem>,
        dir: PathBuf,
        part_index: u32,
        config: RecorderConfig,
    ) -> DictationResult<Self> {
        let names = PartNames {
            ogg: format!("part-{part_index}.ogg"),
            peaks: format!("part-{part_index}.peaks.bin"),
            gaps: format!("part-{part_index}.gaps.json"),
        };
        fs.create_dir_all(&dir)?;
        let ogg_path = dir.join(&names.ogg);
        let sink = fs.create_new(&ogg_path)?;
        // From here the file is ours: a failed start removes it rather than leave an empty part.
        let started = (|| {
            let serial = config.serial.unwrap_or_else(random_serial);
            let writer = OggOpusWriter::with_channels(sink, serial, config.channels)?;
            let (tx, rx) = mpsc::sync_channel(QUEUE_CHUNKS);
            let shared = Arc::new(Shared {
                producer: Mutex::new(Producer {
                    tx: Some(tx),
                    position: 0,
                    pending_silence: 0,
                    gaps: Vec::new(),
                }),
                channels: config.channels,
                queued: AtomicUsize::new(0),
                queue_limit: config.queue_samples,
                tail_silence: Mutex::new(0),
                on_gap: config.on_gap,
                on_failure: config.on_failure,
            });
            let (result_tx, result_rx) = mpsc::channel();
            let worker_shared = Arc::clone(&shared);
            let thread = thread::Builder::new()
                .name("dictation-encoder".to_string())
                .spawn(move || {
                    let outcome = encode_loop(&rx, &worker_shared, writer);
                    // The recorder may have given up waiting; nobody needs the answer then.
                    let _ = result_tx.send(outcome);
                })?;
            Ok::<_, DictationError>((shared, result_rx, thread))
        })();
        match started {
            Ok((shared, result_rx, thread)) => Ok(Self {
                shared,
                fs,
                dir,
                names,
                channels: config.channels,
                finish_timeout: config.finish_timeout,
                result: Some(result_rx),
                thread: Some(thread),
            }),
            Err(error) => {
                let _ = fs.remove_file(&ogg_path);
                Err(error)
            }
        }
    }

    /// Queues `samples` (interleaved when stereo) for the encoder. Never blocks: when the encoder is more than the queue
    /// size behind, the chunk is dropped and counted as a gap. Ignored after `finish`.
    #[cfg(test)]
    pub fn push(&self, samples: &[f32]) {
        self.shared.push(samples);
    }

    pub fn pusher(&self) -> RecorderPusher {
        RecorderPusher {
            shared: Arc::clone(&self.shared),
        }
    }

    /// Closes the queue, waits (bounded) for the encoder, ends the Ogg stream and writes the
    /// peaks and the gaps. On an error the Ogg file stays as far as it got, and it is playable.
    pub fn finish(mut self) -> DictationResult<RecordedPart> {
        let timeout = self.finish_timeout;
        self.close(timeout)
    }

    fn close(&mut self, timeout: Duration) -> DictationResult<RecordedPart> {
        let Some(result) = self.result.take() else {
            return Err(DictationError::Storage(
                "the recording is already finished".to_string(),
            ));
        };
        let gaps = {
            let mut producer = lock(&self.shared.producer);
            *lock(&self.shared.tail_silence) = producer.pending_silence;
            // Dropping the sender is what tells the encoder thread to finish.
            producer.tx = None;
            producer
                .gaps
                .iter()
                .map(|gap| gap.to_gap())
                .collect::<Vec<_>>()
        };
        let encoded = match result.recv_timeout(timeout) {
            Ok(outcome) => outcome?,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                // The thread is stuck on the disk. It ends the stream by itself if it ever
                // wakes up, and the pages flushed so far already play.
                return Err(DictationError::Storage(
                    "the audio encoder did not finish in time".to_string(),
                ));
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => {
                return Err(DictationError::Storage(
                    "the audio encoder stopped unexpectedly".to_string(),
                ));
            }
        };
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        let gaps_json = serde_json::to_vec(&gaps)
            .map_err(|e| DictationError::Storage(format!("gaps could not be encoded: {e}")))?;
        self.write_then_rename(&self.names.peaks, &encoded.peaks)?;
        self.write_then_rename(&self.names.gaps, &gaps_json)?;
        self.fs.sync_dir(&self.dir)?;
        Ok(RecordedPart {
            duration_ms: encoded.stats.duration_ms,
            bytes: encoded.stats.bytes,
            gaps,
            channels: self.channels,
            file_name: self.names.ogg.clone(),
            peaks_file_name: self.names.peaks.clone(),
            gaps_file_name: self.names.gaps.clone(),
        })
    }

    /// Writes `<name>.tmp` fully, flushes it and renames it over `name`; a failure leaves no
    /// temporary file behind and no half-written `name`.
    fn write_then_rename(&self, name: &str, bytes: &[u8]) -> DictationResult<()> {
        let tmp = self.dir.join(format!("{name}.tmp"));
        let target = self.dir.join(name);
        let result = self
            .fs
            .write_synced(&tmp, bytes)
            .and_then(|()| self.fs.rename(&tmp, &target));
        if let Err(error) = result {
            let _ = self.fs.remove_file(&tmp);
            return Err(error.into());
        }
        Ok(())
    }

    #[cfg(test)]
    fn queued_samples(&self) -> usize {
        self.shared.queued.load(Ordering::SeqCst)
    }
}

impl Drop for AudioRecorder {
    /// A recorder dropped without `finish` (the app is quitting) still ends its stream cleanly.
    fn drop(&mut self) {
        if self.result.is_some() {
            let _ = self.close(DROP_TIMEOUT);
        }
    }
}

/// Drains the queue into the writer until the recorder closes it. After a write error the
/// thread keeps draining and discarding, so the capture side never notices the failure; the
/// error comes out of `finish`.
fn encode_loop(
    rx: &Receiver<Message>,
    shared: &Shared,
    writer: OggOpusWriter<Box<dyn AudioSink>>,
) -> DictationResult<Encoded> {
    let mut state = EncoderState {
        writer: Some(writer),
        peaks: PeakTracker::with_channels(shared.channels),
        channels: shared.channels,
        error: None,
        on_failure: shared.on_failure.clone(),
    };
    while let Ok(message) = rx.recv() {
        shared.queued.fetch_sub(message.frames, Ordering::SeqCst);
        state.silence(message.silence_before);
        state.audio(&message.samples);
    }
    let tail = *lock(&shared.tail_silence);
    state.silence(tail);
    state.finish()
}

struct EncoderState {
    writer: Option<OggOpusWriter<Box<dyn AudioSink>>>,
    peaks: PeakTracker,
    channels: AudioChannels,
    error: Option<DictationError>,
    on_failure: Option<FailureCallback>,
}

impl EncoderState {
    fn audio(&mut self, samples: &[f32]) {
        let Some(writer) = self.writer.as_mut() else {
            return;
        };
        self.peaks.push(samples);
        if let Err(error) = writer.write(samples) {
            // Stop writing: a failed stream is not extended with more pages.
            self.writer = None;
            if let Some(callback) = &self.on_failure {
                callback(error.to_string());
            }
            self.error = Some(error);
        }
    }

    /// Writes `frames` frames of silence: zeros on every channel.
    fn silence(&mut self, mut frames: u64) {
        if frames == 0 {
            return;
        }
        let per_frame = self.channels.count();
        let piece_frames = SILENCE_PIECE.min(usize::try_from(frames).unwrap_or(usize::MAX));
        let zeros = vec![0.0f32; piece_frames * per_frame];
        while frames > 0 && self.writer.is_some() {
            let piece = (piece_frames as u64).min(frames);
            self.audio(&zeros[..piece as usize * per_frame]);
            frames -= piece;
        }
    }

    fn finish(self) -> DictationResult<Encoded> {
        if let Some(error) = self.error {
            return Err(error);
        }
        let Some(writer) = self.writer else {
            return Err(DictationError::Storage(
                "the audio stream was closed early".to_string(),
            ));
        };
        let (stats, mut sink) = writer.finish_into()?;
        sink.sync()?;
        Ok(Encoded {
            stats,
            peaks: self.peaks.finish(),
        })
    }
}

#[cfg(test)]
mod tests;
