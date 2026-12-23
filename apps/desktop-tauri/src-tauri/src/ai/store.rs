//! Persistence of the provider list (`ai-providers.json`, no secrets) and of the API keys (the OS
//! keychain, through the same [`SecretBackend`] the auth sessions use). Nothing here returns a key
//! to a command: [`AiKeyStore::get`] is for the streaming service only.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

use super::error::AiError;
use super::provider::{validate, ProviderConfig, MAX_PROVIDERS};
use crate::auth_session::SecretBackend;

const KEY_SERVICE_PREFIX: &str = "rumik.ai.";
const KEY_ACCOUNT: &str = "api-key";
const MAX_KEY_LEN: usize = 512;
const MIN_KEY_LEN: usize = 8;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct ProvidersFile {
    #[serde(default)]
    providers: Vec<ProviderConfig>,
    /// Providers whose keychain item holds a key that is not theirs and could not be deleted. The
    /// item is never read for them until the member types a key.
    #[serde(default, rename = "unboundKeys", skip_serializing_if = "Vec::is_empty")]
    unbound_keys: Vec<String>,
}

/// The configured providers, cached in memory and written through to `ai-providers.json`.
pub struct ProviderStore {
    path: PathBuf,
    cache: Mutex<ProvidersFile>,
}

impl ProviderStore {
    /// Reads the file. A file that does not parse is moved to `.bad` and read as empty; an entry that
    /// fails validation (a hand edit: an `http` address, a bad id) is dropped, so nothing the
    /// policy refuses can ever be used.
    pub fn load(path: PathBuf) -> Self {
        let file = read_providers(&path);
        Self {
            path,
            cache: Mutex::new(file),
        }
    }

    pub fn list(&self) -> Vec<ProviderConfig> {
        let cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.providers.clone()
    }

    pub fn get(&self, id: &str) -> Option<ProviderConfig> {
        self.list().into_iter().find(|p| p.id == id)
    }

    /// Whether the keychain item under this id must not be read.
    pub fn is_key_unbound(&self, id: &str) -> bool {
        let cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.unbound_keys.iter().any(|unbound| unbound == id)
    }

    /// The keychain item under this id is the provider's again (a key was typed or it was deleted).
    pub fn bind_key(&self, id: &str) -> Result<(), AiError> {
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        if !cache.unbound_keys.iter().any(|unbound| unbound == id) {
            return Ok(());
        }
        let mut next = cache.clone();
        next.unbound_keys.retain(|unbound| unbound != id);
        self.commit(&mut cache, next)
    }

    /// Adds or replaces a provider by id, recording in the same write whether its keychain item is
    /// unbound. Returns the normalised configuration and the one it replaced.
    pub fn upsert(
        &self,
        config: &ProviderConfig,
        key_unbound: bool,
    ) -> Result<(ProviderConfig, Option<ProviderConfig>), AiError> {
        let config = validate(config)?;
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        let previous = cache.providers.iter().find(|p| p.id == config.id).cloned();
        let mut providers: Vec<ProviderConfig> = cache
            .providers
            .iter()
            .map(|p| {
                if p.id == config.id {
                    config.clone()
                } else {
                    p.clone()
                }
            })
            .collect();
        if previous.is_none() {
            if providers.len() >= MAX_PROVIDERS {
                return Err(AiError::InvalidProvider(format!(
                    "At most {MAX_PROVIDERS} providers can be configured."
                )));
            }
            providers.push(config.clone());
        }
        let mut unbound_keys = cache.unbound_keys.clone();
        unbound_keys.retain(|unbound| *unbound != config.id);
        if key_unbound {
            unbound_keys.push(config.id.clone());
        }
        self.commit(
            &mut cache,
            ProvidersFile {
                providers,
                unbound_keys,
            },
        )?;
        Ok((config, previous))
    }

    /// Removes a provider. Returns it, or `None` when there was none.
    pub fn remove(&self, id: &str) -> Result<Option<ProviderConfig>, AiError> {
        let mut cache = self.cache.lock().unwrap_or_else(|e| e.into_inner());
        let Some(position) = cache.providers.iter().position(|p| p.id == id) else {
            return Ok(None);
        };
        let mut next = cache.clone();
        let removed = next.providers.remove(position);
        next.unbound_keys.retain(|unbound| unbound != id);
        self.commit(&mut cache, next)?;
        Ok(Some(removed))
    }

    /// The cache changes only after the file was written.
    fn commit(&self, cache: &mut ProvidersFile, next: ProvidersFile) -> Result<(), AiError> {
        write_providers(&self.path, &next).map_err(|e| AiError::Storage(e.to_string()))?;
        *cache = next;
        Ok(())
    }
}

fn read_providers(path: &Path) -> ProvidersFile {
    let text = match std::fs::read_to_string(path) {
        Ok(text) => text,
        Err(_) => return ProvidersFile::default(),
    };
    match serde_json::from_str::<ProvidersFile>(&text) {
        Ok(file) => {
            let mut kept: Vec<ProviderConfig> = Vec::new();
            for entry in file.providers {
                match validate(&entry) {
                    Ok(valid) if !kept.iter().any(|p| p.id == valid.id) => kept.push(valid),
                    Ok(_) => {}
                    Err(error) => eprintln!("ignored the AI provider \"{}\": {error}", entry.id),
                }
                if kept.len() >= MAX_PROVIDERS {
                    break;
                }
            }
            ProvidersFile {
                providers: kept,
                unbound_keys: file.unbound_keys,
            }
        }
        Err(parse) => {
            let aside = path.with_extension("json.bad");
            if std::fs::rename(path, &aside).is_ok() {
                eprintln!(
                    "the AI provider file could not be read ({parse}); moved it to {}",
                    aside.display()
                );
            }
            ProvidersFile::default()
        }
    }
}

/// Write to a temporary file, flush it to disk, rename it over the target, then flush the folder, so a
/// crash leaves the old file or the new one, never half of one.
fn write_providers(path: &Path, contents: &ProvidersFile) -> std::io::Result<()> {
    use std::io::Write;
    let dir = path.parent().unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(dir)?;
    let text = serde_json::to_string_pretty(contents).map_err(std::io::Error::other)?;
    let tmp = path.with_extension("json.tmp");
    {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(text.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    #[cfg(unix)]
    std::fs::File::open(dir)?.sync_all()?;
    Ok(())
}

/// API keys, one keychain item per provider: service `rumik.ai.<providerId>`, account `api-key`.
#[derive(Clone)]
pub struct AiKeyStore {
    backend: Arc<dyn SecretBackend>,
}

impl AiKeyStore {
    #[cfg_attr(debug_assertions, allow(dead_code))]
    pub fn os_keyring() -> Self {
        Self::with_backend(Arc::new(crate::auth_session::KeyringBackend))
    }

    /// Debug builds only: keys in a user-only JSON file, as the auth sessions are (a macOS keychain
    /// item is bound to the signature of the binary that wrote it, and each dev rebuild is new).
    #[cfg(debug_assertions)]
    pub fn dev_file(path: PathBuf) -> Self {
        Self::with_backend(Arc::new(crate::auth_session::DevFileBackend::new(path)))
    }

    pub fn with_backend(backend: Arc<dyn SecretBackend>) -> Self {
        Self { backend }
    }

    fn service(provider_id: &str) -> String {
        format!("{KEY_SERVICE_PREFIX}{provider_id}")
    }

    /// The key as typed: visible ASCII, no spaces, so it is safe in a header and cannot smuggle a
    /// second header line.
    fn check(key: &str) -> Result<&str, AiError> {
        let key = key.trim();
        if key.len() < MIN_KEY_LEN || key.len() > MAX_KEY_LEN {
            return Err(AiError::InvalidKey(format!(
                "An API key has {MIN_KEY_LEN} to {MAX_KEY_LEN} characters."
            )));
        }
        if !key.bytes().all(|b| (0x21..=0x7e).contains(&b)) {
            return Err(AiError::InvalidKey(
                "An API key has no spaces, line breaks or non-ASCII characters.".to_string(),
            ));
        }
        Ok(key)
    }

    pub fn set(&self, provider_id: &str, key: &str) -> Result<(), AiError> {
        let key = Self::check(key)?;
        self.backend
            .set(&Self::service(provider_id), KEY_ACCOUNT, key)
            .map_err(|e| AiError::Keychain(e.to_string()))
    }

    pub fn delete(&self, provider_id: &str) -> Result<(), AiError> {
        self.backend
            .delete(&Self::service(provider_id), KEY_ACCOUNT)
            .map_err(|e| AiError::Keychain(e.to_string()))
    }

    pub fn has(&self, provider_id: &str) -> Result<bool, AiError> {
        Ok(self.get(provider_id)?.is_some())
    }

    /// For the streaming service, which puts it in a request header. No command calls this.
    pub(super) fn get(&self, provider_id: &str) -> Result<Option<String>, AiError> {
        self.backend
            .get(&Self::service(provider_id), KEY_ACCOUNT)
            .map_err(|e| AiError::Keychain(e.to_string()))
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use crate::ai::provider::ProviderKind;
    use crate::auth_session::AuthSessionError;
    use std::collections::BTreeMap;

    /// A keychain in memory.
    #[derive(Default)]
    pub struct MemoryBackend {
        items: Mutex<BTreeMap<(String, String), String>>,
    }

    impl SecretBackend for MemoryBackend {
        fn get(&self, service: &str, account: &str) -> Result<Option<String>, AuthSessionError> {
            Ok(self
                .items
                .lock()
                .unwrap()
                .get(&(service.to_string(), account.to_string()))
                .cloned())
        }
        fn set(&self, service: &str, account: &str, value: &str) -> Result<(), AuthSessionError> {
            self.items.lock().unwrap().insert(
                (service.to_string(), account.to_string()),
                value.to_string(),
            );
            Ok(())
        }
        fn delete(&self, service: &str, account: &str) -> Result<(), AuthSessionError> {
            self.items
                .lock()
                .unwrap()
                .remove(&(service.to_string(), account.to_string()));
            Ok(())
        }
    }

    pub fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("rumik-ai-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    pub fn config(id: &str, base_url: &str) -> ProviderConfig {
        ProviderConfig {
            id: id.to_string(),
            kind: ProviderKind::Openai,
            label: "Mine".to_string(),
            base_url: base_url.to_string(),
            model: "m1".to_string(),
        }
    }

    #[test]
    fn providers_round_trip_through_the_file() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("ai-providers.json");
        let store = ProviderStore::load(path.clone());
        store
            .upsert(&config("one", "https://a.example/v1"), false)
            .unwrap();
        store
            .upsert(&config("two", "https://b.example/v1"), false)
            .unwrap();
        let again = ProviderStore::load(path);
        assert_eq!(again.list().len(), 2);
        assert_eq!(again.get("two").unwrap().base_url, "https://b.example/v1");
        // The file holds no key field at all.
        let text = std::fs::read_to_string(dir.join("ai-providers.json")).unwrap();
        assert!(!text.to_lowercase().contains("apikey") && !text.contains("api-key"));
    }

    #[test]
    fn a_hand_edited_entry_the_policy_refuses_is_dropped_on_load() {
        let dir = temp_dir("hand-edit");
        let path = dir.join("ai-providers.json");
        std::fs::write(
            &path,
            r#"{"providers":[
              {"id":"bad","kind":"openai","label":"x","baseUrl":"http://evil.example","model":"m"},
              {"id":"good","kind":"openai","label":"x","baseUrl":"https://ok.example","model":"m"},
              {"id":"good","kind":"openai","label":"dup","baseUrl":"https://ok2.example","model":"m"}
            ]}"#,
        )
        .unwrap();
        let store = ProviderStore::load(path);
        let ids: Vec<String> = store.list().into_iter().map(|p| p.id).collect();
        assert_eq!(ids, vec!["good".to_string()]);
    }

    #[test]
    fn a_corrupt_file_is_moved_aside_and_read_as_empty() {
        let dir = temp_dir("corrupt");
        let path = dir.join("ai-providers.json");
        std::fs::write(&path, "{ not json").unwrap();
        let store = ProviderStore::load(path.clone());
        assert!(store.list().is_empty());
        assert!(dir.join("ai-providers.json.bad").exists());
        assert!(!path.exists());
    }

    #[test]
    fn a_failed_write_leaves_the_cache_and_the_file_as_they_were() {
        let dir = temp_dir("failed-write");
        // The parent "directory" is a file, so the write cannot create it.
        let blocker = dir.join("blocker");
        std::fs::write(&blocker, "x").unwrap();
        let store = ProviderStore::load(blocker.join("ai-providers.json"));
        let error = store
            .upsert(&config("one", "https://a.example"), false)
            .unwrap_err();
        assert!(matches!(error, AiError::Storage(_)));
        assert!(store.list().is_empty());
        assert!(matches!(store.remove("one"), Ok(None)));
    }

    #[test]
    fn a_failed_temp_file_keeps_the_previous_file_and_the_cache() {
        let dir = temp_dir("failed-rename");
        let path = dir.join("ai-providers.json");
        let store = ProviderStore::load(path.clone());
        store
            .upsert(&config("one", "https://a.example"), false)
            .unwrap();
        // A directory where the temporary file goes: creating it fails, before the rename.
        std::fs::create_dir(path.with_extension("json.tmp")).unwrap();
        let error = store
            .upsert(&config("two", "https://b.example"), false)
            .unwrap_err();
        assert!(matches!(error, AiError::Storage(_)));
        assert_eq!(store.list().len(), 1);
        assert_eq!(ProviderStore::load(path).list().len(), 1);
    }

    #[test]
    fn the_list_is_capped() {
        let dir = temp_dir("cap");
        let store = ProviderStore::load(dir.join("ai-providers.json"));
        for n in 0..MAX_PROVIDERS {
            store
                .upsert(&config(&format!("p{n}"), "https://a.example"), false)
                .unwrap();
        }
        assert!(store
            .upsert(&config("extra", "https://a.example"), false)
            .is_err());
        // Replacing one still works at the cap.
        assert!(store
            .upsert(&config("p0", "https://c.example"), false)
            .is_ok());
    }

    #[test]
    fn keys_are_stored_per_provider_and_checked_before_storing() {
        let keys = AiKeyStore::with_backend(Arc::new(MemoryBackend::default()));
        assert!(!keys.has("one").unwrap());
        keys.set("one", "  sk-abcdef123456  ").unwrap();
        assert!(keys.has("one").unwrap());
        assert!(!keys.has("two").unwrap());
        assert_eq!(keys.get("one").unwrap().as_deref(), Some("sk-abcdef123456"));
        keys.delete("one").unwrap();
        assert!(!keys.has("one").unwrap());
        for bad in [
            "short",
            "has space inside",
            "line\nbreak-key",
            "ключ-ключ-ключ",
            &"k".repeat(513),
        ] {
            assert!(
                matches!(keys.set("one", bad), Err(AiError::InvalidKey(_))),
                "{bad:?}"
            );
        }
        assert!(!keys.has("one").unwrap());
    }

    #[test]
    fn the_keychain_item_name_follows_the_documented_shape() {
        let backend = Arc::new(MemoryBackend::default());
        let keys = AiKeyStore::with_backend(backend.clone());
        keys.set("anthropic-main", "sk-ant-123456789").unwrap();
        assert_eq!(
            backend
                .get("rumik.ai.anthropic-main", "api-key")
                .unwrap()
                .as_deref(),
            Some("sk-ant-123456789")
        );
    }
}
