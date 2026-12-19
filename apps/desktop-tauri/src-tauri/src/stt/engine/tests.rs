use std::net::{Ipv4Addr, SocketAddrV4, TcpListener};
use std::sync::mpsc;
use std::thread::{self, JoinHandle};

use tungstenite::Message;

use super::*;
use crate::stt::catalog::Catalog;

const LIMIT: Duration = Duration::from_secs(5);

// ---- engine ----

#[test]
fn nemo_args_are_exact() {
    let model = Path::new("models").join("parakeet");
    let args = SherpaNemoTransducer.server_args(&model, 41234, DEFAULT_THREADS);
    let join = |file: &str| model.join(file).display().to_string();
    let expected: Vec<String> = vec![
        "--port=41234".into(),
        "--num-work-threads=4".into(),
        format!("--tokens={}", join("tokens.txt")),
        format!("--encoder={}", join("encoder.int8.onnx")),
        format!("--decoder={}", join("decoder.int8.onnx")),
        format!("--joiner={}", join("joiner.int8.onnx")),
        "--model-type=nemo_transducer".into(),
    ];
    let actual: Vec<String> = args
        .iter()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    assert_eq!(actual, expected);
}

#[test]
fn zero_threads_is_raised_to_one() {
    let args = SherpaNemoTransducer.server_args(Path::new("m"), 1, 0);
    assert_eq!(args[1], OsString::from("--num-work-threads=1"));
}

#[test]
fn required_files_exist_in_the_bundled_catalog_entry() {
    let engine = SherpaNemoTransducer;
    assert_eq!(
        engine.required_files(),
        [
            "encoder.int8.onnx",
            "decoder.int8.onnx",
            "joiner.int8.onnx",
            "tokens.txt"
        ]
    );
    let catalog = Catalog::bundled().unwrap();
    let entry = catalog
        .models()
        .iter()
        .find(|m| m.adapter == Adapter::SherpaNemoTransducer)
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
        Adapter::SherpaNemoTransducer,
        Adapter::SherpaWhisper,
        Adapter::SherpaSenseVoice,
        Adapter::SherpaMoonshine,
    ] {
        let engine = engine_for(adapter);
        assert_eq!(engine.is_some(), adapter.is_implemented(), "{adapter:?}");
        if let Some(engine) = engine {
            assert_eq!(engine.adapter(), adapter);
        }
    }
    assert!(engine_for(Adapter::SherpaWhisper).is_none());
    assert!(engine_for(Adapter::SherpaSenseVoice).is_none());
    assert!(engine_for(Adapter::SherpaMoonshine).is_none());
}

#[test]
fn engine_delegates_to_the_wire_module() {
    let engine = SherpaNemoTransducer;
    assert_eq!(engine.sample_rate(), 16_000);
    assert_eq!(engine.readiness_frame(), wire::silence_probe_frame());
    assert_eq!(
        engine.utterance_frame(&[0.5]).unwrap(),
        wire::encode_frame(&[0.5]).unwrap()
    );
    assert!(engine.utterance_frame(&[]).is_err());
    let decoded = engine.parse_reply(r#"{"text":"hi"}"#).unwrap();
    assert_eq!(decoded.text, "hi");
    assert_eq!(engine.confidence_gate(&decoded), GateOutcome::NoOpinion);
}

// ---- ports ----

#[test]
fn find_free_port_is_nonzero() {
    assert_ne!(find_free_port().unwrap(), 0);
}

// ---- real link against a loopback test server ----

/// Bind a loopback listener and run `handler` on the first connection after the websocket
/// handshake. Returns the port and the thread, which yields whatever the handler returns.
fn serve<T, F>(handler: F) -> (u16, JoinHandle<T>)
where
    T: Send + 'static,
    F: FnOnce(tungstenite::WebSocket<TcpStream>) -> T + Send + 'static,
{
    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    let handle = thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        // A failing test must not leave this thread blocked forever.
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        handler(tungstenite::accept(stream).unwrap())
    });
    (port, handle)
}

#[test]
fn exchange_returns_the_servers_text_reply() {
    let (port, server) = serve(|mut ws| {
        let received = ws.read().unwrap();
        ws.send(Message::text(r#"{"text":"hola"}"#)).unwrap();
        received
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    let frame = wire::silence_probe_frame();
    let reply = link.exchange(&frame, LIMIT).unwrap();
    assert_eq!(reply, r#"{"text":"hola"}"#);
    match server.join().unwrap() {
        Message::Binary(bytes) => assert_eq!(bytes.as_ref(), frame.as_slice()),
        other => panic!("the server expected a binary frame, got {other:?}"),
    }
}

#[test]
fn a_link_serves_several_exchanges_in_a_row() {
    let (port, server) = serve(|mut ws| {
        for n in 0..3 {
            ws.read().unwrap();
            ws.send(Message::text(format!("reply {n}"))).unwrap();
        }
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    for n in 0..3 {
        assert_eq!(
            link.exchange(&[1, 2, 3], LIMIT).unwrap(),
            format!("reply {n}")
        );
    }
    server.join().unwrap();
}

#[test]
fn a_server_that_never_answers_times_out() {
    let (release, wait) = mpsc::channel::<()>();
    let (port, server) = serve(move |mut ws| {
        ws.read().unwrap();
        // Hold the connection open and silent until the test is done.
        let _ = wait.recv_timeout(Duration::from_secs(10));
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    let started = Instant::now();
    let result = link.exchange(&[1, 2, 3], Duration::from_millis(200));
    let elapsed = started.elapsed();
    assert!(matches!(result, Err(SttError::Sidecar(m)) if m.contains("in time")));
    assert!(
        elapsed >= Duration::from_millis(150),
        "returned too early: {elapsed:?}"
    );
    assert!(
        elapsed < Duration::from_secs(3),
        "overran the limit: {elapsed:?}"
    );
    // A link that timed out is not reused: the wire may hold half a message.
    assert!(link.exchange(&[1], LIMIT).is_err());
    release.send(()).unwrap();
    server.join().unwrap();
}

#[test]
fn a_server_that_closes_is_an_error() {
    let (port, server) = serve(|mut ws| {
        ws.read().unwrap();
        ws.close(None).unwrap();
        // Finish the closing handshake so the client sees the close frame, not a reset.
        while ws.read().is_ok() {}
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    let result = link.exchange(&[1, 2, 3], LIMIT);
    assert!(matches!(result, Err(SttError::Sidecar(_))), "{result:?}");
    // The server waits for the client's side of the closing handshake until the socket goes away.
    drop(link);
    server.join().unwrap();
}

#[test]
fn a_server_that_drops_the_socket_is_an_error() {
    // The server finishes the handshake and drops the socket: TCP closes without a close frame.
    let (port, server) = serve(|_ws| ());
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    server.join().unwrap();
    let result = link.exchange(&[1, 2, 3], LIMIT);
    assert!(matches!(result, Err(SttError::Sidecar(_))), "{result:?}");
}

#[test]
fn a_binary_reply_is_an_error() {
    let (port, server) = serve(|mut ws| {
        ws.read().unwrap();
        ws.send(Message::Binary(vec![1, 2, 3].into())).unwrap();
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    let result = link.exchange(&[1, 2, 3], LIMIT);
    assert!(matches!(result, Err(SttError::Sidecar(m)) if m.contains("binary")));
    server.join().unwrap();
}

#[test]
fn a_ping_before_the_reply_does_not_end_the_exchange() {
    let (port, server) = serve(|mut ws| {
        ws.read().unwrap();
        ws.send(Message::Ping(vec![9].into())).unwrap();
        ws.send(Message::text("after ping")).unwrap();
        // Read the pong the client queued, then let the thread end.
        let _ = ws.read();
    });
    let mut link = WsConnector.connect(port, LIMIT).unwrap();
    assert_eq!(link.exchange(&[1], LIMIT).unwrap(), "after ping");
    drop(link);
    server.join().unwrap();
}

#[test]
fn connect_refuses_port_zero_and_a_zero_timeout() {
    assert!(matches!(
        WsConnector.connect(0, LIMIT),
        Err(SttError::Sidecar(m)) if m.contains("port 0")
    ));
    let (port, _server) = serve(|_ws| ());
    assert!(matches!(
        WsConnector.connect(port, Duration::ZERO),
        Err(SttError::Sidecar(_))
    ));
}

#[test]
fn connect_to_a_closed_port_fails() {
    let port = find_free_port().unwrap();
    let result = WsConnector.connect(port, Duration::from_secs(2));
    assert!(matches!(result, Err(SttError::Sidecar(_))));
}

#[test]
fn connect_times_out_when_the_server_never_completes_the_handshake() {
    let listener = TcpListener::bind(SocketAddrV4::new(Ipv4Addr::LOCALHOST, 0)).unwrap();
    let port = listener.local_addr().unwrap().port();
    // The OS completes the TCP handshake from its backlog; nobody ever speaks websocket.
    let started = Instant::now();
    let result = WsConnector.connect(port, Duration::from_millis(200));
    assert!(matches!(result, Err(SttError::Sidecar(_))));
    assert!(started.elapsed() < Duration::from_secs(3));
    drop(listener);
}
