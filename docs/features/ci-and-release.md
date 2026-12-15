---
title: Verification, CI and release gates
description: One definition of green run by the pre-push hook, every non-draft pull request and the release gates; shared dependencies pinned once
lastVerified: 2026-12-15
paths:
  - package.json
  - lefthook.yml
  - turbo.json
  - .github/workflows
  - release-please-config.json
  - bun.lock
  - scripts/check-dependency-singletons.ts
  - apps/desktop-tauri/scripts/verify-rust.sh
---

## What it does

Decides where checks run and what blocks a release. The owner's machine runs the checks before every push; every non-draft pull request re-runs them on a clean Ubuntu install; for a desktop release a Linux gate re-runs them on the exact tagged commit before anything is signed or published. `release.yml` versions the web app and Convex with release-please, and the production deploy it chains is gated by the same `verify` (see [production-deploy](production-deploy.md)).

## How it works

- Root `verify` runs lint, `oxfmt --check`, `env:check`, the package builds (`@rumik/*`), type-check and tests (`turbo run test` plus the Bun script tests in `scripts/`). The Lefthook pre-push runs it on every push.
- `scripts/check-dependency-singletons.ts` (run by `test:scripts`, so by `verify`; also `bun run deps:check`) fails when a package that must be installed once (`react`, `react-dom`, their `@types`, `convex`, `convex-helpers`, `@convex-dev/*`, `better-auth`, `@sqlite.org/sqlite-wasm`, `@tiptap/core`, `@tiptap/pm`, `@tiptap/react`, the core `prosemirror-*` packages, `effect`, `use-intl`; `zod` and `vite` once per major) resolves to two versions in `bun.lock`, when a workspace lists one without `"catalog:"`, when a peer singleton lacks a root `overrides` pin equal to the catalog, or when a workflow pins its own `bun-version`.
- The Bun version lives once, in the root `packageManager`; every workflow's `setup-bun` reads it with `bun-version-file: package.json`.
- The desktop app adds `verify:rust` (cargo fmt, clippy with warnings denied, cargo test, then a stale-`bindings.ts` check). The pre-push runs it only when a push touches `apps/desktop-tauri/src-tauri/` or `packages/i18n/messages/` (the tray embeds them).
- `release-desktop-tauri.yml` runs on a `desktop-tauri-v*.*.*` tag or by dispatch. Its first job is a Linux gate: the tag-matches-`tauri.conf.json`-version check, `verify`, `verify:rust`. The macOS arm64 and x64 jobs `need` it, so a red gate spends no macOS minute and publishes nothing. The gate also fails when a `VITE_*` repository variable the build inlines is unset. The macOS jobs sign, notarize and attach DMGs, updater bundles and `latest.json` to a draft prerelease.
- `publish-desktop-update-feed.yml` runs when a release is published (only `desktop-tauri-v*` ones do anything) or by dispatch with a tag: it checks `latest.json` names that version and both macOS architectures, then copies it to the fixed `desktop-tauri-latest` release the updater polls (see [desktop-tauri](desktop-tauri.md)).
- `pr-validation.yml` runs on `pull_request` (`opened`, `synchronize`, `reopened`, `ready_for_review`) and by dispatch. Its job is skipped while the pull request is a draft, so a draft spends no minutes and marking it "Ready for review" runs it. It runs `bun install --frozen-lockfile`, `bun run verify`, then the web app build with placeholder `VITE_CONVEX_*` values.
- `ci-desktop-tauri.yml` is `workflow_dispatch` only, for rehearsing a Rust or desktop build change in a clean environment.
- `release.yml` runs on a push to `main`: release-please keeps a release pull request open as a draft (`draft-pull-request: true`), and merging it creates the `v<version>` tag and calls `deploy-production.yml` as a job. `deploy-production.yml` (callable, or dispatched by hand to redeploy a ref) runs `verify`, deploys Convex, then the Worker. It has no push trigger.
- Callers of the checks: `lefthook.yml` and `release-desktop-tauri.yml` call `verify` and `verify:rust`; `pr-validation.yml` calls `verify` plus the web build; `ci-desktop-tauri.yml` calls `verify:rust` plus the app's own build and test.
- Workflow headers name their tier; `release-desktop-tauri.yml` has a tier but no reopen condition.
- Cache keys use inputs (`bun.lock`, `turbo.json`), never the commit SHA. Release jobs only restore. The Rust cache is saved only when `ci-desktop-tauri.yml` runs on `main`, so dispatch it there after a `Cargo.lock` change to warm the release gate.

## Decisions

- **`verify` runs on every non-draft pull request, drafts skip it:** the pre-push runs on the owner's warm `node_modules`, and the v0.1.0 release gate failed on a clean Ubuntu install that the pre-push had passed (a duplicate `convex` instance, see the next decision), so only a clean install catches that class of failure, and it must run before merge, not after the tag. Release pull requests open as drafts (`draft-pull-request: true` in `release-please-config.json`), so release-please's updates spend nothing, and marking one "Ready for review" verifies the release before its tag exists. _Rejected:_ dispatch-only (the previous decision: nobody dispatched it, and the failure surfaced only after the tag was cut); running on drafts too (bills every release-please update); a cache-cleanup workflow (still no PR cache worth cleaning). _Reopen when:_ the pre-push itself runs on a clean install (a container or fresh clone), or PR minutes become a real cost.
- **Packages that must exist once are pinned once and guarded:** `react`, `react-dom`, their `@types`, `convex-helpers`, the `@convex-dev/*` components, `@sqlite.org/sqlite-wasm`, `@tiptap/*` and `use-intl` join `convex`, `better-auth`, `zod` and `typescript` in the root `workspaces.catalog`, and every workspace takes them with `"catalog:"`. Peers that packages request with ranges (`^19`) also get a root `overrides` entry equal to the catalog, or Bun resolves the range to a newer patch. With `linker = "isolated"` Bun makes one copy of a package per set of resolved peer versions: React 19.2.3 (pinned) next to 19.2.4 (from `^19` peers) gave two copies of `convex@1.51.0`; Bun 1.4.5 happened to link `convex` and `convex-helpers` to the same copy, Bun 1.3.4 did not, and `tsc` rejected Convex's nominal types (721 errors in `packages/convex-api`). `scripts/check-dependency-singletons.ts` fails `verify` if a split comes back. `zod` and `vite` are checked once per major, because the docs site (Astro/Starlight) genuinely needs zod 3 and vite 6. _Rejected:_ the hoisted linker (hides the split instead of removing it); overriding `zod` or `vite` globally (Bun overrides are top-level only, so it would force Astro onto zod 4 and vite 7). _Reopen when:_ a workspace genuinely needs a different version of a singleton, or Bun gains scoped overrides.
- **One Bun version, in `packageManager`:** every workflow's `setup-bun` reads `bun-version-file: package.json`, and the guard rejects a fixed `bun-version`, so CI cannot drift from the declared version (it was pinned to 1.3.4 while the owner ran 1.4.5). _Rejected:_ a version per workflow (five copies that drifted together). _Reopen when:_ a job needs a different Bun on purpose.
- **Every desktop release is gated by `verify` on the tagged SHA:** the hook can be bypassed with `LEFTHOOK=0`, so the gate is the backstop. _Rejected:_ gating inside the macOS job (pays the expensive runner first). _Reopen when:_ releases become frequent enough that filtered installs and warm caches pay off.
- **No lifecycle scripts:** there is no `postinstall` anywhere; `prepare` only installs the hooks. A native step needs an explicit script. This follows the hub's native-dependencies rule (determinism, supply-chain shape), not a time saving: the workspace install itself dominates job time. _Rejected:_ a root `postinstall` that fetched a native binary (the earlier Electron setup; hides a download inside every install). _Reopen when:_ a native step must run on every install and cannot be an explicit script.
- **One script per check, never copied:** `verify` and `verify:rust` are the definitions, so a change is made there, not in one caller. _Rejected:_ commands copied into each workflow; `pr-validation.yml` did this and drifted (it skipped `env:check`) until it was switched to `verify`. _Reopen when:_ a caller needs a strict subset of the checks.

## Gotchas

- **`bun run verify` is the one definition of green:** lint, format check, `env:check`, package builds, type-check, tests. A pre-push can be bypassed with `LEFTHOOK=0`.
- **A warm `node_modules` hides duplicate instances:** a local `bun run verify` can pass on an install that a clean CI install would link differently. After a dependency or lockfile change, check with `bun run deps:check`, and if in doubt reinstall from scratch (`rm -rf node_modules apps/*/node_modules packages/*/node_modules && bun install --frozen-lockfile`) and look for two `node_modules/.bun/convex@*` folders.
- **A release pull request marked ready keeps re-running the check:** release-please pushes with `RELEASE_PLEASE_TOKEN` (a personal access token, so its pushes start workflows), and each update to a non-draft release pull request runs `pr-validation.yml` again. Mark it "Ready for review" when you intend to merge, not earlier.
- **`apps/fullstack-fn-and-convex` replica-lock tests flake under full load:** in a cold `turbo run test` across all packages, a test in `src/lib/sync/__tests__/openWebReplica.test.ts` (or a sibling lock test) can time out or fail, on `main` too; the app's suite passes on its own. Re-run before treating it as a regression.
- **Tags made with `GITHUB_TOKEN` start no workflow:** that is why the deploy is a job in `release.yml`, and why `desktop-tauri-v*` tags are pushed by hand.
- **Linux-only failures** (for example `cfg(target_os)` code that compiles on macOS) surface only on a release or a dispatch of `ci-desktop-tauri.yml`; run `bun run verify:rust` or dispatch it before pushing macOS-only Rust.
- Release secrets live in the GitHub Environment `production`; the workflow header lists them. Without them the release fails on purpose. Windows and Linux are not released.
- See also [desktop-tauri](desktop-tauri.md) for the updater and signing keys.
