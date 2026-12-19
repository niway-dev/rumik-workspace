use std::io::{self, Write};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use super::*;
use crate::dictation::audio::test_support::{decode, goertzel, tone};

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
