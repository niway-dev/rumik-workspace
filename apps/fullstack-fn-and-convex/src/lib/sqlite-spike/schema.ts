// Layer 1 spike only. A verbatim copy of the desktop replica v1 DDL
// (apps/desktop-tauri/src-tauri/src/replica/schema.rs). Layer 2 replaces this copy with the one
// shared `packages/domain/src/sync/replica-v1.sql`, so delete this file then.
export const REPLICA_V1_SQL = `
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
CREATE TABLE issue_search_ids (id TEXT PRIMARY KEY);
`;

/** The durability pragmas of the spec (decision 2.3.6), minus `foreign_keys` (v1 has no FKs). */
export const DURABILITY_PRAGMAS = [
  "PRAGMA journal_mode = TRUNCATE",
  "PRAGMA synchronous = FULL",
  "PRAGMA auto_vacuum = INCREMENTAL",
] as const;
