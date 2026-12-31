//! Opens an AI app with a prompt already written in its composer ("Discuss with AI").
//!
//! The renderer names one of the known apps and passes text; the URL is built here, from a fixed
//! scheme and path, so the renderer still cannot open an arbitrary custom scheme
//! ([`crate::deep_link::open_external_url`] keeps refusing them). These links only fill the
//! composer: the member reviews the text and sends it in that app.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

/// The most text a link carries, in characters. `promptLimit` in `@rumik/domain` never exceeds it.
const MAX_PROMPT_CHARS: usize = 14_000;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum AgentApp {
    ClaudeCode,
    ClaudeDesktop,
    Codex,
}

impl AgentApp {
    /// The link that opens a new conversation, and the query parameter that holds its prompt.
    fn link(self) -> (&'static str, &'static str) {
        match self {
            Self::ClaudeCode => ("claude-cli://open", "q"),
            Self::ClaudeDesktop => ("claude://claude.ai/new", "q"),
            Self::Codex => ("codex://threads/new", "prompt"),
        }
    }
}

/// Percent-encodes everything but unreserved characters. A space becomes `%20`, never `+`: an app
/// that does not read the query as a form would show the plus signs.
fn encode(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for byte in text.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn agent_url(app: AgentApp, prompt: Option<&str>) -> Result<String, String> {
    let (base, parameter) = app.link();
    match prompt {
        None => Ok(base.to_string()),
        Some(text) if text.chars().count() > MAX_PROMPT_CHARS => {
            Err("the text is too long for a link".to_string())
        }
        Some(text) => Ok(format!("{base}?{parameter}={}", encode(text))),
    }
}

/// Open `target` on a new conversation with `prompt` in its composer, or empty without one. An app
/// that is not installed may open nothing and report no error.
#[tauri::command]
#[specta::specta]
pub fn open_agent_app(
    app: AppHandle,
    target: AgentApp,
    prompt: Option<String>,
) -> std::result::Result<(), String> {
    let url = agent_url(target, prompt.as_deref())?;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_each_link_with_the_text_encoded() {
        let url = |app| agent_url(app, Some("a b\n&q=é#")).unwrap();
        assert_eq!(
            url(AgentApp::ClaudeCode),
            "claude-cli://open?q=a%20b%0A%26q%3D%C3%A9%23"
        );
        assert_eq!(
            url(AgentApp::ClaudeDesktop),
            "claude://claude.ai/new?q=a%20b%0A%26q%3D%C3%A9%23"
        );
        assert_eq!(
            url(AgentApp::Codex),
            "codex://threads/new?prompt=a%20b%0A%26q%3D%C3%A9%23"
        );
    }

    #[test]
    fn opens_an_empty_conversation_without_a_prompt() {
        assert_eq!(
            agent_url(AgentApp::ClaudeCode, None).unwrap(),
            "claude-cli://open"
        );
    }

    #[test]
    fn counts_characters_and_refuses_text_past_the_cap() {
        assert!(agent_url(AgentApp::Codex, Some(&"é".repeat(MAX_PROMPT_CHARS))).is_ok());
        assert!(agent_url(AgentApp::Codex, Some(&"a".repeat(MAX_PROMPT_CHARS + 1))).is_err());
    }
}
