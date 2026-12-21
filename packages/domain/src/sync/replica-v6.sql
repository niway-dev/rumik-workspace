-- The replica schema, version 6 (Notes search over cached bodies): rebuilds `note_search` with an
-- indexed `body` column and backfills it from the `notes` metadata and cached `bodies` rows. One
-- file for the desktop (Rust `include_str!`) and the web (`@rumik/infra-sync/web-sqlite`),
-- migration step 6. Append new steps next to it and never edit a shipped one.
--
-- Step 5 created `note_search` with an unindexed `body_text` placeholder that was never written.
-- FTS5 cannot alter a table's columns in place, so this step drops and recreates `note_search`
-- and its id map, then re-inserts every existing note with its folded title/excerpt and the plain
-- text of its cached body (the `text` atoms of the ProseMirror JSON under `bodies.data`).
-- `note_search_ids` is rebuilt in the same order so rowids stay compact. `offline_note_drafts` and
-- `local_note_audio` are untouched.
DROP TABLE IF EXISTS note_search;
DELETE FROM note_search_ids;
CREATE VIRTUAL TABLE note_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, excerpt, body,
    tokenize = 'unicode61 remove_diacritics 2');
INSERT INTO note_search_ids (id)
SELECT id FROM rows WHERE tbl = 'notes' ORDER BY rowid;
INSERT INTO note_search (rowid, id, scope_key, title, excerpt, body)
SELECT m.rowid,
       n.id,
       n.scope_key,
       CASE WHEN json_type(n.data, '$.title') = 'text'
            THEN json_extract(n.data, '$.title') ELSE '' END,
       CASE WHEN json_type(n.data, '$.excerpt') = 'text'
            THEN json_extract(n.data, '$.excerpt') ELSE '' END,
       COALESCE((
         -- Mirrors plain_text: text atoms in one inline container join without a space,
         -- blocks and hardBreaks separate words. One json_tree scan per body, in row order.
         SELECT group_concat(
           CASE
             WHEN texts.prev_id IS NULL THEN texts.value
             WHEN texts.prev_path IS NULL OR texts.prev_path <> texts.container_path
               THEN ' ' || texts.value
             WHEN texts.break_count > texts.prev_break_count THEN ' ' || texts.value
             ELSE texts.value
           END, '' ORDER BY texts.id)
         FROM (
           SELECT id, value, container_path, break_count,
             LAG(id) OVER (ORDER BY id) AS prev_id,
             LAG(container_path) OVER (ORDER BY id) AS prev_path,
             LAG(break_count) OVER (ORDER BY id) AS prev_break_count
           FROM (
             SELECT j.id AS id, j.value AS value,
               CASE WHEN j.type = 'text' AND j.key = 'text' THEN 1 ELSE 0 END AS is_text,
               rtrim(j.path, '0123456789]') AS container_path,
               SUM(CASE WHEN j.type = 'text' AND j.key = 'type' AND j.value = 'hardBreak'
                        THEN 1 ELSE 0 END)
                 OVER (ORDER BY j.id ROWS UNBOUNDED PRECEDING) AS break_count
             FROM rows b, json_tree(b.data, '$.content') j
             WHERE b.tbl = 'bodies' AND b.id = n.id
           )
           WHERE is_text = 1
         ) texts
       ), '')
FROM note_search_ids m
JOIN rows n ON n.tbl = 'notes' AND n.id = m.id;
