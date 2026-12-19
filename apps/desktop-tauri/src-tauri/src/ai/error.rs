//! Failures of the bring-your-own-key layer. A message may reach the renderer, so none of them ever
//! holds a key, a header value or a request body.

#[derive(Debug, Clone, thiserror::Error, PartialEq, Eq)]
pub enum AiError {
    #[error("{0}")]
    InvalidProvider(String),
    #[error("Unknown AI provider \"{0}\".")]
    UnknownProvider(String),
    #[error("{0}")]
    InvalidKey(String),
    #[error("This provider has no API key yet. Add one in Settings.")]
    MissingKey,
    #[error("Secure key storage failed: {0}")]
    Keychain(String),
    #[error("Could not save the AI provider settings: {0}")]
    Storage(String),
    #[error("{0}")]
    InvalidRequest(String),
    #[error("Too many AI requests are running. Wait for one to finish.")]
    Busy,
}
