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
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(AuthSessionError::InvalidProfileId(
            "profile id may only contain ASCII letters, digits, '.', '_' and '-'".to_string(),
        ));
    }
    Ok(format!("{ACCOUNT_PREFIX}{profile_id}"))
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
        self.backend.get(&self.service, &account)
    }

    pub fn set(&self, profile_id: &str, value: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
        if value.len() > MAX_PAYLOAD_BYTES {
            return Err(AuthSessionError::PayloadTooLarge);
        }
        self.backend.set(&self.service, &account, value)
    }

    pub fn clear(&self, profile_id: &str) -> Result<(), AuthSessionError> {
        let account = account_key(profile_id)?;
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
    }

    impl MemorySecretBackend {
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

    #[test]
    fn two_profiles_read_write_and_clear_independently() {
        let (store, backend) = memory_store();
        let session_a = r#"{"rumik-auth-profileA_cookie":"{\"tok\":\"alpha\"}"}"#;
        let session_b = r#"{"rumik-auth-profileB_cookie":"{\"tok\":\"beta\"}"}"#;

        assert_eq!(store.get("profileA").unwrap(), None);
        assert_eq!(store.get("profileB").unwrap(), None);

        store.set("profileA", session_a).unwrap();
        store.set("profileB", session_b).unwrap();

        assert_eq!(store.get("profileA").unwrap().as_deref(), Some(session_a));
        assert_eq!(store.get("profileB").unwrap().as_deref(), Some(session_b));

        // Verify entries are keyed under `dev.rumik.workspace` / `rumik.auth.<profileId>`.
        let entries = backend.snapshot();
        assert_eq!(
            entries
                .get(&(SERVICE_NAME.to_string(), "rumik.auth.profileA".to_string()))
                .map(String::as_str),
            Some(session_a)
        );
        assert_eq!(
            entries
                .get(&(SERVICE_NAME.to_string(), "rumik.auth.profileB".to_string()))
                .map(String::as_str),
            Some(session_b)
        );

        // Overwriting profileB leaves profileA untouched.
        let session_b2 = r#"{"rumik-auth-profileB_cookie":"{\"tok\":\"beta-2\"}"}"#;
        store.set("profileB", session_b2).unwrap();
        assert_eq!(store.get("profileA").unwrap().as_deref(), Some(session_a));
        assert_eq!(store.get("profileB").unwrap().as_deref(), Some(session_b2));

        // Clearing profileB removes only profileB; profileA stays intact.
        store.clear("profileB").unwrap();
        assert_eq!(store.get("profileB").unwrap(), None);
        assert_eq!(store.get("profileA").unwrap().as_deref(), Some(session_a));

        // Clearing profileA empties the remaining slot.
        store.clear("profileA").unwrap();
        assert_eq!(store.get("profileA").unwrap(), None);
        assert!(backend.snapshot().is_empty());
    }

    #[test]
    fn clearing_an_absent_profile_is_a_noop() {
        let (store, _) = memory_store();
        assert!(store.clear("never-existed").is_ok());
    }

    #[test]
    fn rejects_invalid_profile_ids() {
        let (store, _) = memory_store();
        for bad in [
            "",
            ".",
            "..",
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
        store.set("profileA", r#"{"ok":true}"#).unwrap();

        let too_big = "x".repeat(MAX_PAYLOAD_BYTES + 1);
        assert_eq!(
            store.set("profileA", &too_big),
            Err(AuthSessionError::PayloadTooLarge)
        );
        assert_eq!(
            store.get("profileA").unwrap().as_deref(),
            Some(r#"{"ok":true}"#)
        );
    }
}
