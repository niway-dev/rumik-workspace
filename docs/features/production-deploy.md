---
title: Releases and production deploy
description: release-please versions the root product from conventional commits; merging its release pull request gates and deploys Convex and the Worker
lastVerified: 2026-12-15
paths:
  - release-please-config.json
  - .release-please-manifest.json
  - release-please-web-config.json
  - .release-please-web-manifest.json
  - .github/workflows/release.yml
  - .github/workflows/deploy-production.yml
  - .github/workflows/release-web.yml
  - scripts/env-sync-convex-prod.ts
  - apps/fullstack-fn-and-convex/wrangler.jsonc
  - apps/web/wrangler.jsonc
  - packages/convex-api
---

## What it does

Turns commits on `main` into a versioned production release. release-please keeps a release pull request open as a draft; merging it creates the `v<version>` tag, the GitHub Release and `CHANGELOG.md`. The same workflow then runs the production deploy: `bun run verify`, then Convex functions, then the authenticated web app on Cloudflare at `https://app.rumik.dev`. The deploy can also be started by hand to redeploy any ref.

The public marketing site, documentation (`/docs/*`) and blog (`/blog/*`) live in `apps/web` (Astro + Starlight + React/StyleX islands) and have their own independent release-please pipeline (`release-please-web-config.json`, `.release-please-web-manifest.json`, and `release-web.yml`). It watches only `apps/web/**`, maintains a separate draft Release PR (`web-v<version>`), and deploys to Cloudflare Workers Static Assets at `https://rumik.dev` only when that Release PR is merged or dispatched manually.

Scope of `release.yml` is the root product (web app and Convex). The desktop app is released separately by `release-desktop-tauri.yml` on a `desktop-tauri-v*` tag.

## How it works

- `release-please-config.json` sets `draft-pull-request: true` and has a single package `.` with release type `simple`, `initial-version: "0.1.0"`, `bump-minor-pre-major: true`, tags `v<version>` (no component), and `CHANGELOG.md`. `.release-please-manifest.json` starts at `0.0.0` (no prior tag); with `initial-version: "0.1.0"` the first release is `0.1.0`, and while below `1.0.0`, `feat` and breaking changes (`!` / `BREAKING CHANGE`) bump the minor (`0.x -> 0.(x+1).0`) and `fix` bumps the patch (`0.1.0 -> 0.1.1`). Cutting `1.0.0` is an explicit choice (via a `Release-As: 1.0.0` commit footer).
- `simple` keeps the version in `version.txt` and the manifest and never edits a `package.json`, so the workspace packages keep their own versions. The `node` type would rewrite the root `package.json` version only; `simple` was picked because nothing reads that field.
- The release pull request stays a draft while release-please updates it, so `pr-validation.yml` skips it. Marking it "Ready for review" runs `bun run verify` and the web build on a clean Ubuntu install; merge only when that check is green (see [ci-and-release](ci-and-release.md)).
- `release.yml` runs on every push to `main`. The `release-please` job uses `googleapis/release-please-action@v4.4.1` with `contents: write` and `pull-requests: write`. When its `release_created` output is `true`, the `deploy` job calls `deploy-production.yml` with the new tag as `ref`.
- `deploy-production.yml` (`workflow_call` and `workflow_dispatch`, environment `production`, one concurrency group `deploy-production` that queues instead of cancelling) does: checkout the ref, install, `bun run verify`, package builds, `bun run env:sync-convex:prod` (syncs auth, Google OAuth, and email provider variables from GitHub Environment `production` to the Convex production deployment via `CONVEX_DEPLOY_KEY`, idempotent and fail-closed), `bunx convex deploy --yes` from `packages/convex-api`, web build, then `bun run deploy` in the app (Varlock wraps Wrangler).
- Manual redeploy: Actions, Deploy to Production, Run workflow, optionally a tag or SHA in `ref`.

## Decisions

- **release-please in manifest mode for the root only:** the web app and Convex ship together as one product, so one version and one changelog fit. The desktop app has its own tag flow and signing pipeline. _Rejected:_ per-package releases of every workspace (private packages nobody consumes by version); folding the desktop app in (a tag created by the default token does not start its workflow, and it needs a human-triggered, signed release). _Reopen when:_ a workspace package is published or consumed by version, or the desktop app should follow the product version.
- **The deploy is chained inside the release workflow:** tags and releases created with `GITHUB_TOKEN` do not start other workflows, so a deploy listening for the tag would never run. _Rejected:_ a personal access token or GitHub App to make the tag trigger a separate workflow (one more credential to rotate); deploying on every push to `main` (no release boundary). _Reopen when:_ a GitHub App token exists for another reason, or deploys must run without a release.
- **Convex deploys before the Worker, after `verify`:** the new client must not call functions that are not deployed yet, and a red `verify` must ship nothing. _Rejected:_ Worker first (a window where the client calls missing functions); running both in parallel (cannot order them, and a failed Convex deploy would still ship the Worker). _Reopen when:_ a change needs the Worker live before the schema or functions change (two-phase migration).
- **Convex production env vars sync from GitHub Environment `production` on deploy:** `scripts/env-sync-convex-prod.ts` runs right before `convex deploy --yes` using `CONVEX_DEPLOY_KEY`, syncing `SITE_URL` (defaulting to `VITE_WEB_URL`), `BETTER_AUTH_SECRET`, optional Google OAuth credentials, and pluggable email provider keys (`cloudflare` reusing `CLOUDFLARE_ACCOUNT_ID` by default, `resend`, or `none`) via stdin without printing secret values. _Rejected:_ hand-running `convex env set --prod` on laptops for every auth/email secret (easy to drift from GitHub `production` and requires local Convex CLI auth). _Reopen when:_ production values are managed by an external secrets operator directly on Convex.
- **The release pull request is a draft until it is ready for review:** the v0.1.0 failure (a duplicate `convex` instance on a clean install) surfaced only in `deploy-production.yml`, after the tag and GitHub Release existed. With `draft-pull-request: true`, release-please's updates spend no CI minutes, and the "Ready for review" click runs the same `verify` the deploy runs, before the merge cuts the tag. _Rejected:_ a non-draft release pull request (re-verified on every release-please update, which bills each push to `main` twice); relying on the deploy job's `verify` (fails after the tag, so the release must be cut again). _Reopen when:_ branch protection makes `pr-validation.yml` a required check, which would block the merge by itself.
- **`simple` release type:** see How it works. _Rejected:_ `node` (edits a version field no one reads). _Reopen when:_ the root `package.json` version becomes meaningful.
- **Start at `0.1.0` and stay pre-1.0 (`initial-version: "0.1.0"`, `bump-minor-pre-major: true`):** the first production release should be `0.1.0` (matching desktop's `0.1.0`) and breaking changes during early iteration should not jump straight to `1.0.0`. _Rejected:_ leaving release-please's default initial version (`1.0.0` when `.release-please-manifest.json` is `0.0.0` with no prior `v*` tag). _Reopen when:_ Rumik is ready to cut a stable `1.0.0` via `Release-As: 1.0.0`.
- **Split public site (`rumik.dev`, `apps/web`) from the authenticated app (`app.rumik.dev`, `apps/fullstack-fn-and-convex`):** keeping landing, `/docs/*`, and `/blog/*` on an Astro + Starlight static site keeps Better Auth `HttpOnly` cookies strictly scoped to `app.rumik.dev`, lets signed-in users read the landing page, docs, and blog without session redirects, avoids SSR auth roundtrips on public pages, and decouples content releases (`release-web.yml`, `web-v*` tags, scoped strictly to `apps/web/**`) from product/Convex releases (`release.yml`, `v*` tags). _Rejected:_ serving the landing page from `/` of `apps/fullstack-fn-and-convex` (logged-in users were immediately redirected into their workspace, self-hosters inherited marketing copy, and every content edit coupled to a product release); auto-deploying `rumik.dev` on every push touching shared UI packages (too many unrelated deploys). _Reopen when:_ the public site needs server-rendered per-user content.

## Variables and secrets

Every variable and secret the deploy reads, with its Infisical folder and tag, its dev and production value or where it is set, and how to rotate it, is listed once in the [env-config inventory](env-config.md#inventory). The deploy reads none of them from Infisical: production values live in the GitHub environment `production`, the repository variables and the Convex production deployment.

## Gotchas

- A release pull request merged without marking it "Ready for review" was never verified on a clean install: the deploy's own `verify` is then the first check, and it runs after the tag exists. A failed deploy leaves the tag and release in place; fix forward with a `fix:` commit, which makes release-please prepare the next patch.
- The first release needs `main` to contain a releasable commit (`feat` or `fix`) after the manifest's `0.0.0`; release-please opens the release pull request, and nothing deploys until it is merged. Because `release-please` ignores `"0.0.0"` in the manifest when no prior `v*` tag exists and defaults to `1.0.0`, `initial-version: "0.1.0"` is required in `release-please-config.json` to make the first release `0.1.0`.
- `Convex` deploy keys are per deployment: `CONVEX_DEPLOY_KEY` must be the production key, or the deploy updates the wrong deployment.
- `SITE_URL` in Convex production must equal the web app Worker's public URL, `https://app.rumik.dev`: Better Auth trusts only that origin (plus the desktop ones), so sign-in from any other host fails. Changing the domain means updating `routes` in `apps/fullstack-fn-and-convex/wrangler.jsonc`, `SITE_URL` in Convex production, the `VITE_WEB_URL` repository variable, and the Google OAuth Authorized Redirect URI (`https://app.rumik.dev/api/auth/callback/google`) together (inventory in [env-config](env-config.md#inventory)).
- The authenticated app Worker answers only on `app.rumik.dev`, and the public Astro site (`apps/web`) answers on `rumik.dev` and `www.rumik.dev` (`routes` with `custom_domain: true`, `workers_dev: false`). Both live on the `rumik.dev` zone in the same Cloudflare account; the deploy creates the DNS records and certificates, which needs `CLOUDFLARE_API_TOKEN` to be allowed to edit Workers routes on that zone.
- A first workflow run on a repository needs the `production` environment to exist and, if it has required reviewers, someone to approve each deploy.
- See also [ci-and-release](ci-and-release.md), [env-config](env-config.md) and [desktop-tauri](desktop-tauri.md).
