use std::io::{Read, Write};
use std::sync::mpsc;
use std::time::Instant;

use super::*;
use crate::stt::catalog::Catalog;

const LIMIT: Duration = Duration::from_secs(5);

// ---- engine ----

#[test]
fn parakeet_args_are_exact() {
    let model = Path::new("models").join("parakeet");
    let args = ParakeetTdt.worker_args(&model, DEFAULT_THREADS);
    let expected: Vec<String> = vec![
        "--stt-worker".into(),
        "--adapter".into(),
        "transcribe_rs_parakeet".into(),
        "--model-dir".into(),
        model.display().to_string(),
        "--threads".into(),
        "4".into(),
    ];
    let actual: Vec<String> = args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn zero_threads_is_raised_to_one() {
    let args = ParakeetTdt.worker_args(Path::new("m"), 0);
    assert_eq!(args[6], OsString::from("1"));
}

#[test]
fn required_files_exist_in_the_bundled_catalog_entry() {
    let engine = ParakeetTdt;
    assert_eq!(
        engine.required_files(),
        [
            "encoder-model.int8.onnx",
            "decoder_joint-model.int8.onnx",
            "nemo128.onnx",
            "vocab.txt"
        ]
    );
    let catalog = Catalog::bundled().unwrap();
    let entry = catalog
        .models()
        .iter()
        .find(|m| m.adapter == Adapter::TranscribeRsParakeet)
        .expect("the bundled catalog has a Parakeet entry");
    for required in engine.required_files() {
        assert!(
            entry.files.iter().any(|f| f.file == *required),
            "{required} is not in the catalog entry"
        );
    }
}

#[test]
fn engine_for_exists_only_for_implemented_adapters() {
    for adapter in [
        Adapter::TranscribeRsParakeet,
        Adapter::TranscribeRsSenseVoice,
        Adapter::TranscribeRsMoonshine,
    ] {
        let engine = engine_for(adapter);
        assert_eq!(engine.is_some(), adapter.is_implemented(), "{adapter:?}");
        if let Some(engine) = engine {
            assert_eq!(engine.adapter(), adapter);
        }
    }
    assert!(engine_for(Adapter::TranscribeRsSenseVoice).is_none());
    assert!(engine_for(Adapter::TranscribeRsMoonshine).is_none());
}

#[test]
fn engine_delegates_to_the_wire_module() {
    let engine = ParakeetTdt;
    assert_eq!(engine.sample_rate(), 16_000);
    assert_eq!(engine.readiness_frame(), wire::silence_probe_frame());
    assert_eq!(
        engine.utterance_frame(&[0.5]).unwrap(),
        wire::encode_decode_request(&[0.5]).unwrap()
    );
    assert!(engine.utterance_frame(&[]).is_err());
    let decoded = engine.parse_reply(r#"{"text":"hi"}"#).unwrap();
    assert_eq!(decoded.text, "hi");
    assert_eq!(engine.gate(&[0.25; 3_200], &decoded), GateOutcome::Keep);
    assert!(matches!(
        engine.silence_gate(&[0.0; 3_200]),
        GateOutcome::Drop { .. }
    ));
}

// ---- the stdio link ----

use std::io::Cursor;
use std::sync::{Arc, Mutex};

/// A stdin that records what was written.
#[derive(Clone, Default)]
struct Sink(Arc<Mutex<Vec<u8>>>);

impl Write for Sink {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

/// A stdout the test feeds from the other end of a channel; it blocks until fed or closed.
struct ChannelReader {
    rx: mpsc::Receiver<Vec<u8>>,
    pending: Cursor<Vec<u8>>,
}

impl Read for ChannelReader {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        loop {
            let n = self.pending.read(buf)?;
            if n > 0 {
                return Ok(n);
            }
            match self.rx.recv() {
                Ok(bytes) => self.pending = Cursor::new(bytes),
                Err(_) => return Ok(0),
            }
        }
    }
}

fn reply_frame(text: &str) -> Vec<u8> {
    let mut out = Vec::new();
    wire::write_frame(&mut out, text.as_bytes()).unwrap();
    out
}

fn link() -> (StdioLink, Sink, mpsc::Sender<Vec<u8>>) {
    let sink = Sink::default();
    let (tx, rx) = mpsc::channel();
    let reader = ChannelReader {
        rx,
        pending: Cursor::new(Vec::new()),
    };
    (
        StdioLink::new(Box::new(sink.clone()), Box::new(reader)),
        sink,
        tx,
    )
}

#[test]
fn exchange_writes_the_whole_frame_and_returns_the_reply() {
    let (mut link, sink, feed) = link();
    let frame = wire::silence_probe_frame();
    feed.send(reply_frame(r#"{"text":"hola"}"#)).unwrap();
    assert_eq!(link.exchange(&frame, LIMIT).unwrap(), r#"{"text":"hola"}"#);
    // The reply was queued before the call, so the writer thread may still be copying the frame.
    crate::stt::test_support::wait_for("the frame to be written", || {
        sink.0.lock().unwrap().len() == frame.len()
    });
    assert_eq!(*sink.0.lock().unwrap(), frame);
}

#[test]
fn a_link_serves_several_exchanges_in_a_row() {
    let (mut link, _sink, feed) = link();
    for n in 0..3 {
        feed.send(reply_frame(&format!("reply {n}"))).unwrap();
        assert_eq!(
            link.exchange(&[1, 2, 3], LIMIT).unwrap(),
            format!("reply {n}")
        );
    }
}

#[test]
fn a_reply_split_across_reads_is_reassembled() {
    let (mut link, _sink, feed) = link();
    let whole = reply_frame("in two parts");
    feed.send(whole[..3].to_vec()).unwrap();
    feed.send(whole[3..7].to_vec()).unwrap();
    feed.send(whole[7..].to_vec()).unwrap();
    assert_eq!(link.exchange(&[1], LIMIT).unwrap(), "in two parts");
}

#[test]
fn a_worker_that_never_answers_times_out_and_poisons_the_link() {
    let (mut link, _sink, feed) = link();
    let started = Instant::now();
    let result = link.exchange(&[1, 2, 3], Duration::from_millis(200));
    let elapsed = started.elapsed();
    assert!(matches!(result, Err(SttError::Sidecar(m)) if m.contains("in time")));
    assert!(elapsed >= Duration::from_millis(150), "{elapsed:?}");
    assert!(elapsed < Duration::from_secs(3), "{elapsed:?}");
    // A late reply must not be taken for the answer to the next request.
    feed.send(reply_frame("late")).unwrap();
    assert!(link.exchange(&[1], LIMIT).is_err());
}

#[test]
fn a_worker_that_closes_its_output_is_an_error() {
    let (mut link, _sink, feed) = link();
    drop(feed);
    let result = link.exchange(&[1, 2, 3], LIMIT);
    assert!(matches!(result, Err(SttError::Sidecar(m)) if m.contains("closed")));
    assert!(link.exchange(&[1], LIMIT).is_err());
}

#[test]
fn an_oversized_reply_length_is_a_protocol_error() {
    let (mut link, _sink, feed) = link();
    feed.send(((wire::MAX_REPLY_BYTES + 1) as u32).to_le_bytes().to_vec())
        .unwrap();
    assert!(link.exchange(&[1], LIMIT).is_err());
    assert!(link.exchange(&[1], LIMIT).is_err());
}

#[test]
fn a_reply_that_is_not_utf8_is_an_error() {
    let (mut link, _sink, feed) = link();
    let mut frame = Vec::new();
    wire::write_frame(&mut frame, &[0xff, 0xfe]).unwrap();
    feed.send(frame).unwrap();
    assert!(matches!(
        link.exchange(&[1], LIMIT),
        Err(SttError::Sidecar(m)) if m.contains("UTF-8")
    ));
}

#[test]
fn a_broken_stdin_is_an_error_not_a_hang() {
    struct Broken;
    impl Write for Broken {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            Err(std::io::ErrorKind::BrokenPipe.into())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let (_tx, rx) = mpsc::channel();
    let reader = ChannelReader {
        rx,
        pending: Cursor::new(Vec::new()),
    };
    let mut link = StdioLink::new(Box::new(Broken), Box::new(reader));
    let started = Instant::now();
    let result = link.exchange(&[1, 2, 3], LIMIT);
    assert!(matches!(result, Err(SttError::Sidecar(m)) if m.contains("write")));
    assert!(started.elapsed() < Duration::from_secs(2));
}

#[test]
fn a_zero_timeout_is_a_timeout() {
    let (mut link, _sink, _feed) = link();
    assert!(link.exchange(&[1], Duration::ZERO).is_err());
}
