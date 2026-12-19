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
//! - **Logging a transcript.** [`log_drop`] writes the mean log probability and the text length only;
//!   what the user said is private.
//! - **A guess from broken numbers.** A confidence mean built over a non-finite value is meaningless,
//!   so the gate gives no opinion (the segment is kept) instead of dropping speech on a NaN.

use std::io::{Read, Write};

use serde::Serialize;
use serde_json::Value;

use super::{SttError, SttResult};

/// The only sample rate the sidecar is fed: 16 kHz mono f32.
pub const SAMPLE_RATE: u32 = 16_000;

/// A segment whose mean token log probability is below this is dropped.
pub const GATE_THRESHOLD: f64 = -0.3;

/// Samples in the readiness probe: 100 ms at [`SAMPLE_RATE`].
const PROBE_SAMPLES: usize = 1_600;

/// The largest request payload the worker reads: generous (a 30 s utterance is about 1.9 MiB) but finite.
pub const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;

/// The largest reply payload the app reads (the app side of the link uses it from the next unit on).
#[allow(dead_code)]
pub const MAX_REPLY_BYTES: usize = 1024 * 1024;

/// The request kind byte for "decode these samples".
const KIND_DECODE: u8 = 1;

/// Bytes of the two-integer frame header (the legacy sherpa frame).
const HEADER_LEN: usize = 8;

/// Encode one utterance as a sidecar frame.
///
/// Errors when `samples` is empty or its byte length does not fit in a signed 32-bit integer.
/// Samples are written as given: the caller owns their range.
pub fn encode_frame(samples: &[f32]) -> SttResult<Vec<u8>> {
    if samples.is_empty() {
        return Err(SttError::Sidecar(
            "cannot encode an empty audio frame".into(),
        ));
    }
    let byte_len = samples.len() as u64 * 4;
    let header_len = i32::try_from(byte_len).map_err(|_| {
        SttError::Sidecar(format!(
            "audio frame of {byte_len} bytes exceeds the protocol limit of {} bytes",
            i32::MAX
        ))
    })?;
    Ok(build_frame(samples, header_len))
}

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

fn build_frame(samples: &[f32], byte_len: i32) -> Vec<u8> {
    let mut frame = Vec::with_capacity(HEADER_LEN + samples.len() * 4);
    frame.extend_from_slice(&(SAMPLE_RATE as i32).to_le_bytes());
    frame.extend_from_slice(&byte_len.to_le_bytes());
    for sample in samples {
        frame.extend_from_slice(&sample.to_le_bytes());
    }
    frame
}

/// What the sidecar answered for one utterance.
#[derive(Debug, Clone, PartialEq)]
pub struct Decoded {
    pub lang: String,
    pub text: String,
    pub tokens: Vec<String>,
    pub timestamps: Vec<f32>,
    /// Per-token log probabilities; `None` when the server did not send them.
    pub ys_log_probs: Option<Vec<f64>>,
}

/// Parse the server's JSON reply.
///
/// Missing fields take their defaults. A field of the wrong type is treated as missing, except
/// that a non-number inside `ys_log_probs` becomes NaN, which voids the confidence mean in [`gate`].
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
    let string = |key: &str| {
        object
            .get(key)
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let tokens = object
        .get("tokens")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let timestamps = object
        .get("timestamps")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|v| v.as_f64().map(|n| n as f32))
                .collect()
        })
        .unwrap_or_default();
    let ys_log_probs = object
        .get("ys_log_probs")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .map(|v| v.as_f64().unwrap_or(f64::NAN))
                .collect()
        });
    Ok(Decoded {
        lang: string("lang"),
        text: string("text"),
        tokens,
        timestamps,
        ys_log_probs,
    })
}

/// The verdict of the confidence gate for one decoded segment.
#[derive(Debug, Clone, PartialEq)]
pub enum GateOutcome {
    /// The mean log probability is at or above [`GATE_THRESHOLD`].
    Keep,
    /// There is nothing to judge by (no log probabilities, or a non-finite one): keep the segment.
    NoOpinion,
    /// The mean is below [`GATE_THRESHOLD`]: the segment is probably a hallucination.
    Drop { mean_log_prob: f64, text_len: usize },
}

/// Judge a segment by the mean of `ys_log_probs` over all its tokens, punctuation included.
pub fn gate(decoded: &Decoded) -> GateOutcome {
    let Some(probs) = decoded.ys_log_probs.as_deref() else {
        return GateOutcome::NoOpinion;
    };
    if probs.is_empty() || probs.iter().any(|p| !p.is_finite()) {
        return GateOutcome::NoOpinion;
    }
    let mean = probs.iter().sum::<f64>() / probs.len() as f64;
    if !mean.is_finite() {
        return GateOutcome::NoOpinion;
    }
    if mean < GATE_THRESHOLD {
        GateOutcome::Drop {
            mean_log_prob: mean,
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
    mean_log_prob: f64,
    text_len: usize,
}

/// The one log line for a dropped segment. Never contains the text itself.
pub fn drop_log_line(mean_log_prob: f64, text_len: usize) -> String {
    let body = serde_json::to_string(&DropLog {
        reason: "low_confidence",
        mean_log_prob,
        text_len,
    })
    // Two plain fields cannot fail to serialize; a non-finite mean becomes `null`.
    .unwrap_or_else(|_| String::from("{}"));
    format!("stt: {body}")
}

/// Write the drop line to stderr when `outcome` is a drop; any other outcome logs nothing.
pub fn log_drop(outcome: &GateOutcome) {
    if let GateOutcome::Drop {
        mean_log_prob,
        text_len,
    } = outcome
    {
        eprintln!("{}", drop_log_line(*mean_log_prob, *text_len));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use sha2::{Digest, Sha256};

    const FIXTURE: &str = r#"{"lang":"","text":" No preguntes qué.","tokens":[" No"," preg","unt","es"," qué","."],"timestamps":[0.32,0.64,0.8,0.96,1.28,1.52],"ys_log_probs":[-0.001044,-0.000284,-0.007458,-0.000125,-0.2,-0.05]}"#;

    fn hex(bytes: &[u8]) -> String {
        bytes.iter().map(|b| format!("{b:02x}")).collect()
    }

    fn decoded(probs: Option<Vec<f64>>) -> Decoded {
        Decoded {
            lang: String::new(),
            text: "hello".into(),
            tokens: vec![],
            timestamps: vec![],
            ys_log_probs: probs,
        }
    }

    fn one_second_signal() -> Vec<f32> {
        (0..16_000)
            .map(|i| ((i % 100) as f32 - 50.0) / 50.0)
            .collect()
    }

    #[test]
    fn golden_frame_locks_layout_and_endianness() {
        let frame = encode_frame(&one_second_signal()).unwrap();
        assert_eq!(frame.len(), 64_008);
        assert_eq!(frame[..8], [0x80, 0x3e, 0x00, 0x00, 0x00, 0xfa, 0x00, 0x00]);
        // Pinned once from this layout: [i32le 16000][i32le 64000][f32le x 16000]. A big-endian
        // header, an i16 body or a different header order changes the digest and fails this.
        assert_eq!(
            hex(&Sha256::digest(&frame)),
            "3b9da4f42920b07812d7674137356adddc843cb52563792a6215675d82396be5"
        );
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
        assert_eq!(gate(&d), GateOutcome::NoOpinion);
        let err = parse_reply(std::str::from_utf8(&error_reply("boom")).unwrap());
        assert!(matches!(err, Err(SttError::Sidecar(m)) if m.contains("boom")));
    }

    #[test]
    fn frame_body_is_little_endian_f32() {
        let frame = encode_frame(&[1.0, -0.5]).unwrap();
        assert_eq!(
            frame,
            [
                0x80, 0x3e, 0, 0, // 16000
                8, 0, 0, 0, // byte length
                0x00, 0x00, 0x80, 0x3f, // 1.0
                0x00, 0x00, 0x00, 0xbf, // -0.5
            ]
        );
    }

    #[test]
    fn rejects_an_empty_frame() {
        assert!(matches!(encode_frame(&[]), Err(SttError::Sidecar(_))));
    }

    #[test]
    fn encodes_samples_as_given_even_when_not_finite() {
        let frame = encode_frame(&[f32::NAN, f32::INFINITY]).unwrap();
        assert_eq!(frame.len(), 16);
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
    fn parses_the_full_fixture() {
        let d = parse_reply(FIXTURE).unwrap();
        assert_eq!(d.lang, "");
        assert_eq!(d.text, " No preguntes qué.");
        assert_eq!(d.tokens, [" No", " preg", "unt", "es", " qué", "."]);
        assert_eq!(d.timestamps, [0.32, 0.64, 0.8, 0.96, 1.28, 1.52]);
        assert_eq!(
            d.ys_log_probs,
            Some(vec![
                -0.001044, -0.000284, -0.007458, -0.000125, -0.2, -0.05
            ])
        );
    }

    #[test]
    fn parses_a_reply_without_log_probs() {
        let json = r#"{"lang":"es","text":" hola","tokens":[" hola"],"timestamps":[0.1]}"#;
        let d = parse_reply(json).unwrap();
        assert_eq!(d.lang, "es");
        assert_eq!(d.text, " hola");
        assert_eq!(d.ys_log_probs, None);
    }

    #[test]
    fn missing_fields_take_defaults() {
        let d = parse_reply("{}").unwrap();
        assert_eq!(d, decoded(None).with_text(""));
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
    fn a_non_number_log_prob_voids_the_mean() {
        let d = parse_reply(r#"{"text":"x","ys_log_probs":[-0.1,null,-0.2]}"#).unwrap();
        assert_eq!(gate(&d), GateOutcome::NoOpinion);
    }

    #[test]
    fn wrong_typed_fields_are_treated_as_missing() {
        let d = parse_reply(r#"{"text":1,"tokens":"x","ys_log_probs":"y"}"#).unwrap();
        assert_eq!(d, decoded(None).with_text(""));
    }

    #[test]
    fn gate_has_no_opinion_without_log_probs() {
        assert_eq!(gate(&decoded(None)), GateOutcome::NoOpinion);
        assert_eq!(gate(&decoded(Some(vec![]))), GateOutcome::NoOpinion);
    }

    #[test]
    fn gate_has_no_opinion_when_a_value_is_not_finite() {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(
                gate(&decoded(Some(vec![-1.0, bad, -1.0]))),
                GateOutcome::NoOpinion
            );
        }
    }

    #[test]
    fn gate_has_no_opinion_when_the_mean_overflows() {
        assert_eq!(
            gate(&decoded(Some(vec![-1.0e308, -1.0e308]))),
            GateOutcome::NoOpinion
        );
    }

    #[test]
    fn gate_keeps_the_boundary_and_above() {
        assert_eq!(gate(&decoded(Some(vec![-0.3]))), GateOutcome::Keep);
        assert_eq!(gate(&decoded(Some(vec![0.0, 0.0, 0.0]))), GateOutcome::Keep);
        assert_eq!(gate(&decoded(Some(vec![-0.29, -0.31]))), GateOutcome::Keep);
    }

    #[test]
    fn gate_drops_below_the_threshold_with_the_mean_and_text_length() {
        let mut d = decoded(Some(vec![-0.5, -0.1, -0.9]));
        d.text = "héllo".into();
        match gate(&d) {
            GateOutcome::Drop {
                mean_log_prob,
                text_len,
            } => {
                assert!((mean_log_prob - (-0.5)).abs() < 1e-12);
                assert_eq!(text_len, 5, "length counts characters, not bytes");
            }
            other => panic!("expected a drop, got {other:?}"),
        }
        assert!(matches!(
            gate(&decoded(Some(vec![-0.3000001]))),
            GateOutcome::Drop { .. }
        ));
    }

    #[test]
    fn gate_averages_punctuation_in_and_keeps_the_fixture() {
        // Mean of the six fixture values is about -0.0446: clearly kept.
        assert_eq!(gate(&parse_reply(FIXTURE).unwrap()), GateOutcome::Keep);
    }

    #[test]
    fn drop_log_line_is_exact_and_has_no_text() {
        assert_eq!(
            drop_log_line(-0.5, 12),
            r#"stt: {"reason":"low_confidence","meanLogProb":-0.5,"textLen":12}"#
        );
    }

    #[test]
    fn log_drop_is_silent_for_other_outcomes() {
        // Nothing to assert on stderr; this guards that the non-drop arms do not panic.
        log_drop(&GateOutcome::Keep);
        log_drop(&GateOutcome::NoOpinion);
    }

    impl Decoded {
        fn with_text(mut self, text: &str) -> Self {
            self.text = text.into();
            self
        }
    }
}
