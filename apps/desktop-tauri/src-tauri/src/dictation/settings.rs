//! The dictation settings: `dictation.json` in the app config directory.
//!
//! Dictation and saving audio are opt-in, so the defaults are `enabled = false` and
//! `saveAudio = false`, and no failure path may turn either on:
//!
//! - **A missing or corrupt file** falls back field by field to the defaults, never to "enabled".
//!   A field with the wrong type, an unknown retention string or an id that is not a plain slug
//!   falls back alone; the other fields are kept.
//! - **A write** goes to a temporary file that is flushed to disk, then renamed over the real
//!   one, then the directory entry is flushed too. A failed step leaves the previous file intact
//!   and the store keeps serving what is on disk.
//! - **A model id that is not a plain slug** (`[a-z0-9._-]`, no leading dot, no `..`; the rule of
//!   `SttPaths::model_dir`) refuses the whole patch, so a renderer cannot name another folder.

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use specta::Type;

use crate::stt::validate_model_id;

/// Why a patch that turns meeting mode on without consent is refused.
pub const MSG_CONSENT_FIRST: &str =
    "Meeting mode needs the participant consent first. Review it in Settings.";

/// The bundled catalog's speech model.
pub const DEFAULT_MODEL_ID: &str = "parakeet-tdt-0.6b-v3-int8";

/// How long saved dictation audio is kept before it is deleted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, Type)]
pub enum Retention {
    #[serde(rename = "7d")]
    Days7,
    #[default]
    #[serde(rename = "30d")]
    Days30,
    #[serde(rename = "90d")]
    Days90,
    #[serde(rename = "manual")]
    Manual,
}

impl Retention {
    /// Days a saved part is kept; `None` for `manual` (kept until the member deletes it).
    pub fn days(self) -> Option<u32> {
        match self {
            Self::Days7 => Some(7),
            Self::Days30 => Some(30),
            Self::Days90 => Some(90),
            Self::Manual => None,
        }
    }

    fn parse(text: &str) -> Option<Self> {
        match text {
            "7d" => Some(Self::Days7),
            "30d" => Some(Self::Days30),
            "90d" => Some(Self::Days90),
            "manual" => Some(Self::Manual),
            _ => None,
        }
    }
}

fn default_silence_auto_stop() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DictationSettings {
    /// Off until the member turns dictation on.
    pub enabled: bool,
    pub model_id: String,
    /// Keep a local Opus copy of the audio next to the note. Off by default.
    pub save_audio: bool,
    pub retention: Retention,
    /// Meeting mode (the microphone plus the system audio) is off until the member turns it on,
    /// and it can only be on after the participant consent was accepted.
    pub meeting_enabled: bool,
    /// The member accepted the participant-consent notice for capturing other people's voices.
    pub meeting_consent_accepted: bool,
    /// Stop and save automatically after prolonged silence (and after a long pause). On by default;
    /// saved settings without this field also read as on.
    #[serde(default = "default_silence_auto_stop")]
    pub silence_auto_stop: bool,
}

impl Default for DictationSettings {
    fn default() -> Self {
        Self {
            enabled: false,
            model_id: DEFAULT_MODEL_ID.to_string(),
            save_audio: false,
            retention: Retention::default(),
            meeting_enabled: false,
            meeting_consent_accepted: false,
            silence_auto_stop: default_silence_auto_stop(),
        }
    }
}

/// A partial update: a field left out keeps its value.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct DictationSettingsPatch {
    pub enabled: Option<bool>,
    pub model_id: Option<String>,
    pub save_audio: Option<bool>,
    pub retention: Option<Retention>,
    pub meeting_enabled: Option<bool>,
    pub meeting_consent_accepted: Option<bool>,
    pub silence_auto_stop: Option<bool>,
}

/// The file steps of a write, behind a trait so a test can fail one of them.
pub(crate) trait FileOps: Send + Sync {
    /// Creates `path` with `bytes` and flushes it to disk.
    fn write_synced(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()>;
    fn rename(&self, from: &Path, to: &Path) -> std::io::Result<()>;
    /// Flushes the directory entry, so the rename survives a power cut.
    fn sync_dir(&self, dir: &Path) -> std::io::Result<()>;
}

struct StdFileOps;

impl FileOps for StdFileOps {
    fn write_synced(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
        let mut file = std::fs::File::create(path)?;
        file.write_all(bytes)?;
        file.sync_all()
    }

    fn rename(&self, from: &Path, to: &Path) -> std::io::Result<()> {
        std::fs::rename(from, to)
    }

    #[cfg(unix)]
    fn sync_dir(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::File::open(dir)?.sync_all()
    }

    // Windows cannot open a directory as a file; NTFS journals the rename.
    #[cfg(not(unix))]
    fn sync_dir(&self, _dir: &Path) -> std::io::Result<()> {
        Ok(())
    }
}

pub struct DictationSettingsStore {
    path: PathBuf,
    cache: Mutex<DictationSettings>,
    fs: Box<dyn FileOps>,
}

impl DictationSettingsStore {
    /// Takes a path rather than resolving the config dir itself, so a test can use a temp dir.
    pub fn load(path: PathBuf) -> Self {
        Self::with_fs(path, Box::new(StdFileOps))
    }

    pub(crate) fn with_fs(path: PathBuf, fs: Box<dyn FileOps>) -> Self {
        let cache = Mutex::new(read(&path));
        Self { path, cache, fs }
    }

    fn cache(&self) -> MutexGuard<'_, DictationSettings> {
        self.cache.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn get(&self) -> DictationSettings {
        self.cache().clone()
    }

    /// Applies `patch` and persists the result. A model id that is not a plain slug refuses the
    /// whole patch. On a failed write the store keeps serving what is on disk.
    pub fn set(&self, patch: DictationSettingsPatch) -> Result<DictationSettings, String> {
        if let Some(id) = &patch.model_id {
            if validate_model_id(id).is_err() {
                return Err("That speech model id is not valid.".to_string());
            }
        }
        let mut cache = self.cache();
        let consent = patch
            .meeting_consent_accepted
            .unwrap_or(cache.meeting_consent_accepted);
        let meeting_enabled = patch.meeting_enabled.unwrap_or(cache.meeting_enabled);
        // Consent gates the mode itself: it cannot be switched on without it, and withdrawing
        // consent switches it off in the same write.
        if meeting_enabled && !consent && patch.meeting_enabled == Some(true) {
            return Err(MSG_CONSENT_FIRST.to_string());
        }
        let next = DictationSettings {
            enabled: patch.enabled.unwrap_or(cache.enabled),
            model_id: patch.model_id.unwrap_or_else(|| cache.model_id.clone()),
            save_audio: patch.save_audio.unwrap_or(cache.save_audio),
            retention: patch.retention.unwrap_or(cache.retention),
            meeting_enabled: meeting_enabled && consent,
            meeting_consent_accepted: consent,
            silence_auto_stop: patch.silence_auto_stop.unwrap_or(cache.silence_auto_stop),
        };
        if next == *cache {
            return Ok(next);
        }
        match self.write(&next) {
            Ok(()) => {
                *cache = next.clone();
                Ok(next)
            }
            Err(error) => {
                // The rename may have landed before the directory flush failed: trust the disk.
                *cache = read(&self.path);
                Err(format!(
                    "The dictation settings could not be saved: {error}"
                ))
            }
        }
    }

    fn write(&self, settings: &DictationSettings) -> std::io::Result<()> {
        let dir = self.path.parent().filter(|d| !d.as_os_str().is_empty());
        if let Some(dir) = dir {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = self.path.with_extension("json.tmp");
        let text = format!(
            "{}\n",
            serde_json::to_string_pretty(settings).map_err(std::io::Error::other)?
        );
        let result = self
            .fs
            .write_synced(&tmp, text.as_bytes())
            .and_then(|()| self.fs.rename(&tmp, &self.path));
        if let Err(error) = result {
            let _ = std::fs::remove_file(&tmp);
            return Err(error);
        }
        match dir {
            Some(dir) => self.fs.sync_dir(dir),
            None => Ok(()),
        }
    }
}

/// A missing, corrupt or hand-edited file never stops the app and never enables dictation.
fn read(path: &Path) -> DictationSettings {
    let defaults = DictationSettings::default();
    let Ok(text) = std::fs::read_to_string(path) else {
        return defaults;
    };
    let Ok(value) = serde_json::from_str::<Value>(&text) else {
        return defaults;
    };
    let consent = value["meetingConsentAccepted"]
        .as_bool()
        .unwrap_or(defaults.meeting_consent_accepted);
    let meeting_enabled = value["meetingEnabled"]
        .as_bool()
        .unwrap_or(defaults.meeting_enabled);
    DictationSettings {
        enabled: value["enabled"].as_bool().unwrap_or(defaults.enabled),
        model_id: value["modelId"]
            .as_str()
            .filter(|id| validate_model_id(id).is_ok())
            .map(str::to_string)
            .unwrap_or(defaults.model_id),
        save_audio: value["saveAudio"].as_bool().unwrap_or(defaults.save_audio),
        retention: value["retention"]
            .as_str()
            .and_then(Retention::parse)
            .unwrap_or(defaults.retention),
        meeting_enabled: meeting_enabled && consent,
        meeting_consent_accepted: consent,
        silence_auto_stop: value["silenceAutoStop"]
            .as_bool()
            .unwrap_or(defaults.silence_auto_stop),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("dictation-{name}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn patch_enabled() -> DictationSettingsPatch {
        DictationSettingsPatch {
            enabled: Some(true),
            ..Default::default()
        }
    }

    #[test]
    fn defaults_are_off_with_the_bundled_model_and_thirty_day_retention() {
        let dir = temp_dir("defaults");
        let store = DictationSettingsStore::load(dir.join("dictation.json"));
        let settings = store.get();
        assert!(!settings.enabled);
        assert!(!settings.save_audio);
        assert_eq!(settings.model_id, "parakeet-tdt-0.6b-v3-int8");
        assert_eq!(settings.retention, Retention::Days30);
    }

    #[test]
    fn a_set_value_survives_a_reload() {
        let dir = temp_dir("roundtrip");
        let path = dir.join("dictation.json");
        let store = DictationSettingsStore::load(path.clone());
        store
            .set(DictationSettingsPatch {
                enabled: Some(true),
                save_audio: Some(true),
                retention: Some(Retention::Manual),
                model_id: Some("other-model_1.2".into()),
                ..Default::default()
            })
            .unwrap();
        let again = DictationSettingsStore::load(path.clone()).get();
        assert!(again.enabled && again.save_audio);
        assert_eq!(again.retention, Retention::Manual);
        assert_eq!(again.model_id, "other-model_1.2");
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("\"retention\": \"manual\""), "{text}");
        assert!(text.contains("\"saveAudio\": true"), "{text}");
        assert!(!path.with_extension("json.tmp").exists());
    }

    #[test]
    fn a_patch_leaves_the_fields_it_omits() {
        let dir = temp_dir("partial");
        let store = DictationSettingsStore::load(dir.join("dictation.json"));
        store.set(patch_enabled()).unwrap();
        let after = store
            .set(DictationSettingsPatch {
                retention: Some(Retention::Days90),
                ..Default::default()
            })
            .unwrap();
        assert!(after.enabled);
        assert_eq!(after.retention, Retention::Days90);
        assert_eq!(after.model_id, DEFAULT_MODEL_ID);
    }

    #[test]
    fn a_corrupt_file_never_yields_enabled() {
        let dir = temp_dir("corrupt");
        let path = dir.join("dictation.json");
        for text in [
            "{ not json",
            "",
            "[true]",
            "null",
            r#"{"enabled":"yes","saveAudio":1}"#,
            r#"{"enabled":{"nested":true}}"#,
        ] {
            std::fs::write(&path, text).unwrap();
            let settings = DictationSettingsStore::load(path.clone()).get();
            assert!(!settings.enabled, "{text:?} must not enable dictation");
            assert!(!settings.save_audio, "{text:?} must not enable saving");
        }
    }

    #[test]
    fn each_field_falls_back_alone() {
        let dir = temp_dir("per-field");
        let path = dir.join("dictation.json");
        std::fs::write(
            &path,
            r#"{"enabled":true,"modelId":"../evil","saveAudio":"x","retention":"forever"}"#,
        )
        .unwrap();
        let settings = DictationSettingsStore::load(path).get();
        assert!(settings.enabled, "a valid field is kept");
        assert_eq!(settings.model_id, DEFAULT_MODEL_ID);
        assert!(!settings.save_audio);
        assert_eq!(settings.retention, Retention::Days30);
    }

    #[test]
    fn an_unknown_retention_string_falls_back_to_the_default() {
        let dir = temp_dir("retention");
        let path = dir.join("dictation.json");
        std::fs::write(&path, r#"{"retention":"1y"}"#).unwrap();
        assert_eq!(
            DictationSettingsStore::load(path).get().retention,
            Retention::Days30
        );
    }

    #[test]
    fn a_model_id_that_is_not_a_plain_slug_refuses_the_whole_patch() {
        let dir = temp_dir("slug");
        let store = DictationSettingsStore::load(dir.join("dictation.json"));
        for id in [
            "", "..", "../x", "a/b", ".hidden", "a..b", "Upper", "a b", "é",
        ] {
            let result = store.set(DictationSettingsPatch {
                enabled: Some(true),
                model_id: Some(id.to_string()),
                ..Default::default()
            });
            assert!(result.is_err(), "{id:?} should be refused");
        }
        assert!(!store.get().enabled, "the refused patch applied nothing");
        assert!(!dir.join("dictation.json").exists());
    }

    /// Fails one step of the write; the others run for real.
    struct FailAt {
        step: &'static str,
        armed: Arc<AtomicBool>,
    }

    impl FailAt {
        fn check(&self, step: &str) -> std::io::Result<()> {
            if self.step == step && self.armed.load(Ordering::SeqCst) {
                Err(std::io::Error::other(format!("{step} failed")))
            } else {
                Ok(())
            }
        }
    }

    impl FileOps for FailAt {
        fn write_synced(&self, path: &Path, bytes: &[u8]) -> std::io::Result<()> {
            self.check("write")?;
            StdFileOps.write_synced(path, bytes)?;
            self.check("fsync")
        }
        fn rename(&self, from: &Path, to: &Path) -> std::io::Result<()> {
            self.check("rename")?;
            StdFileOps.rename(from, to)
        }
        fn sync_dir(&self, dir: &Path) -> std::io::Result<()> {
            self.check("sync_dir")?;
            StdFileOps.sync_dir(dir)
        }
    }

    fn failing_store(step: &'static str) -> (DictationSettingsStore, PathBuf, Arc<AtomicBool>) {
        let dir = temp_dir(step);
        let path = dir.join("dictation.json");
        let armed = Arc::new(AtomicBool::new(false));
        let store = DictationSettingsStore::with_fs(
            path.clone(),
            Box::new(FailAt {
                step,
                armed: Arc::clone(&armed),
            }),
        );
        // A previous, valid file: retention manual.
        store
            .set(DictationSettingsPatch {
                retention: Some(Retention::Manual),
                ..Default::default()
            })
            .unwrap();
        armed.store(true, Ordering::SeqCst);
        (store, path, armed)
    }

    #[test]
    fn a_failed_write_rename_or_file_fsync_leaves_the_previous_file_intact() {
        for step in ["write", "fsync", "rename"] {
            let (store, path, _) = failing_store(step);
            let before = std::fs::read_to_string(&path).unwrap();
            let result = store.set(patch_enabled());
            assert!(result.is_err(), "{step} failure must surface");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), before, "{step}");
            assert!(!path.with_extension("json.tmp").exists(), "{step}");
            let now = store.get();
            assert!(!now.enabled, "{step}: the failed patch must not apply");
            assert_eq!(now.retention, Retention::Manual, "{step}");
        }
    }

    #[test]
    fn a_failed_directory_fsync_reports_the_error_and_serves_what_is_on_disk() {
        let (store, path, armed) = failing_store("sync_dir");
        assert!(store.set(patch_enabled()).is_err());
        // The rename landed, so the disk (and therefore the store) holds the new value.
        let on_disk = DictationSettingsStore::load(path).get();
        assert_eq!(store.get(), on_disk);
        armed.store(false, Ordering::SeqCst);
        assert!(store.set(patch_enabled()).is_ok());
    }
    fn consent_patch() -> DictationSettingsPatch {
        DictationSettingsPatch {
            meeting_consent_accepted: Some(true),
            ..Default::default()
        }
    }

    fn meeting_patch(on: bool) -> DictationSettingsPatch {
        DictationSettingsPatch {
            meeting_enabled: Some(on),
            ..Default::default()
        }
    }

    #[test]
    fn meeting_mode_and_its_consent_are_off_by_default() {
        let dir = temp_dir("meeting-defaults");
        let settings = DictationSettingsStore::load(dir.join("dictation.json")).get();
        assert!(!settings.meeting_enabled);
        assert!(!settings.meeting_consent_accepted);
    }

    #[test]
    fn meeting_mode_cannot_be_turned_on_without_consent() {
        let dir = temp_dir("meeting-no-consent");
        let path = dir.join("dictation.json");
        let store = DictationSettingsStore::load(path.clone());
        assert_eq!(
            store.set(meeting_patch(true)),
            Err(MSG_CONSENT_FIRST.to_string())
        );
        assert!(!store.get().meeting_enabled);
        assert!(!path.exists(), "a refused patch writes nothing");
    }

    #[test]
    fn consent_and_the_mode_can_be_accepted_in_one_patch_and_survive_a_reload() {
        let dir = temp_dir("meeting-roundtrip");
        let path = dir.join("dictation.json");
        let store = DictationSettingsStore::load(path.clone());
        store
            .set(DictationSettingsPatch {
                meeting_enabled: Some(true),
                meeting_consent_accepted: Some(true),
                ..Default::default()
            })
            .unwrap();
        let again = DictationSettingsStore::load(path).get();
        assert!(again.meeting_enabled && again.meeting_consent_accepted);
    }

    #[test]
    fn withdrawing_consent_turns_the_mode_off_in_the_same_write() {
        let dir = temp_dir("meeting-withdraw");
        let store = DictationSettingsStore::load(dir.join("dictation.json"));
        store.set(consent_patch()).unwrap();
        store.set(meeting_patch(true)).unwrap();
        assert!(store.get().meeting_enabled);
        let after = store
            .set(DictationSettingsPatch {
                meeting_consent_accepted: Some(false),
                ..Default::default()
            })
            .unwrap();
        assert!(!after.meeting_enabled && !after.meeting_consent_accepted);
    }

    #[test]
    fn silence_auto_stop_defaults_on_and_old_saved_json_still_loads() {
        let dir = temp_dir("silence-default");
        let path = dir.join("dictation.json");
        // A file written before the field existed has no `silenceAutoStop`.
        std::fs::write(
            &path,
            r#"{"enabled":true,"saveAudio":true,"retention":"90d"}"#,
        )
        .unwrap();
        let store = DictationSettingsStore::load(path.clone());
        let settings = store.get();
        assert!(settings.enabled && settings.save_audio);
        assert!(settings.silence_auto_stop, "missing field reads as on");
        // The serde shape without the field also loads (wire / older payloads).
        let parsed: DictationSettings = serde_json::from_str(
            r#"{"enabled":true,"modelId":"m","saveAudio":false,"retention":"30d","meetingEnabled":false,"meetingConsentAccepted":false}"#,
        )
        .unwrap();
        assert!(parsed.silence_auto_stop);

        store
            .set(DictationSettingsPatch {
                silence_auto_stop: Some(false),
                ..Default::default()
            })
            .unwrap();
        let again = DictationSettingsStore::load(path).get();
        assert!(!again.silence_auto_stop);
        let text = std::fs::read_to_string(dir.join("dictation.json")).unwrap();
        assert!(text.contains("\"silenceAutoStop\": false"), "{text}");
    }

    #[test]
    fn a_hand_edited_file_cannot_enable_meeting_mode_without_consent() {
        let dir = temp_dir("meeting-hand-edit");
        let path = dir.join("dictation.json");
        std::fs::write(&path, r#"{"meetingEnabled":true}"#).unwrap();
        let settings = DictationSettingsStore::load(path.clone()).get();
        assert!(!settings.meeting_enabled);
        std::fs::write(
            &path,
            r#"{"meetingEnabled":true,"meetingConsentAccepted":true}"#,
        )
        .unwrap();
        assert!(DictationSettingsStore::load(path).get().meeting_enabled);
    }
}
