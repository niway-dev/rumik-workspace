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
    maintenance: State<'_, MaintenanceScheduler>,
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
    let key = blocking(move || replicas.open(&key, &path)).await?;
    // The audio sweep runs on its own thread; this only tells it a profile is open.
    maintenance.profile_opened(&key);
    Ok(key)
}

#[tauri::command]
#[specta::specta]
pub async fn replica_close(
    replicas: State<'_, Replicas>,
    maintenance: State<'_, MaintenanceScheduler>,
    profile_key: String,
) -> CommandResult<()> {
    maintenance.profile_closed(&profile_key);
    let replicas = replicas.inner().clone();
    blocking(move || {
        replicas.close(&profile_key);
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
    let mirror_root = mirror.root_of(&profile_key);
    let replicas = replicas.inner().clone();
    let service = Arc::clone(&service);
    let paths = paths.inner().clone();
    blocking(move || {
        let entries = cleanup::purge_scope(
            &replicas,
            &*service,
            &paths,
            &profile_key,
            &scope_key,
            &|dir| std::fs::remove_dir_all(dir),
            |s| {
                let entries = s.list_mirror_entries(Some(&scope_key))?;
                s.purge_scope(&scope_key, to_int(rejected_at, "rejectedAt")?)?;
                Ok(entries)
            },
        )?;
        if !entries.is_empty() {
            if let Some(jail) = mirror_root
                .as_deref()
                .and_then(|root| Jail::new(Path::new(root)).ok())
            {
                let _ = retire_files(&jail, &entries);
            }
        }
        Ok(())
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
}
