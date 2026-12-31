//! The typed IPC contract. Every command the renderer may call and every event
//! it may listen to is registered here, and `src/bindings.ts` is generated from
//! it — regenerate with `bun run bindings` after changing a command signature.

use tauri_specta::{collect_commands, collect_events, Builder, ErrorHandlingMode};

use crate::ade;
use crate::agent_links;
use crate::ai::commands as ai;
use crate::ai::service as ai_service;
use crate::auth_session;
use crate::deep_link;
use crate::dictation::audio::commands as note_audio;
use crate::dictation::commands as dictation;
use crate::dictation::events as dictation_events;
use crate::markdown_drop;
use crate::mirror::commands as mirror;
use crate::oauth_loopback;
use crate::recorder_panel;
use crate::replica::commands as replica;
use crate::settings;
use crate::shortcuts;
use crate::stt::commands as stt;
use crate::updater;
use crate::window;

pub fn builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new()
        .commands(collect_commands![
            settings::settings_get,
            settings::settings_set_locale,
            settings::settings_set_theme,
            auth_session::auth_session_get,
            auth_session::auth_session_set,
            auth_session::auth_session_clear,
            replica::replica_open,
            replica::replica_close,
            replica::replica_clear,
            replica::replica_get_access_state,
            replica::replica_set_access_state,
            replica::replica_get_cursors,
            replica::replica_apply_batch,
            replica::replica_apply_batch_checked,
            replica::replica_purge_scope,
            replica::replica_get_row,
            replica::replica_get_rows,
            replica::replica_list_rows,
            replica::replica_list_bodies_to_prefetch,
            replica::replica_search_issues,
            replica::replica_search_docs,
            replica::replica_search_notes,
            replica::replica_enqueue,
            replica::replica_list_outbox,
            replica::replica_remove_outbox,
            replica::replica_bump_attempts,
            replica::replica_reject,
            replica::replica_list_rejected,
            replica::replica_count_queues,
            replica::replica_dismiss_rejected,
            replica::replica_list_pending_hydration,
            replica::replica_get_child_head,
            replica::replica_put_offline_draft,
            replica::replica_rebase_offline_draft,
            replica::replica_get_offline_draft,
            replica::replica_list_offline_drafts,
            replica::replica_delete_offline_draft,
            replica::replica_put_offline_note_draft,
            replica::replica_rebase_offline_note_draft,
            replica::replica_get_offline_note_draft,
            replica::replica_list_offline_note_drafts,
            replica::replica_delete_offline_note_draft,
            mirror::mirror_get_config,
            mirror::mirror_set_config,
            mirror::mirror_scan,
            mirror::mirror_write,
            mirror::mirror_remove,
            mirror::mirror_quarantine,
            mirror::mirror_write_team_hint,
            mirror::mirror_list_entries,
            mirror::mirror_put_entry,
            mirror::mirror_delete_entry,
            ade::ade_get_config,
            ade::ade_set_config,
            ade::ade_run,
            ade::ade_run_task,
            ade::ade_cancel,
            ai::ai_providers_list,
            ai::ai_provider_save,
            ai::ai_provider_remove,
            ai::ai_key_set,
            ai::ai_key_clear,
            ai::ai_stream_start,
            ai::ai_stream_cancel,
            shortcuts::shortcuts_get,
            shortcuts::shortcuts_set,
            shortcuts::shortcuts_reset,
            shortcuts::shortcuts_pause,
            shortcuts::shortcuts_resume,
            stt::stt_status,
            stt::stt_install,
            stt::stt_cancel_install,
            stt::stt_start,
            stt::stt_stop,
            dictation::dictation_get_settings,
            dictation::dictation_set_settings,
            dictation::dictation_status,
            dictation::dictation_start,
            dictation::dictation_retarget,
            dictation::meeting_start,
            dictation::meeting_support,
            dictation::dictation_stop,
            dictation::dictation_pause,
            dictation::dictation_resume,
            dictation::dictation_cancel,
            dictation::dictation_set_mic_muted,
            dictation::dictation_keep_recording,
            note_audio::note_audio_list,
            note_audio::note_audio_peaks,
            note_audio::note_audio_path,
            note_audio::note_audio_delete,
            note_audio::note_audio_retranscribe,
            updater::update_status,
            updater::update_check,
            updater::update_restart,
            window::hide_main_window,
            window::open_note_peek_pending,
            window::open_note_ack_pending,
            recorder_panel::recorder_panel_fit,
            recorder_panel::recorder_panel_hide,
            recorder_panel::recorder_panel_action,
            markdown_drop::markdown_drop_arm,
            deep_link::deep_link_take_pending,
            deep_link::open_external_url,
            agent_links::open_agent_app,
            oauth_loopback::oauth_loopback_start,
        ])
        .events(collect_events![
            settings::SettingsChanged,
            updater::UpdateStatusChanged,
            window::CloseTabRequested,
            window::OpenNoteRequested,
            recorder_panel::RecorderPanelVisibility,
            deep_link::DeepLinkReceived,
            markdown_drop::MarkdownDrop,
            dictation_events::DictationStateChanged,
            dictation_events::SttTranscriptSegment,
            dictation_events::SttTranscriptPartial,
            dictation_events::DictationNotice,
            dictation_events::DictationLevels,
            ai_service::AiStreamChunk
        ])
        // A failed command rejects the promise, like any async call.
        .error_handling(ErrorHandlingMode::Throw)
}

#[cfg(test)]
mod tests {
    use specta_typescript::Typescript;

    /// Writes `src/bindings.ts`. Run through `bun run bindings`; CI runs it and
    /// fails if the committed file changes.
    #[test]
    fn export_bindings() {
        super::builder()
            .export(
                Typescript::default().header(
                    "// Generated by tauri-specta from src-tauri/src/bindings.rs. Do not edit.\n",
                ),
                "../src/bindings.ts",
            )
            .expect("failed to export TypeScript bindings");
    }
}
