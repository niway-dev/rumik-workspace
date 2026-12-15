//! The `rumik://` custom URL scheme (RFC 8252 native-app redirect) and the system browser.
//!
//! The OS hands a `rumik://…` URL to the app (a browser redirect after Google sign-in, or an
//! invite link). This module only **relays** it: it checks the scheme and a size cap, parks the
//! URL in an inbox the renderer drains (a cold launch has no listener yet) and emits
//! [`DeepLinkReceived`]. The renderer owns parsing and trust decisions (`src/lib/deep-link.ts`),
//! so no credential or server choice is ever made in Rust from an unauthenticated URL.
//!
//! [`open_external_url`] opens the system browser for the OAuth start page. It accepts only
//! `https://` (or `http://` to loopback for development) with no userinfo, so a compromised
//! renderer cannot make the app open `file:`, `javascript:` or custom-scheme URLs.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tauri_specta::Event;
use url::{Host, Url};

use crate::window::MAIN_WINDOW;

/// The custom scheme registered with the OS.
pub const SCHEME: &str = "rumik";
/// Defensive cap on a relayed URL: an OAuth callback carries one short token.
pub const MAX_URL_BYTES: usize = 4096;
/// Defensive cap on URLs parked before the renderer drains them.
const MAX_PENDING: usize = 16;

/// Emitted for every accepted `rumik://` URL while the app runs. A URL received before the
/// renderer listened is also in the inbox ([`deep_link_take_pending`]).
#[derive(Debug, Clone, Serialize, Deserialize, Type, Event)]
pub struct DeepLinkReceived {
    pub url: String,
}

/// `rumik://` URLs received before the renderer started listening. Once the renderer has drained
/// them it listens for [`DeepLinkReceived`], so later URLs are only emitted, never parked (a
/// reloaded webview would otherwise replay stale, already-spent callbacks).
#[derive(Default)]
pub struct DeepLinkInbox {
    state: Mutex<InboxState>,
}

#[derive(Default)]
struct InboxState {
    pending: Vec<String>,
    renderer_ready: bool,
}

impl DeepLinkInbox {
    fn push(&self, url: String) {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if state.renderer_ready {
            return;
        }
        if state.pending.len() >= MAX_PENDING {
            state.pending.remove(0);
        }
        state.pending.push(url);
    }

    /// Hands over what is parked and marks the renderer as listening.
    fn drain(&self) -> Vec<String> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.renderer_ready = true;
        std::mem::take(&mut state.pending)
    }
}

/// Whether `raw` is a `rumik://` URL the app should relay at all.
pub fn is_relayable(raw: &str) -> bool {
    if raw.len() > MAX_URL_BYTES || raw.chars().any(char::is_control) {
        return false;
    }
    match Url::parse(raw) {
        Ok(url) => url.scheme() == SCHEME,
        Err(_) => false,
    }
}

/// Whether the system browser may open `raw`: `https://` anywhere, or `http://` to loopback,
/// never with credentials in the URL.
pub fn is_openable_external_url(raw: &str) -> bool {
    if raw.len() > MAX_URL_BYTES || raw.chars().any(char::is_control) {
        return false;
    }
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    match url.scheme() {
        "https" => url.host().is_some(),
        "http" => match url.host() {
            Some(Host::Domain(domain)) => domain == "localhost",
            Some(Host::Ipv4(ip)) => ip.is_loopback(),
            Some(Host::Ipv6(ip)) => ip.is_loopback(),
            None => false,
        },
        _ => false,
    }
}

/// Relays accepted URLs to the renderer and brings the window forward for the member.
pub fn handle_urls<I: IntoIterator<Item = String>>(app: &AppHandle, urls: I) {
    let mut accepted = false;
    for raw in urls {
        if !is_relayable(&raw) {
            eprintln!("ignored a deep link that is not a valid {SCHEME}:// URL");
            continue;
        }
        app.state::<DeepLinkInbox>().push(raw.clone());
        if let Err(error) = (DeepLinkReceived { url: raw }).emit(app) {
            eprintln!("failed to relay a deep link to the renderer: {error}");
        }
        accepted = true;
    }
    if accepted {
        if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
            let _ = window.show();
            let _ = window.set_focus();
        }
    }
}

/// Drain the `rumik://` URLs received before the renderer was listening (a cold launch from a
/// browser redirect). Each URL is returned once.
#[tauri::command]
#[specta::specta]
pub fn deep_link_take_pending(inbox: State<'_, DeepLinkInbox>) -> Vec<String> {
    inbox.drain()
}

/// Open `url` in the system browser (the OAuth start page). Refuses anything but `https://`
/// (or loopback `http://`) without credentials.
#[tauri::command]
#[specta::specta]
pub fn open_external_url(app: AppHandle, url: String) -> std::result::Result<(), String> {
    if !is_openable_external_url(&url) {
        return Err("refused to open a URL that is not https:// (or loopback http://)".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn relays_only_the_rumik_scheme() {
        assert!(is_relayable(
            "rumik://auth/callback?profile=default&ott=abc&state=xyz"
        ));
        assert!(is_relayable(
            "RUMIK://join?server=https%3A%2F%2Facme.convex.site&token=t"
        ));
        assert!(!is_relayable("https://evil.example/auth/callback"));
        assert!(!is_relayable("javascript:alert(1)"));
        assert!(!is_relayable("file:///etc/passwd"));
        assert!(!is_relayable("not a url"));
        assert!(!is_relayable(""));
    }

    #[test]
    fn refuses_oversized_and_control_character_urls() {
        let huge = format!("rumik://auth/callback?ott={}", "a".repeat(MAX_URL_BYTES));
        assert!(!is_relayable(&huge));
        assert!(!is_relayable("rumik://auth/callback?ott=a\nb"));
        assert!(!is_relayable("rumik://auth/callback?ott=a\u{0}b"));
    }

    #[test]
    fn opens_https_and_loopback_http_without_credentials() {
        assert!(is_openable_external_url(
            "https://acme.convex.site/api/auth/sign-in/social"
        ));
        assert!(is_openable_external_url("http://localhost:3211/start"));
        assert!(is_openable_external_url("http://127.0.0.1:3211/start"));
        assert!(is_openable_external_url("http://[::1]:3211/start"));
    }

    #[test]
    fn refuses_to_open_unsafe_urls() {
        assert!(!is_openable_external_url("http://evil.example/start"));
        assert!(!is_openable_external_url(
            "http://localhost.evil.example/start"
        ));
        assert!(!is_openable_external_url(
            "https://user:pw@acme.convex.site/"
        ));
        assert!(!is_openable_external_url("https://user@acme.convex.site/"));
        assert!(!is_openable_external_url("file:///etc/passwd"));
        assert!(!is_openable_external_url("javascript:alert(1)"));
        assert!(!is_openable_external_url("rumik://auth/callback"));
        assert!(!is_openable_external_url("ssh://host"));
        assert!(!is_openable_external_url("https://"));
    }

    #[test]
    fn inbox_returns_each_url_once_and_caps_its_size() {
        let inbox = DeepLinkInbox::default();
        for index in 0..(MAX_PENDING + 4) {
            inbox.push(format!("rumik://join?n={index}"));
        }
        let drained = inbox.drain();
        assert_eq!(drained.len(), MAX_PENDING);
        assert_eq!(
            drained.first().map(String::as_str),
            Some("rumik://join?n=4")
        );
        assert!(inbox.drain().is_empty());
    }

    #[test]
    fn inbox_stops_parking_once_the_renderer_listens() {
        let inbox = DeepLinkInbox::default();
        inbox.push("rumik://join?n=1".to_string());
        assert_eq!(inbox.drain(), vec!["rumik://join?n=1".to_string()]);
        inbox.push("rumik://join?n=2".to_string());
        assert!(inbox.drain().is_empty());
    }
}
