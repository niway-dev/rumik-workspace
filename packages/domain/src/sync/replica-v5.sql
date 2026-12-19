-- The replica schema, version 5 (Quick Notes, Layer 1): the member-only notes. One file for the
-- desktop (Rust `include_str!`) and the web (`@rumik/infra-sync/web-sqlite`), migration step 5. The
-- web runs it too so both keep one `user_version`, but only the desktop ever writes a
-- `local_note_audio` row. Append new steps next to it and never edit a shipped one.
--
-- `notes` metadata rows live in the generic `rows` table (`replica-v1.sql`), root kind `note`,
-- scope `user:<memberId>`; no separate metadata table exists.
--
--   * `note_search` mirrors `doc_search` (see `replica-v2.sql`): a full-text index over the title
--     and the plain-text `excerpt` of the note, with the scope on every row so leaving a scope can
--     drop its hits. `body_text` stays empty until a body is cached locally. FTS5 has no index on
--     an UNINDEXED column, so `note_search_ids` gives each note id a rowid and the search row is
--     stored under that rowid. No backfill: no note exists before this step.
--   * `offline_note_drafts` is the exact twin of `offline_doc_drafts` (`replica-v3.sql`): `base_*`
--     is the body the offline edit started from (`noteBodies.rev` and its ProseMirror JSON, fixed
--     by the first write) and `draft_content` is the latest text. `purgeScope` never deletes a
--     row: leaving a scope must not silently destroy unsynced work, so the app exports the draft
--     first and only then deletes it.
--   * `local_note_audio` lists the audio parts recorded on this device, under
--     `note-audio/<profileKey>/`. Desktop-only and never synced. `purgeScope` leaves it alone: the
--     files are retired by the audio layer, which reads the rows first.
CREATE VIRTUAL TABLE note_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, excerpt, body_text,
    tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE note_search_ids (id TEXT PRIMARY KEY);

CREATE TABLE offline_note_drafts (
    note_id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL,
    base_body_rev INTEGER NOT NULL,
    base_content TEXT NOT NULL CHECK (json_valid(base_content)),
    draft_content TEXT NOT NULL CHECK (json_valid(draft_content)),
    updated_at INTEGER NOT NULL
);

CREATE TABLE local_note_audio (
    audio_id TEXT PRIMARY KEY,
    note_id TEXT NOT NULL,
    part_index INTEGER NOT NULL,
    rel_path TEXT NOT NULL UNIQUE,
    channel_mode TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    peaks_rel_path TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER,
    deleted_at INTEGER
);
CREATE INDEX local_note_audio_note ON local_note_audio (note_id, part_index);
