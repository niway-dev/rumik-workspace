//! One typed command per `ILocalStore` method. Every command except `replica_open`
//! takes the profile key first, and a key that is not the open one fails with
//! "Replica is not open". A failure is a typed `ReplicaErrorDto` (a `code` and a `message`), so the webview can
//! tell a newer-schema file from a locked or full disk; other commands still throw a message.
//!
//! The commands are `async` and run their SQLite, filesystem and audio-cleanup work on Tauri's
//! blocking pool, so a bootstrap batch or a purge never stalls a Tokio worker thread.

use std::path::Path;
use std::sync::Arc;

use tauri::{AppHandle, Manager, State};

use crate::dictation::audio::catalog::AudioPaths;
use crate::dictation::audio::cleanup;
use crate::dictation::audio::scheduler::MaintenanceScheduler;
use crate::dictation::service::DictationService;
use crate::mirror::commands::retire_files;
use crate::mirror::{Jail, MirrorStore};

use super::dto::*;
use super::store::to_int;
use super::{profile_file_name, ReplicaError, Replicas};

type CommandResult<T> = std::result::Result<T, ReplicaErrorDto>;

fn message(error: ReplicaError) -> ReplicaErrorDto {
    error.into()
}

/// SQLite, filesystem and audio-cleanup calls can block, so each command runs on the blocking
/// pool instead of a Tokio worker thread.
async fn blocking<T, F>(work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> std::result::Result<T, ReplicaError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| ReplicaErrorDto::Io {
            message: error.to_string(),
        })?
        .map_err(message)
}

#[tauri::command]
#[specta::specta]
pub async fn replica_open(
    app: AppHandle,
    replicas: State<'_, Replicas>,
    maintenance: State<'_, Arc<MaintenanceScheduler>>,
    deployment_url: String,
    user_id: String,
    workspace_id: String,
) -> CommandResult<String> {
    let key = profile_file_name(&deployment_url, &user_id, &workspace_id);
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| ReplicaErrorDto::Io {
            message: e.to_string(),
        })?
        .join("replicas")
        .join(&key);
    let replicas = replicas.inner().clone();
    let maintenance = Arc::clone(maintenance.inner());
    blocking(move || {
        // The audio sweep runs on its own thread; notify it under the replica lock so the
        // scheduler always tracks the same profile the replica has open.
        replicas.open_with(&key, &path, |opened| maintenance.profile_opened(opened))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_close(
    replicas: State<'_, Replicas>,
    maintenance: State<'_, Arc<MaintenanceScheduler>>,
    profile_key: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    let maintenance = Arc::clone(maintenance.inner());
    blocking(move || {
        replicas.close_with(&profile_key, |closed| maintenance.profile_closed(closed));
        Ok(())
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_clear(
    replicas: State<'_, Replicas>,
    service: State<'_, Arc<DictationService>>,
    paths: State<'_, AudioPaths>,
    profile_key: String,
) -> CommandResult<()> {
    // Sign-out and server removal: the recordings of this profile go with its rows.
    let replicas = replicas.inner().clone();
    let service = Arc::clone(&service);
    let paths = paths.inner().clone();
    blocking(move || {
        cleanup::clear_profile(&replicas, &*service, &paths, &profile_key, &|dir| {
            std::fs::remove_dir_all(dir)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_access_state(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<Option<AccessStateDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_access_state())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_set_access_state(
    replicas: State<'_, Replicas>,
    profile_key: String,
    state: AccessStateDto,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.set_access_state(&state))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_cursors(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<Vec<CursorDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_cursors())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_apply_batch(
    replicas: State<'_, Replicas>,
    profile_key: String,
    batch: LocalBatchDto,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.apply_batch(&batch))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_apply_batch_checked(
    replicas: State<'_, Replicas>,
    profile_key: String,
    batch: LocalBatchDto,
    token: String,
) -> CommandResult<ApplyCheckResultDto> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.apply_batch_checked(&batch, &token))).await
}

struct PurgeScopeRequest<'a> {
    control: &'a dyn cleanup::SessionControl,
    paths: &'a AudioPaths,
    profile_key: &'a str,
    scope_key: &'a str,
    rejected_at: f64,
    remove: &'a dyn Fn(&Path) -> std::io::Result<()>,
}

/// Purges `scope_key` and retires the manifest files it listed, all on the blocking pool.
///
/// The mirror root and manifest only change together under the replica lock (`mirror_set_config`),
/// so the root, entries and purge read in one replica-locked callback belong to the same folder.
/// A root switch after that callback skips retirement, so old entries never retire files of the
/// new folder.
fn purge_scope_blocking(
    replicas: &Replicas,
    mirror: &MirrorStore,
    request: &PurgeScopeRequest<'_>,
) -> std::result::Result<(), ReplicaError> {
    let PurgeScopeRequest {
        control,
        paths,
        profile_key,
        scope_key,
        rejected_at,
        remove,
    } = *request;
    let mut purged_root = None;
    let entries = cleanup::purge_scope(
        replicas,
        control,
        paths,
        profile_key,
        scope_key,
        remove,
        |s| {
            let root = mirror.root_of(profile_key);
            let entries = s.list_mirror_entries(Some(scope_key))?;
            s.purge_scope(scope_key, to_int(rejected_at, "rejectedAt")?)?;
            purged_root = root;
            Ok(entries)
        },
    )?;
    let Some(root) = purged_root else {
        return Ok(());
    };
    if mirror.root_of(profile_key).as_deref() != Some(root.as_str()) {
        return Ok(());
    }
    if !entries.is_empty() {
        if let Ok(jail) = Jail::new(Path::new(&root)) {
            let _ = retire_files(&jail, &entries);
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn replica_purge_scope(
    replicas: State<'_, Replicas>,
    mirror: State<'_, MirrorStore>,
    service: State<'_, Arc<DictationService>>,
    paths: State<'_, AudioPaths>,
    profile_key: String,
    scope_key: String,
    rejected_at: f64,
) -> CommandResult<()> {
    // The files are retired after the rows are gone, from the entries read before: a clean file
    // is deleted, one with an edit moves to `conflicts/` (best effort, the purge never waits on it).
    // One lock for both steps: an entry written between the read and the purge could not be
    // retired otherwise.
    // Purging the private (`user:`) scope also ends dictation and removes the recorded audio of
    // the profile; any other scope leaves audio alone.
    let replicas = replicas.inner().clone();
    let mirror = mirror.inner().clone();
    let service = Arc::clone(&service);
    let paths = paths.inner().clone();
    blocking(move || {
        purge_scope_blocking(
            &replicas,
            &mirror,
            &PurgeScopeRequest {
                control: &*service,
                paths: &paths,
                profile_key: &profile_key,
                scope_key: &scope_key,
                rejected_at,
                remove: &|dir| std::fs::remove_dir_all(dir),
            },
        )
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_row(
    replicas: State<'_, Replicas>,
    profile_key: String,
    table: String,
    id: String,
) -> CommandResult<Option<LocalRowDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_row(&table, &id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_rows(
    replicas: State<'_, Replicas>,
    profile_key: String,
    keys: Vec<RowKeyDto>,
) -> CommandResult<GetRowsResultDto> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_rows(&keys))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_rows(
    replicas: State<'_, Replicas>,
    profile_key: String,
    table: String,
    filter: Option<RowFilterDto>,
) -> CommandResult<Vec<LocalRowDto>> {
    let scope_key = filter.and_then(|f| f.scope_key);
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.list_rows(&table, scope_key.as_deref())))
        .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_bodies_to_prefetch(
    replicas: State<'_, Replicas>,
    profile_key: String,
    limit: u32,
) -> CommandResult<Vec<String>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.list_bodies_to_prefetch(limit))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_search_issues(
    replicas: State<'_, Replicas>,
    profile_key: String,
    text: String,
) -> CommandResult<Vec<LocalRowDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.search_issues(&text))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_search_docs(
    replicas: State<'_, Replicas>,
    profile_key: String,
    text: String,
) -> CommandResult<Vec<LocalRowDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.search_docs(&text))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_search_notes(
    replicas: State<'_, Replicas>,
    profile_key: String,
    text: String,
) -> CommandResult<Vec<LocalRowDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.search_notes(&text))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_enqueue(
    replicas: State<'_, Replicas>,
    profile_key: String,
    item: OutboxItemDto,
    optimistic: Option<LocalRowDto>,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.enqueue(&item, optimistic.as_ref()))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_outbox(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<Vec<OutboxItemDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.list_outbox())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_remove_outbox(
    replicas: State<'_, Replicas>,
    profile_key: String,
    operation_id: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.remove_outbox(&operation_id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_bump_attempts(
    replicas: State<'_, Replicas>,
    profile_key: String,
    operation_id: String,
) -> CommandResult<f64> {
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas
            .with(&profile_key, |s| s.bump_attempts(&operation_id))
            .map(|attempts| attempts as f64)
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_reject(
    replicas: State<'_, Replicas>,
    profile_key: String,
    item: OutboxItemDto,
    code: String,
    message_text: String,
    rejected_at: f64,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.with(&profile_key, |s| {
            s.reject(
                &item,
                &code,
                &message_text,
                to_int(rejected_at, "rejectedAt")?,
            )
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_rejected(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<Vec<RejectedItemDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.list_rejected())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_count_queues(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<QueueCountsDto> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.count_queues())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_dismiss_rejected(
    replicas: State<'_, Replicas>,
    profile_key: String,
    operation_id: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.dismiss_rejected(&operation_id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_pending_hydration(
    replicas: State<'_, Replicas>,
    profile_key: String,
) -> CommandResult<Vec<RootKeyDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.list_pending_hydration())).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_child_head(
    replicas: State<'_, Replicas>,
    profile_key: String,
    root_id: String,
    child: String,
) -> CommandResult<Option<f64>> {
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas
            .with(&profile_key, |s| s.get_child_head(&root_id, &child))
            .map(|head| head.map(|rev| rev as f64))
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_put_offline_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    draft: OfflineDraftDto,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.put_offline_draft(&draft))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_rebase_offline_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    doc_id: String,
    base_content_json: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.with(&profile_key, |s| {
            s.rebase_offline_draft(&doc_id, &base_content_json)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_offline_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    doc_id: String,
) -> CommandResult<Option<OfflineDraftDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_offline_draft(&doc_id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_offline_drafts(
    replicas: State<'_, Replicas>,
    profile_key: String,
    filter: Option<RowFilterDto>,
) -> CommandResult<Vec<OfflineDraftDto>> {
    let scope_key = filter.and_then(|f| f.scope_key);
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.with(&profile_key, |s| {
            s.list_offline_drafts(scope_key.as_deref())
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_delete_offline_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    doc_id: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.delete_offline_draft(&doc_id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_put_offline_note_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    draft: OfflineNoteDraftDto,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.put_offline_note_draft(&draft))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_rebase_offline_note_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    note_id: String,
    base_content_json: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.with(&profile_key, |s| {
            s.rebase_offline_note_draft(&note_id, &base_content_json)
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_get_offline_note_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    note_id: String,
) -> CommandResult<Option<OfflineNoteDraftDto>> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.get_offline_note_draft(&note_id))).await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_list_offline_note_drafts(
    replicas: State<'_, Replicas>,
    profile_key: String,
    filter: Option<RowFilterDto>,
) -> CommandResult<Vec<OfflineNoteDraftDto>> {
    let scope_key = filter.and_then(|f| f.scope_key);
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.with(&profile_key, |s| {
            s.list_offline_note_drafts(scope_key.as_deref())
        })
    })
    .await
}

#[tauri::command]
#[specta::specta]
pub async fn replica_delete_offline_note_draft(
    replicas: State<'_, Replicas>,
    profile_key: String,
    note_id: String,
) -> CommandResult<()> {
    let replicas = replicas.inner().clone();
    blocking(move || replicas.with(&profile_key, |s| s.delete_offline_note_draft(&note_id))).await
}

#[cfg(test)]
mod tests {
    use std::sync::mpsc;

    use super::*;
    use crate::mirror::{content_hash, hash_hex};
    use crate::replica::manifest::MirrorEntryDto;

    struct NoSession;

    impl cleanup::SessionControl for NoSession {
        fn session_profile(&self) -> Option<String> {
            None
        }

        fn cancel(&self) {}
    }

    struct PurgeMirrorRig {
        root: std::path::PathBuf,
        profile_key: String,
        replicas: Replicas,
        mirror: MirrorStore,
        old_file: std::path::PathBuf,
        new_file: std::path::PathBuf,
        new_root: std::path::PathBuf,
    }

    impl PurgeMirrorRig {
        fn new(label: &str) -> Self {
            let root =
                std::env::temp_dir().join(format!("rumik-purge-{label}-{}", uuid::Uuid::new_v4()));
            let old_root = root.join("old-mirror");
            let new_root = root.join("new-mirror");
            for dir in [&old_root, &new_root] {
                std::fs::create_dir_all(dir.join("workspace")).unwrap();
            }
            let old_root = std::fs::canonicalize(old_root).unwrap();
            let new_root = std::fs::canonicalize(new_root).unwrap();
            let old_file = old_root.join("workspace/Doc.md");
            let new_file = new_root.join("workspace/Doc.md");
            std::fs::write(&old_file, "clean old\n").unwrap();
            std::fs::write(&new_file, "clean new\n").unwrap();

            let profile_key = format!("{}.db", "a".repeat(32));
            // Presence of the profile audio folder makes the private-scope purge run its
            // removal callback, where the test switches the mirror root.
            std::fs::create_dir_all(root.join("note-audio").join("a".repeat(32))).unwrap();
            let replicas = Replicas::default();
            replicas
                .open(&profile_key, &root.join("replicas").join(&profile_key))
                .unwrap();
            let mirror = MirrorStore::load(root.join("mirror.json"));
            mirror.set_root(&profile_key, old_root.to_str()).unwrap();
            let entry = MirrorEntryDto {
                doc_id: "d1".into(),
                scope_key: "user:m1".into(),
                rel_path: "workspace/Doc.md".into(),
                synced_body_rev: 1.0,
                synced_content_hash: content_hash("clean old\n"),
                last_file_hash: hash_hex(b"clean old\n"),
                last_synced_at: 1.0,
            };
            replicas
                .with(&profile_key, |s| s.put_mirror_entry(&entry))
                .unwrap();
            Self {
                root,
                profile_key,
                replicas,
                mirror,
                old_file,
                new_file,
                new_root,
            }
        }

        fn request<'a>(
            &'a self,
            paths: &'a AudioPaths,
            remove: &'a dyn Fn(&Path) -> std::io::Result<()>,
        ) -> PurgeScopeRequest<'a> {
            PurgeScopeRequest {
                control: &NoSession,
                paths,
                profile_key: &self.profile_key,
                scope_key: "user:m1",
                rejected_at: 0.0,
                remove,
            }
        }
    }

    impl Drop for PurgeMirrorRig {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn blocking_runs_work_off_the_calling_thread_and_maps_errors() {
        let caller = std::thread::current().id();
        let (tx, rx) = mpsc::channel();
        tauri::async_runtime::block_on(async move {
            let answer = blocking(move || {
                tx.send(std::thread::current().id()).unwrap();
                Ok(42)
            })
            .await
            .unwrap();
            assert_eq!(answer, 42);
            let failed = blocking(|| Err::<(), _>(ReplicaError::Invalid("bad".into()))).await;
            assert!(matches!(failed, Err(ReplicaErrorDto::Invalid { .. })));
        });
        assert_ne!(rx.recv().unwrap(), caller);
    }

    #[test]
    fn a_root_switch_that_fails_to_clear_the_manifest_keeps_both_unchanged() {
        let rig = PurgeMirrorRig::new("config-rollback");
        let old_root = rig.mirror.root_of(&rig.profile_key).unwrap();
        rig.replicas
            .with(&rig.profile_key, |s| {
                s.conn.execute_batch(
                    "CREATE TRIGGER fail_manifest_delete BEFORE DELETE ON mirror_manifest
                     BEGIN
                       SELECT RAISE(ABORT, 'injected');
                     END;",
                )?;
                Ok(())
            })
            .unwrap();
        let failed = crate::mirror::commands::set_config(
            &rig.mirror,
            &rig.replicas,
            &rig.profile_key,
            rig.new_root.to_str(),
        );
        assert!(
            failed.is_err(),
            "the failed manifest delete fails the switch"
        );
        assert_eq!(
            rig.mirror.root_of(&rig.profile_key).as_deref(),
            Some(old_root.as_str()),
            "the root stays on the old folder when the manifest delete fails"
        );
        let entries = rig
            .replicas
            .with(&rig.profile_key, |s| s.list_mirror_entries(None))
            .unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].doc_id, "d1");

        rig.replicas
            .with(&rig.profile_key, |s| {
                s.conn.execute_batch("DROP TRIGGER fail_manifest_delete;")?;
                Ok(())
            })
            .unwrap();
        let switched = crate::mirror::commands::set_config(
            &rig.mirror,
            &rig.replicas,
            &rig.profile_key,
            rig.new_root.to_str(),
        )
        .unwrap();
        assert_eq!(switched.as_deref(), rig.new_root.to_str());
        assert_eq!(
            rig.mirror.root_of(&rig.profile_key).as_deref(),
            rig.new_root.to_str()
        );
        assert!(rig
            .replicas
            .with(&rig.profile_key, |s| s.list_mirror_entries(None))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_purge_retires_the_scope_files_when_the_root_stays_the_same() {
        let rig = PurgeMirrorRig::new("stable");
        let paths = AudioPaths::new(rig.root.join("note-audio"));
        let remove = |_: &Path| Ok(());
        let request = rig.request(&paths, &remove);
        purge_scope_blocking(&rig.replicas, &rig.mirror, &request).unwrap();
        assert!(
            !rig.old_file.exists(),
            "a clean file of the purged scope goes"
        );
        assert!(rig.new_file.exists(), "the other root is untouched");
        assert!(rig
            .replicas
            .with(&rig.profile_key, |s| s.list_mirror_entries(None))
            .unwrap()
            .is_empty());
    }

    #[test]
    fn a_purge_never_retires_the_old_roots_entries_after_a_root_switch_before_it() {
        let rig = PurgeMirrorRig::new("switch-before");
        let paths = AudioPaths::new(rig.root.join("note-audio"));
        // The root switch completes before the purge starts: the atomic config change clears
        // the manifest, so the purge sees the new root and no entries and retires nothing.
        let root = crate::mirror::commands::set_config(
            &rig.mirror,
            &rig.replicas,
            &rig.profile_key,
            rig.new_root.to_str(),
        )
        .unwrap();
        assert_eq!(root.as_deref(), rig.new_root.to_str());
        assert!(rig
            .replicas
            .with(&rig.profile_key, |s| s.list_mirror_entries(None))
            .unwrap()
            .is_empty());
        let remove = |_: &Path| Ok(());
        let request = rig.request(&paths, &remove);
        purge_scope_blocking(&rig.replicas, &rig.mirror, &request).unwrap();
        assert!(
            rig.old_file.exists(),
            "the old root's file must not be retired against the new root"
        );
        assert!(
            rig.new_file.exists(),
            "the new root's file must not be retired either"
        );
    }

    #[test]
    fn a_purge_skips_retirement_when_the_mirror_root_switches_mid_purge() {
        let rig = PurgeMirrorRig::new("switch");
        let paths = AudioPaths::new(rig.root.join("note-audio"));
        let switched = std::sync::Once::new();
        let mirror = rig.mirror.clone();
        let replicas = rig.replicas.clone();
        let profile_key = rig.profile_key.clone();
        let new_root = rig.new_root.clone();
        let remove = |_: &Path| {
            switched.call_once(|| {
                crate::mirror::commands::set_config(
                    &mirror,
                    &replicas,
                    &profile_key,
                    new_root.to_str(),
                )
                .unwrap();
            });
            Ok(())
        };
        let request = rig.request(&paths, &remove);
        purge_scope_blocking(&rig.replicas, &rig.mirror, &request).unwrap();
        assert!(
            rig.old_file.exists(),
            "the old root's file must not be retired"
        );
        assert!(
            rig.new_file.exists(),
            "the new root's file must not be retired"
        );
        assert_eq!(
            rig.mirror.root_of(&rig.profile_key).as_deref(),
            rig.new_root.to_str()
        );
        assert!(rig
            .replicas
            .with(&rig.profile_key, |s| s.list_mirror_entries(None))
            .unwrap()
            .is_empty());
    }
}
