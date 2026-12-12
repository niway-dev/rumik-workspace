---
title: Verification, CI and release gates
description: One definition of green run by the pre-push hook and the release gate; no workflow runs on pull requests
lastVerified: 2026-12-09
paths:
  - package.json
  - lefthook.yml
  - turbo.json
  - .github/workflows
  - release-please-config.json
  - apps/desktop-tauri/scripts/verify-rust.sh
---

## What it does

Decides where checks run and what blocks a release. The owner's machine runs the checks before every push; for a desktop release a Linux gate re-runs them on the exact tagged commit before anything is signed or published. No workflow reacts to a pull request. `release.yml` versions the web app and Convex with release-please, and the production deploy it chains is gated by the same `verify` (see [production-deploy](production-deploy.md)).

## How it works

- Root `verify` runs lint, `oxfmt --check`, `env:check`, the package builds (`@rumik/*`), type-check and tests (`turbo run test` plus the Bun script tests in `scripts/`). The Lefthook pre-push runs it on every push.
- The desktop app adds `verify:rust` (cargo fmt, clippy with warnings denied, cargo test, then a stale-`bindings.ts` check). The pre-push runs it only when a push touches `apps/desktop-tauri/src-tauri/` or `packages/i18n/messages/` (the tray embeds them).
- `release-desktop-tauri.yml` runs on a `desktop-tauri-v*.*.*` tag or by dispatch. Its first job is a Linux gate: the tag-matches-`tauri.conf.json`-version check, `verify`, `verify:rust`. The macOS arm64 and x64 jobs `need` it, so a red gate spends no macOS minute and publishes nothing. The gate also fails when a `VITE_*` repository variable the build inlines is unset. The macOS jobs sign, notarize and attach DMGs, updater bundles and `latest.json` to a draft prerelease.
- `publish-desktop-update-feed.yml` runs when a release is published (only `desktop-tauri-v*` ones do anything) or by dispatch with a tag: it checks `latest.json` names that version and both macOS architectures, then copies it to the fixed `desktop-tauri-latest` release the updater polls (see [desktop-tauri](desktop-tauri.md)).
- `ci-desktop-tauri.yml` and `pr-validation.yml` are `workflow_dispatch` only, for rehearsing a risky change (lockfile, workflows, `scripts/`, build config) in a clean environment.
- `release.yml` runs on a push to `main`: release-please keeps a release pull request open, and merging it creates the `v<version>` tag and calls `deploy-production.yml` as a job. `deploy-production.yml` (callable, or dispatched by hand to redeploy a ref) runs `verify`, deploys Convex, then the Worker. It has no push trigger.
- Callers of the checks: `lefthook.yml` and `release-desktop-tauri.yml` call `verify` and `verify:rust`; `ci-desktop-tauri.yml` calls `verify:rust` plus the app's own build and test; `pr-validation.yml` copies individual commands instead (see Gotchas).
- Workflow headers name their tier; `release-desktop-tauri.yml` has a tier but no reopen condition.
- Cache keys use inputs (`bun.lock`, `turbo.json`), never the commit SHA. Release jobs only restore. The Rust cache is saved only when `ci-desktop-tauri.yml` runs on `main`, so dispatch it there after a `Cargo.lock` change to warm the release gate.

## Decisions

- **Nothing runs on pull requests:** with one owner and no branch protection a PR check is a notification, not a gate, and the pre-push runs the same commands in seconds. A past PR merged before its failing Linux clippy check finished. _Rejected:_ path-filtered, cached per-PR checks (still billed per push and still advisory); a cache-cleanup workflow (no PR caches exist to clean). _Reopen when:_ a second person merges to `main`, branch protection makes `verify` a required check, or a release gate catches what the pre-push missed.
- **Every desktop release is gated by `verify` on the tagged SHA:** the hook can be bypassed with `LEFTHOOK=0`, so the gate is the backstop. _Rejected:_ gating inside the macOS job (pays the expensive runner first). _Reopen when:_ releases become frequent enough that filtered installs and warm caches pay off.
- **No lifecycle scripts:** there is no `postinstall` anywhere; `prepare` only installs the hooks. A native step needs an explicit script. This follows the hub's native-dependencies rule (determinism, supply-chain shape), not a time saving: the workspace install itself dominates job time. _Rejected:_ a root `postinstall` that fetched a native binary (the earlier Electron setup; hides a download inside every install). _Reopen when:_ a native step must run on every install and cannot be an explicit script.
- **One script per check, never copied:** `verify` and `verify:rust` are the definitions, so a change is made there, not in one caller. _Rejected:_ commands copied into each workflow; `pr-validation.yml` did this and drifted (it skips `env:check`). _Reopen when:_ a caller needs a strict subset of the checks.

## Gotchas

- **`bun run verify` is the one definition of green:** lint, format check, `env:check`, package builds, type-check, tests. A pre-push can be bypassed with `LEFTHOOK=0`.
- **`pr-validation.yml` is not `verify`:** it runs lint, format, builds, types and tests but skips `env:check` (`.github/workflows/pr-validation.yml:54-68`), and its comment (`:33`) names a `cache-cleanup.yml` that does not exist.
- **Tags made with `GITHUB_TOKEN` start no workflow:** that is why the deploy is a job in `release.yml`, and why `desktop-tauri-v*` tags are pushed by hand.
- **Linux-only failures** (for example `cfg(target_os)` code that compiles on macOS) surface only on a release or a dispatch of `ci-desktop-tauri.yml`; run `bun run verify:rust` or dispatch it before pushing macOS-only Rust.
- Release secrets live in the GitHub Environment `production`; the workflow header lists them. Without them the release fails on purpose. Windows and Linux are not released.
- See also [desktop-tauri](desktop-tauri.md) for the updater and signing keys.
