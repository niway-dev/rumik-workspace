-- The replica schema, version 1. One file for the desktop (Rust `include_str!`) and the web
-- (`@rumik/infra-sync/web-sqlite`), so the two can never drift. It is migration step 1: append
-- new steps next to it and never edit a shipped one.
--
-- Every synced table lands in the one generic `rows` table (a JSON document per row), so a new
-- synced field or table needs no migration. The other tables are the sync engine's own state, and
-- `issue_search` is the title and body full-text index.
CREATE TABLE rows (tbl TEXT NOT NULL, id TEXT NOT NULL, scope_key TEXT NOT NULL,
    rev INTEGER NOT NULL, data TEXT NOT NULL CHECK (json_valid(data)),
    PRIMARY KEY (tbl, id));
CREATE INDEX rows_scope ON rows (scope_key, tbl);
CREATE TABLE sync_cursors (scope_key TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
CREATE TABLE access_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    access_version INTEGER NOT NULL, scopes TEXT NOT NULL);
CREATE TABLE outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
    scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE rejected_outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
    scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    code TEXT NOT NULL, message TEXT NOT NULL, rejected_at INTEGER NOT NULL);
CREATE TABLE pending_hydration (root_kind TEXT NOT NULL, root_id TEXT NOT NULL,
    scope_key TEXT NOT NULL, PRIMARY KEY (root_kind, root_id));
CREATE TABLE child_heads (root_id TEXT NOT NULL, child TEXT NOT NULL,
    head_rev INTEGER NOT NULL, scope_key TEXT NOT NULL, PRIMARY KEY (root_id, child));
CREATE VIRTUAL TABLE issue_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, body,
    tokenize = 'unicode61 remove_diacritics 2');
-- FTS5 has no index on an UNINDEXED column, so finding a search row by issue id would scan
-- the whole index on every upsert. This table gives each issue id a rowid, and the search
-- row is stored under that rowid.
CREATE TABLE issue_search_ids (id TEXT PRIMARY KEY);
