-- The replica schema, version 2 (Layer 7.2): the document title index. One file for the desktop
-- (Rust `include_str!`) and the web (`@rumik/infra-sync/web-sqlite`), migration step 2. Append
-- new steps next to it and never edit a shipped one.
--
-- `doc_search` mirrors `issue_search` (see `replica-v1.sql`): a title full-text index with the
-- scope on every row, so leaving a scope can drop its hits. `body` stays empty today (a doc body is
-- read online, and is not stored locally). FTS5 has no index on an UNINDEXED column, so
-- `doc_search_ids` gives each doc id a rowid and the search row is stored under that rowid.
CREATE VIRTUAL TABLE doc_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, body,
    tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE doc_search_ids (id TEXT PRIMARY KEY);
