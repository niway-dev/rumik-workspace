//! Per-profile secure storage for Better Auth cross-domain sessions.
//!
//! Each server profile owns its own OS keychain slot keyed by `rumik.auth.<profileId>` under the
//! app's service identifier (`dev.rumik.workspace`), so sessions never sit in plaintext
//! `localStorage` and multiple servers/accounts cannot overwrite each other.
//!
//! The backend is behind [`SecretBackend`] so unit tests inject an in-memory map and never depend
//! on a live OS keyring daemon.

use std::sync::Arc;

use tauri::State;

/// Keychain service identifier, matching `identifier` in `tauri.conf.json`.
pub const SERVICE_NAME: &str = "dev.rumik.workspace";
/// Account prefix for every profile slot (`rumik.auth.<profileId>`).
pub const ACCOUNT_PREFIX: &str = "rumik.auth.";
/// Maximum allowed length of a `profile_id`.
pub const MAX_PROFILE_ID_LEN: usize = 128;
/// Defensive cap on a serialized session payload stored in the keychain.
pub const MAX_PAYLOAD_BYTES: usize = 64 * 1024;
/// Maximum UTF-8 bytes stored in a single keychain entry.
///
/// Windows Credential Manager limits each credential blob to 2,560 bytes and `keyring` encodes
/// passwords as UTF-16 (at most 2 UTF-16 bytes per UTF-8 byte). Capping each chunk at 1,000
/// UTF-8 bytes keeps every entry at or below 2,000 UTF-16 bytes.
pub const MAX_CHUNK_BYTES: usize = 1000;
/// Prefix shared by every chunk manifest version stored in the profile's base slot. A payload
/// that starts with it is always stored chunked so it can never be mistaken for a manifest.
const CHUNK_MANIFEST_PREFIX: &str = "__rumik_chunked_v";
/// Legacy (v1) manifest: `__rumik_chunked_v1__:<count>` with chunks at `<account>:<index>`.
const CHUNK_MANIFEST_V1_PREFIX: &str = "__rumik_chunked_v1__:";
/// Current (v2) manifest: `__rumik_chunked_v2__:<slot>:<count>` with chunks at
/// `<account>:<slot>:<index>`.
const CHUNK_MANIFEST_V2_PREFIX: &str = "__rumik_chunked_v2__:";
/// Upper bound on valid chunk counts for a `MAX_PAYLOAD_BYTES` payload.
const MAX_CHUNKS: usize = 128;

/// One of the two chunk generations a profile alternates between.
///
/// A rewrite always fills the slot the live manifest does not point at, flips the manifest last
/// and only then deletes the old slot, so a failure at any step leaves the previous session fully
/// readable. Two fixed slots (instead of unbounded generation ids) also keep the key space finite:
/// a corrupt manifest can still be swept deterministically.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ChunkSlot {
    A,
    B,
}

impl ChunkSlot {
    fn as_str(self) -> &'static str {
        match self {
            ChunkSlot::A => "a",
            ChunkSlot::B => "b",
        }
    }

    fn other(self) -> Self {
        match self {
            ChunkSlot::A => ChunkSlot::B,
            ChunkSlot::B => ChunkSlot::A,
        }
    }
}

/// How the profile's base slot currently stores its session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StoredLayout {
    /// Nothing stored.
    Empty,
    /// Raw payload stored directly in the base slot.
    Inline,
    /// Legacy chunks at `<account>:<index>`.
    LegacyChunks(usize),
    /// Chunks at `<account>:<slot>:<index>`.
    SlotChunks(ChunkSlot, usize),
    /// The base slot looks like a manifest but cannot be parsed; chunks may be orphaned anywhere.
    Corrupt,
}

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum AuthSessionError {
    #[error("Invalid auth profile id: {0}")]
    InvalidProfileId(String),
    #[error("Auth session payload exceeds the {} KiB limit.", MAX_PAYLOAD_BYTES / 1024)]
    PayloadTooLarge,
    #[error("Secure session storage failed: {0}")]
    Backend(String),
}

/// Validates `profile_id` and formats the keychain account key `rumik.auth.<profileId>`.
///
/// Profile IDs must be strictly lowercase ASCII so case-insensitive backends such as Windows
/// Credential Manager cannot collide two profiles that differ only by letter case.
pub fn account_key(profile_id: &str) -> Result<String, AuthSessionError> {
    if profile_id.is_empty() {
        return Err(AuthSessionError::InvalidProfileId(
            "profile id must not be empty".to_string(),
        ));
    }
    if profile_id.len() > MAX_PROFILE_ID_LEN {
        return Err(AuthSessionError::InvalidProfileId(format!(
            "profile id exceeds {MAX_PROFILE_ID_LEN} characters"
        )));
    }
    if profile_id == "." || profile_id == ".." {
        return Err(AuthSessionError::InvalidProfileId(
            "profile id must not be a relative path segment".to_string(),
        ));
    }
    if !profile_id
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(AuthSessionError::InvalidProfileId(
            "profile id may only contain lowercase ASCII letters, digits, '.', '_' and '-'"
                .to_string(),
        ));
    }
    Ok(format!("{ACCOUNT_PREFIX}{profile_id}"))
}

/// Formats a legacy chunk account key `rumik.auth.<profileId>:<index>`. Because `:` is rejected
/// from `profile_id`, chunk keys cannot collide with any other profile's base or chunk slots.
fn legacy_chunk_key(account: &str, index: usize) -> String {
    format!("{account}:{index}")
}

/// Formats a slot chunk account key `rumik.auth.<profileId>:<slot>:<index>`.
fn slot_chunk_key(account: &str, slot: ChunkSlot, index: usize) -> String {
    format!("{account}:{}:{index}", slot.as_str())
}

fn parse_chunk_count(raw: &str) -> Option<usize> {
    let count: usize = raw.parse().ok()?;
    (1..=MAX_CHUNKS).contains(&count).then_some(count)
}

/// Classifies the raw base-slot value.
fn parse_layout(raw: Option<&str>) -> StoredLayout {
    let Some(raw) = raw else {
        return StoredLayout::Empty;
    };
    if !raw.starts_with(CHUNK_MANIFEST_PREFIX) {
        return StoredLayout::Inline;
    }
    if let Some(rest) = raw.strip_prefix(CHUNK_MANIFEST_V1_PREFIX) {
        return parse_chunk_count(rest).map_or(StoredLayout::Corrupt, StoredLayout::LegacyChunks);
    }
    if let Some(rest) = raw.strip_prefix(CHUNK_MANIFEST_V2_PREFIX) {
        let parsed = rest.split_once(':').and_then(|(slot, count)| {
            let slot = match slot {
                "a" => ChunkSlot::A,
                "b" => ChunkSlot::B,
                _ => return None,
            };
            Some((slot, parse_chunk_count(count)?))
        });
        return parsed.map_or(StoredLayout::Corrupt, |(slot, count)| {
            StoredLayout::SlotChunks(slot, count)
        });
    }
    StoredLayout::Corrupt
}

fn corrupt_manifest_error() -> AuthSessionError {
    AuthSessionError::Backend("corrupt chunked auth session manifest".to_string())
}

fn split_chunks(value: &str, max_bytes: usize) -> Vec<&str> {
    debug_assert!(max_bytes >= 4);
    if value.is_empty() {
        return vec![""];
    }
    let mut chunks = Vec::new();
    let mut start = 0;
    while start < value.len() {
        let mut end = (start + max_bytes).min(value.len());
        while !value.is_char_boundary(end) {
            end -= 1;
        }
        chunks.push(&value[start..end]);
        start = end;
    }
    chunks
}

/// Low-level secret storage abstraction. Production uses [`KeyringBackend`]; tests inject an
/// in-memory implementation.
pub trait SecretBackend: Send + Sync {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError>;
    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError>;
    fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError>;
}

/// OS keychain backend backed by the `keyring` crate (macOS Keychain, Windows Credential Manager,
/// Linux Secret Service).
pub struct KeyringBackend;

impl SecretBackend for KeyringBackend {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError> {
        let entry = keyring::Entry::new(service, account)
            .map_err(|e| AuthSessionError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(secret) => Ok(Some(secret)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(AuthSessionError::Backend(error.to_string())),
        }
    }

    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError> {
        let entry = keyring::Entry::new(service, account)
            .map_err(|e| AuthSessionError::Backend(e.to_string()))?;
        entry
            .set_password(value)
            .map_err(|e| AuthSessionError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError> {
        let entry = keyring::Entry::new(service, account)
            .map_err(|e| AuthSessionError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(AuthSessionError::Backend(error.to_string())),
        }
    }
}

/// Development-only backend: one JSON file under the app data folder, readable only by the user.
///
/// Debug builds (`tauri dev`) use it instead of the OS keychain. On macOS a keychain item is bound
/// to the code signature of the binary that wrote it, and every dev rebuild is a new, unsigned
/// binary, so the keychain asked for the login password on each launch. Release builds never
/// compile this type: they keep the keychain.
#[cfg(any(debug_assertions, test))]
pub struct DevFileBackend {
    path: std::path::PathBuf,
    lock: std::sync::Mutex<()>,
}

#[cfg(any(debug_assertions, test))]
impl DevFileBackend {
    pub fn new(path: std::path::PathBuf) -> Self {
        Self {
            path,
            lock: std::sync::Mutex::new(()),
        }
    }

    fn key(service: &str, account: &str) -> String {
        format!("{service}/{account}")
    }

    fn error(&self, error: impl std::fmt::Display) -> AuthSessionError {
        AuthSessionError::Backend(format!("{}: {error}", self.path.display()))
    }

    /// The stored map. A file that is not a JSON object of strings (a hand edit, an older format)
    /// is moved aside to `<name>.bad` and read as empty, so the member signs in again instead of
    /// every operation failing until someone deletes the file.
    fn read(&self) -> Result<std::collections::BTreeMap<String, String>, AuthSessionError> {
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(Default::default())
            }
            Err(error) => return Err(self.error(error)),
        };
        match serde_json::from_str(&text) {
            Ok(map) => Ok(map),
            Err(parse) => {
                let aside = self.path.with_extension("json.bad");
                std::fs::rename(&self.path, &aside).map_err(|e| self.error(e))?;
                eprintln!(
                    "the dev session file could not be read ({parse}); moved it to {}",
                    aside.display()
                );
                Ok(Default::default())
            }
        }
    }

    fn write(
        &self,
        map: &std::collections::BTreeMap<String, String>,
    ) -> Result<(), AuthSessionError> {
        let backend = |e: std::io::Error| self.error(e);
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(backend)?;
        }
        let text = serde_json::to_string_pretty(map).map_err(|e| self.error(e))?;
        let temp = self.path.with_extension("json.tmp");
        {
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create(true).truncate(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
            let mut file = options.open(&temp).map_err(backend)?;
            std::io::Write::write_all(&mut file, text.as_bytes()).map_err(backend)?;
            file.sync_all().map_err(backend)?;
        }
        std::fs::rename(&temp, &self.path).map_err(backend)
    }
}

#[cfg(any(debug_assertions, test))]
impl SecretBackend for DevFileBackend {
    fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        Ok(self.read()?.get(&Self::key(service, account)).cloned())
    }

    fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut map = self.read()?;
        map.insert(Self::key(service, account), value.to_string());
        self.write(&map)
    }

    fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError> {
        let _guard = self.lock.lock().unwrap_or_else(|e| e.into_inner());
        let mut map = self.read()?;
        if map.remove(&Self::key(service, account)).is_some() {
            self.write(&map)?;
        }
        Ok(())
    }
}

/// Managed Tauri state for per-profile auth session persistence.
#[derive(Clone)]
pub struct AuthSessionStore {
    service: String,
    backend: Arc<dyn SecretBackend>,
}

impl AuthSessionStore {
    #[cfg_attr(debug_assertions, allow(dead_code))]
    pub fn os_keyring() -> Self {
        Self::with_backend(SERVICE_NAME, Arc::new(KeyringBackend))
    }

    /// Debug builds only: sessions in a user-only JSON file (see [`DevFileBackend`]).
    #[cfg(debug_assertions)]
    pub fn dev_file(path: std::path::PathBuf) -> Self {
        Self::with_backend(SERVICE_NAME, Arc::new(DevFileBackend::new(path)))
    }

    pub fn with_backend(service: impl Into<String>, backend: Arc<dyn SecretBackend>) -> Self {
        Self {
            service: service.into(),
            backend,
        }
    }

    pub fn get(&self, profile_id: &str) -> Result<Option<String>, AuthSessionError> {
        let account = account_key(profile_id)?;
        let raw = self.backend.get(&self.service, &account)?;
        let layout = parse_layout(raw.as_deref());
        let keys = match layout {
            StoredLayout::Empty => return Ok(None),
            StoredLayout::Inline => return Ok(raw),
            StoredLayout::Corrupt => return Err(corrupt_manifest_error()),
            StoredLayout::LegacyChunks(_) | StoredLayout::SlotChunks(..) => {
                Self::chunk_keys_of(&account, layout)
            }
        };

        let chunk_count = keys.len();
        let mut assembled = String::new();
        for (position, key) in keys.iter().enumerate() {
            let chunk = self.backend.get(&self.service, key)?.ok_or_else(|| {
                AuthSessionError::Backend(format!(
                    "missing auth session chunk {} of {chunk_count}",
                    position + 1
                ))
            })?;
            if assembled.len().saturating_add(chunk.len()) > MAX_PAYLOAD_BYTES {
                return Err(AuthSessionError::PayloadTooLarge);
            }
            assembled.push_str(&chunk);
        }
        Ok(Some(assembled))
    }

    /// Account keys of every chunk a `layout` could own. For a corrupt manifest this is the whole
    /// bounded key space (both slots and the legacy range), so nothing can stay orphaned.
    fn chunk_keys_of(account: &str, layout: StoredLayout) -> Vec<String> {
        match layout {
            StoredLayout::Empty | StoredLayout::Inline => Vec::new(),
            StoredLayout::LegacyChunks(count) => (1..=count)
                .map(|index| legacy_chunk_key(account, index))
                .collect(),
            StoredLayout::SlotChunks(slot, count) => (1..=count)
                .map(|index| slot_chunk_key(account, slot, index))
                .collect(),
            StoredLayout::Corrupt => {
                let mut keys: Vec<String> = (1..=MAX_CHUNKS)
                    .map(|index| legacy_chunk_key(account, index))
                    .collect();
                for slot in [ChunkSlot::A, ChunkSlot::B] {
                    keys.extend((1..=MAX_CHUNKS).map(|index| slot_chunk_key(account, slot, index)));
                }
                keys
            }
        }
    }

    /// Deletes `keys` best-effort, returning the first error after attempting all of them.
    fn delete_all(&self, keys: &[String]) -> Result<(), AuthSessionError> {
        let mut first_err: Option<AuthSessionError> = None;
        for key in keys {
            if let Err(err) = self.backend.delete(&self.service, key) {
                first_err.get_or_insert(err);
            }
        }
        first_err.map_or(Ok(()), Err)
    }

    pub fn set(&self, profile_id: &str, value: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
        if value.len() > MAX_PAYLOAD_BYTES {
            return Err(AuthSessionError::PayloadTooLarge);
        }

        let existing = self.backend.get(&self.service, &account)?;
        let previous = parse_layout(existing.as_deref());
        if previous == StoredLayout::Corrupt {
            // The old session is unreadable already, so sweep its orphaned chunks first; a
            // failure here aborts before anything new is written.
            self.delete_all(&Self::chunk_keys_of(&account, previous))?;
        }

        let needs_chunking =
            value.len() > MAX_CHUNK_BYTES || value.starts_with(CHUNK_MANIFEST_PREFIX);
        if needs_chunking {
            // Write the new generation into the slot the live manifest does not use, flip the
            // manifest last, and only then delete the previous generation.
            let slot = match previous {
                StoredLayout::SlotChunks(slot, _) => slot.other(),
                _ => ChunkSlot::A,
            };
            let chunks = split_chunks(value, MAX_CHUNK_BYTES);
            let written_keys: Vec<String> = (1..=chunks.len())
                .map(|index| slot_chunk_key(&account, slot, index))
                .collect();
            let manifest = format!(
                "{CHUNK_MANIFEST_V2_PREFIX}{}:{}",
                slot.as_str(),
                chunks.len()
            );
            let write_result = chunks
                .iter()
                .zip(&written_keys)
                .try_for_each(|(chunk, key)| self.backend.set(&self.service, key, chunk))
                .and_then(|()| self.backend.set(&self.service, &account, &manifest));
            if let Err(err) = write_result {
                // The previous manifest still points at the previous generation, which was not
                // touched. Drop the partial new generation best-effort.
                let _ = self.delete_all(&written_keys);
                return Err(err);
            }
        } else {
            self.backend.set(&self.service, &account, value)?;
        }

        // The new session is live. Remove whatever the previous layout owned that the new layout
        // does not reuse; a failure here is reported but never loses the new session.
        let stale = if previous == StoredLayout::Corrupt {
            // Already swept above; sweeping again would delete the generation just written.
            Vec::new()
        } else {
            Self::chunk_keys_of(&account, previous)
        };
        self.delete_all(&stale)
    }

    pub fn clear(&self, profile_id: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
        let existing = self.backend.get(&self.service, &account)?;
        let layout = parse_layout(existing.as_deref());

        // Chunks first, base slot last: if any chunk deletion fails, the manifest stays so a
        // retry still knows what to remove.
        self.delete_all(&Self::chunk_keys_of(&account, layout))?;
        self.backend.delete(&self.service, &account)
    }
}

/// Reads the serialized auth session payload for one server profile from OS secure storage.
/// Returns `null` when no session is stored for `profile_id`.
#[tauri::command]
#[specta::specta]
pub async fn auth_session_get(
    store: State<'_, AuthSessionStore>,
    profile_id: String,
) -> Result<Option<String>, String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.get(&profile_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Writes the serialized auth session payload for one server profile to OS secure storage.
#[tauri::command]
#[specta::specta]
pub async fn auth_session_set(
    store: State<'_, AuthSessionStore>,
    profile_id: String,
    value: String,
) -> Result<(), String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.set(&profile_id, &value))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Removes the stored auth session payload for one server profile. Clearing an absent profile is a
/// no-op and never affects other profiles.
#[tauri::command]
#[specta::specta]
pub async fn auth_session_clear(
    store: State<'_, AuthSessionStore>,
    profile_id: String,
) -> Result<(), String> {
    let store = store.inner().clone();
    tauri::async_runtime::spawn_blocking(move || store.clear(&profile_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;
    use std::sync::Mutex;

    use super::*;

    #[derive(Default)]
    struct MemorySecretBackend {
        entries: Mutex<HashMap<(String, String), String>>,
        max_entry_utf8_bytes: Option<usize>,
        max_entry_utf16_bytes: Option<usize>,
        /// Account keys whose `set` fails, simulating a keychain write error mid-sequence.
        failing_set_accounts: Mutex<Vec<String>>,
    }

    impl MemorySecretBackend {
        fn fail_set_on(&self, account: &str) {
            self.failing_set_accounts
                .lock()
                .unwrap()
                .push(account.to_string());
        }

        fn stop_failing(&self) {
            self.failing_set_accounts.lock().unwrap().clear();
        }

        fn insert_raw(&self, account: &str, value: &str) {
            self.entries.lock().unwrap().insert(
                (SERVICE_NAME.to_string(), account.to_string()),
                value.to_string(),
            );
        }

        fn with_entry_limits(max_utf8_bytes: usize, max_utf16_bytes: usize) -> Self {
            Self {
                entries: Mutex::new(HashMap::new()),
                max_entry_utf8_bytes: Some(max_utf8_bytes),
                max_entry_utf16_bytes: Some(max_utf16_bytes),
                failing_set_accounts: Mutex::new(Vec::new()),
            }
        }

        fn snapshot(&self) -> HashMap<(String, String), String> {
            self.entries.lock().unwrap().clone()
        }
    }

    impl SecretBackend for MemorySecretBackend {
        fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError> {
            Ok(self
                .entries
                .lock()
                .unwrap()
                .get(&(service.to_string(), account.to_string()))
                .cloned())
        }

        fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError> {
            if self
                .failing_set_accounts
                .lock()
                .unwrap()
                .iter()
                .any(|failing| failing == account)
            {
                return Err(AuthSessionError::Backend(format!(
                    "injected write failure for {account}"
                )));
            }
            if let Some(limit) = self.max_entry_utf8_bytes {
                if value.len() > limit {
                    return Err(AuthSessionError::Backend(format!(
                        "entry exceeds {limit}-byte UTF-8 limit ({} bytes)",
                        value.len()
                    )));
                }
            }
            if let Some(limit) = self.max_entry_utf16_bytes {
                let utf16_bytes = value.encode_utf16().count() * 2;
                if utf16_bytes > limit {
                    return Err(AuthSessionError::Backend(format!(
                        "entry exceeds {limit}-byte UTF-16 limit ({utf16_bytes} bytes)"
                    )));
                }
            }
            self.entries.lock().unwrap().insert(
                (service.to_string(), account.to_string()),
                value.to_string(),
            );
            Ok(())
        }

        fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError> {
            self.entries
                .lock()
                .unwrap()
                .remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    fn memory_store() -> (AuthSessionStore, Arc<MemorySecretBackend>) {
        let backend = Arc::new(MemorySecretBackend::default());
        let store = AuthSessionStore::with_backend(SERVICE_NAME, backend.clone());
        (store, backend)
    }

    fn windows_capped_store() -> (AuthSessionStore, Arc<MemorySecretBackend>) {
        // Enforces both a 1,024-byte per-entry UTF-8 cap and Windows Credential Manager's
        // 2,560-byte UTF-16 credential blob limit.
        let backend = Arc::new(MemorySecretBackend::with_entry_limits(1024, 2560));
        let store = AuthSessionStore::with_backend(SERVICE_NAME, backend.clone());
        (store, backend)
    }

    #[test]
    fn two_profiles_read_write_and_clear_independently() {
        let (store, backend) = memory_store();
        let session_a = r#"{"rumik-auth-profile-a_cookie":"{\"tok\":\"alpha\"}"}"#;
        let session_b = r#"{"rumik-auth-profile-b_cookie":"{\"tok\":\"beta\"}"}"#;

        assert_eq!(store.get("profile-a").unwrap(), None);
        assert_eq!(store.get("profile-b").unwrap(), None);

        store.set("profile-a", session_a).unwrap();
        store.set("profile-b", session_b).unwrap();

        assert_eq!(store.get("profile-a").unwrap().as_deref(), Some(session_a));
        assert_eq!(store.get("profile-b").unwrap().as_deref(), Some(session_b));

        // Verify entries are keyed under `dev.rumik.workspace` / `rumik.auth.<profileId>`.
        let entries = backend.snapshot();
        assert_eq!(
            entries
                .get(&(SERVICE_NAME.to_string(), "rumik.auth.profile-a".to_string()))
                .map(String::as_str),
            Some(session_a)
        );
        assert_eq!(
            entries
                .get(&(SERVICE_NAME.to_string(), "rumik.auth.profile-b".to_string()))
                .map(String::as_str),
            Some(session_b)
        );

        // Overwriting profile-b leaves profile-a untouched.
        let session_b2 = r#"{"rumik-auth-profile-b_cookie":"{\"tok\":\"beta-2\"}"}"#;
        store.set("profile-b", session_b2).unwrap();
        assert_eq!(store.get("profile-a").unwrap().as_deref(), Some(session_a));
        assert_eq!(store.get("profile-b").unwrap().as_deref(), Some(session_b2));

        // Clearing profile-b removes only profile-b; profile-a stays intact.
        store.clear("profile-b").unwrap();
        assert_eq!(store.get("profile-b").unwrap(), None);
        assert_eq!(store.get("profile-a").unwrap().as_deref(), Some(session_a));

        // Clearing profile-a empties the remaining slot.
        store.clear("profile-a").unwrap();
        assert_eq!(store.get("profile-a").unwrap(), None);
        assert!(backend.snapshot().is_empty());
    }

    #[test]
    fn clearing_an_absent_profile_is_a_noop() {
        let (store, _) = memory_store();
        assert!(store.clear("never-existed").is_ok());
    }

    #[test]
    fn rejects_invalid_and_uppercase_profile_ids() {
        let (store, _) = memory_store();
        for bad in [
            "",
            ".",
            "..",
            "ProfileA",
            "profileA",
            "DEFAULT",
            "Server-1",
            "a/b",
            "a\\b",
            "a b",
            "profile:1",
            "profile\n1",
            &"x".repeat(MAX_PROFILE_ID_LEN + 1),
        ] {
            assert!(
                matches!(store.get(bad), Err(AuthSessionError::InvalidProfileId(_))),
                "expected InvalidProfileId for {bad:?}"
            );
            assert!(
                matches!(
                    store.set(bad, "{}"),
                    Err(AuthSessionError::InvalidProfileId(_))
                ),
                "expected InvalidProfileId on set for {bad:?}"
            );
            assert!(
                matches!(store.clear(bad), Err(AuthSessionError::InvalidProfileId(_))),
                "expected InvalidProfileId on clear for {bad:?}"
            );
        }
    }

    #[test]
    fn rejects_payload_above_the_size_cap_without_clobbering_existing_value() {
        let (store, _) = memory_store();
        store.set("profile-a", r#"{"ok":true}"#).unwrap();

        let too_big = "x".repeat(MAX_PAYLOAD_BYTES + 1);
        assert_eq!(
            store.set("profile-a", &too_big),
            Err(AuthSessionError::PayloadTooLarge)
        );
        assert_eq!(
            store.get("profile-a").unwrap().as_deref(),
            Some(r#"{"ok":true}"#)
        );
    }

    #[test]
    fn chunks_realistic_4kib_better_auth_payload_under_windows_entry_limit_and_cleans_up() {
        let (store, backend) = windows_capped_store();

        // Simulate a ~4 KiB multi-cookie Better Auth cross-domain payload (nested JSON with
        // session_token, signed session_data, and Convex JWT cookie).
        let session_token = "tok_".to_string() + &"a".repeat(900);
        let session_data =
            "eyJ1c2VyIjp7Im5hbWUiOiJDcmlzdGnDoW4ifX0.".to_string() + &"b".repeat(1600);
        let convex_jwt = "eyJhbGciOiJSUzI1NiJ9.".to_string() + &"c".repeat(1600);
        let large_payload = format!(
            r#"{{"rumik-auth-default_cookie":"{{\"better-auth.session_token\":{{\"value\":\"{session_token}\",\"expires\":null}},\"better-auth.convex_jwt\":{{\"value\":\"{convex_jwt}\",\"expires\":null}}}}","rumik-auth-default_session_data":"{session_data}"}}"#
        );
        assert!(large_payload.len() > 4096, "expected >4 KiB payload");

        let other_payload = "z".repeat(2500);
        store.set("default", &large_payload).unwrap();
        store.set("server-b", &other_payload).unwrap();

        // Round-trip returns exact payload; every entry in the backend stayed under the cap.
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(large_payload.as_str())
        );
        assert_eq!(
            store.get("server-b").unwrap().as_deref(),
            Some(other_payload.as_str())
        );

        let after_large = backend.snapshot();
        assert_eq!(
            after_large
                .get(&(SERVICE_NAME.to_string(), "rumik.auth.default".to_string()))
                .map(String::as_str),
            Some("__rumik_chunked_v2__:a:5")
        );
        assert!(after_large.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:a:5".to_string()
        )));

        // Overwriting with a smaller chunked payload (2 chunks) moves to slot b and deletes slot a.
        let medium_payload = "m".repeat(1500);
        store.set("default", &medium_payload).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(medium_payload.as_str())
        );
        let after_medium = backend.snapshot();
        assert!(!after_medium.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:a:1".to_string()
        )));
        assert!(!after_medium.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:a:5".to_string()
        )));
        assert!(after_medium.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:b:2".to_string()
        )));

        // Overwriting with an inline payload deletes all remaining slot b chunks.
        let small_payload = r#"{"rumik-auth-default_cookie":"{}"}"#;
        store.set("default", small_payload).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(small_payload)
        );
        let after_small = backend.snapshot();
        assert!(!after_small.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:b:1".to_string()
        )));
        assert!(!after_small.contains_key(&(
            SERVICE_NAME.to_string(),
            "rumik.auth.default:b:2".to_string()
        )));

        // Write large payload again, then clear("default") removes every default chunk and keeps
        // server-b's chunked session completely intact.
        store.set("default", &large_payload).unwrap();
        store.clear("default").unwrap();
        assert_eq!(store.get("default").unwrap(), None);
        assert_eq!(
            store.get("server-b").unwrap().as_deref(),
            Some(other_payload.as_str())
        );
        let after_clear_default = backend.snapshot();
        for key in after_clear_default.keys() {
            assert!(
                !key.1.starts_with("rumik.auth.default"),
                "found leftover key after clear: {}",
                key.1
            );
        }

        // Clearing server-b leaves the backend completely empty.
        store.clear("server-b").unwrap();
        assert!(backend.snapshot().is_empty());
    }

    #[test]
    fn chunks_multibyte_utf8_and_manifest_prefix_payloads_safely() {
        let (store, _) = windows_capped_store();

        // Straddle the 1,000-byte boundary with 4-byte UTF-8 characters.
        let utf8_payload = format!("{}{}", "a".repeat(998), "🔐".repeat(100));
        store.set("profile.utf8", &utf8_payload).unwrap();
        assert_eq!(
            store.get("profile.utf8").unwrap().as_deref(),
            Some(utf8_payload.as_str())
        );

        // A literal value beginning with the manifest sentinel still round-trips verbatim.
        let tricky_payload = "__rumik_chunked_v1__:999";
        store.set("profile.utf8", tricky_payload).unwrap();
        assert_eq!(
            store.get("profile.utf8").unwrap().as_deref(),
            Some(tricky_payload)
        );
    }

    #[test]
    fn returns_error_when_a_chunk_is_missing() {
        let (store, backend) = windows_capped_store();
        let payload = "x".repeat(2500);
        store.set("default", &payload).unwrap();

        // Simulate external tampering / missing chunk.
        backend
            .delete(SERVICE_NAME, "rumik.auth.default:a:2")
            .unwrap();

        assert!(matches!(
            store.get("default"),
            Err(AuthSessionError::Backend(_))
        ));
    }

    fn has_key(backend: &MemorySecretBackend, account: &str) -> bool {
        backend
            .snapshot()
            .contains_key(&(SERVICE_NAME.to_string(), account.to_string()))
    }

    #[test]
    fn a_failed_chunk_write_keeps_the_previous_session_readable() {
        let (store, backend) = windows_capped_store();
        let previous = "p".repeat(2500);
        store.set("default", &previous).unwrap();
        let before = backend.snapshot();

        // The next generation lands in slot b; fail its second chunk mid-write.
        backend.fail_set_on("rumik.auth.default:b:2");
        let next = "n".repeat(3500);
        assert!(store.set("default", &next).is_err());

        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(previous.as_str())
        );
        // The partial new generation is rolled back: the keychain is exactly as before.
        assert_eq!(backend.snapshot(), before);

        // Once the backend recovers, the same overwrite succeeds and removes the old generation.
        backend.stop_failing();
        store.set("default", &next).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(next.as_str())
        );
        assert!(!has_key(&backend, "rumik.auth.default:a:1"));
    }

    #[test]
    fn a_failed_manifest_write_keeps_the_previous_session_readable() {
        let (store, backend) = windows_capped_store();
        let previous = "p".repeat(2500);
        store.set("default", &previous).unwrap();
        let before = backend.snapshot();

        backend.fail_set_on("rumik.auth.default");
        assert!(store.set("default", &"n".repeat(2500)).is_err());

        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(previous.as_str())
        );
        assert_eq!(backend.snapshot(), before);
    }

    #[test]
    fn upgrades_a_legacy_v1_chunked_session_and_deletes_its_chunks() {
        let (store, backend) = windows_capped_store();
        backend.insert_raw("rumik.auth.default", "__rumik_chunked_v1__:2");
        backend.insert_raw("rumik.auth.default:1", "legacy-");
        backend.insert_raw("rumik.auth.default:2", "session");
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some("legacy-session")
        );

        let next = "n".repeat(2500);
        store.set("default", &next).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(next.as_str())
        );
        assert!(!has_key(&backend, "rumik.auth.default:1"));
        assert!(!has_key(&backend, "rumik.auth.default:2"));
    }

    #[test]
    fn clear_sweeps_orphaned_chunks_behind_a_corrupt_manifest() {
        let (store, backend) = windows_capped_store();
        let other = "o".repeat(1500);
        store.set("server-b", &other).unwrap();
        backend.insert_raw("rumik.auth.default", "__rumik_chunked_v2__:zz:oops");
        backend.insert_raw("rumik.auth.default:a:1", "live-session-a");
        backend.insert_raw("rumik.auth.default:b:3", "live-session-b");
        backend.insert_raw("rumik.auth.default:2", "live-session-legacy");

        assert!(matches!(
            store.get("default"),
            Err(AuthSessionError::Backend(_))
        ));
        store.clear("default").unwrap();

        for key in backend.snapshot().keys() {
            assert!(
                !key.1.starts_with("rumik.auth.default"),
                "found leftover key after clear: {}",
                key.1
            );
        }
        assert_eq!(
            store.get("server-b").unwrap().as_deref(),
            Some(other.as_str())
        );
    }

    #[test]
    fn set_recovers_from_a_corrupt_manifest_without_leaving_orphans() {
        let (store, backend) = windows_capped_store();
        backend.insert_raw("rumik.auth.default", "__rumik_chunked_v1__:0");
        backend.insert_raw("rumik.auth.default:1", "live-session-legacy");
        backend.insert_raw("rumik.auth.default:b:1", "live-session-b");

        let next = "n".repeat(1500);
        store.set("default", &next).unwrap();

        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(next.as_str())
        );
        assert!(!has_key(&backend, "rumik.auth.default:1"));
        assert!(!has_key(&backend, "rumik.auth.default:b:1"));
        assert!(has_key(&backend, "rumik.auth.default:a:1"));
        assert!(has_key(&backend, "rumik.auth.default:a:2"));
    }

    #[test]
    fn clear_keeps_the_manifest_when_a_chunk_cannot_be_deleted() {
        // Chunks go first, the manifest last, so a retry still knows what to remove.
        struct FailingDelete(MemorySecretBackend);
        impl SecretBackend for FailingDelete {
            fn get(&self, s: &str, a: &str) -> Result<Option<String>, AuthSessionError> {
                self.0.get(s, a)
            }
            fn set(&self, s: &str, a: &str, v: &str) -> Result<(), AuthSessionError> {
                self.0.set(s, a, v)
            }
            fn delete(&self, s: &str, a: &str) -> Result<(), AuthSessionError> {
                if a.ends_with(":a:2") {
                    return Err(AuthSessionError::Backend("injected delete failure".into()));
                }
                self.0.delete(s, a)
            }
        }
        let backend = Arc::new(FailingDelete(MemorySecretBackend::default()));
        let store = AuthSessionStore::with_backend(SERVICE_NAME, backend.clone());
        store.set("default", &"x".repeat(1500)).unwrap();

        assert!(store.clear("default").is_err());
        assert!(has_key(&backend.0, "rumik.auth.default"));
        assert!(has_key(&backend.0, "rumik.auth.default:a:2"));
    }

    #[test]
    fn dev_file_backend_round_trips_a_chunked_session_through_a_private_file() {
        let dir = std::env::temp_dir().join(format!("rumik-dev-auth-{}", uuid::Uuid::new_v4()));
        let path = dir.join("auth-sessions.dev.json");
        let store = AuthSessionStore::with_backend(
            SERVICE_NAME,
            Arc::new(DevFileBackend::new(path.clone())),
        );
        assert_eq!(store.get("default").unwrap(), None);

        let session = "s".repeat(2500);
        store.set("default", &session).unwrap();
        store.set("work", "w").unwrap();

        // A new backend over the same file sees the sessions: they survive a restart.
        let reopened = AuthSessionStore::with_backend(
            SERVICE_NAME,
            Arc::new(DevFileBackend::new(path.clone())),
        );
        assert_eq!(
            reopened.get("default").unwrap().as_deref(),
            Some(session.as_str())
        );
        assert_eq!(reopened.get("work").unwrap().as_deref(), Some("w"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }

        reopened.clear("default").unwrap();
        assert_eq!(store.get("default").unwrap(), None);
        assert_eq!(store.get("work").unwrap().as_deref(), Some("w"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn dev_file_backend_moves_an_unreadable_file_aside_and_starts_empty() {
        let dir = std::env::temp_dir().join(format!("rumik-dev-auth-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("auth-sessions.dev.json");
        std::fs::write(&path, "not json").unwrap();
        let store = AuthSessionStore::with_backend(
            SERVICE_NAME,
            Arc::new(DevFileBackend::new(path.clone())),
        );

        assert_eq!(store.get("default").unwrap(), None);
        assert_eq!(
            std::fs::read_to_string(dir.join("auth-sessions.dev.json.bad")).unwrap(),
            "not json"
        );
        store.set("default", "fresh").unwrap();
        assert_eq!(store.get("default").unwrap().as_deref(), Some("fresh"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
