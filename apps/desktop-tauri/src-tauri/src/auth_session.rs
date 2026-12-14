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
/// Prefix identifying a chunk manifest stored in the profile's base slot.
const CHUNK_MANIFEST_PREFIX: &str = "__rumik_chunked_v1__:";
/// Upper bound on valid chunk counts for a `MAX_PAYLOAD_BYTES` payload.
const MAX_CHUNKS: usize = 128;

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

/// Formats a chunk account key `rumik.auth.<profileId>:<index>`. Because `:` is rejected from
/// `profile_id`, chunk keys cannot collide with any other profile's base or chunk slots.
fn chunk_key(account: &str, index: usize) -> String {
    format!("{account}:{index}")
}

fn parse_chunk_manifest(raw: &str) -> Result<Option<usize>, AuthSessionError> {
    let Some(rest) = raw.strip_prefix(CHUNK_MANIFEST_PREFIX) else {
        return Ok(None);
    };
    let count: usize = rest.parse().map_err(|_| {
        AuthSessionError::Backend("corrupt chunked auth session manifest".to_string())
    })?;
    if count == 0 || count > MAX_CHUNKS {
        return Err(AuthSessionError::Backend(
            "corrupt chunked auth session manifest".to_string(),
        ));
    }
    Ok(Some(count))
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

/// Managed Tauri state for per-profile auth session persistence.
#[derive(Clone)]
pub struct AuthSessionStore {
    service: String,
    backend: Arc<dyn SecretBackend>,
}

impl AuthSessionStore {
    pub fn os_keyring() -> Self {
        Self::with_backend(SERVICE_NAME, Arc::new(KeyringBackend))
    }

    pub fn with_backend(service: impl Into<String>, backend: Arc<dyn SecretBackend>) -> Self {
        Self {
            service: service.into(),
            backend,
        }
    }

    pub fn get(&self, profile_id: &str) -> Result<Option<String>, AuthSessionError> {
        let account = account_key(profile_id)?;
        let Some(raw) = self.backend.get(&self.service, &account)? else {
            return Ok(None);
        };
        let Some(chunk_count) = parse_chunk_manifest(&raw)? else {
            return Ok(Some(raw));
        };

        let mut assembled = String::new();
        for index in 1..=chunk_count {
            let key = chunk_key(&account, index);
            let chunk = self.backend.get(&self.service, &key)?.ok_or_else(|| {
                AuthSessionError::Backend(format!(
                    "missing auth session chunk {index} of {chunk_count}"
                ))
            })?;
            if assembled.len().saturating_add(chunk.len()) > MAX_PAYLOAD_BYTES {
                return Err(AuthSessionError::PayloadTooLarge);
            }
            assembled.push_str(&chunk);
        }
        Ok(Some(assembled))
    }

    pub fn set(&self, profile_id: &str, value: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
        if value.len() > MAX_PAYLOAD_BYTES {
            return Err(AuthSessionError::PayloadTooLarge);
        }

        let previous_chunks = match self.backend.get(&self.service, &account)? {
            Some(existing) => parse_chunk_manifest(&existing).unwrap_or(None).unwrap_or(0),
            None => 0,
        };

        let needs_chunking =
            value.len() > MAX_CHUNK_BYTES || value.starts_with(CHUNK_MANIFEST_PREFIX);
        let new_chunks = if needs_chunking {
            let chunks = split_chunks(value, MAX_CHUNK_BYTES);
            for (idx, chunk) in chunks.iter().enumerate() {
                let key = chunk_key(&account, idx + 1);
                if let Err(err) = self.backend.set(&self.service, &key, chunk) {
                    // Best-effort cleanup of newly written chunks beyond the previous manifest.
                    for written in (previous_chunks + 1)..=idx {
                        let _ = self
                            .backend
                            .delete(&self.service, &chunk_key(&account, written));
                    }
                    return Err(err);
                }
            }
            let manifest = format!("{CHUNK_MANIFEST_PREFIX}{}", chunks.len());
            self.backend.set(&self.service, &account, &manifest)?;
            chunks.len()
        } else {
            self.backend.set(&self.service, &account, value)?;
            0
        };

        let mut cleanup_err: Option<AuthSessionError> = None;
        for index in (new_chunks + 1)..=previous_chunks {
            let key = chunk_key(&account, index);
            if let Err(err) = self.backend.delete(&self.service, &key) {
                cleanup_err.get_or_insert(err);
            }
        }
        if let Some(err) = cleanup_err {
            return Err(err);
        }
        Ok(())
    }

    pub fn clear(&self, profile_id: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
        let chunk_count = match self.backend.get(&self.service, &account)? {
            Some(existing) => parse_chunk_manifest(&existing).unwrap_or(None).unwrap_or(0),
            None => 0,
        };

        let mut first_err: Option<AuthSessionError> = None;
        for index in 1..=chunk_count {
            let key = chunk_key(&account, index);
            if let Err(err) = self.backend.delete(&self.service, &key) {
                first_err.get_or_insert(err);
            }
        }
        if let Err(err) = self.backend.delete(&self.service, &account) {
            first_err.get_or_insert(err);
        }
        if let Some(err) = first_err {
            return Err(err);
        }
        Ok(())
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
    }

    impl MemorySecretBackend {
        fn with_entry_limits(max_utf8_bytes: usize, max_utf16_bytes: usize) -> Self {
            Self {
                entries: Mutex::new(HashMap::new()),
                max_entry_utf8_bytes: Some(max_utf8_bytes),
                max_entry_utf16_bytes: Some(max_utf16_bytes),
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
            Some("__rumik_chunked_v1__:5")
        );
        assert!(after_large
            .contains_key(&(SERVICE_NAME.to_string(), "rumik.auth.default:5".to_string())));

        // Overwriting with a smaller chunked payload (2 chunks) deletes trailing chunks 3..=5.
        let medium_payload = "m".repeat(1500);
        store.set("default", &medium_payload).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(medium_payload.as_str())
        );
        let after_medium = backend.snapshot();
        assert!(!after_medium
            .contains_key(&(SERVICE_NAME.to_string(), "rumik.auth.default:3".to_string())));
        assert!(!after_medium
            .contains_key(&(SERVICE_NAME.to_string(), "rumik.auth.default:5".to_string())));

        // Overwriting with an inline payload deletes all remaining chunks 1..=2.
        let small_payload = r#"{"rumik-auth-default_cookie":"{}"}"#;
        store.set("default", small_payload).unwrap();
        assert_eq!(
            store.get("default").unwrap().as_deref(),
            Some(small_payload)
        );
        let after_small = backend.snapshot();
        assert!(!after_small
            .contains_key(&(SERVICE_NAME.to_string(), "rumik.auth.default:1".to_string())));
        assert!(!after_small
            .contains_key(&(SERVICE_NAME.to_string(), "rumik.auth.default:2".to_string())));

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
            .delete(SERVICE_NAME, "rumik.auth.default:2")
            .unwrap();

        assert!(matches!(
            store.get("default"),
            Err(AuthSessionError::Backend(_))
        ));
    }
}
