//! Bring-your-own-key AI for notes (Layer 6): streamed answers from Anthropic, OpenAI, Gemini,
//! Ollama or an OpenAI-compatible server, called from the Rust core so the key never reaches the
//! webview. The renderer asks for a request and receives `AiStreamChunk` events; the answer still
//! goes through the same Zod validation, compare and apply buttons as the CLI path (Layer 5).
//! See `docs/features/notes.md` and `docs/features/desktop-tauri.md`.

pub mod commands;
pub mod error;
pub mod provider;
pub mod service;
pub mod store;
pub mod transport;
pub mod wire;
