//! The mirror's typed commands. Each one names the profile (deployment, user, workspace) the
//! way `replica_open` does, so the webview never handles the replica's file name, and none of
//! them accepts anything but a relative path, which `Jail` validates. Errors collapse to a
//! message, like every other command.

use serde::{Deserialize, Serialize};
use specta::Type;
use tauri::State;

use super::{MirrorError, MirrorStore, Retired, Scan, WriteResult};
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
    let key = profile.key();
    let previous = mirror.root_of(&key);
    let root = mirror
        .set_root(&key, root.as_deref())
        .map_err(mirror_message)?;
    if previous != root {
        replicas
            .with(&key, |store| {
                for entry in store.list_mirror_entries(None)? {
                    store.delete_mirror_entry(&entry.doc_id)?;
                }
                Ok(())
            })
            .map_err(replica_message)?;
    }
    Ok(MirrorConfigDto { root })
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
    replicas
        .with(&profile.key(), |store| store.put_mirror_entry(&entry))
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

/// What a purge did to the files of the scope it removed, for the one place that calls it.
pub(crate) fn retire_files(
    mirror: &MirrorStore,
    profile_key: &str,
    entries: &[MirrorEntryDto],
) -> Vec<Retired> {
    let Ok(jail) = mirror.jail_for(profile_key) else {
        return Vec::new();
    };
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
