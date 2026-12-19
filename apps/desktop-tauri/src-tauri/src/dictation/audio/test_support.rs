//! Helpers the audio tests share: synthetic tones, a Goertzel filter and an Ogg Opus decoder.

use std::f32::consts::TAU;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU32, Ordering};

use ogg::PacketReader;
use opus::{Channels, Decoder};

use super::ogg_opus::{FRAME_SAMPLES, SAMPLE_RATE};

pub fn tone(freq_hz: f32, seconds: f32, amplitude: f32) -> Vec<f32> {
    let count = (seconds * SAMPLE_RATE as f32) as usize;
    (0..count)
        .map(|i| amplitude * (TAU * freq_hz * i as f32 / SAMPLE_RATE as f32).sin())
        .collect()
}

/// Signal power at `freq_hz`, normalised by length so tones of different lengths compare.
pub fn goertzel(samples: &[f32], freq_hz: f32) -> f32 {
    let coeff = 2.0 * (TAU * freq_hz / SAMPLE_RATE as f32).cos();
    let (mut s1, mut s2) = (0.0f32, 0.0f32);
    for &x in samples {
        let s0 = x + coeff * s1 - s2;
        s2 = s1;
        s1 = s0;
    }
    let power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
    power / (samples.len().max(1) as f32).powi(2)
}

/// What a parsed Ogg Opus file holds.
#[derive(Debug)]
pub struct Decoded {
    pub serial: u32,
    pub pre_skip: u16,
    pub vendor: String,
    /// The granule position of every page after the header pages, in order.
    pub page_granules: Vec<u64>,
    /// How many audio packets each of those pages holds.
    pub page_packets: Vec<usize>,
    pub ended: bool,
    /// The decoded audio, with the pre-skip and anything past the last granule removed.
    pub pcm: Vec<f32>,
}

/// Parses and decodes a complete file; panics on a malformed one (this is test code).
pub fn decode(bytes: &[u8]) -> Decoded {
    let mut reader = PacketReader::new(Cursor::new(bytes.to_vec()));
    let head = reader.read_packet_expected().expect("OpusHead");
    assert!(head.first_in_stream() && head.last_in_page());
    assert_eq!(head.absgp_page(), 0);
    assert_eq!(head.data.len(), 19);
    assert_eq!(&head.data[..8], b"OpusHead");
    assert_eq!(head.data[8], 1, "version");
    assert_eq!(head.data[9], 1, "mono");
    let pre_skip = u16::from_le_bytes([head.data[10], head.data[11]]);
    assert_eq!(
        u32::from_le_bytes(head.data[12..16].try_into().unwrap()),
        SAMPLE_RATE
    );
    assert_eq!(
        i16::from_le_bytes([head.data[16], head.data[17]]),
        0,
        "gain"
    );
    assert_eq!(head.data[18], 0, "mapping family 0");
    let serial = head.stream_serial();

    let tags = reader.read_packet_expected().expect("OpusTags");
    assert!(tags.last_in_page(), "OpusTags sits in its own page");
    assert_eq!(tags.stream_serial(), serial);
    assert_eq!(&tags.data[..8], b"OpusTags");
    let vendor_len = u32::from_le_bytes(tags.data[8..12].try_into().unwrap()) as usize;
    let vendor = String::from_utf8(tags.data[12..12 + vendor_len].to_vec()).unwrap();
    let comments = u32::from_le_bytes(tags.data[12 + vendor_len..].try_into().unwrap());
    assert_eq!(comments, 0);

    let mut decoder = Decoder::new(SAMPLE_RATE, Channels::Mono).unwrap();
    let mut pcm = Vec::new();
    let mut page_granules = Vec::new();
    let mut page_packets = Vec::new();
    let mut in_page = 0usize;
    let mut ended = false;
    while let Some(packet) = reader.read_packet().expect("a valid Ogg page") {
        assert_eq!(
            packet.stream_serial(),
            serial,
            "the serial number is constant"
        );
        assert!(!ended, "no packet after the end of the stream");
        let mut out = vec![0f32; FRAME_SAMPLES];
        let got = decoder
            .decode_float(&packet.data, &mut out, false)
            .expect("a decodable packet");
        assert_eq!(got, FRAME_SAMPLES);
        pcm.extend_from_slice(&out);
        in_page += 1;
        if packet.last_in_page() {
            page_granules.push(packet.absgp_page());
            page_packets.push(in_page);
            in_page = 0;
        }
        ended = packet.last_in_stream();
    }
    let last = page_granules.last().copied().unwrap_or(0);
    let keep = (last.saturating_sub(u64::from(pre_skip)) / 3) as usize;
    let skip = usize::from(pre_skip) / 3;
    let pcm: Vec<f32> = pcm.into_iter().skip(skip).take(keep).collect();
    Decoded {
        serial,
        pre_skip,
        vendor,
        page_granules,
        page_packets,
        ended,
        pcm,
    }
}

/// What a parsed stereo Ogg Opus file holds, split into its two channels.
#[derive(Debug)]
pub struct DecodedStereo {
    /// The channel count `OpusHead` announces.
    pub head_channels: u8,
    pub pre_skip: u16,
    /// The granule position of the last page.
    pub last_granule: u64,
    /// Every decoded sample-frame, pre-skip included, split by channel.
    pub all_left: Vec<f32>,
    pub all_right: Vec<f32>,
    /// The channels with the pre-skip and anything past the last granule removed.
    pub left: Vec<f32>,
    pub right: Vec<f32>,
}

/// Parses and decodes a complete stereo file with the `opus` crate's stereo decoder.
pub fn decode_stereo(bytes: &[u8]) -> DecodedStereo {
    let mut reader = PacketReader::new(Cursor::new(bytes.to_vec()));
    let head = reader.read_packet_expected().expect("OpusHead");
    assert_eq!(&head.data[..8], b"OpusHead");
    assert_eq!(head.data.len(), 19, "channel mapping family 0 has no table");
    assert_eq!(head.data[18], 0, "mapping family 0");
    let head_channels = head.data[9];
    let pre_skip = u16::from_le_bytes([head.data[10], head.data[11]]);
    let _tags = reader.read_packet_expected().expect("OpusTags");

    let mut decoder = Decoder::new(SAMPLE_RATE, Channels::Stereo).unwrap();
    let (mut all_left, mut all_right) = (Vec::new(), Vec::new());
    let mut last_granule = 0;
    while let Some(packet) = reader.read_packet().expect("a valid Ogg page") {
        let mut out = vec![0f32; FRAME_SAMPLES * 2];
        let got = decoder
            .decode_float(&packet.data, &mut out, false)
            .expect("a decodable packet");
        assert_eq!(
            got, FRAME_SAMPLES,
            "decode_float returns frames per channel"
        );
        for &[left, right] in out.as_chunks::<2>().0 {
            all_left.push(left);
            all_right.push(right);
        }
        if packet.last_in_page() {
            last_granule = packet.absgp_page();
        }
    }
    let keep = (last_granule.saturating_sub(u64::from(pre_skip)) / 3) as usize;
    let skip = usize::from(pre_skip) / 3;
    let trim = |all: &[f32]| {
        all.iter()
            .copied()
            .skip(skip)
            .take(keep)
            .collect::<Vec<_>>()
    };
    DecodedStereo {
        head_channels,
        pre_skip,
        last_granule,
        left: trim(&all_left),
        right: trim(&all_right),
        all_left,
        all_right,
    }
}

/// Interleaves two equally long channels as L, R, L, R...
pub fn interleave(left: &[f32], right: &[f32]) -> Vec<f32> {
    assert_eq!(left.len(), right.len());
    left.iter().zip(right).flat_map(|(&l, &r)| [l, r]).collect()
}

/// A fresh empty directory under the system temp dir, removed by the caller or left to the OS.
pub fn temp_dir(label: &str) -> PathBuf {
    static NEXT: AtomicU32 = AtomicU32::new(0);
    let dir = std::env::temp_dir().join(format!(
        "rumik-audio-{label}-{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::SeqCst)
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

/// A live part row for `note_id` with its Ogg, peaks and gap files named the way the recorder does.
pub fn part_row(note_id: &str, part_index: u32) -> crate::replica::note_audio::NoteAudioRow {
    crate::replica::note_audio::NoteAudioRow {
        audio_id: format!("au-{note_id}-{part_index}"),
        note_id: note_id.to_string(),
        part_index,
        rel_path: crate::replica::note_audio::note_audio_rel_path(note_id, part_index),
        channel_mode: "mono".to_string(),
        duration_ms: 1_000,
        bytes: 10,
        peaks_rel_path: Some(format!("{note_id}/part-{part_index}.peaks.bin")),
        created_at: 1,
        expires_at: None,
        deleted_at: None,
    }
}
