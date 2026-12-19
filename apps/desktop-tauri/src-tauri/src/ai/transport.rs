//! The one place that touches the network. [`AiTransport`] is a trait so the service and its
//! cancellation are tested with a scripted fake: no real provider, key or internet in CI. The real
//! implementation is tested against a throwaway server on 127.0.0.1.

use std::pin::pin;
use std::time::{Duration, Instant};

use super::wire::HttpRequest;

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// How much of an error body is read: enough for the provider's message, never a whole page.
const MAX_ERROR_BODY: usize = 8 * 1024;
/// How often a waiting caller looks at the cancel flag.
const POLL: Duration = Duration::from_millis(100);

#[derive(Debug, Clone, Copy)]
pub struct Limits {
    /// The whole exchange, body included.
    pub deadline: Duration,
    /// The longest silence, before the first byte or between two blocks.
    pub idle: Duration,
    /// The server is on this machine: skip any system proxy.
    pub direct: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TransportError {
    /// The server answered with a status other than 2xx. `body` is the start of its answer.
    Status { code: u16, body: String },
    /// The connection failed, timed out or broke. The text holds no URL, header or key.
    Network(String),
}

pub trait AiTransport: Send + Sync {
    /// POSTs the request and hands each block of the response body to `on_chunk`, which returns
    /// `false` to stop reading. `cancelled` is polled while waiting, so a stalled server does not
    /// hold a cancel back. `Ok` means the body ended or the caller stopped it. When this returns,
    /// the connection is closed: the caller may free whatever it holds for the request.
    fn post_stream(
        &self,
        request: &HttpRequest,
        limits: Limits,
        cancelled: &dyn Fn() -> bool,
        on_chunk: &mut dyn FnMut(&[u8]) -> bool,
    ) -> Result<(), TransportError>;
}

/// `reqwest` over the same rustls + ring stack the updater uses. It never follows a redirect (a
/// redirect would carry the key to another address) and keeps no cookie.
///
/// The exchange runs on the calling thread, on a private current-thread runtime. Every wait is a
/// short poll of the cancel flag and the two time limits, and leaving the function drops the
/// response, the client and the runtime, which closes the socket: a cancel, a timeout and an early
/// stop all end the connection before this returns, with no thread left holding it (or the key).
pub struct ReqwestTransport;

fn network_error(error: &reqwest::Error) -> String {
    // `reqwest::Error`'s Display can hold the URL, so this text is built from its kind only.
    if error.is_timeout() {
        "The provider did not answer in time.".to_string()
    } else if error.is_connect() {
        "Could not connect to the provider.".to_string()
    } else if error.is_redirect() {
        "The provider redirected the request; Rumik does not follow redirects.".to_string()
    } else {
        "The connection to the provider failed.".to_string()
    }
}

fn body_error(error: &reqwest::Error) -> TransportError {
    TransportError::Network(
        if error.is_timeout() {
            "The provider did not answer in time."
        } else {
            "The connection to the provider broke."
        }
        .to_string(),
    )
}

fn too_slow() -> TransportError {
    TransportError::Network("The provider did not answer in time.".to_string())
}

enum Next {
    Block(Vec<u8>),
    End,
    Cancelled,
}

/// Waits for the next block of the body, polling the cancel flag and the time limits.
async fn next_block(
    response: &mut reqwest::Response,
    started: Instant,
    last: &mut Instant,
    limits: Limits,
    cancelled: &dyn Fn() -> bool,
) -> Result<Next, TransportError> {
    let mut read = pin!(response.chunk());
    loop {
        if cancelled() {
            return Ok(Next::Cancelled);
        }
        if started.elapsed() > limits.deadline || last.elapsed() > limits.idle {
            return Err(too_slow());
        }
        match tokio::time::timeout(POLL, &mut read).await {
            Ok(Ok(Some(bytes))) => {
                *last = Instant::now();
                return Ok(Next::Block(bytes.to_vec()));
            }
            Ok(Ok(None)) => return Ok(Next::End),
            Ok(Err(error)) => return Err(body_error(&error)),
            Err(_) => {}
        }
    }
}

async fn exchange(
    request: &HttpRequest,
    limits: Limits,
    cancelled: &dyn Fn() -> bool,
    on_chunk: &mut dyn FnMut(&[u8]) -> bool,
) -> Result<(), TransportError> {
    // reqwest is built without a bundled TLS provider (the updater's setup); an error here only
    // means one is already installed.
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut builder = reqwest::Client::builder()
        .connect_timeout(CONNECT_TIMEOUT)
        .redirect(reqwest::redirect::Policy::none())
        .user_agent("rumik-desktop");
    if limits.direct {
        builder = builder.no_proxy();
    }
    let client = builder
        .build()
        .map_err(|error| TransportError::Network(network_error(&error)))?;
    let mut call = client.post(&request.url).body(request.body.clone());
    for (name, value) in &request.headers {
        call = call.header(*name, value);
    }
    let started = Instant::now();
    let mut last = started;
    let mut sending = pin!(call.send());
    let mut response = loop {
        if cancelled() {
            return Ok(());
        }
        if started.elapsed() > limits.deadline || last.elapsed() > limits.idle {
            return Err(too_slow());
        }
        match tokio::time::timeout(POLL, &mut sending).await {
            Ok(Ok(response)) => break response,
            Ok(Err(error)) => return Err(TransportError::Network(network_error(&error))),
            Err(_) => {}
        }
    };
    last = Instant::now();
    let status = response.status();
    if !status.is_success() {
        let mut body = Vec::new();
        while body.len() < MAX_ERROR_BODY {
            match next_block(&mut response, started, &mut last, limits, cancelled).await {
                Ok(Next::Block(bytes)) => body.extend_from_slice(&bytes),
                Ok(Next::Cancelled) => return Ok(()),
                // The status is what matters: a body that breaks is read as far as it came.
                Ok(Next::End) | Err(_) => break,
            }
        }
        body.truncate(MAX_ERROR_BODY);
        return Err(TransportError::Status {
            code: status.as_u16(),
            body: String::from_utf8_lossy(&body).into_owned(),
        });
    }
    loop {
        match next_block(&mut response, started, &mut last, limits, cancelled).await? {
            Next::Block(bytes) => {
                if !on_chunk(&bytes) {
                    return Ok(());
                }
            }
            Next::End | Next::Cancelled => return Ok(()),
        }
    }
}

impl AiTransport for ReqwestTransport {
    fn post_stream(
        &self,
        request: &HttpRequest,
        limits: Limits,
        cancelled: &dyn Fn() -> bool,
        on_chunk: &mut dyn FnMut(&[u8]) -> bool,
    ) -> Result<(), TransportError> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| TransportError::Network("Could not start the request.".to_string()))?;
        let result = runtime.block_on(exchange(request, limits, cancelled, on_chunk));
        // Dropping the runtime stops the connection tasks, and with them any socket still open.
        drop(runtime);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::{TcpListener, TcpStream};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};
    use std::thread;

    fn limits() -> Limits {
        Limits {
            deadline: Duration::from_secs(10),
            idle: Duration::from_secs(5),
            direct: true,
        }
    }

    fn request(port: u16, path: &str) -> HttpRequest {
        HttpRequest {
            url: format!("http://127.0.0.1:{port}{path}"),
            headers: vec![
                ("content-type", "application/json".to_string()),
                ("x-api-key", "sk-secret-0123456789".to_string()),
            ],
            body: "{\"hello\":true}".to_string(),
        }
    }

    /// Reads one request (headers and body) and returns it.
    fn read_request(stream: &mut TcpStream) -> String {
        let mut seen = Vec::new();
        let mut block = [0u8; 1024];
        loop {
            let n = stream.read(&mut block).unwrap_or(0);
            if n == 0 {
                break;
            }
            seen.extend_from_slice(&block[..n]);
            let text = String::from_utf8_lossy(&seen).into_owned();
            if let Some(split) = text.find("\r\n\r\n") {
                let length = text
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                    })
                    .unwrap_or(0);
                if text.len() >= split + 4 + length {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&seen).into_owned()
    }

    /// Serves one connection with `handler`, returns the port and what the server saw.
    fn serve<F>(handler: F) -> (u16, Arc<Mutex<String>>)
    where
        F: FnOnce(&mut TcpStream) + Send + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen_in = Arc::clone(&seen);
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                *seen_in.lock().unwrap() = read_request(&mut stream);
                handler(&mut stream);
            }
        });
        (port, seen)
    }

    fn collect(
        port: u16,
        path: &str,
        cancelled: &dyn Fn() -> bool,
        limits: Limits,
    ) -> (Result<(), TransportError>, Vec<u8>) {
        let mut got = Vec::new();
        let result =
            ReqwestTransport.post_stream(&request(port, path), limits, cancelled, &mut |bytes| {
                got.extend_from_slice(bytes);
                true
            });
        (result, got)
    }

    #[test]
    fn a_streamed_body_arrives_whole_with_the_request_headers_and_body() {
        let (port, seen) = serve(|stream| {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ntransfer-encoding: chunked\r\n\r\n")
                .unwrap();
            for part in ["5\r\nhello\r\n", "6\r\n world\r\n", "0\r\n\r\n"] {
                stream.write_all(part.as_bytes()).unwrap();
                stream.flush().unwrap();
                thread::sleep(Duration::from_millis(20));
            }
        });
        let (result, got) = collect(port, "/v1/messages", &|| false, limits());
        assert_eq!(result, Ok(()));
        assert_eq!(String::from_utf8(got).unwrap(), "hello world");
        let seen = seen.lock().unwrap().to_ascii_lowercase();
        assert!(seen.starts_with("post /v1/messages "));
        assert!(seen.contains("x-api-key: sk-secret-0123456789"));
        assert!(seen.ends_with("{\"hello\":true}"));
    }

    #[test]
    fn a_non_2xx_status_carries_its_start_of_body_and_nothing_else() {
        let (port, _) = serve(|stream| {
            let body = "{\"error\":{\"message\":\"bad key\"}}";
            let reply = format!(
                "HTTP/1.1 401 Unauthorized\r\ncontent-length: {}\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
        });
        let (result, got) = collect(port, "/x", &|| false, limits());
        assert!(got.is_empty());
        assert_eq!(
            result,
            Err(TransportError::Status {
                code: 401,
                body: "{\"error\":{\"message\":\"bad key\"}}".to_string()
            })
        );
    }

    #[test]
    fn a_redirect_is_not_followed_and_never_carries_the_key_elsewhere() {
        let (port, _) = serve(|stream| {
            stream
                .write_all(b"HTTP/1.1 302 Found\r\nlocation: http://127.0.0.1:9/elsewhere\r\ncontent-length: 0\r\n\r\n")
                .unwrap();
        });
        let (result, got) = collect(port, "/x", &|| false, limits());
        assert!(got.is_empty());
        assert!(
            matches!(result, Err(TransportError::Status { code: 302, .. })),
            "{result:?}"
        );
    }

    #[test]
    fn a_refused_connection_is_a_network_error_without_the_address() {
        let port = {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            listener.local_addr().unwrap().port()
        };
        let (result, _) = collect(port, "/x", &|| false, limits());
        let Err(TransportError::Network(text)) = result else {
            panic!("expected a network error, got {result:?}")
        };
        assert!(
            !text.contains("127.0.0.1") && !text.contains(&port.to_string()),
            "{text}"
        );
    }

    #[test]
    fn a_stalled_server_times_out_on_silence() {
        let (port, _) = serve(|stream| {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n")
                .unwrap();
            thread::sleep(Duration::from_secs(3));
        });
        let quick = Limits {
            idle: Duration::from_millis(400),
            ..limits()
        };
        let started = Instant::now();
        let (result, got) = collect(port, "/x", &|| false, quick);
        assert_eq!(got, b"abc");
        assert!(matches!(result, Err(TransportError::Network(_))));
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn cancel_returns_promptly_while_the_server_is_silent() {
        let (port, _) = serve(|_stream| thread::sleep(Duration::from_secs(5)));
        let flag = Arc::new(AtomicBool::new(false));
        let setter = Arc::clone(&flag);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            setter.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let (result, _) = collect(port, "/x", &|| flag.load(Ordering::SeqCst), limits());
        assert_eq!(result, Ok(()));
        assert!(
            started.elapsed() < Duration::from_secs(2),
            "{:?}",
            started.elapsed()
        );
    }

    #[test]
    fn the_caller_can_stop_reading_early() {
        let (port, _) = serve(|stream| {
            stream
                .write_all(b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n")
                .unwrap();
            for _ in 0..50 {
                if stream.write_all(b"3\r\nabc\r\n").is_err() {
                    return;
                }
                thread::sleep(Duration::from_millis(20));
            }
        });
        let mut blocks = 0;
        let result =
            ReqwestTransport.post_stream(&request(port, "/x"), limits(), &|| false, &mut |_| {
                blocks += 1;
                blocks < 2
            });
        assert_eq!(result, Ok(()));
        assert_eq!(blocks, 2);
    }

    /// What the server sees once the client is gone: `true` when it read EOF or a reset.
    fn serve_until_closed(
        headed: &'static [u8],
    ) -> (u16, Arc<AtomicBool>, Arc<Mutex<Option<Instant>>>) {
        let closed = Arc::new(AtomicBool::new(false));
        let at = Arc::new(Mutex::new(None));
        let (closed_in, at_in) = (Arc::clone(&closed), Arc::clone(&at));
        let (port, _) = serve(move |stream| {
            stream.write_all(headed).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut block = [0u8; 64];
            loop {
                match stream.read(&mut block) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => return,
                    Err(error) if error.kind() == std::io::ErrorKind::TimedOut => return,
                    Err(_) => break,
                }
            }
            *at_in.lock().unwrap() = Some(Instant::now());
            closed_in.store(true, Ordering::SeqCst);
        });
        (port, closed, at)
    }

    #[test]
    fn cancel_closes_the_connection_before_it_returns() {
        let (port, closed, at) = serve_until_closed(
            b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n",
        );
        let flag = Arc::new(AtomicBool::new(false));
        let setter = Arc::clone(&flag);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(300));
            setter.store(true, Ordering::SeqCst);
        });
        let (result, got) = collect(port, "/x", &|| flag.load(Ordering::SeqCst), limits());
        let returned = Instant::now();
        assert_eq!(result, Ok(()));
        assert_eq!(got, b"abc");
        let until = Instant::now() + Duration::from_secs(2);
        while !closed.load(Ordering::SeqCst) && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(
            closed.load(Ordering::SeqCst),
            "the server never saw the client disconnect"
        );
        let seen = at.lock().unwrap().unwrap();
        assert!(
            seen.saturating_duration_since(returned) < Duration::from_secs(1),
            "the socket outlived the call"
        );
    }

    #[test]
    fn a_timeout_and_an_early_stop_also_close_the_connection() {
        let head: &'static [u8] =
            b"HTTP/1.1 200 OK\r\ntransfer-encoding: chunked\r\n\r\n3\r\nabc\r\n";
        let (port, closed, _) = serve_until_closed(head);
        let quick = Limits {
            idle: Duration::from_millis(300),
            ..limits()
        };
        let (result, _) = collect(port, "/x", &|| false, quick);
        assert!(matches!(result, Err(TransportError::Network(_))));
        let until = Instant::now() + Duration::from_secs(2);
        while !closed.load(Ordering::SeqCst) && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(closed.load(Ordering::SeqCst), "idle timeout left it open");

        let (port, closed, _) = serve_until_closed(head);
        let result =
            ReqwestTransport.post_stream(&request(port, "/x"), limits(), &|| false, &mut |_| false);
        assert_eq!(result, Ok(()));
        let until = Instant::now() + Duration::from_secs(2);
        while !closed.load(Ordering::SeqCst) && Instant::now() < until {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(closed.load(Ordering::SeqCst), "an early stop left it open");
    }
}
