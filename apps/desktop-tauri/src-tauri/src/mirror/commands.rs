//! The mirror's typed commands. Each one names the profile (deployment, user, workspace) the
//! way `replica_open` does, so the webview never handles the replica's file name, and none of
//! them accepts anything but a relative path, which `Jail` validates. Errors collapse to a
//! message, like every other command.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use super::{check_doc_path, Jail, MirrorError, MirrorStore, Retired, Scan, WriteResult};
use crate::replica::manifest::MirrorEntryDto;
use crate::replica::{profile_file_name, ReplicaError, Replicas};

type CommandResult<T> = std::result::Result<T, String>;

#[derive(Debug, Clone, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MirrorProfileDto {
    pub deployment_url: String,
    pub user_id: String,
    pub workspace_id: String,
}

impl MirrorProfileDto {
    fn key(&self) -> String {
        profile_file_name(&self.deployment_url, &self.user_id, &self.workspace_id)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MirrorConfigDto {
    /// The canonical mirror folder, or `null` when the mirror is off.
    pub root: Option<String>,
}

fn mirror_message(error: MirrorError) -> String {
    error.to_string()
}

fn replica_message(error: ReplicaError) -> String {
    error.to_string()
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_get_config(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
) -> CommandResult<MirrorConfigDto> {
    Ok(MirrorConfigDto {
        root: mirror.root_of(&profile.key()),
    })
}

/// Switches a profile's root and clears its manifest in one replica transaction under the
/// replica lock, so the two never disagree: a concurrent purge sees either the old root with the
/// old rows or the new root with no rows, never the new root with the old manifest.
pub(crate) fn set_config(
    mirror: &MirrorStore,
    replicas: &Replicas,
    key: &str,
    root: Option<&str>,
) -> std::result::Result<Option<String>, String> {
    let requested = MirrorStore::canonical_root(root).map_err(mirror_message)?;
    if mirror.root_of(key) == requested {
        return Ok(requested);
    }
    replicas
        .with(key, |store| {
            let previous = mirror.root_of(key);
            if previous == requested {
                return Ok(requested);
            }
            store
                .clear_mirror_manifest_then(|| {
                    mirror
                        .set_root(key, root)
                        .map_err(|error| ReplicaError::Invalid(error.to_string()))
                })
                .inspect_err(|_| {
                    // `set_root` persists the new root before the transaction commits. If the
                    // commit failed, put the previous root back so the persisted root and the
                    // manifest, which rolled back intact, still agree.
                    if mirror.root_of(key) != previous {
                        let _ = mirror.set_root(key, previous.as_deref());
                    }
                })
        })
        .map_err(replica_message)
}

/// Sets or clears the folder. A changed folder starts the manifest over (the files of the old
/// one stay where they are), so the new folder is filled from the server instead of being read
/// as a folder full of deleted files.
#[tauri::command]
#[specta::specta]
pub async fn mirror_set_config(
    mirror: State<'_, MirrorStore>,
    replicas: State<'_, Replicas>,
    profile: MirrorProfileDto,
    root: Option<String>,
) -> CommandResult<MirrorConfigDto> {
    let mirror = mirror.inner().clone();
    let replicas = replicas.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let key = profile.key();
        let root = set_config(&mirror, &replicas, &key, root.as_deref())?;
        Ok(MirrorConfigDto { root })
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_scan(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
) -> CommandResult<Scan> {
    mirror
        .jail_for(&profile.key())
        .and_then(|jail| jail.scan())
        .map_err(mirror_message)
}

/// Writes one file. `expected_file_hash` is the raw hash the file must have now; `null` means it
/// must not exist. A different file is refused, never replaced.
#[tauri::command]
#[specta::specta]
pub async fn mirror_write(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
    rel_path: String,
    content: String,
    expected_file_hash: Option<String>,
) -> CommandResult<WriteResult> {
    mirror
        .jail_for(&profile.key())
        .and_then(|jail| jail.write(&rel_path, &content, expected_file_hash.as_deref()))
        .map_err(mirror_message)
}

/// Deletes one file whose raw hash is `expected_file_hash`; a file already gone is fine.
#[tauri::command]
#[specta::specta]
pub async fn mirror_remove(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
    rel_path: String,
    expected_file_hash: String,
) -> CommandResult<()> {
    mirror
        .jail_for(&profile.key())
        .and_then(|jail| jail.remove(&rel_path, &expected_file_hash))
        .map_err(mirror_message)
}

/// Moves one file under `conflicts/` and returns where it went (`null` when it did not exist).
#[tauri::command]
#[specta::specta]
pub async fn mirror_quarantine(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
    rel_path: String,
) -> CommandResult<Option<String>> {
    mirror
        .jail_for(&profile.key())
        .and_then(|jail| jail.quarantine(&rel_path))
        .map_err(mirror_message)
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_write_team_hint(
    mirror: State<'_, MirrorStore>,
    profile: MirrorProfileDto,
    rel_path: String,
    name: String,
) -> CommandResult<()> {
    mirror
        .jail_for(&profile.key())
        .and_then(|jail| jail.write_team_hint(&rel_path, &name))
        .map_err(mirror_message)
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_list_entries(
    replicas: State<'_, Replicas>,
    profile: MirrorProfileDto,
) -> CommandResult<Vec<MirrorEntryDto>> {
    replicas
        .with(&profile.key(), |store| store.list_mirror_entries(None))
        .map_err(replica_message)
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_put_entry(
    replicas: State<'_, Replicas>,
    profile: MirrorProfileDto,
    entry: MirrorEntryDto,
) -> CommandResult<()> {
    put_entry(&replicas, &profile.key(), &entry)
}

fn put_entry(replicas: &Replicas, key: &str, entry: &MirrorEntryDto) -> CommandResult<()> {
    check_doc_path(&entry.rel_path).map_err(mirror_message)?;
    replicas
        .with(key, |store| store.put_mirror_entry(entry))
        .map_err(replica_message)
}

#[tauri::command]
#[specta::specta]
pub async fn mirror_delete_entry(
    replicas: State<'_, Replicas>,
    profile: MirrorProfileDto,
    doc_id: String,
) -> CommandResult<()> {
    replicas
        .with(&profile.key(), |store| store.delete_mirror_entry(&doc_id))
        .map_err(replica_message)
}

/// What a purge did to the files of the scope it removed, retired inside an already-resolved
/// jail so the filesystem work can run on the blocking pool.
pub(crate) fn retire_files(jail: &Jail, entries: &[MirrorEntryDto]) -> Vec<Retired> {
    entries
        .iter()
        .filter_map(|entry| match jail.retire(entry) {
            Ok(retired) => Some(retired),
            Err(error) => {
                // Best effort: the rows are already gone, so a file that cannot be retired stays
                // on disk and the next scan reports it as a new document.
                eprintln!("mirror: could not retire {}: {error}", entry.rel_path);
                None
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_manifest_entry_must_name_a_document_of_the_mirror() {
        let replicas = Replicas::default();
        for bad in [
            ".config/autostart/x.desktop",
            "workspace/.hidden.md",
            "conflicts/a.md",
        ] {
            let entry = MirrorEntryDto {
                doc_id: "d1".into(),
                scope_key: "team:t1".into(),
                rel_path: bad.into(),
                synced_body_rev: 1.0,
                synced_content_hash: String::new(),
                last_file_hash: String::new(),
                last_synced_at: 1.0,
            };
            // Refused for the path, before the replica is asked for.
            let error = put_entry(&replicas, "profile", &entry).unwrap_err();
            assert!(error.starts_with("Not a document path"), "{bad}: {error}");
        }
    }

    #[test]
    fn setting_the_same_root_again_is_a_no_op_without_an_open_replica() {
        let dir =
            std::env::temp_dir().join(format!("rumik-mirror-config-{}", uuid::Uuid::new_v4()));
        let root = dir.join("mirror");
        std::fs::create_dir_all(&root).unwrap();
        let mirror = MirrorStore::load(dir.join("mirror.json"));
        let key = "profile.db";
        let seeded = mirror.set_root(key, root.to_str()).unwrap();
        // No replica is open: an unchanged root still returns Ok and keeps the manifest as is.
        let again = set_config(&mirror, &Replicas::default(), key, root.to_str()).unwrap();
        assert_eq!(again, seeded);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
