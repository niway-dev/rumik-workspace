//! What a bring-your-own-key provider is, and which addresses the core may send a note to.
//!
//! Nothing here is secret: the key lives in the OS keychain (`keys.rs`) and never leaves it for the
//! renderer. The address rule is the security boundary of the layer: a key is attached to a request
//! only for an `https` address, or for a loopback address when the provider is Ollama, and a
//! provider whose address or kind changes loses its key (`service.rs`), so a compromised renderer
//! cannot re-point a stored key at a server it controls.

use std::net::IpAddr;

use serde::{Deserialize, Serialize};
use specta::Type;
use url::{Host, Url};

use super::error::AiError;

pub const MAX_ID_LEN: usize = 32;
pub const MAX_LABEL_LEN: usize = 60;
pub const MAX_MODEL_LEN: usize = 120;
/// The most providers the file holds, so a hand-edited file cannot grow without bound.
pub const MAX_PROVIDERS: usize = 16;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ProviderKind {
    Anthropic,
    Openai,
    Gemini,
    Ollama,
    /// Any server that speaks the OpenAI chat-completions protocol, at an `https` address.
    OpenaiCompatible,
}

impl ProviderKind {
    /// Ollama runs on the member's machine and takes no key by default; every other kind needs one.
    pub fn needs_key(self) -> bool {
        !matches!(self, ProviderKind::Ollama)
    }

    /// The address used when the member leaves it empty. A custom OpenAI-compatible server has none.
    pub fn default_base_url(self) -> Option<&'static str> {
        match self {
            ProviderKind::Anthropic => Some("https://api.anthropic.com"),
            ProviderKind::Openai => Some("https://api.openai.com/v1"),
            ProviderKind::Gemini => Some("https://generativelanguage.googleapis.com"),
            ProviderKind::Ollama => Some("http://127.0.0.1:11434"),
            ProviderKind::OpenaiCompatible => None,
        }
    }
}

/// The non-secret configuration of one provider, as `ai-providers.json` stores it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderConfig {
    pub id: String,
    pub kind: ProviderKind,
    pub label: String,
    /// Empty means the kind's default address.
    pub base_url: String,
    pub model: String,
}

/// A provider as the renderer sees it: the configuration and whether a key is stored. The key
/// itself has no field here, so no command can return it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub id: String,
    pub kind: ProviderKind,
    pub label: String,
    pub base_url: String,
    pub model: String,
    pub has_key: bool,
    /// The note text goes to this host when the member runs a request with this provider.
    pub host: String,
    /// True when the host is this machine (Ollama on loopback): the text never leaves the device.
    pub local: bool,
}

fn invalid(message: &str) -> AiError {
    AiError::InvalidProvider(message.to_string())
}

fn is_loopback(host: &Host<&str>) -> bool {
    match host {
        Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => IpAddr::V4(*ip).is_loopback(),
        Host::Ipv6(ip) => IpAddr::V6(*ip).is_loopback(),
    }
}

/// The parsed, policy-checked address of a provider.
pub fn parse_base_url(kind: ProviderKind, raw: &str) -> Result<Url, AiError> {
    let raw = raw.trim();
    let raw = if raw.is_empty() {
        kind.default_base_url()
            .ok_or_else(|| invalid("This provider needs an address."))?
    } else {
        raw
    };
    let url = Url::parse(raw).map_err(|_| invalid("The address is not a valid URL."))?;
    if !url.username().is_empty() || url.password().is_some() {
        return Err(invalid(
            "The address must not hold a user name or password.",
        ));
    }
    if url.query().is_some() || url.fragment().is_some() {
        return Err(invalid("The address must not have a query or a fragment."));
    }
    let host = url
        .host()
        .ok_or_else(|| invalid("The address has no host."))?;
    match url.scheme() {
        "https" => {}
        "http" if kind == ProviderKind::Ollama && is_loopback(&host) => {}
        "http" if kind == ProviderKind::Ollama => {
            return Err(invalid(
                "Ollama may use http only on this machine (localhost, 127.0.0.1 or ::1). Use https for another host.",
            ))
        }
        "http" => return Err(invalid("This provider needs an https address.")),
        _ => return Err(invalid("The address must start with https://.")),
    }
    Ok(url)
}

/// Where requests go: the address with no trailing slash, and the parts a view shows.
pub struct Origin {
    pub base: String,
    pub host: String,
    pub local: bool,
    /// `scheme://host:port`, the identity a stored key is bound to.
    pub identity: String,
}

pub fn origin_of(kind: ProviderKind, raw: &str) -> Result<Origin, AiError> {
    let url = parse_base_url(kind, raw)?;
    let host = url
        .host()
        .ok_or_else(|| invalid("The address has no host."))?;
    let local = is_loopback(&host);
    let host_text = match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_string(),
    };
    let identity = format!(
        "{}://{}:{}",
        url.scheme(),
        host,
        url.port_or_known_default().unwrap_or(0)
    );
    Ok(Origin {
        base: url.as_str().trim_end_matches('/').to_string(),
        host: host_text,
        local,
        identity,
    })
}

/// Validates a configuration and returns it normalised: trimmed fields and the address filled in.
pub fn validate(config: &ProviderConfig) -> Result<ProviderConfig, AiError> {
    let id = config.id.as_str();
    let good_id = !id.is_empty()
        && id.len() <= MAX_ID_LEN
        && !id.starts_with('-')
        && !id.ends_with('-')
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !good_id {
        return Err(invalid(
            "The provider id uses 1 to 32 lowercase letters, digits or hyphens.",
        ));
    }
    let label = config.label.trim();
    if label.is_empty()
        || label.chars().count() > MAX_LABEL_LEN
        || label.chars().any(char::is_control)
    {
        return Err(invalid(
            "The name is required and has at most 60 characters.",
        ));
    }
    let model = config.model.trim();
    let good_model = !model.is_empty()
        && model.len() <= MAX_MODEL_LEN
        && model.bytes().all(|b| {
            b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'/' | b'@' | b'-')
        });
    if !good_model {
        return Err(invalid(
            "The model is required and uses letters, digits and . _ : / @ - only.",
        ));
    }
    let origin = origin_of(config.kind, &config.base_url)?;
    Ok(ProviderConfig {
        id: config.id.clone(),
        kind: config.kind,
        label: label.to_string(),
        base_url: origin.base,
        model: model.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn config(kind: ProviderKind, base_url: &str) -> ProviderConfig {
        ProviderConfig {
            id: "mine".to_string(),
            kind,
            label: "Mine".to_string(),
            base_url: base_url.to_string(),
            model: "some-model".to_string(),
        }
    }

    #[test]
    fn https_is_required_for_every_kind_but_loopback_ollama() {
        for kind in [
            ProviderKind::Anthropic,
            ProviderKind::Openai,
            ProviderKind::Gemini,
            ProviderKind::OpenaiCompatible,
        ] {
            assert!(validate(&config(kind, "https://example.com/v1")).is_ok());
            for bad in [
                "http://example.com/v1",
                "http://127.0.0.1:8080",
                "http://localhost:11434",
                "ftp://example.com",
                "file:///etc/passwd",
            ] {
                assert!(
                    validate(&config(kind, bad)).is_err(),
                    "{kind:?} must refuse {bad}"
                );
            }
        }
    }

    #[test]
    fn ollama_may_use_http_only_on_loopback() {
        for good in [
            "http://127.0.0.1:11434",
            "http://localhost:11434",
            "http://LOCALHOST:11434",
            "http://[::1]:11434",
            "http://127.0.0.2:11434",
            "https://ollama.example.com",
        ] {
            assert!(
                validate(&config(ProviderKind::Ollama, good)).is_ok(),
                "{good}"
            );
        }
        for bad in [
            "http://192.168.1.10:11434",
            "http://10.0.0.5:11434",
            "http://ollama.example.com",
            // A look-alike: the loopback name is only a prefix of the real host.
            "http://localhost.evil.example:11434",
            "http://127.0.0.1.evil.example:11434",
            "http://0.0.0.0:11434",
        ] {
            assert!(
                validate(&config(ProviderKind::Ollama, bad)).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn credentials_queries_and_fragments_are_refused() {
        for bad in [
            "https://user:pw@example.com",
            "https://user@example.com",
            "https://example.com/v1?key=1",
            "https://example.com/v1#frag",
        ] {
            assert!(
                validate(&config(ProviderKind::Openai, bad)).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn an_empty_address_takes_the_default_and_a_custom_server_needs_one() {
        let openai = validate(&config(ProviderKind::Openai, "")).unwrap();
        assert_eq!(openai.base_url, "https://api.openai.com/v1");
        let ollama = validate(&config(ProviderKind::Ollama, "  ")).unwrap();
        assert_eq!(ollama.base_url, "http://127.0.0.1:11434");
        assert!(validate(&config(ProviderKind::OpenaiCompatible, "")).is_err());
    }

    #[test]
    fn a_trailing_slash_is_dropped_and_the_path_kept() {
        let normal = validate(&config(
            ProviderKind::OpenaiCompatible,
            "https://x.test/api/v1/",
        ))
        .unwrap();
        assert_eq!(normal.base_url, "https://x.test/api/v1");
    }

    #[test]
    fn ids_labels_and_models_are_checked() {
        let mut bad = config(ProviderKind::Openai, "");
        for id in [
            "",
            "Upper",
            "has space",
            "-lead",
            "trail-",
            &"a".repeat(33),
            "dot.id",
        ] {
            bad.id = id.to_string();
            assert!(validate(&bad).is_err(), "id {id:?}");
        }
        let mut bad = config(ProviderKind::Openai, "");
        for label in ["", "   ", "tab\there"] {
            bad.label = label.to_string();
            assert!(validate(&bad).is_err(), "label {label:?}");
        }
        let mut bad = config(ProviderKind::Openai, "");
        for model in ["", "has space", "semi;colon", "new\nline"] {
            bad.model = model.to_string();
            assert!(validate(&bad).is_err(), "model {model:?}");
        }
        let mut good = config(ProviderKind::Ollama, "");
        good.model = "llama3.2:3b".to_string();
        assert!(validate(&good).is_ok());
    }

    #[test]
    fn the_origin_identity_ignores_the_path_but_not_the_host_or_port() {
        let a = origin_of(ProviderKind::Openai, "https://api.example.com/v1").unwrap();
        let b = origin_of(ProviderKind::Openai, "https://api.example.com/other").unwrap();
        let c = origin_of(ProviderKind::Openai, "https://api.example.com:8443/v1").unwrap();
        let d = origin_of(ProviderKind::Openai, "https://evil.example.com/v1").unwrap();
        assert_eq!(a.identity, b.identity);
        assert_ne!(a.identity, c.identity);
        assert_ne!(a.identity, d.identity);
        assert!(!a.local);
        assert!(origin_of(ProviderKind::Ollama, "").unwrap().local);
    }
}
