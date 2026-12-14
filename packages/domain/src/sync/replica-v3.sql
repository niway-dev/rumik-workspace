-- The replica schema, version 3 (Layer 7.3): the offline doc drafts. One file for the desktop
-- (Rust `include_str!`) and the web (`@rumik/infra-sync/web-sqlite`), migration step 3. Append
-- new steps next to it and never edit a shipped one.
--
-- A member who edits a doc body while offline keeps the text here until the reconnect merge
-- (`@rumik/domain/docs`, `mergeBlocks`) saves it. `base_*` is the body the edit started from (the
-- `bodies.rev` revision and its content, fixed by the first write); `draft_content_json` is the
-- latest text. `scope_key` is kept so a scope can be told apart, but `purgeScope` never deletes a
-- row: leaving a scope must not silently destroy unsynced work, so the app exports the draft
-- first and only then deletes it.
CREATE TABLE offline_doc_drafts (
    doc_id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL,
    base_body_rev INTEGER NOT NULL,
    base_content_json TEXT NOT NULL CHECK (json_valid(base_content_json)),
    draft_content_json TEXT NOT NULL CHECK (json_valid(draft_content_json)),
    updated_at INTEGER NOT NULL
);
