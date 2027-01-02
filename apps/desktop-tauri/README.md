# desktop-tauri

The local-first Tauri 2 desktop client of Rumik: a replica of the member's workspace and the
settings live on the device. The sync engine runs in the webview and the Rust core owns storage. How it works, what it decides and its traps:
[docs/features/desktop-tauri.md](../../docs/features/desktop-tauri.md).

Built with Tauri 2.12, Rust (rusqlite, bundled SQLite), React 19, Vite and CSS Modules.

## Prerequisites

- Rust stable via `rustup`
- Platform webview prerequisites: <https://v2.tauri.app/start/prerequisites/>

## Commands

```bash
bun run dev            # tauri dev: Vite on :1420 + the app window (repo root: bun run dev:desktop-tauri)
bun run test           # renderer tests (Vitest + jsdom)
bun run test:rust      # Rust core tests (also regenerates src/bindings.ts)
bun run verify:rust    # fmt + clippy -D warnings + cargo test + stale-bindings check
bun run bindings       # regenerate src/bindings.ts only
bun run check-types    # tsc
bun run build          # type-check, then vite build -> dist/ (what `turbo run build` runs)
bun run bundle         # tauri build: release binary + .app/.dmg (repo root: bun run bundle:desktop-tauri)
```

`bun run tauri <cmd>` runs any other Tauri CLI command.

### Where the checks run

`verify:rust` is the Rust half of "verified". It runs in three places, always the same script
([ci-and-release](../../docs/features/ci-and-release.md)):

- **pre-push** (Lefthook), when the push touches `src-tauri/` or `packages/i18n/messages/`;
- **the release gate** — the Linux `verify` job that `release-desktop-tauri.yml`'s build jobs
  `needs:`;
- **on demand** — `ci-desktop-tauri.yml`, dispatched from the Actions tab, on Linux and Windows. It also
  builds the Windows and Linux installers and keeps them as workflow artifacts. Dispatch it on `main`
  after a `Cargo.lock` change: that run is the only one that saves the Rust cache, and the release
  gate restores it.

Run it before pushing Rust that was only compiled on macOS: `cfg(target_os = …)` code is the
classic way a change passes locally and fails clippy on Linux. Windows code is compiled only by that
dispatch.

## Why this app exists

The desktop client of Rumik: it keeps a local replica of a member's workspace and shows its issues
offline, using the sync engine shared with the web app (`docs/features/desktop-tauri.md`).

In Tauri the privileged side is Rust, where the TypeScript use cases cannot run. So the split is:

```
webview (TypeScript)                                   Rust core (src-tauri/)
features/issues ─► sync engine (@rumik/application/sync)  replica/ ─► rusqlite
                   └─ TauriLocalStore ─────invoke─────►  #[tauri::command] replica_*
                                                         fixed, parameterized SQL
features/settings ─► window.api.settings ──invoke──►   settings.rs ─► settings.json
                   ◄──── event "settings-changed" ────  (also fired by the tray)
```

The sync engine runs unchanged in the webview. The adapter owns no SQL — each method is one typed
command. `tauri-local-store.test.ts` drives it with Tauri's `mockIPC` standing in for the Rust core,
so the test also checks the command names and argument keys that go over the wire.

The trade-off and the alternatives (SQL from the webview, everything in Rust, a Node sidecar) are
in the feature doc and in the hub's
[tauri-architecture](https://github.com/csdev19/general-knowledge/blob/main/desktop/tauri-architecture.md).

## Layout

```
src-tauri/src/
├── lib.rs        # composition root: plugins, managed state, window + run events
├── bindings.rs   # the typed IPC contract; its test writes ../src/bindings.ts
├── replica/      # the per-profile replica: SQLite schema, store, and the replica_* commands
├── settings.rs   # settings.json store, theme, the settings_* commands, "settings-changed"
├── tray.rs       # native menu, translated from packages/i18n/messages/*.json
└── updater.rs    # update checks, download and install (release builds only)
src/
├── bindings.ts                               # GENERATED — do not edit
├── api/                                      # DesktopApi: settings over the bindings
├── infrastructure/tauri-local-store.ts       # the ILocalStore adapter over the replica_* commands
├── app/, features/, ui/                      # screens and components
└── test/                                     # fake window.api + render helpers
```

## The IPC contract

`src-tauri/src/bindings.rs` registers every command and event. `src/bindings.ts` is generated from
it by [tauri-specta](https://github.com/specta-rs/tauri-specta) and committed. After changing a
command signature, run `bun run bindings` and commit the result — `ci-desktop-tauri.yml` fails on a
stale file.

- tauri-specta for Tauri 2 is a release candidate. `specta`, `specta-typescript` and
  `tauri-specta` are pinned with `=` in `Cargo.toml`; bump the three together.
- Numbers cross as `f64` (an `i64` would need `bigint`); JSON documents cross as text.
- The Rust `Locale` enum mirrors `SUPPORTED_LOCALES`. `src/api/types.ts` asserts at compile time
  that the two agree, so adding a locale to `packages/i18n` fails `check-types` until Rust has it.

## Shared packages

| Package       | Where          | How                                                                  |
| ------------- | -------------- | -------------------------------------------------------------------- |
| `domain`      | webview        | the ports (`ILocalStore`, `ISyncTransport`) and the scope primitives |
| `application` | webview        | the sync engine, given `TauriLocalStore`                             |
| `i18n`        | webview + Rust | `I18nProvider` in the UI; the JSON catalogs embedded for the tray    |
| `tokens`      | webview        | `@import "@rumik/tokens/css/desktop"` in `base.css`                  |

They are `devDependencies`: Vite bundles them into `dist/`, and nothing ships as a Node module.

## Settings, theme and tray

The Rust core owns the settings (`settings.json` in the app config dir). Every change — from the
Settings screen or the tray — goes through `settings::apply`, which persists, sets the window
theme, rebuilds the tray menu and emits `settings-changed`, so the file, the tray and the UI never
disagree.

The theme needs no branching in React: Rust calls `set_theme` on the window, the webview's
`prefers-color-scheme` follows the window appearance, and `app/theme.tsx` toggles `.dark`.

Closing the window hides it; the tray keeps the app alive, and Quit lives in the tray menu. On
macOS, clicking the Dock icon brings the window back.

## Data

Each profile's replica is a SQLite file under `replicas/` in the app data dir
(`~/Library/Application Support/<identifier>/` on macOS). The schema is an ordered list of steps in
`replica/schema.rs`, each run once in its own transaction and recorded in `PRAGMA user_version`.
Append steps; never edit a shipped one. An `app.db` left by the removed Todo starter is not opened
or deleted.

## Security

- `tauri.conf.json` sets a strict CSP (`'self'` plus the IPC endpoints).
- `capabilities/default.json` grants only `core:default`. The app's own commands are the only other
  thing the webview can call; the updater runs from Rust, so it needs no webview permission.
- Rust takes the profile key from the command and uses only fixed SQL, whatever the webview sends.

## Signing, release and auto-update

Already set for Rumik: `identifier` (`dev.rumik.workspace`), `productName` and the window `title`
(`Rumik`), and the updater endpoint. The `identifier` keys the data directory and the update
channel — changing it after the first release orphans existing installs' data.

`plugins.updater.pubkey` holds the public half of the updater key pair. The private half and its
password are `TAURI_SIGNING_PRIVATE_KEY(_PASSWORD)` (Infisical `/signing`, GitHub environment
`production`); replacing the key pair means updating both, and installs signed with the old key
stop accepting updates.

**In CI:** `.github/workflows/release-desktop-tauri.yml` runs `verify` and `verify:rust` on Linux
against the tagged SHA (and fails if the tag does not match the `version` in `tauri.conf.json`),
then builds macOS arm64 and x64 (signed with a Developer ID and notarized), Windows x64 (`.exe`
installer) and Linux x64 (`.AppImage`, `.deb`, `.rpm`), and attaches the installers, the signed
updater bundles and `latest.json` to a draft GitHub Release. The Windows installer has no
OS signature, so SmartScreen warns on the first install; it needs Windows 10 version 2004 or newer. Linux needs glibc 2.39 or newer (Ubuntu
24.04, Debian 13, Fedora 40). The workflow header lists the secrets and
variables, and its gate fails when `VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL` or `VITE_WEB_URL` is
unset. When every platform is built and checked, the workflow publishes the draft and calls
`publish-desktop-update-feed.yml`; merging the release pull request is the only approval, and a
failed job leaves the release a draft. That second workflow copies `latest.json` to the fixed `desktop-tauri-latest`
release the app polls, and the installers with it under names that never change
(`Rumik_aarch64.dmg`), for download links. It also marks the release as the repository's latest and
deletes the desktop releases older than the newest three (`scripts/prune-releases.sh`).

**Locally:** `bun run bundle` builds unsigned installers for the system it runs on. On Windows, run
`scripts/stage-vc-runtime.ps1` first and add `--config src-tauri/tauri.windows-installer.conf.json`;
without them the installer lacks the C++ runtime and the app does not open on a clean machine. Updater artifacts are off in
`tauri.conf.json` (`createUpdaterArtifacts: false`) so this works without the private key; the
workflows turn them on.

In release builds the app checks for an update on launch, every 6 hours and when asked (`Check for
Updates…` in the macOS app menu, or Settings → Preferences → App updates), and downloads it in the
background. When it is ready, the window and the tray menu offer the restart that brings it. macOS and the AppImage also
run it from the next launch; Windows, `.deb` and `.rpm` install it only on that restart. A failed
check is logged, never fatal. Dev builds never check.

## Invariants

- **One React.** `vite.config.ts` and `vitest.config.ts` dedupe `react`/`react-dom`. Workspace
  packages otherwise resolve their own React and every hook fails with `dispatcher is null`,
  leaving a blank window.
- **`dev` vs `dev:renderer`.** `dev` runs `tauri dev`, whose `beforeDevCommand` runs `dev:renderer`
  (plain Vite). Pointing `beforeDevCommand` at `dev` would recurse.
- **Fixed dev port.** Vite must serve on 1420 (`strictPort`), matching `build.devUrl`.
- **Renderer before release builds.** The Rust release build embeds `dist/`; `tauri build` runs
  `bun run build` first through `beforeBuildCommand`.
- **No shared tsconfig.** `tsconfig.json` is self-contained, so the `desktop-local-first` pattern
  can drop `packages/config`.
