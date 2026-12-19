use std::io::Cursor;

use super::*;
use crate::stt::wire::{encode_decode_request, parse_reply, read_frame, MAX_REPLY_BYTES};

struct Counter;
impl Decoder for Counter {
    fn decode(&mut self, samples: &[f32]) -> Result<String, String> {
        Ok(format!("{} samples", samples.len()))
    }
}

struct FailFirst(bool);
impl Decoder for FailFirst {
    fn decode(&mut self, _: &[f32]) -> Result<String, String> {
        if std::mem::replace(&mut self.0, false) {
            Err("model exploded".into())
        } else {
            Ok("fine".into())
        }
    }
}

fn replies(out: Vec<u8>) -> Vec<String> {
    let mut cursor = Cursor::new(out);
    let mut texts = Vec::new();
    while let Some(payload) = read_frame(&mut cursor, MAX_REPLY_BYTES).unwrap() {
        texts.push(String::from_utf8(payload).unwrap());
    }
    texts
}

#[test]
fn two_requests_then_eof_give_two_replies() {
    let mut input = encode_decode_request(&[0.0; 1_600]).unwrap();
    input.extend(encode_decode_request(&[0.1; 16_000]).unwrap());
    let mut out = Vec::new();
    let end = serve(&mut Cursor::new(input), &mut out, &mut Counter);
    assert_eq!(end, ServeEnd::Eof);
    let texts = replies(out);
    assert_eq!(texts.len(), 2);
    assert_eq!(parse_reply(&texts[0]).unwrap().text, "1600 samples");
    assert_eq!(parse_reply(&texts[1]).unwrap().text, "16000 samples");
}

#[test]
fn a_garbage_length_is_a_protocol_error_and_writes_nothing_after() {
    let mut input = encode_decode_request(&[0.0; 10]).unwrap();
    input.extend([0xff, 0xff, 0xff, 0xff, 1, 2, 3]);
    input.extend(encode_decode_request(&[0.0; 10]).unwrap());
    let mut out = Vec::new();
    let end = serve(&mut Cursor::new(input), &mut out, &mut Counter);
    assert!(matches!(end, ServeEnd::Protocol(_)));
    assert_eq!(replies(out).len(), 1, "only the request before the garbage");
}

#[test]
fn a_truncated_frame_and_a_bad_request_are_protocol_errors() {
    let full = encode_decode_request(&[0.0; 10]).unwrap();
    let mut out = Vec::new();
    let end = serve(
        &mut Cursor::new(full[..20].to_vec()),
        &mut out,
        &mut Counter,
    );
    assert!(matches!(end, ServeEnd::Protocol(_)));
    assert!(out.is_empty());
    let mut wrong_kind = full.clone();
    wrong_kind[4] = 9;
    let end = serve(&mut Cursor::new(wrong_kind), &mut out, &mut Counter);
    assert!(matches!(end, ServeEnd::Protocol(_)));
    assert!(out.is_empty());
}

#[test]
fn a_decoder_error_is_a_reply_and_the_loop_continues() {
    let mut input = encode_decode_request(&[0.0; 10]).unwrap();
    input.extend(encode_decode_request(&[0.0; 10]).unwrap());
    let mut out = Vec::new();
    let end = serve(&mut Cursor::new(input), &mut out, &mut FailFirst(true));
    assert_eq!(end, ServeEnd::Eof);
    let texts = replies(out);
    assert_eq!(texts.len(), 2);
    let err = parse_reply(&texts[0]).unwrap_err().to_string();
    assert!(err.contains("model exploded"), "{err}");
    assert_eq!(parse_reply(&texts[1]).unwrap().text, "fine");
}

#[test]
fn unknown_arguments_are_refused() {
    let args = |v: &[&str]| v.iter().map(OsString::from).collect::<Vec<_>>().into_iter();
    assert_eq!(worker_main(args(&["x", "--stt-worker", "--bogus", "1"])), 2);
    assert_eq!(
        worker_main(args(&[
            "x",
            "--stt-worker",
            "--adapter",
            "nope",
            "--model-dir",
            "."
        ])),
        2
    );
    assert_eq!(
        worker_main(args(&["x", "--stt-worker", "--adapter", "debug_echo"])),
        2
    );
}

/// Loads the real model from `RUMIK_STT_MODEL_DIR` and decodes 100 ms of silence.
#[test]
#[ignore = "needs the real model files in RUMIK_STT_MODEL_DIR"]
#[cfg(not(all(target_os = "macos", target_arch = "x86_64")))]
fn stt_real_parakeet_silence_probe() {
    let dir = std::env::var("RUMIK_STT_MODEL_DIR").expect("set RUMIK_STT_MODEL_DIR");
    let mut decoder = ParakeetDecoder::load(std::path::Path::new(&dir)).expect("model loads");
    let mut out = Vec::new();
    let end = serve(
        &mut Cursor::new(crate::stt::wire::silence_probe_frame()),
        &mut out,
        &mut decoder,
    );
    assert_eq!(end, ServeEnd::Eof);
    let texts = replies(out);
    assert_eq!(texts.len(), 1);
    parse_reply(&texts[0]).expect("an Ok reply");
}
