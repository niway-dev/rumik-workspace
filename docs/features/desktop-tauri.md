---
title: Desktop app (Tauri)
description: Local-first Tauri 2 desktop client that runs the shared use cases in the webview over a Rust SQLite core
lastVerified: 2026-12-10
paths:
  - apps/desktop-tauri
  - apps/desktop-tauri/src-tauri/src/bindings.rs
  - apps/desktop-tauri/src/bindings.ts
  - apps/desktop-tauri/src-tauri/tauri.conf.json
  - apps/desktop-tauri/src-tauri/capabilities/default.json
  - apps/desktop-tauri/src-tauri/src/replica
  - apps/desktop-tauri/src/infrastructure/tauri-local-store.ts
---

## What it does

A desktop app that keeps everything on the device: todos in a SQLite file, settings (locale and theme) in a JSON file, a translated tray menu, close-to-tray, and a background update check in release builds. It makes no network calls except that update check. It is the app's own adapter of the `ITodoRepository` port in `packages/domain`; the server has no adapter of it.

## How it works

- The use cases from `@rumik/application` run unchanged in the webview, over `TauriTodoRepository` (`src/infrastructure/tauri-todo.repository.ts`). Each adapter method is one typed Tauri command; the webview never sends SQL.
- The Rust core (`src-tauri/src/`) owns storage: `db.rs` opens `app.db` in the app data dir (WAL, foreign keys on) and runs an ordered list of migrations, each in its own transaction and recorded in `PRAGMA user_version`. `todos.rs` holds fixed, parameterized SQL scoped by `user_id`. `settings.rs` owns `settings.json` (write-then-rename) and is the only place that changes settings.
- Every settings change, from the Settings screen or the tray, goes through one apply step that persists, sets the window theme, rebuilds the tray menu and emits `settings-changed`, so file, tray and UI agree. The renderer follows `prefers-color-scheme` and toggles `.dark`.
- `tray.rs` embeds the `packages/i18n/messages/*.json` catalogs at compile time. Closing the window hides it; Quit lives in the tray; on macOS the Dock icon reopens the window.
- `bindings.rs` registers every command and event. `src/bindings.ts` is generated from it by tauri-specta and committed (`bun run bindings`).
- `updater.rs` (release builds only) checks the endpoint in `tauri.conf.json` on launch, downloads and installs in the background, and the new version runs from the next launch. A failed check is logged, never fatal.
- Shared packages (`domain`, `application`, `i18n`, `tokens`) are devDependencies that Vite bundles into `dist/`.

## Replica

The per-profile replica is what `ILocalStore` keeps on disk (the sync engine and its ports are in [scoped-sync](scoped-sync.md)). The sign-in screen and the engine start that open it are under [Accounts and sync](#accounts-and-sync).

- **Files:** one SQLite file per profile at `<app data>/replicas/<key>`, where the key (also the profile key every command takes) is the first 32 hex characters of `sha256(deploymentUrl \n userId \n workspaceId)` plus `.db`. Two users or two workspaces never share a file. One profile is open at a time: opening another key replaces the connection and leaves the first file on disk. The Todo starter keeps its own `app.db`.
- **Schema** (`src-tauri/src/replica/schema.rs`, its own `REPLICA_MIGRATIONS` and `user_version`; a file with a higher version than the build knows is refused with "Replica was written by a newer version"): `rows (tbl, id, scope_key, rev, data)` holds every synced table as a JSON document, with a `json_valid` CHECK. Beside it: `sync_cursors`, `access_state`, `outbox`, `rejected_outbox`, `pending_hydration`, `child_heads`, and `issue_search`, an FTS5 index of `title` and `body` (`unicode61 remove_diacritics 2`), with `issue_search_ids` giving each issue id the rowid of its search row.
- **Commands:** one per `ILocalStore` method (`replica_*`), each taking the profile key first; `TauriLocalStore` (`src/infrastructure/tauri-local-store.ts`) maps them to the port. DTOs carry JSON as text (`dataJson`, `argsJson`) and numbers as `f64`. Commands are `async` so a bootstrap batch of thousands of rows does not block the main thread.
- **Search:** `apply_batch` keeps `issue_search` in step with `rows` inside the same transaction. An issue upsert sets the title (folded by `fold_title`, the Rust twin of `titleWords`; both assert `titleWords.fixture.json`) and the issue's scope; a body upsert sets the body text (the one place Rust parses a row, walking the ProseMirror JSON to plain text); deleting a body clears only the body. `search_issues` matches the `title` column only, every word as a prefix, newest first, at most 50. Non-Latin scripts are not folded or tested: a known limit.
- **Purge:** `purge_scope` deletes the scope's rows, search rows, cursor, pending hydration and child heads, and moves its outbox items to `rejected_outbox` as `ACCESS_LOST`, in one transaction.

## Accounts and sync

`AccountGate` (`src/features/account/`) sits around the Issues tab; the Todo starter tabs stay local and unauthenticated. It routes five states: a sign-in form (email and password; sign-up is a link to the web app, copyable because the webview opens no browser), a workspace picker (a single workspace, or the one remembered in `rumik.lastWorkspace`, opens without a click), the open replica, an "offline, sign in once" notice, and a loading splash.

- **Engine lifecycle:** `DesktopSyncProvider` opens one `TauriLocalStore` per profile, starts `createSyncEngine` over `createConvexSyncTransport(client, workspaceId)` with body prefetch, starts the engine only once the Convex client holds a valid token (an offline launch reads the replica at once, but after a reconnect the socket can return before the token, and a round sent then would read as an expired session), and nudges `syncOnce()` when the connection returns and on the window `online` and `offline` events. The Issues tab is hidden, not unmounted, so leaving it keeps the engine running. Opens and closes run through one serial queue, because `TauriLocalStore.open` keys the Rust connection by the profile file and a second open would replace the first; teardown is `engine.stop()`, `await engine.idle()`, then `store.close()`, never earlier.
- **Sign-out:** "Sign out" closes the engine and keeps the replica; "Sign out and remove local data" clears it, after an inline confirmation when the outbox holds changes that never synced. An `UNAUTHENTICATED` from the engine closes the replica the same way, ends the stale client session and returns to the sign-in form. Either sign-out also forgets `rumik.lastWorkspace`.
- **Offline launch:** `rumik.lastProfile` caches the signed-in profile. If the Convex socket is not up three seconds after launch, the gate opens the cached replica and the engine waits for the connection; with no cache it asks the user to connect. This trusts the cached profile without a live check, and the replica is only data the same user already synced. The one-shot guard keeps a later sign-out or expiry from reopening it while still offline.
- **Issue screen:** `DesktopShell` (`src/features/issues/`) is the signed-in screen, inside `AccountGate`: the v5 sidebar lists the warm teams (a team whose `team:<id>` is in the access state) by key with their open counts, and the main area is one `TeamIssuesScreen` (list or board, layout in `rumik.desktop.view`; last team in `rumik.lastTeam:<workspaceId>`), a header search over every warm team (150 ms debounce, `store.searchIssues`), and a peek whose status and priority menus write through `engine.write` with an optimistic row. A team that leaves the access state keeps its screen, which says so, while the sidebar drops it. The body is read only (Tiptap, not editable). The sidebar footer is the one `role="status"` (`footerStateOf` is a desktop copy of the web app's mapping, without its rejected-changes drawer) and holds the account menu (`AccountMenu`, which reaches the gate's close action through a context). The screens read the replica only, so they render offline; `useScopeReady` (the scope has a cursor) separates "still downloading" from "empty". _Not built yet:_ a desktop new-issue dialog, drafts, description editing.
- **Known items:** `DESKTOP_ORIGINS` keeps `http://localhost:1420` and the CSP keeps the `127.0.0.1` entries in release builds, since one build configuration serves dev and release; `authClient.signOut()` while offline may leave the `localStorage` session behind until the next online start.
- **Duplicate `convex` copies:** the bun store holds two physical copies of `convex`, so `instanceof ConvexError` fails across the app and `@rumik/infra-sync`; the transport recognises the error by `Symbol.for("ConvexError")` (this also protects the web app).

## Contracts

- **No SQL over IPC:** every storage operation is a named command with fixed SQL. `capabilities/default.json` grants only `core:default`; the updater runs from Rust, so the webview has no updater permission. The CSP allows `'self'` plus the IPC endpoints.
- **Rust re-checks, TS decides:** domain rules (Zod, use-case invariants) run in the webview; Rust enforces types, the 500-character title limit and `user_id` scoping.
- **Timestamps** cross as epoch-millisecond `f64`; specta types that as `number | null` and the adapter treats `null` as a broken contract.
- **Locale parity:** the Rust `Locale` enum must equal `SUPPORTED_LOCALES`; `src/api/types.ts` asserts it at compile time, so a new locale fails `check-types` until Rust has it.

## Decisions

- **Hybrid split, use cases in TypeScript and storage in Rust:** reuses the domain the server shares and keeps the port honest. _Rejected:_ SQL from the webview via `@tauri-apps/plugin-sql` (arbitrary SQL crosses the trust boundary and the plugin has no transaction API); everything in Rust (duplicates the TS domain); a Node or Bun sidecar (ships a JS runtime, the cost Tauri avoids). _Reopen when:_ a second non-TypeScript consumer of the domain appears, or integrity rules must hold against a hostile webview (multi-user data, licensing).
- **tauri-specta for typed IPC, pinned:** command wrappers cannot drift from Rust signatures. `specta`, `specta-typescript` and `tauri-specta` are release candidates pinned with `=` and bumped together. _Rejected:_ `ts-rs` (types only, hand-written wrappers). _Reopen when:_ tauri-specta ships a stable 2.x.
- **Updates from GitHub Releases:** the endpoint is `releases/latest/download/latest.json`, so no bucket or extra secret. _Rejected:_ mirroring the feed to object storage. _Reopen when:_ releases move off GitHub.
- **Updater key separate from Apple signing:** `createUpdaterArtifacts` is false in `tauri.conf.json` so a local bundle works without the private key; the release workflow turns it on. _Rejected:_ artifacts on for every build (each local bundle would need the private key). _Reopen when:_ bundles are built anywhere but the release workflow.
- **One generic `rows` table for every synced table:** the engine already handles rows as JSON documents, so a new synced field or table needs no migration and Rust never mirrors a Convex schema. _Rejected:_ one SQLite table per synced Convex table (a Rust struct, a migration and a DTO for every schema change). _Reopen when:_ a query needs an index on a field inside `data` that `json_extract` cannot serve fast enough.
- **FTS5 rows are found through `issue_search_ids`, not by scanning:** FTS5 cannot index an `UNINDEXED` column, so looking a search row up by issue id scanned the whole index on every upsert; 5,000 issues in one batch took 4.7 s (debug build) and grew with the square of the issue count. With a rowid per id it took 0.3 s. _Rejected:_ the lookup by `WHERE id = ?`. _Reopen when:_ search moves to a different index.
- **Closing a profile that is not open is a no-op:** sign-out can always call `replica_close`. Every other command fails with "Replica is not open" for a key that is not the open one. _Rejected:_ an error on close (sign-out would need to know the state first). _Reopen when:_ a caller needs to tell the two cases apart.
- **Accounts through Better Auth's cross-domain plugin:** the desktop signs in against the Convex site URL with `crossDomainClient`, whose session lives in the webview's `localStorage` and travels in the `Better-Auth-Cookie` header; the server trusts the Tauri origins (`tauri://localhost`, `http://tauri.localhost`, `http://localhost:1420`) and answers CORS preflights. _Rejected:_ a system-browser hand-off with a deep link (more moving parts before a second sign-in method exists). _Reopen when:_ the app adds OAuth providers, or the session must move to the OS keychain.

- **Desktop renders the v5 components through StyleX, with `AppShell fill`:** the issue screen reuses `@rumik/web-ui` instead of a second set. `AppShell` gained an optional `fill` (height 100% instead of the viewport's) because the desktop has a tab header above the shell, and `useReplicaScopes` (warm and bootstrapped scopes) was added to `@rumik/sync-react` so the sidebar can list teams reactively. `vite-tsconfig-paths` replaces the hard `@` alias so web-ui sources resolve their own `@/*`. _Rejected:_ an unlayered CSS-Module override of a StyleX class for the height (a hack that fights the layer order); one query per team for the sidebar (N hooks, no reactive team list). _Reopen when:_ a second consumer of `fill` or `useReplicaScopes` needs a different shape.

## Gotchas

- **One `TauriLocalStore` per profile, closed after the engine stops:** the profile key is the file name, so two stores opened for the same profile share one key and one connection, and closing either drops it for both. The sign-in change that opens the store must hold a single instance per profile and call `close()` only after `engine.idle()`. _Reopen when:_ a caller needs overlapping handles (give each open its own token).
- **One React:** `vite.config.ts` and `vitest.config.ts` dedupe `react` and `react-dom`. Without it a workspace package can resolve its own copy and the window renders blank with a null dispatcher.
- **`dev` vs `dev:renderer`:** `dev` runs `tauri dev`, whose `beforeDevCommand` runs `dev:renderer`. Pointing it at `dev` recurses. Vite must keep port 1420 (`strictPort`) to match `devUrl`.
- **Migrations are append-only:** never edit a shipped step in `db.rs`.
- **`pubkey` in `tauri.conf.json` is the real updater public key:** replacing it without replacing `TAURI_SIGNING_PRIVATE_KEY` (or the reverse) makes every update fail its signature check, and installs already shipped only trust the old key. The `identifier` keys the data directory; changing it after a release orphans installs. A stale comment in `updater.rs` still says the endpoint is a placeholder; it is already set.
- **Release flags:** the release workflow sets both `releaseDraft` and `prerelease`; updates reach users only after the release is published as a normal release.
- **`cfg(target_os)` code** can pass on macOS and fail clippy on Linux; run `bun run verify:rust` before pushing Rust.
- **Desktop palette:** `src/assets/base.css` imports the `desktop` token sheet, and its header comment wrongly calls it the same source as the web apps; see [web-ui-and-tokens](web-ui-and-tokens.md).
- **Tooling:** needs a Rust toolchain and the platform webview prerequisites. Where `verify:rust` runs is in [ci-and-release](ci-and-release.md).
