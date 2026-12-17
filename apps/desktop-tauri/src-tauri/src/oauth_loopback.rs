//! The loopback redirect for browser sign-in (RFC 8252 §7.3).
//!
//! Before it opens the browser, the renderer asks for a one-shot listener on `127.0.0.1` with a
//! port the OS picks. The server's sign-in bridge then sends the browser to
//! `http://127.0.0.1:<port>/callback?profile=&state=&ott=` (or `&error=`) instead of
//! `rumik://auth/callback`. This works in every build, including `tauri dev` on macOS, where the OS
//! routes a custom scheme only to an installed bundle (often another copy of Rumik, whose window
//! never issued the `state` nonce).
//!
//! Like [`crate::deep_link`], this module only relays: it rewrites the request into the matching
//! `rumik://auth/callback?<query>` URL and hands it to [`crate::deep_link::handle_urls`], so the
//! renderer applies the same parser, the same `state` check and the same token exchange. Another
//! local process (or a web page) can reach the port too, but it cannot know the `state` nonce: the
//! listener relays and closes only on a request that carries the `state` it was started with, and
//! answers anything else with an error while it keeps waiting, so a forged request can neither
//! burn the listener nor reach the renderer.

use std::io::{Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, State};

use crate::deep_link;

/// How long a listener waits for the browser. The pending `state` nonce lives 10 minutes too.
const LISTEN_FOR: Duration = Duration::from_secs(10 * 60);
/// How often the accept loop checks its deadline and whether a newer sign-in replaced it.
const POLL_EVERY: Duration = Duration::from_millis(150);
/// Defensive cap on a request head: the callback carries one short token.
const MAX_REQUEST_BYTES: usize = 8 * 1024;
/// Total time a connection gets to send its request head; a slow or silent one is dropped.
const READ_TIMEOUT: Duration = Duration::from_secs(2);
/// The only path the listener answers.
const CALLBACK_PATH: &str = "/callback";

/// Which listener is current. Starting a new sign-in bumps it, and older listeners stop.
#[derive(Default)]
pub struct LoopbackListeners {
    generation: Arc<AtomicU64>,
}

/// What a request to the listener asks for.
#[derive(Debug, PartialEq, Eq)]
enum Request {
    /// `GET /callback?<query>`: the browser returning from sign-in.
    Callback(String),
    /// Anything else (a favicon, a stray probe): answered with 404, the listener keeps waiting.
    Other,
}

/// Reads the request line of an HTTP/1.x request head.
fn parse_request(head: &str) -> Request {
    let Some(line) = head.lines().next() else {
        return Request::Other;
    };
    let mut parts = line.split(' ');
    let (Some("GET"), Some(target), Some(version)) = (parts.next(), parts.next(), parts.next())
    else {
        return Request::Other;
    };
    if !version.starts_with("HTTP/1.") || parts.next().is_some() {
        return Request::Other;
    }
    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if path != CALLBACK_PATH || query.is_empty() || query.contains('#') {
        return Request::Other;
    }
    Request::Callback(query.to_string())
}

/// Whether `query` carries exactly one `state`, equal to `expected`.
fn carries_state(query: &str, expected: &str) -> bool {
    let mut states = url::form_urlencoded::parse(query.as_bytes())
        .filter(|(name, _)| name == "state")
        .map(|(_, value)| value);
    matches!((states.next(), states.next()), (Some(state), None) if state == expected)
}

/// The `rumik://` URL the renderer already knows how to complete, or `None` when the query would
/// not be relayed (too long, control characters).
fn callback_link(query: &str) -> Option<String> {
    let link = format!("{}://auth/callback?{query}", deep_link::SCHEME);
    deep_link::is_relayable(&link).then_some(link)
}

const DONE_PAGE: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"robots\" content=\"noindex\"><title>Back to Rumik</title><style>body{font:16px/1.5 system-ui,sans-serif;margin:0;min-height:100vh;display:grid;place-items:center;text-align:center;color:#1a1a1a;background:#fafafa}</style></head><body><main><h1>Back to Rumik</h1><p>Sign-in continues in the Rumik window. You can close this tab.</p></main><script>history.replaceState(null,\"\",location.pathname)</script></body></html>";

const NOT_FOUND_PAGE: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>Not found</title></head><body><p>Not found.</p></body></html>";

fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nContent-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

/// Reads the request head (up to the blank line), capped at [`MAX_REQUEST_BYTES`] and at
/// `until` in total, so a client that trickles bytes cannot hold the listener.
fn read_head(stream: &mut TcpStream, until: Instant) -> Option<String> {
    stream.set_nonblocking(false).ok()?;
    let mut buffer = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while buffer.len() < MAX_REQUEST_BYTES {
        let left = until.checked_duration_since(Instant::now())?;
        if left.is_zero() {
            return None;
        }
        stream.set_read_timeout(Some(left)).ok()?;
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            break;
        }
        buffer.extend_from_slice(&chunk[..read]);
        if buffer.windows(4).any(|window| window == b"\r\n\r\n") {
            break;
        }
    }
    String::from_utf8(buffer).ok()
}

/// Accepts connections until the callback with `state` arrives, `deadline` passes or `is_current`
/// turns false. Hands the callback's `rumik://` URL to `deliver` and returns whether one arrived.
fn serve(
    listener: TcpListener,
    state: &str,
    deadline: Instant,
    is_current: impl Fn() -> bool,
    deliver: impl Fn(String),
) -> bool {
    if listener.set_nonblocking(true).is_err() {
        return false;
    }
    while Instant::now() < deadline && is_current() {
        let mut stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(POLL_EVERY);
                continue;
            }
            Err(_) => {
                thread::sleep(POLL_EVERY);
                continue;
            }
        };
        let until = deadline.min(Instant::now() + READ_TIMEOUT);
        let Some(head) = read_head(&mut stream, until) else {
            continue;
        };
        match parse_request(&head) {
            Request::Callback(query) if carries_state(&query, state) => {
                match callback_link(&query) {
                    Some(link) => {
                        respond(&mut stream, "200 OK", DONE_PAGE);
                        deliver(link);
                        return true;
                    }
                    None => respond(&mut stream, "400 Bad Request", NOT_FOUND_PAGE),
                }
            }
            Request::Callback(_) => respond(&mut stream, "400 Bad Request", NOT_FOUND_PAGE),
            Request::Other => respond(&mut stream, "404 Not Found", NOT_FOUND_PAGE),
        }
    }
    false
}

/// Opens a one-shot listener on `127.0.0.1` for the browser's return from sign-in and returns its
/// port. `state` is the nonce of the sign-in it serves: only a callback carrying it is relayed,
/// after which the listener closes; it also closes after 10 minutes, or when a newer sign-in starts
/// its own listener.
#[tauri::command]
#[specta::specta]
pub fn oauth_loopback_start(
    app: AppHandle,
    listeners: State<'_, LoopbackListeners>,
    state: String,
) -> std::result::Result<u16, String> {
    if state.is_empty() || state.len() > 512 {
        return Err("invalid sign-in state".to_string());
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(|e| e.to_string())?;
    let port = listener.local_addr().map_err(|e| e.to_string())?.port();
    let generation = Arc::clone(&listeners.generation);
    let mine = generation.fetch_add(1, Ordering::SeqCst) + 1;
    thread::spawn(move || {
        serve(
            listener,
            &state,
            Instant::now() + LISTEN_FOR,
            || generation.load(Ordering::SeqCst) == mine,
            |link| deep_link::handle_urls(&app, [link]),
        );
    });
    Ok(port)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;

    #[test]
    fn reads_only_a_get_to_the_callback_path() {
        assert_eq!(
            parse_request("GET /callback?profile=p&state=s&ott=t HTTP/1.1\r\nHost: x\r\n\r\n"),
            Request::Callback("profile=p&state=s&ott=t".to_string())
        );
        assert_eq!(
            parse_request("GET /favicon.ico HTTP/1.1\r\n\r\n"),
            Request::Other
        );
        assert_eq!(
            parse_request("POST /callback?a=b HTTP/1.1\r\n\r\n"),
            Request::Other
        );
        assert_eq!(
            parse_request("GET /callback HTTP/1.1\r\n\r\n"),
            Request::Other
        );
        assert_eq!(
            parse_request("GET /callbackx?a=b HTTP/1.1\r\n\r\n"),
            Request::Other
        );
        assert_eq!(parse_request("GET /callback?a=b\r\n\r\n"), Request::Other);
        assert_eq!(parse_request(""), Request::Other);
    }

    #[test]
    fn requires_exactly_the_expected_state() {
        assert!(carries_state("profile=p&state=abc&ott=t", "abc"));
        assert!(!carries_state("profile=p&state=abd&ott=t", "abc"));
        assert!(!carries_state("profile=p&ott=t", "abc"));
        assert!(!carries_state("state=abc&state=abc", "abc"));
        assert!(!carries_state("a=b", "abc"));
    }

    #[test]
    fn maps_the_query_onto_the_app_callback() {
        assert_eq!(
            callback_link("profile=p&state=s&ott=t").as_deref(),
            Some("rumik://auth/callback?profile=p&state=s&ott=t")
        );
        assert_eq!(callback_link(&"a".repeat(deep_link::MAX_URL_BYTES)), None);
    }

    fn request(port: u16, target: &str) -> String {
        let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        write!(stream, "GET {target} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    #[test]
    fn relays_the_callback_over_a_real_socket_and_then_closes() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, receiver) = mpsc::channel();
        let server = thread::spawn(move || {
            serve(
                listener,
                "abc",
                Instant::now() + Duration::from_secs(10),
                || true,
                move |link| sender.send(link).unwrap(),
            )
        });

        let stray = request(port, "/favicon.ico");
        assert!(stray.starts_with("HTTP/1.1 404"));
        // A forged callback without the right state neither burns the listener nor is relayed.
        let forged = request(port, "/callback?profile=default&state=nope&ott=xyz");
        assert!(forged.starts_with("HTTP/1.1 400"));
        let no_state = request(port, "/callback?a=b");
        assert!(no_state.starts_with("HTTP/1.1 400"));

        let done = request(port, "/callback?profile=default&state=abc&ott=xyz");
        assert!(done.starts_with("HTTP/1.1 200"));
        assert!(done.contains("Back to Rumik"));
        assert_eq!(
            receiver.recv_timeout(Duration::from_secs(5)).unwrap(),
            "rumik://auth/callback?profile=default&state=abc&ott=xyz"
        );
        assert!(server.join().unwrap());
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }

    #[test]
    fn stops_when_a_newer_sign_in_replaces_it() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let current = Arc::new(AtomicU64::new(1));
        let flag = Arc::clone(&current);
        let server = thread::spawn(move || {
            serve(
                listener,
                "abc",
                Instant::now() + Duration::from_secs(10),
                move || flag.load(Ordering::SeqCst) == 1,
                |_| panic!("no callback expected"),
            )
        });
        current.store(2, Ordering::SeqCst);
        assert!(!server.join().unwrap());
    }

    #[test]
    fn drops_a_connection_that_trickles_its_request() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let (sender, receiver) = mpsc::channel();
        thread::spawn(move || {
            serve(
                listener,
                "abc",
                Instant::now() + Duration::from_secs(20),
                || true,
                move |link| sender.send(link).unwrap(),
            )
        });
        // One byte now and then, never a full head: it must not hold the listener.
        let mut slow = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
        let trickle = thread::spawn(move || {
            for _ in 0..8 {
                if slow.write_all(b"G").is_err() {
                    break;
                }
                thread::sleep(Duration::from_millis(500));
            }
        });
        thread::sleep(Duration::from_millis(100));
        let started = Instant::now();
        let done = request(port, "/callback?profile=default&state=abc&ott=xyz");
        assert!(done.starts_with("HTTP/1.1 200"));
        assert!(started.elapsed() < Duration::from_secs(3 + 1));
        assert!(receiver.recv_timeout(Duration::from_secs(5)).is_ok());
        trickle.join().unwrap();
    }
}
