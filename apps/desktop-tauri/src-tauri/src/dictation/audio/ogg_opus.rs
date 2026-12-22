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
/// Upper bound on decoded PCM length: four hours at [`SAMPLE_RATE`], so a crafted or corrupted
/// file cannot grow memory without limit.
const MAX_DECODED_FRAMES: usize = 4 * 3_600 * SAMPLE_RATE as usize;

/// Decoded 16 kHz PCM from a saved Ogg Opus file, ready to segment and transcribe again.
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

/// Decodes a saved Ogg Opus stream back to 16 kHz `f32` samples, removing the encoder delay and
/// clamping to the last granule position so the result matches what was written. Malformed or
/// truncated files return an error instead of panicking.
pub fn decode_ogg_opus_to_pcm16k<R: std::io::Read + std::io::Seek>(
    reader: R,
) -> DictationResult<DecodedOggAudio> {
    let mut reader = PacketReader::new(reader);
    let head = reader
        .read_packet_expected()
        .map_err(|error| malformed(format!("OpusHead: {error}")))?;
    if head.data.len() < 19 || &head.data[..8] != b"OpusHead" {
        return Err(malformed("missing or short OpusHead"));
    }
    let channels = head.data[9];
    if channels != 1 && channels != 2 {
        return Err(malformed(format!("unsupported channel count {channels}")));
    }
    let pre_skip_48k = u16::from_le_bytes([head.data[10], head.data[11]]);
    let tags = reader
        .read_packet_expected()
        .map_err(|error| malformed(format!("OpusTags: {error}")))?;
    if tags.data.len() < 8 || &tags.data[..8] != b"OpusTags" {
        return Err(malformed("missing or short OpusTags"));
    }

    let opus_channels = if channels == 1 {
        Channels::Mono
    } else {
        Channels::Stereo
    };
    let mut decoder = Decoder::new(SAMPLE_RATE, opus_channels).map_err(opus_decode_error)?;
    let per_frame = usize::from(channels);
    let mut frame_buf = vec![0f32; MAX_OPUS_FRAME_16K * per_frame];
    let mut pcm: Vec<f32> = Vec::new();
    let mut last_granule: Option<u64> = None;
    let mut decoded_frames: usize = 0;
    while let Some(packet) = reader
        .read_packet()
        .map_err(|error| malformed(format!("audio packet: {error}")))?
    {
        let frames = decoder
            .decode_float(&packet.data, &mut frame_buf, false)
            .map_err(opus_decode_error)?;
        decoded_frames = decoded_frames.saturating_add(frames);
        if decoded_frames > MAX_DECODED_FRAMES {
            return Err(malformed("audio exceeds maximum decoded length"));
        }
        pcm.extend_from_slice(&frame_buf[..frames * per_frame]);
        let granule = packet.absgp_page();
        if granule != 0 && granule != u64::MAX {
            last_granule = Some(granule);
        }
    }

    let skip_frames = usize::from(pre_skip_48k) / GRANULE_PER_SAMPLE as usize;
    let granule_frames = last_granule.unwrap_or(0) / GRANULE_PER_SAMPLE;
    let keep_frames = (granule_frames as usize).saturating_sub(skip_frames);
    let start = skip_frames.saturating_mul(per_frame).min(pcm.len());
    let end = start
        .saturating_add(keep_frames.saturating_mul(per_frame))
        .min(pcm.len());
    Ok(DecodedOggAudio {
        channels,
        samples: pcm[start..end].to_vec(),
    })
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
