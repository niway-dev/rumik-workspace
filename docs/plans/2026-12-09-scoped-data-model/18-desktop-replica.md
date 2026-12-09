# 18 — Desktop per-profile SQLite replica

Priority `P0` · Depends on `17` · Branch `feat/desktop-replica` · Spec layer 3b (§10)

## Problem

The desktop must keep each profile's scopes on disk, survive restarts offline, and delete a lost
team from rows and search in one transaction (spec §10, AC4, failure 9). Today it opens one fixed
`app.db` with a Todo table and nothing else.

Verified on `92f921b` plus issue 15:

- `apps/desktop-tauri/src-tauri/src/lib.rs:28-31` opens `app_data_dir/app.db` and manages
  `todos::Db(Mutex<Connection>)`; `db.rs:15-27` holds `MIGRATIONS` ("Append new steps; never edit a
  shipped one", `db.rs:9-10`); `db.rs:30,44` `open` / `open_in_memory`.
- Commands are registered in `bindings.rs:11-21` with `ErrorHandlingMode::Throw` (`:25`); errors map
  through `error.rs:24` `to_message`; DTO style: `todos.rs:25-37` (doc comment, `#[derive(... Type)]`, `camelCase`, timestamps as `f64`).
- `Cargo.toml:22` `rusqlite 0.40.2` `bundled`; `libsqlite3-sys 0.38.2` `build.rs:159` compiles with
  `-DSQLITE_ENABLE_FTS5`. `serde_json` is present (`:24`); `sha2` and `unicode-normalization` are not.
- `apps/desktop-tauri/scripts/verify-rust.sh` runs `cargo fmt --check`, `clippy -D warnings`, `cargo test` and fails on
  a stale `src/bindings.ts`.
- Commands that need the app folder take `app: AppHandle` (`settings.rs:176,192`, imports at `:12`);
  specta types `i64` as a bigint, so DTO numbers are `f64` (`todos.rs:21-24`).
- The desktop's IPC test pattern is `mockIPC` from `@tauri-apps/api/mocks` with a switch over the
  command name (`src/infrastructure/tauri-todo.repository.test.ts:1,17-23`), and the adapter takes
  the generated `commands` through an injectable `Pick<typeof commands, …>`
  (`src/infrastructure/tauri-todo.repository.ts:5-13`).
- Issue 15: `ILocalStore` and `runLocalStoreContract(make: () => Promise<ILocalStore>)` in
  `@rumik/infra-sync/testing` (`packages/infra-sync/src/testing.ts`); issue 16 adds `getChildHead` and `LocalBatch.childHeads`.

## Scope

In scope: the Rust `replica` module (schema, store, commands), registration, regenerated bindings,
the TypeScript `TauriLocalStore`, Rust and TypeScript tests.

Out of scope: sign-in and starting the engine (issue 19); screens (issue 20); the file mirror and
`mirror_manifest` (spec layer 7); encrypting the replica at rest; the Todo starter's `app.db`
(left as is, overview "Deferred").

## Design

| Action     | Path                                                     | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | -------------- | ----------------------- | ----------------------- | ------------------- | ------------------- | ------------------- | --------------- | ----------------- | --------------------- | ---------------- | ------------------- | --------------------- | --------------------- | --------------- | --------------------- | ------------------------ | ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create     | `src-tauri/src/replica/mod.rs`                           | `pub struct Replicas(Mutex<Option<(String, ReplicaStore)>>)` (the open profile key and its store), `profile_file_name`, `ReplicaError`, re-exports, and `#[cfg(test)] mod tests` (every Rust test below lives here). `ReplicaError` (`thiserror`, same style as `error.rs:6-19`) has variants `NotOpen` (`"Replica is not open"`), `NewerSchema` (`"Replica was written by a newer version"`), `Db(#[from] rusqlite::Error)`, `Io(#[from] std::io::Error)`, `Json(#[from] serde_json::Error)`; each command returns `Result<T, String>` through `.to_string()`, as `error.rs:24` `to_message` does                                                                                                                                                                                                                                                                                                             |
| Create     | `src-tauri/src/replica/schema.rs`                        | `REPLICA_MIGRATIONS` and `pub(crate) fn migrate(conn)`, the loop of `db.rs:50-63` (`user_version` below the step index runs the step and bumps the pragma in one transaction) preceded by a guard: `user_version` above `REPLICA_MIGRATIONS.len()` → `ReplicaError::NewerSchema` before anything runs (`db.rs`'s loop would silently accept a newer file)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Create     | `src-tauri/src/replica/store.rs`                         | `pub struct ReplicaStore { pub(crate) conn: Connection }` with `ReplicaStore::open(path: &Path) -> Result<Self, ReplicaError>` (opens or creates the file as `db.rs:30-41` does, including its pragmas `journal_mode=WAL` and `foreign_keys=ON` (`db.rs:36-37`), then `migrate`; no `AppHandle`, so tests need no Tauri runtime). One method per `ILocalStore` method, the snake_case of its TypeScript name, taking `&mut self` (`&self` for reads) and plain Rust types, each in a transaction where it writes: `get_access_state`, `set_access_state`, `get_cursors`, `apply_batch`, `purge_scope`, `get_row`, `list_rows`, `search_issues`, `enqueue`, `list_outbox`, `remove_outbox`, `bump_attempts` (returns the new count as `i64`), `reject`, `list_rejected`, `dismiss_rejected`, `list_pending_hydration`, `get_child_head` (returns `Option<i64>`; the command converts to `Option<f64>`), `clear` |
| Create     | `src-tauri/src/replica/dto.rs`                           | The DTOs below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Create     | `src-tauri/src/replica/commands.rs`                      | `#[tauri::command] #[specta::specta]` wrappers `replica_<store method>`, converting DTOs and calling the `ReplicaStore` under `profileKey`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Modify     | `src-tauri/src/lib.rs`                                   | `mod replica;` and `app.manage(replica::Replicas::default())`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify     | `src-tauri/src/bindings.rs`                              | Register every command in `collect_commands!` by its path `replica::commands::replica_*`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Modify     | `src-tauri/Cargo.toml`                                   | `sha2 = "0.10.9"` (format the digest bytes with `{:02x}`; no `hex` crate); `unicode-normalization = "0.1.24"` (`fold_title`, below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Regenerate | `src/bindings.ts`                                        | `bun run bindings`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Create     | `src/infrastructure/tauri-local-store.ts` (+ `.test.ts`) | `TauriLocalStore implements ILocalStore`, calling the generated `commands.replica*` from `src/bindings.ts` (injectable as `Pick<typeof commands, "replicaOpen"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | "replicaClose" | "replicaClear" | "replicaGetAccessState" | "replicaSetAccessState" | "replicaGetCursors" | "replicaApplyBatch" | "replicaPurgeScope" | "replicaGetRow" | "replicaListRows" | "replicaSearchIssues" | "replicaEnqueue" | "replicaListOutbox" | "replicaRemoveOutbox" | "replicaBumpAttempts" | "replicaReject" | "replicaListRejected" | "replicaDismissRejected" | "replicaListPendingHydration" | "replicaGetChildHead">`, like `tauri-todo.repository.ts:5-13`); `static open(profile: { deploymentUrl; userId; workspaceId }): Promise<TauriLocalStore>`calls`commands.replicaOpen(deploymentUrl, userId, workspaceId)`and keeps the key;`clear()`calls`replicaClear`; `close(): Promise<void>`(not on`ILocalStore`) calls `replicaClose`; it parses and stringifies `dataJson`and`argsJson` |
| Modify     | `package.json`                                           | Add `@rumik/infra-sync` (`workspace:*`) to `dependencies` (not `devDependencies`: issue 19's runtime code imports `createConvexSyncTransport` from it; issue 19 adds `@rumik/sync-react` separately)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Modify     | `docs/features/desktop-tauri.md`                         | A "Replica" section: path, tables, the generic-rows decision                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Schema (`REPLICA_MIGRATIONS[0]`):

```sql
CREATE TABLE rows (tbl TEXT NOT NULL, id TEXT NOT NULL, scope_key TEXT NOT NULL, rev INTEGER NOT NULL,
  data TEXT NOT NULL CHECK (json_valid(data)), PRIMARY KEY (tbl, id));
CREATE INDEX rows_scope ON rows (scope_key, tbl);
CREATE TABLE sync_cursors (scope_key TEXT PRIMARY KEY, last_seq INTEGER NOT NULL);
CREATE TABLE access_state (singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  access_version INTEGER NOT NULL, scopes TEXT NOT NULL);           -- scopes: JSON array
CREATE TABLE outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
  scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0);
CREATE TABLE rejected_outbox (operation_id TEXT PRIMARY KEY, fn TEXT NOT NULL, args TEXT NOT NULL,
  scope_key TEXT NOT NULL, created_at INTEGER NOT NULL, code TEXT NOT NULL, message TEXT NOT NULL,
  rejected_at INTEGER NOT NULL);
CREATE TABLE pending_hydration (root_kind TEXT NOT NULL, root_id TEXT NOT NULL, scope_key TEXT NOT NULL,
  PRIMARY KEY (root_kind, root_id));
CREATE TABLE child_heads (root_id TEXT NOT NULL, child TEXT NOT NULL, head_rev INTEGER NOT NULL,
  scope_key TEXT NOT NULL, PRIMARY KEY (root_id, child));
CREATE VIRTUAL TABLE issue_search USING fts5(id UNINDEXED, scope_key UNINDEXED, title, body,
  tokenize = 'unicode61 remove_diacritics 2');
```

Rules:

- `profile_file_name(deployment_url, user_id, workspace_id)` = first 32 hex chars of
  `sha256(deployment_url + "\n" + user_id + "\n" + workspace_id)` + `.db`; this string is also the
  profile key. The file lives in `<app_data_dir>/replicas/`. Profiles never share a file.
- `replica_open(app: AppHandle, replicas: State<Replicas>, deployment_url: String, user_id: String,
workspace_id: String) -> Result<String, String>` resolves `app.path().app_data_dir()` (needs
  `tauri::Manager`), creates `<app_data_dir>/replicas/` when missing (`create_dir_all`) and calls
  `ReplicaStore::open(path)` on `<app_data_dir>/replicas/<profile_file_name>`. When that key is already open it reuses the connection; when
  another key is open it replaces it (the old file stays on disk), so one profile is open at a time.
  It returns the key. Every other command takes `profile_key` first; a key that is not the open one
  → `"Replica is not open"`.
- DTOs (`dto.rs`, `#[derive(Debug, Clone, Serialize, Deserialize, Type)]`,
  `#[serde(rename_all = "camelCase")]`, numbers `f64`, JSON as text): `LocalRowDto { table, id,
scope_key, rev: f64, data_json }`; `RowKeyDto { table, id }`; `RootRefDto { root_kind, root_id,
scope_key }` (for `hydrate`); `RootKeyDto { root_kind, root_id }` (for `hydrated` and `list_pending_hydration`, matching issue 15's types); `CursorDto { scope_key, seq: f64 }`; `ChildHeadDto { root_id, child, head_rev: f64,
scope_key }`; `LocalBatchDto { upserts: Vec<LocalRowDto>, deletes: Vec<RowKeyDto>, cursor:
Option<CursorDto>, hydrate: Vec<RootRefDto>, hydrated: Vec<RootKeyDto>, child_heads:
Vec<ChildHeadDto>, child_head_deletes: Vec<String> }` (issue 16; `DELETE FROM child_heads WHERE root_id = ?` per id); `OutboxItemDto { operation_id, #[serde(rename = "fn")] fn_name, args_json,
scope_key, created_at: f64, attempts: f64 }`; `RejectedItemDto` (the same fields plus `code`, `message`,
  `rejected_at: f64`, written out, no `flatten`); `AccessStateDto { access_version: f64, scopes:
Vec<String> }`; `RowFilterDto { scope_key: Option<String> }` for `list_rows`. `get_cursors`
  returns `Vec<CursorDto>` (the TypeScript side builds the record); `get_child_head` returns
  `Option<f64>`; `list_pending_hydration` returns `Vec<RootKeyDto>`. Every `Vec` field of `LocalBatchDto` carries `#[serde(default)]`, because the TypeScript `LocalBatch` leaves `hydrate`, `hydrated`, `childHeads` and `childHeadDeletes` optional and an absent key must deserialize as empty. All statements are fixed and
  parameterized.
- `apply_batch`: one transaction; upserts write `rows`. For `tbl = "issues"` the search title is
  `fold_title` (below) of `SELECT json_extract(data, '$.title') FROM rows WHERE tbl = 'issues' AND id = ?`,
  read back right after the `rows` upsert (a NULL or non-string title folds as `""`, so the search title is empty), so Rust never parses an issue's JSON and the `json_valid`
  CHECK rejects bad text inside SQL first (AC3 depends on it); the FTS `title` stores the folded words joined by single spaces; `tbl =
"bodies"` sets the search `body` of `data.rootId` (the issue id) to the body's plain text (the only
  place Rust parses JSON); deletes remove from both. Cursor, `hydrate` (insert into
  `pending_hydration`), `hydrated` (delete the matching rows), `childHeads` and `childHeadDeletes` go in the same
  transaction. `issue_search` has columns `id UNINDEXED, scope_key UNINDEXED, title, body`; FTS5 has
  no update-in-place, so each change reads the old row with `SELECT rowid, title, body FROM
issue_search WHERE id = ?`, deletes it by rowid and inserts the merged row:
  - upsert of an issue sets `title` and `scope_key` (the issue's current scope, so a move rewrites
    it; a missing row is inserted with `body = ''`);
  - upsert of a body sets `body` (a missing row is inserted with `title = ''` and the body row's
    `scopeKey`: invisible to search, which joins to `rows`, until the issue arrives and overwrites
    `scope_key`; `purge_scope` removes it by `scope_key`);
  - deleting a body sets `body = ''`; deleting an issue deletes its search row.
- `fold_title(s: &str) -> Vec<String>` in `replica/store.rs`: NFD (`unicode_normalization::UnicodeNormalization::nfd`), drop chars where
  `unicode_normalization::char::is_combining_mark`, lowercase, split into runs of `c.is_alphabetic() || c.is_numeric()`. It is the Rust twin of
  `titleWords` (issue 15), used at index and query time. Parity fixture `packages/application/src/sync/__tests__/titleWords.fixture.json` (created by issue 15 with keys `inputs` and `expected`):
  inputs `["Café", "Cáfe", "Año", "naïve-test 2"]`, expected `[["cafe"], ["cafe"], ["ano"], ["naive", "test", "2"]]`; a TypeScript test
  (`titleWords.test.ts`, same folder) and Rust `fold_title_matches_the_fixture` (`include_str!`, parsed with `serde_json`) assert the same. Non-Latin scripts are out of scope.
- Plain text of a ProseMirror document: depth-first walk, concatenate every `text` node, append one
  space after each non-`text` node that has `content` (blocks) and after `hardBreak`; then collapse
  whitespace runs and trim. The desktop never extracts text itself: search uses only this.
- `purge_scope(scope_key, rejected_at)`: one transaction deleting `rows`, `issue_search`,
  `sync_cursors`, `pending_hydration` and `child_heads` for the scope (all carry `scope_key`), and
  moving its `outbox` rows to `rejected_outbox` with code `ACCESS_LOST`, message
  `"You lost access to this scope."` and the given `rejected_at`.
- `search_issues(text)`: `SELECT r.* FROM rows r WHERE r.tbl = 'issues' AND r.id IN (SELECT id FROM
issue_search WHERE issue_search MATCH ?1) AND json_extract(r.data, '$.archivedAt') IS NULL ORDER BY
json_extract(r.data, '$.updatedAt') DESC, r.id ASC LIMIT 50` (no table alias on `issue_search`: the
  `MATCH` names the table) (no FTS rank, as issue 15 orders
  `MemoryLocalStore`). `?1` is built from `fold_title(text)`: `title:"w1"* AND title:"w2"*`,
  each word quoted with `"` doubled, so the `body` column never matches; no words → empty list.
  Stop if FTS5 rejects a built query. With `unicode61 remove_diacritics 2` this is the semantics
  `MemoryLocalStore` implements, so one contract suite covers both. Parity is tested on the fixture above (ASCII plus
  `é`, `á`, `ñ`, `ï`); non-Latin scripts are not tested: a documented limit in `docs/features/desktop-tauri.md`.
- `enqueue(profileKey, item, optimistic: Option<LocalRowDto>)`: one transaction inserts the outbox
  row and upserts the optimistic `rows` row (and its `issue_search` row), matching issue 15's atomic
  `ILocalStore.enqueue(item, optimistic?)`; `TauriLocalStore.enqueue` forwards both in one
  `replica_enqueue` call.
- `replica_clear(profileKey)` empties every table in one transaction (`rows`, `sync_cursors`, `access_state`, `outbox`, `rejected_outbox`, `pending_hydration`, `child_heads` and the virtual table `issue_search`, with `DELETE FROM`) and keeps the connection, so
  the store stays usable like `MemoryLocalStore.clear()` and the contract holds; it is what
  "Sign out and remove local data" (issue 19) calls, followed by `replica_close`, which only drops
  the connection. The empty file stays on disk.
- Test first: write the `#[cfg(test)] mod tests` in `replica/mod.rs` before `ReplicaStore` exists,
  so the first red is a compile error, then add the module until each test fails for its own reason.
- Rust tests call `ReplicaStore::open` on a fresh temp dir: `let dir =
std::env::temp_dir().join(format!("rumik-replica-{}", uuid::Uuid::new_v4()));
std::fs::create_dir_all(&dir)?;` then `ReplicaStore::open(&dir.join("t.db"))`. They test
  `profile_file_name` directly and never use `tauri::test`. `#[cfg(test)]` helpers carry no dead-code
  risk; a non-test helper used only by tests gets `#[cfg(test)]`.
- `json_extract` needs SQLite's JSON functions: `libsqlite3-sys-0.38.2/build.rs:160` compiles with
  `-DSQLITE_ENABLE_JSON1` (and `:159` FTS5), on SQLite 3.53.2 (`sqlite3/sqlite3.c:470`), where JSON is
  built in anyway (rusqlite `bundled`, `Cargo.toml:22`).

Commands, one table for both sides. Every command returns `Result<T, String>` (TypeScript: a
`Promise<T>` that rejects with the string; the generated functions are `__TAURI_INVOKE<T>(…)`, `src/bindings.ts:9-34`): `ReplicaError` collapses with `.to_string()`, the same
step as `error.rs:24` `to_message`, and `ErrorHandlingMode::Throw` (`bindings.rs:25`, the only mode in use) makes the generated function
return `Promise<T>` and throw on error. The `export_bindings` test is at `bindings.rs:35`. Rust parameters are snake_case, the generated TypeScript camelCase. Every
command except `replica_open` takes `profile_key: String` first. `TauriLocalStore` maps `undefined`
to `null` for each `Option` argument (`cursor`, `optimistic`, `filter`) before calling.

| Rust (after `profile_key`)                                                             | TypeScript (after `profileKey`)                   | `T`                                                                   |
| -------------------------------------------------------------------------------------- | ------------------------------------------------- | --------------------------------------------------------------------- |
| `replica_open(app, replicas, deployment_url, user_id, workspace_id)` (no key)          | `replicaOpen(deploymentUrl, userId, workspaceId)` | `String` (the key)                                                    |
| `replica_close()`                                                                      | `replicaClose()`                                  | `()`                                                                  |
| `replica_clear()`                                                                      | `replicaClear()`                                  | `()`                                                                  |
| `replica_get_access_state()`                                                           | `replicaGetAccessState()`                         | `Option<AccessStateDto>`                                              |
| `replica_set_access_state(state: AccessStateDto)`                                      | `replicaSetAccessState(state)`                    | `()`                                                                  |
| `replica_get_cursors()`                                                                | `replicaGetCursors()`                             | `Vec<CursorDto>`                                                      |
| `replica_apply_batch(batch: LocalBatchDto)`                                            | `replicaApplyBatch(batch)`                        | `()`                                                                  |
| `replica_purge_scope(scope_key: String, rejected_at: f64)`                             | `replicaPurgeScope(scopeKey, rejectedAt)`         | `()`                                                                  |
| `replica_get_row(table: String, id: String)`                                           | `replicaGetRow(table, id)`                        | `Option<LocalRowDto>`                                                 |
| `replica_list_rows(table: String, filter: Option<RowFilterDto>)`                       | `replicaListRows(table, filter)`                  | `Vec<LocalRowDto>`                                                    |
| `replica_search_issues(text: String)`                                                  | `replicaSearchIssues(text)`                       | `Vec<LocalRowDto>` (the matching `issues` rows; no separate hit type) |
| `replica_enqueue(item: OutboxItemDto, optimistic: Option<LocalRowDto>)`                | `replicaEnqueue(item, optimistic)`                | `()`                                                                  |
| `replica_list_outbox()`                                                                | `replicaListOutbox()`                             | `Vec<OutboxItemDto>`                                                  |
| `replica_remove_outbox(operation_id: String)`                                          | `replicaRemoveOutbox(operationId)`                | `()`                                                                  |
| `replica_bump_attempts(operation_id: String)`                                          | `replicaBumpAttempts(operationId)`                | `f64` (the new count; issue 15's poison rule)                         |
| `replica_reject(item: OutboxItemDto, code: String, message: String, rejected_at: f64)` | `replicaReject(item, code, message, rejectedAt)`  | `()`                                                                  |
| `replica_list_rejected()`                                                              | `replicaListRejected()`                           | `Vec<RejectedItemDto>`                                                |
| `replica_dismiss_rejected(operation_id: String)`                                       | `replicaDismissRejected(operationId)`             | `()`                                                                  |
| `replica_list_pending_hydration()`                                                     | `replicaListPendingHydration()`                   | `Vec<RootKeyDto>`                                                     |
| `replica_get_child_head(root_id: String, child: String)`                               | `replicaGetChildHead(rootId, child)`              | `Option<f64>`                                                         |

| Edge case                                               | Expected behavior                                                                                              |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Exit then enter, and enter then exit, for one issue     | Row kept with the new scope and still found by search (the engine decides; the store applies batches in order) |
| App killed during `apply_batch`                         | Transaction rolled back; cursor unchanged, so the batch is pulled again                                        |
| Search text `fix "quoted`                               | Words `fix` and `quoted` (the quote is a separator); no FTS syntax error                                       |
| `replica_enqueue` whose optimistic upsert fails         | The outbox row is not stored either                                                                            |
| A body arrives before its issue                         | Search row with an empty title, not returned; the issue's later upsert fills the title                         |
| Purge of a scope with pending hydration and child heads | Their rows for the scope are gone too                                                                          |
| Two workspaces of one user                              | Two files, two keys; opening the second replaces the open connection (the first file stays on disk)            |
| A newer schema file opened by an older build            | `user_version` above the list length → error `"Replica was written by a newer version"`, nothing run           |
| Upsert of a body, then deleting it                      | Search `body` set, then `''`; the issue stays findable by title                                                |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC4 and failure 9, desktop part (outcome O10): after `purge_scope`
      the scope has no rows, no search hits and no cursor, and its outbox rows are in
      `rejected_outbox` — Rust test `replica::tests::purge_scope_empties_rows_search_and_cursor`.
- [ ] **AC2** (judgment) Outcome O11: applying the engine's batches for exit-then-enter and
      enter-then-exit keeps the row and its search hit — Rust test
      `replica::tests::exit_then_enter_and_enter_then_exit_keep_the_row` (batches built as issue 15's
      `apply.ts` produces them, written out by hand in the test).
- [ ] **AC3** (judgment) Atomic batches, quoted search, profile isolation and the newer-schema guard
      match the edge cases — Rust tests `replica::tests::apply_batch_is_atomic` (a batch whose first
      upsert is valid and whose second has `dataJson` `"{"`, which the `json_valid` CHECK rejects:
      afterwards neither row, no cursor and no search row exist),
      `replica::tests::search_quotes_user_text` (also asserts the limit of 50 and `updatedAt` DESC then `id` ASC order),
      `replica::tests::profiles_use_separate_files`, `replica::tests::refuses_a_newer_schema` (open a temp file, `store.conn.execute_batch("PRAGMA user_version = 99")`, drop it, `ReplicaStore::open` again → `NewerSchema`),
      `replica::tests::enqueue_with_optimistic_row_is_atomic`, `replica::tests::body_and_title_updates_merge_in_search`,
      `replica::tests::search_folds_e_acute_and_n_tilde` (titles `Café`, `Año`, `Cafe` found by `cafe`/`ano`/`café`), `replica::tests::fold_title_matches_the_fixture`,
      `replica::tests::move_updates_search_scope` (an issue upsert in a new scope, then `purge_scope` of the old one keeps the hit),
      `replica::tests::bump_attempts_counts`.
- [ ] **AC4** (judgment) `TauriLocalStore` passes `runLocalStoreContract` with `mockIPC` (the
      pattern of `tauri-todo.repository.test.ts:17`) routing each `replica_*` command to a
      `MemoryLocalStore` after parsing the DTOs. Each `make()` creates a fresh in-memory map, installs
      its `mockIPC` handler over it and calls `TauriLocalStore.open` (so `replicaOpen`) with a new
      profile id, so tests never share state; this checks command names, argument keys and the DTO
      conversion, while the SQL semantics are covered by the Rust tests —
      `src/infrastructure/tauri-local-store.test.ts`.
- [ ] **AC5** (mechanical) `db.rs` `MIGRATIONS` is unchanged (`git diff --stat` shows no change to
      `db.rs`), and `src/bindings.ts` is regenerated and committed — run `bun run --cwd
apps/desktop-tauri bindings` first, then `bun run --cwd apps/desktop-tauri verify:rust` passes
      (its stale-bindings check needs the regenerated file).

## Verification

```sh
bun run --cwd apps/desktop-tauri bindings
cargo test --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml replica::
bun run --cwd apps/desktop-tauri verify:rust
bun run --cwd apps/desktop-tauri test
bun run format
bun run verify
```

## Stop and escalate if

- `cargo` cannot fetch crates (`sha2`, `unicode-normalization`) from the registry, or `cargo test` fails to link a system
  library: report the error; do not vendor crates or change Tauri features.
- `CREATE VIRTUAL TABLE … USING fts5` fails at runtime ("no such module: fts5") despite the bundled
  build flag.
- tauri-specta `=2.0.0-rc.25` cannot export a command with the DTO shapes above without a version
  bump (all three crates move together, `Cargo.toml:27-31`).
