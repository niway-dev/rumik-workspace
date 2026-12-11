---
title: Desktop app (Tauri)
description: Local-first Tauri 2 desktop client that runs the shared use cases in the webview over a Rust SQLite core
lastVerified: 2026-12-09
paths:
  - apps/desktop-tauri
  - apps/desktop-tauri/src-tauri/src/bindings.rs
  - apps/desktop-tauri/src/bindings.ts
  - apps/desktop-tauri/src-tauri/tauri.conf.json
  - apps/desktop-tauri/src-tauri/capabilities/default.json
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
- **Local single user:** `LOCAL_USER_ID` is a TS constant while Rust still takes `user_id`, keeping the port's shape. _Rejected:_ dropping `user_id` from the Rust commands (changes the port and forces a rewrite when accounts arrive). _Reopen when:_ the app gains accounts or sync.

## Gotchas

- **One React:** `vite.config.ts` and `vitest.config.ts` dedupe `react` and `react-dom`. Without it a workspace package can resolve its own copy and the window renders blank with a null dispatcher.
- **`dev` vs `dev:renderer`:** `dev` runs `tauri dev`, whose `beforeDevCommand` runs `dev:renderer`. Pointing it at `dev` recurses. Vite must keep port 1420 (`strictPort`) to match `devUrl`.
- **Migrations are append-only:** never edit a shipped step in `db.rs`.
- **`pubkey` in `tauri.conf.json` is the real updater public key:** replacing it without replacing `TAURI_SIGNING_PRIVATE_KEY` (or the reverse) makes every update fail its signature check, and installs already shipped only trust the old key. The `identifier` keys the data directory; changing it after a release orphans installs. A stale comment in `updater.rs` still says the endpoint is a placeholder; it is already set.
- **Release flags:** the release workflow sets both `releaseDraft` and `prerelease`; updates reach users only after the release is published as a normal release.
- **`cfg(target_os)` code** can pass on macOS and fail clippy on Linux; run `bun run verify:rust` before pushing Rust.
- **Desktop palette:** `src/assets/base.css` imports the `desktop` token sheet, and its header comment wrongly calls it the same source as the web apps; see [web-ui-and-tokens](web-ui-and-tokens.md).
- **Tooling:** needs a Rust toolchain and the platform webview prerequisites. Where `verify:rust` runs is in [ci-and-release](ci-and-release.md).
