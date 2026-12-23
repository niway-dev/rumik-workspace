use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::*;
use crate::dictation::audio::test_support::{decode, decode_stereo, goertzel, interleave, tone};

fn encode(samples: &[f32], serial: u32) -> (Vec<u8>, WriterStats) {
    let mut out = Vec::new();
    let mut writer = OggOpusWriter::with_serial(&mut out, serial).unwrap();
    writer.write(samples).unwrap();
    let stats = writer.finish().unwrap();
    (out, stats)
}

#[test]
fn three_seconds_of_tone_parse_back_and_decode_to_the_same_length_and_energy() {
    let input = tone(440.0, 3.0, 0.5);
    let (bytes, stats) = encode(&input, 0xABCD);
    let decoded = decode(&bytes);

    assert_eq!(decoded.serial, 0xABCD);
    assert_eq!(decoded.vendor, "rumik");
    assert_eq!(decoded.pre_skip, 312);
    assert!(decoded.ended, "the last page has the end-of-stream flag");
    assert!(
        decoded.page_granules.windows(2).all(|w| w[0] < w[1]),
        "granules are strictly monotone: {:?}",
        decoded.page_granules
    );
    assert_eq!(
        *decoded.page_granules.last().unwrap(),
        48_000 * 3 + u64::from(decoded.pre_skip)
    );
    assert_eq!(decoded.pcm.len(), input.len());
    assert_eq!(stats.samples, 48_000);
    assert_eq!(stats.duration_ms, 3_000);
    assert_eq!(stats.bytes, bytes.len() as u64);

    let at_tone = goertzel(&decoded.pcm, 440.0);
    let elsewhere = goertzel(&decoded.pcm, 1_500.0);
    assert!(
        at_tone > 1_000.0 * elsewhere,
        "tone {at_tone} vs other {elsewhere}"
    );
}

#[test]
fn audio_pages_hold_at_most_one_second_so_a_crash_loses_at_most_that() {
    let (bytes, _) = encode(&tone(300.0, 3.0, 0.4), 1);
    let decoded = decode(&bytes);
    assert!(decoded.page_packets.len() >= 3);
    assert!(decoded.page_packets.iter().all(|&n| n <= 50));
}

#[test]
fn a_partial_final_frame_is_zero_padded_and_the_decoded_length_stays_exact() {
    // 1 s plus 100 samples: the last frame has only 100 real samples.
    let input = tone(600.0, 1.0, 0.5)
        .into_iter()
        .chain(tone(600.0, 0.00625, 0.5))
        .collect::<Vec<_>>();
    assert_eq!(input.len(), 16_100);
    let (bytes, stats) = encode(&input, 2);
    let decoded = decode(&bytes);
    assert_eq!(stats.samples, 16_100);
    assert_eq!(decoded.pcm.len(), 16_100);
    assert!(decoded.ended);
}

#[test]
fn input_given_in_odd_sized_pieces_matches_one_big_write() {
    let input = tone(500.0, 1.0, 0.5);
    let (whole, _) = encode(&input, 3);
    let mut out = Vec::new();
    let mut writer = OggOpusWriter::with_serial(&mut out, 3).unwrap();
    for piece in input.chunks(97) {
        writer.write(piece).unwrap();
    }
    writer.finish().unwrap();
    assert_eq!(out, whole);
}

#[test]
fn an_empty_recording_is_a_valid_file_with_headers_and_end_of_stream() {
    let (bytes, stats) = encode(&[], 4);
    let decoded = decode(&bytes);
    assert_eq!(stats.samples, 0);
    assert_eq!(stats.duration_ms, 0);
    assert!(decoded.ended);
    assert!(decoded.pcm.is_empty());
    assert_eq!(decoded.page_granules, vec![u64::from(decoded.pre_skip)]);
}

#[test]
fn non_finite_and_out_of_range_samples_never_break_the_stream() {
    let mut input = tone(440.0, 0.5, 0.5);
    input[10] = f32::NAN;
    input[11] = f32::INFINITY;
    input[12] = f32::NEG_INFINITY;
    input[13] = 40.0;
    let (bytes, _) = encode(&input, 5);
    let decoded = decode(&bytes);
    assert_eq!(decoded.pcm.len(), input.len());
    assert!(decoded.pcm.iter().all(|s| s.is_finite()));
}

#[test]
fn a_random_serial_is_used_when_none_is_given() {
    let mut a = Vec::new();
    OggOpusWriter::new(&mut a).unwrap().finish().unwrap();
    // Parsing proves the stream is valid whatever serial it got.
    assert!(decode(&a).ended);
}

/// Fails the Nth call to `write` (1-based) and counts every call.
struct FailingWrite {
    fail_on: usize,
    calls: Arc<AtomicUsize>,
}

impl Write for FailingWrite {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let n = self.calls.fetch_add(1, Ordering::SeqCst) + 1;
        if n == self.fail_on {
            return Err(io::Error::other("injected write failure"));
        }
        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn run_to_the_end(sink: FailingWrite, input: &[f32]) -> DictationResult<WriterStats> {
    let mut writer = OggOpusWriter::with_serial(sink, 9)?;
    writer.write(input)?;
    writer.finish()
}

#[test]
fn a_failing_write_surfaces_as_an_error_wherever_it_happens() {
    let input = tone(440.0, 3.0, 0.5);
    let calls = Arc::new(AtomicUsize::new(0));
    run_to_the_end(
        FailingWrite {
            fail_on: usize::MAX,
            calls: Arc::clone(&calls),
        },
        &input,
    )
    .unwrap();
    let total = calls.load(Ordering::SeqCst);
    assert!(total >= 6, "headers, pages and the end page: {total}");
    for n in 1..=total {
        let result = run_to_the_end(
            FailingWrite {
                fail_on: n,
                calls: Arc::new(AtomicUsize::new(0)),
            },
            &input,
        );
        assert!(
            matches!(result, Err(DictationError::Io(_))),
            "write {n} of {total}: {result:?}"
        );
    }
}

#[test]
fn finish_file_fsyncs_a_real_file_that_decodes() {
    let dir = crate::dictation::audio::test_support::temp_dir("ogg-file");
    let path = dir.join("a.ogg");
    let file = std::fs::File::create(&path).unwrap();
    let mut writer = OggOpusWriter::new(file).unwrap();
    writer.write(&tone(440.0, 1.0, 0.5)).unwrap();
    let stats = writer.finish_file().unwrap();
    let bytes = std::fs::read(&path).unwrap();
    assert_eq!(stats.bytes, bytes.len() as u64);
    assert_eq!(decode(&bytes).pcm.len(), 16_000);
    let _ = std::fs::remove_dir_all(dir);
}

fn encode_stereo(interleaved: &[f32], serial: u32) -> (Vec<u8>, WriterStats) {
    let mut out = Vec::new();
    let mut writer = OggOpusWriter::with_channels(&mut out, serial, AudioChannels::Stereo).unwrap();
    writer.write(interleaved).unwrap();
    let stats = writer.finish().unwrap();
    (out, stats)
}

#[test]
fn audio_channels_default_to_mono_and_count_their_channels() {
    assert_eq!(AudioChannels::default(), AudioChannels::Mono);
    assert_eq!(AudioChannels::Mono.count(), 1);
    assert_eq!(AudioChannels::Stereo.count(), 2);
}

#[test]
fn with_channels_mono_is_byte_for_byte_the_old_mono_stream() {
    let input = tone(440.0, 1.0, 0.5);
    let (old, _) = encode(&input, 11);
    let mut out = Vec::new();
    let mut writer = OggOpusWriter::with_channels(&mut out, 11, AudioChannels::Mono).unwrap();
    writer.write(&input).unwrap();
    writer.finish().unwrap();
    assert_eq!(out, old);
}

#[test]
fn a_stereo_round_trip_keeps_each_tone_in_its_own_channel_and_the_exact_length() {
    let left = tone(440.0, 2.0, 0.5);
    let right = tone(880.0, 2.0, 0.5);
    let (bytes, stats) = encode_stereo(&interleave(&left, &right), 0x5757);
    let decoded = decode_stereo(&bytes);

    assert_eq!(decoded.head_channels, 2);
    assert_eq!(decoded.pre_skip, 312);
    assert_eq!(stats.samples, 32_000, "samples count frames per channel");
    assert_eq!(stats.duration_ms, 2_000);
    assert_eq!(stats.bytes, bytes.len() as u64);
    // Every decoded frame minus the pre-skip is what was written, and nothing else.
    assert_eq!(decoded.left.len(), 32_000);
    assert_eq!(decoded.right.len(), 32_000);
    assert_eq!(decoded.last_granule, 96_000 + u64::from(decoded.pre_skip));
    assert_eq!(decoded.all_left.len(), decoded.all_right.len());
    assert!(decoded.all_left.len() >= decoded.left.len() + usize::from(decoded.pre_skip) / 3);

    for (name, channel, own, other) in [
        ("left", &decoded.left, 440.0, 880.0),
        ("right", &decoded.right, 880.0, 440.0),
    ] {
        let at_own = goertzel(channel, own);
        let at_other = goertzel(channel, other);
        assert!(
            at_own > 1_000.0 * at_other,
            "{name}: own tone {at_own} vs the other channel's tone {at_other}"
        );
    }
}

#[test]
fn a_stereo_stream_is_larger_than_mono_and_pages_still_hold_a_second() {
    let tone_l = tone(300.0, 3.0, 0.4);
    let tone_r = tone(700.0, 3.0, 0.4);
    let (bytes, _) = encode_stereo(&interleave(&tone_l, &tone_r), 12);
    let (mono, _) = encode(&tone_l, 12);
    assert!(
        bytes.len() > mono.len(),
        "{} vs {}",
        bytes.len(),
        mono.len()
    );
    let mut reader = ogg::PacketReader::new(std::io::Cursor::new(bytes));
    reader.read_packet_expected().unwrap();
    reader.read_packet_expected().unwrap();
    let mut in_page = 0;
    while let Some(packet) = reader.read_packet().unwrap() {
        in_page += 1;
        assert!(in_page <= 50);
        if packet.last_in_page() {
            in_page = 0;
        }
    }
}

#[test]
fn an_odd_stereo_chunk_never_swaps_the_channels_of_the_next_one() {
    let left = tone(440.0, 1.0, 0.5);
    let right = tone(880.0, 1.0, 0.5);
    let interleaved = interleave(&left, &right);
    let (whole, _) = encode_stereo(&interleaved, 13);

    // Every piece has an odd length, so each call ends in the middle of a frame.
    let mut out = Vec::new();
    let mut writer = OggOpusWriter::with_channels(&mut out, 13, AudioChannels::Stereo).unwrap();
    for piece in interleaved.chunks(97) {
        writer.write(piece).unwrap();
    }
    let stats = writer.finish().unwrap();
    assert_eq!(out, whole, "the half frame waits for its other value");
    assert_eq!(stats.samples, 16_000);

    let decoded = decode_stereo(&out);
    assert!(goertzel(&decoded.left, 440.0) > 1_000.0 * goertzel(&decoded.left, 880.0));
    assert!(goertzel(&decoded.right, 880.0) > 1_000.0 * goertzel(&decoded.right, 440.0));
}

#[test]
fn a_trailing_half_frame_is_dropped_on_finish() {
    let interleaved = interleave(&tone(440.0, 0.5, 0.5), &tone(880.0, 0.5, 0.5));
    let (whole, _) = encode_stereo(&interleaved, 14);
    let mut with_half = interleaved.clone();
    with_half.push(0.9);
    let (bytes, stats) = encode_stereo(&with_half, 14);
    assert_eq!(bytes, whole);
    assert_eq!(stats.samples, 8_000);
}

#[test]
fn an_empty_stereo_recording_is_a_valid_file() {
    let (bytes, stats) = encode_stereo(&[], 15);
    let decoded = decode_stereo(&bytes);
    assert_eq!(stats.samples, 0);
    assert_eq!(decoded.head_channels, 2);
    assert!(decoded.left.is_empty() && decoded.right.is_empty());
    assert_eq!(decoded.last_granule, u64::from(decoded.pre_skip));
}

// ---- decoding saved parts back to 16 kHz PCM ----

#[test]
fn decode_to_pcm16k_round_trips_mono_audio() {
    let input = tone(440.0, 1.0, 0.5);
    let (bytes, stats) = encode(&input, 21);
    let decoded = decode_ogg_opus_to_pcm16k(std::io::Cursor::new(bytes)).unwrap();

    assert_eq!(decoded.channels, 1);
    assert_eq!(stats.samples, input.len() as u64);
    assert!(
        decoded.samples.len().abs_diff(input.len()) <= 320,
        "decoded {} vs wrote {}",
        decoded.samples.len(),
        input.len()
    );
    assert!(decoded.samples.iter().any(|s| s.abs() > 0.1));
    let at_tone = goertzel(&decoded.samples, 440.0);
    let elsewhere = goertzel(&decoded.samples, 1_500.0);
    assert!(
        at_tone > 100.0 * elsewhere,
        "tone {at_tone} vs other {elsewhere}"
    );
}

#[test]
fn decode_to_pcm16k_round_trips_stereo_and_keeps_channels_separate() {
    let left = tone(440.0, 1.0, 0.5);
    let right = tone(880.0, 1.0, 0.5);
    let (bytes, stats) = encode_stereo(&interleave(&left, &right), 22);
    let decoded = decode_ogg_opus_to_pcm16k(std::io::Cursor::new(bytes)).unwrap();

    assert_eq!(decoded.channels, 2);
    assert_eq!(stats.samples, 16_000);
    assert_eq!(decoded.samples.len() % 2, 0, "whole interleaved frames");
    let frames = decoded.samples.len() / 2;
    assert!(
        frames.abs_diff(left.len()) <= 320,
        "decoded {frames} frames vs wrote {}",
        left.len()
    );
    let pairs = decoded.samples.as_chunks::<2>().0;
    let left_out: Vec<f32> = pairs.iter().map(|p| p[0]).collect();
    let right_out: Vec<f32> = pairs.iter().map(|p| p[1]).collect();
    assert!(goertzel(&left_out, 440.0) > 100.0 * goertzel(&left_out, 880.0));
    assert!(goertzel(&right_out, 880.0) > 100.0 * goertzel(&right_out, 440.0));
}

#[test]
fn decode_to_pcm16k_ignores_the_max_granule_sentinel() {
    let input = tone(440.0, 3.0, 0.5);
    let (bytes, _) = encode(&input, 23);
    let mut repaged = Vec::new();
    {
        let mut reader = PacketReader::new(std::io::Cursor::new(bytes));
        let mut writer = PacketWriter::new(&mut repaged);
        let head = reader.read_packet_expected().unwrap();
        writer
            .write_packet(head.data, 23, PacketWriteEndInfo::EndPage, 0)
            .unwrap();
        let tags = reader.read_packet_expected().unwrap();
        writer
            .write_packet(tags.data, 23, PacketWriteEndInfo::EndPage, 0)
            .unwrap();
        let mut packets = Vec::new();
        while let Some(packet) = reader.read_packet().unwrap() {
            packets.push(packet);
        }
        let count = packets.len();
        let last_page_granule = packets.last().unwrap().absgp_page();
        for (index, packet) in packets.into_iter().enumerate() {
            let last = index + 1 == count;
            let granule = if packet.absgp_page() == last_page_granule {
                u64::MAX
            } else {
                packet.absgp_page()
            };
            let info = if last {
                PacketWriteEndInfo::EndStream
            } else if packet.last_in_page() {
                PacketWriteEndInfo::EndPage
            } else {
                PacketWriteEndInfo::NormalPacket
            };
            writer.write_packet(packet.data, 23, info, granule).unwrap();
        }
    }
    let decoded = assert_parity(&repaged);
    // The sentinel is not a real end position: the previous page's granule (3 s) bounds the
    // output, not the full decoded buffer (one extra packet past that granule).
    assert_eq!(decoded.samples.len(), 47_896);
}

#[test]
fn decode_to_pcm16k_rejects_malformed_and_unknown_headers() {
    assert!(
        decode_ogg_opus_to_pcm16k(std::io::Cursor::new(b"not an ogg stream".to_vec())).is_err()
    );

    // A valid Ogg container whose first packet is not `OpusHead`.
    let mut wrong = Vec::new();
    {
        let mut writer = PacketWriter::new(&mut wrong);
        writer
            .write_packet(
                b"NotOpusHead_____".to_vec(),
                7,
                PacketWriteEndInfo::EndPage,
                0,
            )
            .unwrap();
    }
    assert!(decode_ogg_opus_to_pcm16k(std::io::Cursor::new(wrong)).is_err());

    // `OpusHead` announcing a channel count we do not support.
    let mut bad_channels = Vec::new();
    {
        let mut writer = PacketWriter::new(&mut bad_channels);
        let mut head = b"OpusHead".to_vec();
        head.push(1);
        head.push(3);
        head.extend_from_slice(&[0u8; 9]);
        writer
            .write_packet(head, 9, PacketWriteEndInfo::EndPage, 0)
            .unwrap();
        writer
            .write_packet(b"OpusTags".to_vec(), 9, PacketWriteEndInfo::EndPage, 0)
            .unwrap();
    }
    assert!(decode_ogg_opus_to_pcm16k(std::io::Cursor::new(bad_channels)).is_err());
}

// ---- streaming decode against the whole-file decode it replaced ----

/// The decoder as it was before it streamed: everything in one buffer, trimmed at the end.
fn whole_file_decode(bytes: &[u8]) -> DecodedOggAudio {
    let mut reader = PacketReader::new(std::io::Cursor::new(bytes));
    let head = reader.read_packet_expected().unwrap();
    let channels = head.data[9];
    let pre_skip = u16::from_le_bytes([head.data[10], head.data[11]]);
    reader.read_packet_expected().unwrap();
    let opus_channels = if channels == 1 {
        Channels::Mono
    } else {
        Channels::Stereo
    };
    let mut decoder = Decoder::new(SAMPLE_RATE, opus_channels).unwrap();
    let per_frame = usize::from(channels);
    let mut frame = vec![0f32; MAX_OPUS_FRAME_16K * per_frame];
    let mut pcm = Vec::new();
    let mut last_granule = 0;
    while let Some(packet) = reader.read_packet().unwrap() {
        let frames = decoder
            .decode_float(&packet.data, &mut frame, false)
            .unwrap();
        pcm.extend_from_slice(&frame[..frames * per_frame]);
        if packet.absgp_page() != 0 && packet.absgp_page() != u64::MAX {
            last_granule = packet.absgp_page();
        }
    }
    let skip = usize::from(pre_skip) / 3;
    let keep = (last_granule as usize / 3).saturating_sub(skip);
    let start = (skip * per_frame).min(pcm.len());
    let end = (start + keep * per_frame).min(pcm.len());
    DecodedOggAudio {
        channels,
        samples: pcm[start..end].to_vec(),
    }
}

/// Streams `bytes`, checks every chunk is whole frames of at most two pages (one, plus one that
/// waited for a position), and that together they are sample for sample the whole-file decode.
fn assert_parity(bytes: &[u8]) -> DecodedOggAudio {
    let expected = whole_file_decode(bytes);
    let mut samples = Vec::new();
    let channels = decode_stream(std::io::Cursor::new(bytes), |chunk, channels| {
        assert!(!chunk.is_empty());
        assert_eq!(chunk.len() % usize::from(channels), 0);
        assert!(chunk.len() <= 2 * 16_000 * usize::from(channels));
        samples.extend_from_slice(chunk);
        Ok::<(), ()>(())
    })
    .unwrap();
    assert_eq!(channels, expected.channels);
    assert_eq!(samples.len(), expected.samples.len());
    assert!(samples == expected.samples);
    expected
}

/// Rewrites a stream page for page, with another pre-skip and other granule positions.
/// `granule` gets the index of the audio page, the number of audio pages and its old value.
fn repage(
    bytes: &[u8],
    pre_skip: Option<u16>,
    granule: impl Fn(usize, usize, u64) -> u64,
) -> Vec<u8> {
    let mut reader = PacketReader::new(std::io::Cursor::new(bytes));
    let mut head = reader.read_packet_expected().unwrap().data;
    if let Some(pre_skip) = pre_skip {
        head[10..12].copy_from_slice(&pre_skip.to_le_bytes());
    }
    let tags = reader.read_packet_expected().unwrap().data;
    let mut packets = Vec::new();
    while let Some(packet) = reader.read_packet().unwrap() {
        packets.push(packet);
    }
    let pages = packets.iter().filter(|p| p.last_in_page()).count();

    let mut out = Vec::new();
    let mut writer = PacketWriter::new(&mut out);
    for header in [head, tags] {
        writer
            .write_packet(header, 1, PacketWriteEndInfo::EndPage, 0)
            .unwrap();
    }
    let mut page = 0;
    for packet in packets {
        let ends_page = packet.last_in_page();
        let info = if packet.last_in_stream() {
            PacketWriteEndInfo::EndStream
        } else if ends_page {
            PacketWriteEndInfo::EndPage
        } else {
            PacketWriteEndInfo::NormalPacket
        };
        let position = granule(page, pages, packet.absgp_page());
        writer.write_packet(packet.data, 1, info, position).unwrap();
        page += usize::from(ends_page);
    }
    drop(writer);
    out
}

/// 3.5 s of mono tone: four audio pages.
fn four_pages() -> Vec<u8> {
    encode(&tone(440.0, 3.5, 0.5), 31).0
}

#[test]
fn streaming_matches_the_whole_file_decode_in_mono_and_stereo() {
    let mono = assert_parity(&encode(&tone(440.0, 3.0, 0.5), 32).0);
    assert_eq!((mono.channels, mono.samples.len()), (1, 48_000));
    let stereo = interleave(&tone(440.0, 2.0, 0.5), &tone(880.0, 2.0, 0.5));
    let stereo = assert_parity(&encode_stereo(&stereo, 33).0);
    assert_eq!((stereo.channels, stereo.samples.len()), (2, 64_000));
}

#[test]
fn streaming_matches_on_empty_files_and_a_partial_final_frame() {
    assert!(assert_parity(&encode(&[], 34).0).samples.is_empty());
    assert!(assert_parity(&encode_stereo(&[], 35).0).samples.is_empty());
    let odd = tone(600.0, 1.00625, 0.5);
    assert_eq!(assert_parity(&encode(&odd, 36).0).samples.len(), 16_100);
    let stereo = encode_stereo(&interleave(&odd, &odd), 37).0;
    assert_eq!(assert_parity(&stereo).samples.len(), 32_200);
}

#[test]
fn a_pre_skip_longer_than_a_page_is_dropped_once_across_pages() {
    // 60 000 granule units are 20 000 frames, a page and a quarter.
    let bytes = repage(&four_pages(), Some(60_000), |_, _, granule| granule);
    let decoded = assert_parity(&bytes);
    assert_eq!(decoded.samples.len(), 56_000 + 104 - 20_000);
}

#[test]
fn pages_with_no_position_wait_for_the_next_real_one() {
    let pages = four_pages();
    for missing in [0, u64::MAX] {
        // A middle page without a position: nothing is lost.
        let middle = repage(
            &pages,
            None,
            |page, _, g| if page == 1 { missing } else { g },
        );
        assert_eq!(assert_parity(&middle).samples.len(), 56_000);
        // The last page without one: the audio ends where the page before it says.
        let last = repage(
            &pages,
            None,
            |page, count, g| {
                if page + 1 == count {
                    missing
                } else {
                    g
                }
            },
        );
        assert_eq!(assert_parity(&last).samples.len(), 48_000 - 104);
        // No position at all: no audio.
        let none = repage(&pages, None, |_, _, _| missing);
        assert!(assert_parity(&none).samples.is_empty());
    }
    // A position past what was decoded keeps everything there is.
    let far = repage(&pages, None, |_, _, _| 1 << 40);
    assert!(assert_parity(&far).samples.len() >= 56_000);
}

#[test]
fn audio_released_before_a_position_goes_backwards_is_kept() {
    // Page 3 claims to end at 1 s, after pages that already handed out 2 s.
    let bytes = repage(&four_pages(), None, |page, count, g| {
        if page + 1 == count {
            48_000
        } else {
            g
        }
    });
    let decoded = decode_ogg_opus_to_pcm16k(std::io::Cursor::new(bytes)).unwrap();
    assert_eq!(decoded.samples.len(), 48_000 - 104);
}

#[test]
fn a_recording_cut_short_keeps_every_complete_page() {
    let bytes = four_pages();
    // A crash left no end-of-stream page: cut before each later page.
    let cuts: Vec<usize> = (0..bytes.len() - 4)
        .filter(|&at| &bytes[at..at + 4] == b"OggS")
        .skip(3)
        .collect();
    assert_eq!(cuts.len(), 3);
    for (index, cut) in cuts.into_iter().enumerate() {
        let decoded = assert_parity(&bytes[..cut]);
        assert_eq!(decoded.samples.len(), (index + 1) * 16_000 - 104);
    }
}

#[test]
fn too_much_audio_without_a_position_is_refused_instead_of_held() {
    let bytes = encode(&vec![0.0; 61 * 16_000], 38).0;
    let bytes = repage(&bytes, None, |_, _, _| 0);
    let error = decode_ogg_opus_to_pcm16k(std::io::Cursor::new(bytes)).unwrap_err();
    assert!(error.to_string().contains("page position"), "{error}");
}

#[test]
fn the_length_limit_counts_audible_audio_not_codec_padding() {
    // Decodes more than 3 s of frames (pre-skip and the padded last packet) for 3 s of audio.
    let bytes = encode(&tone(440.0, 3.0, 0.5), 39).0;
    let run = |limit| {
        let mut frames = 0;
        let result = decode_stream_capped(std::io::Cursor::new(&bytes), limit, |chunk, _| {
            frames += chunk.len();
            Ok::<(), ()>(())
        });
        (result.is_ok(), frames)
    };
    assert_eq!(run(48_000), (true, 48_000));
    assert!(!run(47_999).0);
    assert!(!run(16_000).0);
}

#[test]
fn a_failing_chunk_callback_stops_the_decoding() {
    let bytes = four_pages();
    let mut calls = 0;
    let result = decode_stream(std::io::Cursor::new(bytes), |_, _| {
        calls += 1;
        Err("stop")
    });
    assert!(matches!(result, Err(DecodeStreamError::Sink("stop"))));
    assert_eq!(calls, 1);
}
