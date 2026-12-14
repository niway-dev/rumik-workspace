-- The replica schema, version 4 (Layer 7.6): the desktop `.md` mirror's manifest. One file for the
-- desktop (Rust `include_str!`) and the web (`@rumik/infra-sync/web-sqlite`), migration step 4. The
-- web runs it too so both keep one `user_version`, but only the desktop ever writes a row.
-- Append new steps next to it and never edit a shipped one.
--
-- One row per mirrored doc. The manifest, not the path or the frontmatter, says which doc a file
-- is (`classifyMirrorScan`, `@rumik/markdown`):
--   * `rel_path`             the file under the mirror root, `/`-separated, NFC, never `..`.
--   * `synced_body_rev`      the `bodies.rev` the file was exported from: the base of any edit.
--   * `synced_content_hash`  SHA-256 of that export (LF, no BOM): a file that still hashes to it
--                            has no edit.
--   * `last_file_hash`       SHA-256 of the raw bytes last written or last imported as an edit: it
--                            makes an imported edit count once, and lets the writer refuse to
--                            overwrite a file that changed since.
-- `purgeScope` deletes the scope's rows, and the desktop removes the clean files with them.
CREATE TABLE mirror_manifest (
    doc_id TEXT PRIMARY KEY,
    scope_key TEXT NOT NULL,
    rel_path TEXT NOT NULL UNIQUE,
    synced_body_rev INTEGER NOT NULL,
    synced_content_hash TEXT NOT NULL,
    last_file_hash TEXT NOT NULL,
    last_synced_at INTEGER NOT NULL
);
CREATE INDEX mirror_manifest_scope ON mirror_manifest (scope_key);
