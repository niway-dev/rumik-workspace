//! The speech-to-text worker protocol, as pure functions: no sockets, no files, no clock.
//!
//! The app and its worker process (the same executable started with `--stt-worker`) talk over the
//! worker's stdin and stdout. Every message, both ways, is a frame: `[u32le payload length]
//! [payload]`. A request payload is `[u8 kind = 1][u32le sample rate][f32le samples...]`; a reply
//! payload is a UTF-8 JSON object, `{"text": "..."}` or `{"error": "..."}`. This file builds and
//! parses those frames and judges a decoded segment.
//!
//! What it refuses, and why:
//!
//! - **An empty or oversized request.** A request with no samples, or one above
//!   [`MAX_REQUEST_BYTES`], is an error before it is sent; the reader applies the same bound, so a
//!   corrupt length can not make the worker allocate gigabytes.
//! - **A zero or oversized frame length, or a stream that ends mid-frame.** [`read_frame`] returns
//!   an error: the stream is out of sync and the only safe move is to stop talking.
//! - **A request of the wrong kind or sample rate.** The model is fed 16 kHz mono f32 only;
//!   [`parse_decode_request`] never resamples or guesses.
//! - **A reply that is not a JSON object.** Missing fields fall back to defaults, but text that is
//!   not an object is a protocol error, never an empty transcript. A reply holding `error` is an
//!   error, never text.
//! - **Logging a transcript.** [`log_drop`] writes the reason and the text length only; what the
//!   user said is private.
//! - **Decoding silence.** `transcribe-rs` exposes no token scores, and the model turns 3 s of zeros
//!   into "Yeah.". So [`is_silent`] refuses an utterance whose loudest 20 ms frame is quiet before
//!   any decode, and [`gate`] drops a lone filler word said over less than 500 ms of voice.
//!   A non-finite sample counts as silence, never as speech.

use std::io::{Read, Write};

use serde::Serialize;
use serde_json::Value;

use super::{SttError, SttResult};

/// The only sample rate the sidecar is fed: 16 kHz mono f32.
pub const SAMPLE_RATE: u32 = 16_000;

/// The frame length the energy checks use: 20 ms at [`SAMPLE_RATE`], like the segmenter's frames.
const FRAME_SAMPLES: usize = 320;

/// A 20 ms frame with an RMS at or above this is voiced. Mirrors `start_threshold` in
/// `dictation/segmenter.rs` (`SegmenterConfig::default`).
pub const VOICED_RMS: f32 = 0.01;

/// A lone filler word said over less than this much voice is a hallucination.
const MIN_VOICED_MS: usize = 500;

/// Whole replies that are fillers the model invents over noise (compared after [`normalize`]).
const FILLERS: &[&str] = &[
    "yeah",
    "you",
    "thank you",
    "thanks",
    "uh",
    "um",
    "mm",
    "hmm",
    "bye",
];

/// Samples in the readiness probe: 100 ms at [`SAMPLE_RATE`].
const PROBE_SAMPLES: usize = 1_600;

/// The largest request payload the worker reads: generous (a 30 s utterance is about 1.9 MiB) but finite.
pub const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;

/// The largest reply payload the app reads.
pub const MAX_REPLY_BYTES: usize = 1024 * 1024;

/// The request kind byte for "decode these samples".
const KIND_DECODE: u8 = 1;

/// The readiness probe: a decode request for 100 ms of silence (1600 zero samples).
pub fn silence_probe_frame() -> Vec<u8> {
    encode_decode_request(&[0.0_f32; PROBE_SAMPLES])
        .expect("a fixed non-empty probe always encodes")
}

/// Encode a decode request as a full frame: `[u32le len][u8 kind][u32le rate][f32le samples...]`.
///
/// Errors when `samples` is empty or the payload would exceed [`MAX_REQUEST_BYTES`].
pub fn encode_decode_request(samples: &[f32]) -> SttResult<Vec<u8>> {
    if samples.is_empty() {
        return Err(SttError::Sidecar(
            "cannot encode an empty audio request".into(),
        ));
    }
    let payload_len = 1 + 4 + samples.len() as u64 * 4;
    if payload_len > MAX_REQUEST_BYTES as u64 {
        return Err(SttError::Sidecar(format!(
            "audio request of {payload_len} bytes exceeds the limit of {MAX_REQUEST_BYTES} bytes"
        )));
    }
    let mut frame = Vec::with_capacity(4 + payload_len as usize);
    frame.extend_from_slice(&(payload_len as u32).to_le_bytes());
    frame.push(KIND_DECODE);
    frame.extend_from_slice(&SAMPLE_RATE.to_le_bytes());
    for sample in samples {
        frame.extend_from_slice(&sample.to_le_bytes());
    }
    Ok(frame)
}

/// Read one frame payload. `Ok(None)` only on a clean end of stream before the first length byte.
///
/// A zero length, a length above `max`, or an end of stream inside a frame is an error.
pub fn read_frame(r: &mut impl Read, max: usize) -> SttResult<Option<Vec<u8>>> {
    let mut len_bytes = [0_u8; 4];
    let mut filled = 0;
    while filled < len_bytes.len() {
        match r.read(&mut len_bytes[filled..]) {
            Ok(0) if filled == 0 => return Ok(None),
            Ok(0) => {
                return Err(SttError::Sidecar(
                    "stream ended inside a frame length".into(),
                ))
            }
            Ok(n) => filled += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(e.into()),
        }
    }
    let len = u32::from_le_bytes(len_bytes) as usize;
    if len == 0 {
        return Err(SttError::Sidecar("frame length is zero".into()));
    }
    if len > max {
        return Err(SttError::Sidecar(format!(
            "frame length {len} exceeds the limit of {max} bytes"
        )));
    }
    let mut payload = vec![0_u8; len];
    r.read_exact(&mut payload).map_err(|e| {
        if e.kind() == std::io::ErrorKind::UnexpectedEof {
            SttError::Sidecar("stream ended inside a frame".into())
        } else {
            e.into()
        }
    })?;
    Ok(Some(payload))
}

/// Write one frame (`[u32le len][payload]`) and flush. An empty payload is refused.
pub fn write_frame(w: &mut impl Write, payload: &[u8]) -> SttResult<()> {
    let len = u32::try_from(payload.len())
        .ok()
        .filter(|n| *n > 0)
        .ok_or_else(|| SttError::Sidecar("frame payload is empty or too large".into()))?;
    w.write_all(&len.to_le_bytes())?;
    w.write_all(payload)?;
    w.flush()?;
    Ok(())
}

/// Parse a request payload into its samples.
pub fn parse_decode_request(payload: &[u8]) -> SttResult<Vec<f32>> {
    let [kind, r0, r1, r2, r3, body @ ..] = payload else {
        return Err(SttError::Sidecar(
            "request is shorter than its header".into(),
        ));
    };
    if *kind != KIND_DECODE {
        return Err(SttError::Sidecar(format!("unknown request kind {kind}")));
    }
    let rate = u32::from_le_bytes([*r0, *r1, *r2, *r3]);
    if rate != SAMPLE_RATE {
        return Err(SttError::Sidecar(format!(
            "unsupported sample rate {rate}, expected {SAMPLE_RATE}"
        )));
    }
    if body.is_empty() || body.len() % 4 != 0 {
        return Err(SttError::Sidecar(
            "sample bytes are empty or not a multiple of 4".into(),
        ));
    }
    let (chunks, _) = body.as_chunks::<4>();
    Ok(chunks.iter().map(|c| f32::from_le_bytes(*c)).collect())
}

/// The reply payload for decoded text.
pub fn text_reply(text: &str) -> Vec<u8> {
    serde_json::json!({ "text": text }).to_string().into_bytes()
}

/// The reply payload for a decode that failed (the worker stays alive).
pub fn error_reply(message: &str) -> Vec<u8> {
    serde_json::json!({ "error": message })
        .to_string()
        .into_bytes()
}

/// What the worker answered for one utterance.
#[derive(Debug, Clone, PartialEq)]
pub struct Decoded {
    pub text: String,
}

/// Parse the worker's JSON reply. A missing or non-string `text` is empty text.
pub fn parse_reply(reply: &str) -> SttResult<Decoded> {
    let value: Value = serde_json::from_str(reply)
        .map_err(|e| SttError::Sidecar(format!("reply is not valid JSON: {e}")))?;
    let Value::Object(object) = value else {
        return Err(SttError::Sidecar("reply is not a JSON object".into()));
    };
    if let Some(message) = object.get("error") {
        let message = message.as_str().unwrap_or("unspecified worker error");
        return Err(SttError::Sidecar(format!("worker error: {message}")));
    }
    let text = object
        .get("text")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    Ok(Decoded { text })
}

/// Why a segment was dropped.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DropReason {
    /// The loudest 20 ms frame is below [`VOICED_RMS`]: nothing was said, no decode was made.
    Silent,
    /// The whole reply is a filler word over under 500 ms of voice.
    Filler,
}

impl DropReason {
    fn as_str(self) -> &'static str {
        match self {
            Self::Silent => "silent",
            Self::Filler => "filler",
        }
    }
}

/// The verdict of the gate for one segment.
#[derive(Debug, Clone, PartialEq)]
pub enum GateOutcome {
    Keep,
    Drop { reason: DropReason, text_len: usize },
}

/// RMS of every full or partial 20 ms frame. A frame holding a non-finite sample has a NaN RMS.
fn frame_rms(samples: &[f32]) -> impl Iterator<Item = f32> + '_ {
    samples.chunks(FRAME_SAMPLES).map(|frame| {
        let sum: f32 = frame.iter().map(|s| s * s).sum();
        (sum / frame.len() as f32).sqrt()
    })
}

/// Whether a frame counts as voiced; NaN and infinity never do.
fn voiced(rms: f32) -> bool {
    rms.is_finite() && rms >= VOICED_RMS
}

/// Whether no 20 ms frame of `samples` is voiced (also true for empty input): such an utterance is
/// never sent to the model.
pub fn is_silent(samples: &[f32]) -> bool {
    !frame_rms(samples).any(voiced)
}

/// Milliseconds of voice: 20 ms for every voiced frame.
fn voiced_ms(samples: &[f32]) -> usize {
    frame_rms(samples).filter(|rms| voiced(*rms)).count() * 20
}

/// Lowercase, with ASCII punctuation and whitespace trimmed from both ends.
fn normalize(text: &str) -> String {
    text.trim_matches(|c: char| c.is_ascii_punctuation() || c.is_whitespace())
        .to_lowercase()
}

/// The pre-decode check: [`GateOutcome::Drop`] with [`DropReason::Silent`] for a silent utterance.
pub fn silence_gate(samples: &[f32]) -> GateOutcome {
    if is_silent(samples) {
        GateOutcome::Drop {
            reason: DropReason::Silent,
            text_len: 0,
        }
    } else {
        GateOutcome::Keep
    }
}

/// The post-decode check: drop a lone filler word said over under 500 ms of voice. Empty text is
/// kept as empty text (nothing to log, nothing to type).
pub fn gate(samples: &[f32], decoded: &Decoded) -> GateOutcome {
    let normalized = normalize(&decoded.text);
    if FILLERS.contains(&normalized.as_str()) && voiced_ms(samples) < MIN_VOICED_MS {
        GateOutcome::Drop {
            reason: DropReason::Filler,
            text_len: decoded.text.chars().count(),
        }
    } else {
        GateOutcome::Keep
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DropLog {
    reason: &'static str,
    text_len: usize,
}

/// The one log line for a dropped segment. Never contains the text itself.
pub fn drop_log_line(reason: DropReason, text_len: usize) -> String {
    let body = serde_json::to_string(&DropLog {
        reason: reason.as_str(),
        text_len,
    })
    // Two plain fields cannot fail to serialize.
    .unwrap_or_else(|_| String::from("{}"));
    format!("stt: {body}")
}

/// Write the drop line to stderr when `outcome` is a drop; a keep logs nothing.
pub fn log_drop(outcome: &GateOutcome) {
    if let GateOutcome::Drop { reason, text_len } = outcome {
        eprintln!("{}", drop_log_line(*reason, *text_len));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn decoded(text: &str) -> Decoded {
        Decoded { text: text.into() }
    }

    /// `ms` of a loud 0.25 tone-like signal (constant is enough for RMS).
    fn loud(ms: usize) -> Vec<f32> {
        vec![0.25; ms * 16]
    }

    fn quiet(ms: usize) -> Vec<f32> {
        vec![0.001; ms * 16]
    }

    fn golden_signal() -> Vec<f32> {
        // Plain IEEE arithmetic only (no libm `sin`), so the bytes are identical on every platform.
        (0..16_000)
            .map(|i| {
                let t = (i % 1_000) as f32 / 1_000.0;
                t * (1.0 - t) - 0.125
            })
            .collect()
    }

    #[test]
    fn golden_request_frame_locks_layout_and_endianness() {
        let frame = encode_decode_request(&golden_signal()).unwrap();
        assert_eq!(frame.len(), 4 + 1 + 4 + 64_000);
        assert_eq!(
            frame[..9],
            [0x05, 0xfa, 0x00, 0x00, 1, 0x80, 0x3e, 0x00, 0x00]
        );
        // A change to this hash is a wire break: the app and the worker would stop understanding
        // each other. Update it only together with a protocol version decision.
        assert_eq!(
            hex(&Sha256::digest(&frame)),
            "e40c010ab9ce777004af51472ca60e377462dd206fa9333b836da18ff33df81b"
        );
    }

    #[test]
    fn request_round_trips_through_read_frame_and_parse() {
        let samples = golden_signal();
        let frame = encode_decode_request(&samples).unwrap();
        let payload = read_frame(&mut frame.as_slice(), MAX_REQUEST_BYTES)
            .unwrap()
            .unwrap();
        assert_eq!(parse_decode_request(&payload).unwrap(), samples);
    }

    #[test]
    fn encode_refuses_empty_and_oversize_requests() {
        assert!(encode_decode_request(&[]).is_err());
        let too_many = vec![0.0_f32; MAX_REQUEST_BYTES / 4];
        assert!(encode_decode_request(&too_many).is_err());
        let largest = vec![0.0_f32; (MAX_REQUEST_BYTES - 5) / 4];
        assert!(encode_decode_request(&largest).is_ok());
    }

    #[test]
    fn read_frame_boundaries() {
        assert!(read_frame(&mut [].as_slice(), 10).unwrap().is_none());
        assert!(read_frame(&mut [0, 0, 0, 0].as_slice(), 10).is_err());
        let mut at_max = vec![10, 0, 0, 0];
        at_max.extend([7; 10]);
        assert_eq!(
            read_frame(&mut at_max.as_slice(), 10).unwrap().unwrap(),
            vec![7; 10]
        );
        let mut over = vec![11, 0, 0, 0];
        over.extend([7; 11]);
        assert!(read_frame(&mut over.as_slice(), 10).is_err());
        assert!(
            read_frame(&mut [5, 0].as_slice(), 10).is_err(),
            "short length"
        );
        assert!(
            read_frame(&mut [5, 0, 0, 0, 1, 2].as_slice(), 10).is_err(),
            "short body"
        );
    }

    #[test]
    fn write_frame_prefixes_the_length() {
        let mut out = Vec::new();
        write_frame(&mut out, b"abc").unwrap();
        assert_eq!(out, [3, 0, 0, 0, b'a', b'b', b'c']);
        assert!(write_frame(&mut out, b"").is_err());
    }

    #[test]
    fn parse_request_refuses_bad_headers_and_bodies() {
        let mut ok = vec![1_u8];
        ok.extend(16_000_u32.to_le_bytes());
        ok.extend(0.5_f32.to_le_bytes());
        assert_eq!(parse_decode_request(&ok).unwrap(), vec![0.5]);
        let mut wrong_kind = ok.clone();
        wrong_kind[0] = 2;
        assert!(parse_decode_request(&wrong_kind).is_err());
        let mut wrong_rate = ok.clone();
        wrong_rate[1..5].copy_from_slice(&44_100_u32.to_le_bytes());
        assert!(parse_decode_request(&wrong_rate).is_err());
        assert!(
            parse_decode_request(&ok[..8]).is_err(),
            "not a multiple of 4"
        );
        assert!(parse_decode_request(&ok[..5]).is_err(), "no samples");
        assert!(parse_decode_request(&ok[..3]).is_err(), "short header");
    }

    #[test]
    fn replies_round_trip() {
        let d = parse_reply(std::str::from_utf8(&text_reply("hi \"there\"")).unwrap()).unwrap();
        assert_eq!(d.text, "hi \"there\"");
        let err = parse_reply(std::str::from_utf8(&error_reply("boom")).unwrap());
        assert!(matches!(err, Err(SttError::Sidecar(m)) if m.contains("boom")));
    }

    #[test]
    fn rejects_an_empty_request_and_encodes_non_finite_samples_as_given() {
        assert!(matches!(
            encode_decode_request(&[]),
            Err(SttError::Sidecar(_))
        ));
        let frame = encode_decode_request(&[f32::NAN, f32::INFINITY]).unwrap();
        assert_eq!(frame.len(), 4 + 1 + 4 + 8);
    }

    #[test]
    fn silence_probe_is_100ms_of_zeros() {
        let probe = silence_probe_frame();
        assert_eq!(probe.len(), 9 + 6_400);
        assert_eq!(probe[..9], [0x05, 0x19, 0, 0, 1, 0x80, 0x3e, 0, 0]);
        assert!(probe[9..].iter().all(|b| *b == 0));
        assert_eq!(probe, encode_decode_request(&[0.0; 1_600]).unwrap());
    }

    #[test]
    fn parses_the_text_and_ignores_other_fields() {
        let d = parse_reply(r#"{"text":" hola","tokens":[" hola"],"lang":"es"}"#).unwrap();
        assert_eq!(d, decoded(" hola"));
    }

    #[test]
    fn missing_fields_take_defaults() {
        let d = parse_reply("{}").unwrap();
        assert_eq!(d, decoded(""));
    }

    #[test]
    fn rejects_non_json_and_non_objects() {
        for bad in ["", "not json", "[1,2]", "\"text\"", "42", "null"] {
            assert!(
                matches!(parse_reply(bad), Err(SttError::Sidecar(_))),
                "{bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn wrong_typed_fields_are_treated_as_missing() {
        let d = parse_reply(r#"{"text":1,"tokens":"x"}"#).unwrap();
        assert_eq!(d, decoded(""));
    }

    #[test]
    fn digital_and_near_silence_is_silent() {
        assert!(is_silent(&[]));
        assert!(is_silent(&vec![0.0; 48_000]));
        assert!(is_silent(&quiet(2_000)));
        assert_eq!(
            silence_gate(&vec![0.0; 48_000]),
            GateOutcome::Drop {
                reason: DropReason::Silent,
                text_len: 0
            }
        );
    }

    #[test]
    fn non_finite_samples_count_as_silence() {
        assert!(is_silent(&vec![f32::NAN; 16_000]));
        assert!(is_silent(&vec![f32::INFINITY; 16_000]));
        // A NaN frame next to a loud one does not hide the loud one.
        let mut mixed = vec![f32::NAN; 320];
        mixed.extend(loud(20));
        assert!(!is_silent(&mixed));
        assert_eq!(voiced_ms(&vec![f32::NAN; 16_000]), 0);
    }

    #[test]
    fn one_loud_frame_is_not_silent() {
        let mut samples = vec![0.0; 16_000];
        samples[8_000..8_320].fill(0.02);
        assert!(!is_silent(&samples));
        assert_eq!(silence_gate(&samples), GateOutcome::Keep);
    }

    #[test]
    fn a_lone_filler_over_a_short_voice_is_dropped() {
        for text in [
            "Yeah.",
            " you ",
            "Thank you!",
            "Thanks.",
            "uh",
            "Um,",
            "mm",
            "Hmm...",
            "BYE",
        ] {
            assert_eq!(
                gate(&loud(200), &decoded(text)),
                GateOutcome::Drop {
                    reason: DropReason::Filler,
                    text_len: text.chars().count()
                },
                "{text:?}"
            );
        }
    }

    #[test]
    fn the_filler_is_kept_over_a_long_voice_and_the_boundary() {
        assert_eq!(gate(&loud(1_500), &decoded("Yeah.")), GateOutcome::Keep);
        assert_eq!(gate(&loud(500), &decoded("Yeah.")), GateOutcome::Keep);
        assert!(matches!(
            gate(&loud(480), &decoded("Yeah.")),
            GateOutcome::Drop { .. }
        ));
    }

    #[test]
    fn only_voiced_frames_count_toward_the_duration() {
        // 2 s long, but only 200 ms voiced.
        let mut samples = quiet(1_800);
        samples.extend(loud(200));
        assert!(matches!(
            gate(&samples, &decoded("Yeah.")),
            GateOutcome::Drop { .. }
        ));
    }

    #[test]
    fn a_real_sentence_or_a_longer_phrase_is_kept() {
        assert_eq!(
            gate(&loud(200), &decoded("The quick brown fox")),
            GateOutcome::Keep
        );
        assert_eq!(gate(&loud(200), &decoded("Yeah, sure")), GateOutcome::Keep);
        assert_eq!(gate(&loud(200), &decoded("")), GateOutcome::Keep);
    }

    #[test]
    fn drop_log_line_is_exact_and_has_no_text() {
        assert_eq!(
            drop_log_line(DropReason::Filler, 12),
            r#"stt: {"reason":"filler","textLen":12}"#
        );
    }

    #[test]
    fn log_drop_is_silent_for_other_outcomes() {
        // Nothing to assert on stderr; this guards that the non-drop arms do not panic.
        log_drop(&GateOutcome::Keep);
    }
}
