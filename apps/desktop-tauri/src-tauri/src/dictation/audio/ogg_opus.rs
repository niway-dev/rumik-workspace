//! A mono or stereo Ogg Opus writer (RFC 7845) fed with 16 kHz `f32` samples.
//!
//! Layout: the `OpusHead` page, the `OpusTags` page, then audio pages of at most
//! [`PACKETS_PER_PAGE`] packets (1 s), so a crash loses at most about a second. The last page
//! carries the end-of-stream flag.
//!
//! Stereo input is interleaved (L, R, L, R...). A "frame" below is one sample per channel, so a
//! 20 ms packet is 320 frames: 320 values in mono, 640 in stereo. Every count the writer reports
//! (granules, `pre_skip` padding, [`WriterStats::samples`]) is in frames. A trailing value that
//! is only half a frame waits for the next call and is dropped by `finish_into`.
//!
//! Timing: every packet holds one 20 ms frame (320 samples at 16 kHz). Granule positions count
//! 48 kHz samples, as the RFC requires whatever the input rate was. The encoder delays the audio
//! by its lookahead, which `OpusHead` announces as `pre_skip`; [`OggOpusWriter::finish_into`] pads
//! with silence until the delayed tail is out, so a decoder that drops `pre_skip` samples and
//! stops at the last granule gets back exactly the samples that were written.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, Write};

use ogg::reading::PacketReader;
use ogg::writing::{PacketWriteEndInfo, PacketWriter};
use opus::{Application, Bitrate, Channels, Decoder, Encoder};

use crate::dictation::{DictationError, DictationResult};

/// The only input rate: what the capture pipeline produces.
pub const SAMPLE_RATE: u32 = 16_000;
/// One 20 ms frame at [`SAMPLE_RATE`].
pub const FRAME_SAMPLES: usize = 320;
/// Granule positions are in 48 kHz units: 20 ms is 960 of them.
const GRANULE_PER_FRAME: u64 = 960;
/// Input samples to granule units (48 kHz / 16 kHz).
const GRANULE_PER_SAMPLE: u64 = 3;
/// 50 packets of 20 ms: the longest an unflushed page can hold.
const PACKETS_PER_PAGE: usize = 50;
const MONO_BITRATE_BPS: i32 = 32_000;
const STEREO_BITRATE_BPS: i32 = 48_000;
/// Far above what 48 kbps VBR ever emits for 20 ms.
const MAX_PACKET_BYTES: usize = 4_000;
const VENDOR: &str = "rumik";

/// How many channels a recording has. Stereo input is interleaved: L, R, L, R...
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum AudioChannels {
    #[default]
    Mono,
    /// Meeting mode: the microphone on the left, the system audio on the right.
    Stereo,
}

impl AudioChannels {
    /// Values per sample-frame.
    pub fn count(self) -> usize {
        match self {
            Self::Mono => 1,
            Self::Stereo => 2,
        }
    }

    fn opus(self) -> Channels {
        match self {
            Self::Mono => Channels::Mono,
            Self::Stereo => Channels::Stereo,
        }
    }

    fn bitrate_bps(self) -> i32 {
        match self {
            Self::Mono => MONO_BITRATE_BPS,
            Self::Stereo => STEREO_BITRATE_BPS,
        }
    }
}

/// What a finished stream holds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WriterStats {
    /// Input sample-frames written, per channel (padding excluded).
    pub samples: u64,
    pub duration_ms: u64,
    /// Bytes handed to the underlying writer, headers and end-of-stream page included.
    pub bytes: u64,
}

/// Counts what goes through, since `PacketWriter` does not.
struct CountingWriter<W: Write> {
    inner: W,
    bytes: u64,
}

impl<W: Write> Write for CountingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let written = self.inner.write(buf)?;
        self.bytes += written as u64;
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.inner.flush()
    }
}

pub struct OggOpusWriter<W: Write> {
    out: PacketWriter<'static, CountingWriter<W>>,
    encoder: Encoder,
    serial: u32,
    channels: AudioChannels,
    /// The encoder lookahead scaled to 48 kHz, as announced in `OpusHead`.
    pre_skip: u16,
    /// The partial frame waiting for its remaining values (interleaved when stereo).
    frame: Vec<f32>,
    /// The newest encoded packet. It is written when the next one arrives (or as the final,
    /// end-of-stream packet), because the last packet of a stream must say so.
    pending: Option<Vec<u8>>,
    packets_in_page: usize,
    encoded_frames: u64,
    /// Whole sample-frames accepted so far.
    samples: u64,
}

/// Opus packets decoded at [`SAMPLE_RATE`]: 120 ms is the longest legal frame, 1920 samples
/// per channel at 16 kHz.
const MAX_OPUS_FRAME_16K: usize = 1_920;
/// The longest recording that decodes: four hours of audible audio at [`SAMPLE_RATE`], so a
/// crafted or corrupted file cannot run without limit. The codec's padding comes on top of it.
const MAX_AUDIBLE_FRAMES: u64 = 4 * 3_600 * SAMPLE_RATE as u64;
/// The most audio [`decode_stream`] holds while it waits for a page position. An Ogg page has at
/// most 255 packets of at most 120 ms (30.6 s), so a minute means the positions are broken.
const MAX_HELD_FRAMES: usize = 60 * SAMPLE_RATE as usize;

/// Why [`decode_stream`] stopped.
#[derive(Debug)]
pub enum DecodeStreamError<E> {
    /// The file could not be decoded.
    Decode(DictationError),
    /// The chunk callback failed.
    Sink(E),
}

impl<E> From<DictationError> for DecodeStreamError<E> {
    fn from(error: DictationError) -> Self {
        Self::Decode(error)
    }
}

/// A whole decoded file, for the tests that look at all of it at once.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq)]
pub struct DecodedOggAudio {
    /// 1 for mono dictation, 2 for stereo meeting (`Me` left, `Them` right).
    pub channels: u8,
    /// Interleaved 16 kHz `f32` PCM samples with `pre_skip` and trailing padding trimmed.
    pub samples: Vec<f32>,
}

fn malformed(message: impl Into<String>) -> DictationError {
    DictationError::Storage(format!("ogg opus: {}", message.into()))
}

/// Decodes a saved Ogg Opus stream into 16 kHz `f32` chunks, removing the encoder delay and
/// clamping to the last granule position so the result matches what was written. Returns the
/// channel count. Malformed or truncated files return an error instead of panicking; chunks
/// already handed to `on_chunk` stay handed.
///
/// `on_chunk` gets whole frames (interleaved when stereo) and the channel count. Only the current
/// page is held back, so memory does not grow with the length of the file. A granule of `0` or
/// `u64::MAX` is no position: what it covers waits for the next real one, and is dropped if none
/// comes. A granule that goes backwards cannot take back audio already handed out.
pub fn decode_stream<R, E>(
    reader: R,
    on_chunk: impl FnMut(&[f32], u8) -> Result<(), E>,
) -> Result<u8, DecodeStreamError<E>>
where
    R: std::io::Read + std::io::Seek,
{
    decode_stream_capped(reader, MAX_AUDIBLE_FRAMES, on_chunk)
}

/// [`decode_stream`] with its length limit as a parameter, so a test can reach it.
fn decode_stream_capped<R, E>(
    reader: R,
    max_audible_frames: u64,
    mut on_chunk: impl FnMut(&[f32], u8) -> Result<(), E>,
) -> Result<u8, DecodeStreamError<E>>
where
    R: std::io::Read + std::io::Seek,
{
    let mut reader = PacketReader::new(reader);
    let head = reader
        .read_packet_expected()
        .map_err(|error| malformed(format!("OpusHead: {error}")))?;
    if head.data.len() < 19 || &head.data[..8] != b"OpusHead" {
        return Err(malformed("missing or short OpusHead").into());
    }
    let channels = head.data[9];
    if channels != 1 && channels != 2 {
        return Err(malformed(format!("unsupported channel count {channels}")).into());
    }
    let pre_skip_48k = u16::from_le_bytes([head.data[10], head.data[11]]);
    let tags = reader
        .read_packet_expected()
        .map_err(|error| malformed(format!("OpusTags: {error}")))?;
    if tags.data.len() < 8 || &tags.data[..8] != b"OpusTags" {
        return Err(malformed("missing or short OpusTags").into());
    }

    let opus_channels = if channels == 1 {
        Channels::Mono
    } else {
        Channels::Stereo
    };
    let mut decoder = Decoder::new(SAMPLE_RATE, opus_channels).map_err(opus_decode_error)?;
    let per_frame = usize::from(channels);
    let mut frame_buf = vec![0f32; MAX_OPUS_FRAME_16K * per_frame];

    let skip = u64::from(pre_skip_48k) / GRANULE_PER_SAMPLE;
    // The decoded audio also holds the pre-skip and the end of the last packet.
    let max_decoded = max_audible_frames + skip + MAX_OPUS_FRAME_16K as u64;
    let mut decoded: u64 = 0;
    // Frames decoded but not yet released; the first one is frame `base` of the file.
    let mut held: Vec<f32> = Vec::new();
    let mut base: u64 = 0;
    // Where the last real granule says the audio ends, in frames.
    let mut end: u64 = 0;

    // Hands out what lies before `end`, without the pre-skip, and keeps the rest.
    let mut release = |held: &mut Vec<f32>, base: &mut u64, end: u64| {
        let upto = end.min(*base + (held.len() / per_frame) as u64);
        if upto <= *base {
            return Ok(());
        }
        if upto.saturating_sub(skip) > max_audible_frames {
            return Err(DecodeStreamError::from(too_long()));
        }
        let count = (upto - *base) as usize;
        let from = skip.saturating_sub(*base).min(count as u64) as usize;
        if from < count {
            on_chunk(&held[from * per_frame..count * per_frame], channels)
                .map_err(DecodeStreamError::Sink)?;
        }
        held.drain(..count * per_frame);
        *base = upto;
        Ok(())
    };

    while let Some(packet) = reader
        .read_packet()
        .map_err(|error| malformed(format!("audio packet: {error}")))?
    {
        let frames = decoder
            .decode_float(&packet.data, &mut frame_buf, false)
            .map_err(opus_decode_error)?;
        decoded += frames as u64;
        if decoded > max_decoded {
            return Err(too_long().into());
        }
        held.extend_from_slice(&frame_buf[..frames * per_frame]);
        let granule = packet.absgp_page();
        if granule != 0 && granule != u64::MAX {
            end = granule / GRANULE_PER_SAMPLE;
        }
        // Only a page's end position is known to be inside the audio, so release there.
        if packet.last_in_page() {
            release(&mut held, &mut base, end)?;
        }
        if held.len() / per_frame > MAX_HELD_FRAMES {
            return Err(malformed("too much audio without a page position").into());
        }
    }
    release(&mut held, &mut base, end)?;
    Ok(channels)
}

/// [`decode_stream`] collected into one buffer.
#[cfg(test)]
pub fn decode_ogg_opus_to_pcm16k<R: std::io::Read + std::io::Seek>(
    reader: R,
) -> DictationResult<DecodedOggAudio> {
    let mut samples = Vec::new();
    let channels = decode_stream(reader, |chunk, _| {
        samples.extend_from_slice(chunk);
        Ok::<(), DictationError>(())
    })
    .map_err(|error| match error {
        DecodeStreamError::Decode(error) | DecodeStreamError::Sink(error) => error,
    })?;
    Ok(DecodedOggAudio { channels, samples })
}

fn too_long() -> DictationError {
    malformed("audio exceeds maximum decoded length")
}

fn opus_decode_error(error: opus::Error) -> DictationError {
    DictationError::Storage(format!("opus decoder: {error}"))
}

fn opus_error(error: opus::Error) -> DictationError {
    DictationError::Storage(format!("opus encoder: {error}"))
}

/// A random-per-file serial number, with no `rand` dependency.
pub fn random_serial() -> u32 {
    RandomState::new().build_hasher().finish() as u32
}

impl<W: Write> OggOpusWriter<W> {
    /// Starts a mono stream with a random serial number and writes both header pages.
    #[cfg(test)]
    pub fn new(out: W) -> DictationResult<Self> {
        Self::with_serial(out, random_serial())
    }

    /// Like [`Self::new`] with a fixed serial number, for tests.
    #[cfg(test)]
    pub fn with_serial(out: W, serial: u32) -> DictationResult<Self> {
        Self::with_channels(out, serial, AudioChannels::Mono)
    }

    /// Starts a stream with the given serial number and channel layout.
    pub fn with_channels(out: W, serial: u32, channels: AudioChannels) -> DictationResult<Self> {
        let mut encoder =
            Encoder::new(SAMPLE_RATE, channels.opus(), Application::Voip).map_err(opus_error)?;
        encoder
            .set_bitrate(Bitrate::Bits(channels.bitrate_bps()))
            .map_err(opus_error)?;
        encoder.set_vbr(true).map_err(opus_error)?;
        let lookahead = encoder.get_lookahead().map_err(opus_error)?;
        let pre_skip = u16::try_from(u64::try_from(lookahead).unwrap_or(0) * GRANULE_PER_SAMPLE)
            .map_err(|_| DictationError::Storage("opus lookahead out of range".to_string()))?;

        let mut writer = Self {
            out: PacketWriter::new(CountingWriter {
                inner: out,
                bytes: 0,
            }),
            encoder,
            serial,
            channels,
            pre_skip,
            frame: Vec::with_capacity(FRAME_SAMPLES * channels.count()),
            pending: None,
            packets_in_page: 0,
            encoded_frames: 0,
            samples: 0,
        };
        writer.write_headers()?;
        Ok(writer)
    }

    fn write_headers(&mut self) -> DictationResult<()> {
        let mut head = Vec::with_capacity(19);
        head.extend_from_slice(b"OpusHead");
        head.push(1); // version
        head.push(self.channels.count() as u8);
        head.extend_from_slice(&self.pre_skip.to_le_bytes());
        head.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
        head.extend_from_slice(&0i16.to_le_bytes()); // output gain
        head.push(0); // channel mapping family 0

        let mut tags = Vec::with_capacity(16 + VENDOR.len());
        tags.extend_from_slice(b"OpusTags");
        tags.extend_from_slice(&(VENDOR.len() as u32).to_le_bytes());
        tags.extend_from_slice(VENDOR.as_bytes());
        tags.extend_from_slice(&0u32.to_le_bytes()); // no user comments

        self.out
            .write_packet(head, self.serial, PacketWriteEndInfo::EndPage, 0)?;
        self.out
            .write_packet(tags, self.serial, PacketWriteEndInfo::EndPage, 0)?;
        self.out.inner_mut().flush()?;
        Ok(())
    }

    /// Adds samples (interleaved when stereo); every full 20 ms frame is encoded and written as
    /// soon as it is complete. Non-finite samples count as silence and the rest is clamped to the
    /// nominal range. A trailing half frame stays pending until the next call.
    pub fn write(&mut self, samples: &[f32]) -> DictationResult<()> {
        let channels = self.channels.count();
        let packet_values = FRAME_SAMPLES * channels;
        // The buffer holds `leftover` values of a frame the previous call left half done.
        let leftover = self.frame.len() % channels;
        self.samples += ((leftover + samples.len()) / channels) as u64;
        let mut rest = samples;
        while !rest.is_empty() {
            let take = (packet_values - self.frame.len()).min(rest.len());
            self.frame
                .extend(rest[..take].iter().copied().map(sanitize));
            rest = &rest[take..];
            if self.frame.len() == packet_values {
                self.encode_frame()?;
            }
        }
        Ok(())
    }

    fn encode_frame(&mut self) -> DictationResult<()> {
        let mut packet = vec![0u8; MAX_PACKET_BYTES];
        let len = self
            .encoder
            .encode_float(&self.frame, &mut packet)
            .map_err(opus_error)?;
        packet.truncate(len);
        self.frame.clear();
        self.encoded_frames += 1;
        // The packet written now is the previous one: its granule is the end of its own frame.
        let previous_end = (self.encoded_frames - 1) * GRANULE_PER_FRAME;
        if let Some(previous) = self.pending.replace(packet) {
            self.write_packet(previous, previous_end, false)?;
        }
        Ok(())
    }

    fn write_packet(&mut self, packet: Vec<u8>, granule: u64, last: bool) -> DictationResult<()> {
        self.packets_in_page += 1;
        let info = if last {
            PacketWriteEndInfo::EndStream
        } else if self.packets_in_page >= PACKETS_PER_PAGE {
            PacketWriteEndInfo::EndPage
        } else {
            PacketWriteEndInfo::NormalPacket
        };
        self.out.write_packet(packet, self.serial, info, granule)?;
        if info != PacketWriteEndInfo::NormalPacket {
            self.packets_in_page = 0;
            self.out.inner_mut().flush()?;
        }
        Ok(())
    }

    /// Pads and flushes the tail, writes the end-of-stream page and hands the writer back so the
    /// caller can fsync it.
    pub fn finish_into(mut self) -> DictationResult<(WriterStats, W)> {
        let lookahead = u64::from(self.pre_skip) / GRANULE_PER_SAMPLE;
        // Frames needed for every input sample plus the encoder delay to come out: at least one,
        // so an empty recording still ends in a packet that carries the end-of-stream flag.
        // A trailing half frame (a lone left value) is not audio: drop it.
        self.frame
            .truncate(self.frame.len() / self.channels.count() * self.channels.count());
        let packet_values = FRAME_SAMPLES * self.channels.count();
        let needed = (self.samples + lookahead)
            .div_ceil(FRAME_SAMPLES as u64)
            .max(1);
        if !self.frame.is_empty() {
            self.frame.resize(packet_values, 0.0);
            self.encode_frame()?;
        }
        while self.encoded_frames < needed {
            self.frame.resize(packet_values, 0.0);
            self.encode_frame()?;
        }
        let last = self.pending.take().ok_or_else(|| {
            DictationError::Storage("the Ogg Opus stream has no audio packet".to_string())
        })?;
        let granule = self.samples * GRANULE_PER_SAMPLE + u64::from(self.pre_skip);
        self.write_packet(last, granule, true)?;
        let stats_samples = self.samples;
        let mut counting = self.out.into_inner();
        counting.flush()?;
        let stats = WriterStats {
            samples: stats_samples,
            duration_ms: stats_samples * 1000 / u64::from(SAMPLE_RATE),
            bytes: counting.bytes,
        };
        Ok((stats, counting.inner))
    }

    /// Finishes the stream and drops the underlying writer.
    #[cfg(test)]
    pub fn finish(self) -> DictationResult<WriterStats> {
        self.finish_into().map(|(stats, _)| stats)
    }
}

#[cfg(test)]
impl OggOpusWriter<std::fs::File> {
    /// Finishes the stream and fsyncs the file, so a power cut right after cannot lose the tail.
    pub fn finish_file(self) -> DictationResult<WriterStats> {
        let (stats, file) = self.finish_into()?;
        sync_file(&file)?;
        Ok(stats)
    }
}

/// Flushes a file's data and metadata to disk.
#[cfg(test)]
pub fn sync_file(file: &std::fs::File) -> io::Result<()> {
    file.sync_all()
}

fn sanitize(sample: f32) -> f32 {
    if sample.is_finite() {
        sample.clamp(-1.0, 1.0)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests;
