---
title: Releases and production deploy
description: release-please versions the root product from conventional commits; merging its release pull request gates and deploys Convex and the Worker
lastVerified: 2026-12-21
paths:
  - release-please-config.json
  - .release-please-manifest.json
  - .github/workflows/release.yml
  - .github/workflows/deploy-production.yml
  - scripts/env-sync-convex-prod.ts
  - apps/fullstack-fn-and-convex/wrangler.jsonc
  - packages/convex-api
---

## What it does

Turns commits on `main` into a versioned production release. release-please keeps a release pull request open as a draft; merging it creates the `v<version>` tag, the GitHub Release and `CHANGELOG.md`. The same workflow then runs the production deploy: `bun run verify`, then Convex functions, then the authenticated web app on Cloudflare at `https://app.rumik.dev`. The deploy can also be started by hand to redeploy any ref.

The public site at `https://rumik.dev` (landing, `/docs/*`, `/blog/*` and the static invitation landing `/join`) is maintained and deployed outside this repository. Nothing here builds or deploys it. `/join` must be live there before a product release emits v2 invite links.

Scope of `release.yml` is the root product (web app and Convex). The desktop app has its own independent `release-please` PR and macOS build/sign/notarize pipeline in `release-desktop-tauri.yml` (`desktop-tauri-v*` tags; see [ci-and-release](ci-and-release.md)).

## How it works

- `release-please-config.json` sets `draft-pull-request: true` and has a single package `.` with release type `simple`, `initial-version: "0.1.0"`, `bump-minor-pre-major: true`, tags `v<version>` (no component), and `CHANGELOG.md`. `.release-please-manifest.json` starts at `0.0.0` (no prior tag); with `initial-version: "0.1.0"` the first release is `0.1.0`, and while below `1.0.0`, `feat` and breaking changes (`!` / `BREAKING CHANGE`) bump the minor (`0.x -> 0.(x+1).0`) and `fix` bumps the patch (`0.1.0 -> 0.1.1`). Cutting `1.0.0` is an explicit choice (via a `Release-As: 1.0.0` commit footer).
- `simple` keeps the version in `version.txt` and the manifest and never edits a `package.json`, so the workspace packages keep their own versions. The `node` type would rewrite the root `package.json` version only; `simple` was picked because nothing reads that field.
- The release pull request stays a draft while release-please updates it, so `pr-validation.yml` skips it. Marking it "Ready for review" runs `bun run verify` and the web build on a clean Ubuntu install; merge only when that check is green (see [ci-and-release](ci-and-release.md)).
- `release.yml` runs on every push to `main`. The `release-please` job uses `googleapis/release-please-action@v4.4.1` with `contents: write` and `pull-requests: write`. When its `release_created` output is `true`, the `deploy` job calls `deploy-production.yml` with the new tag as `ref`.
- `deploy-production.yml` (`workflow_call` and `workflow_dispatch`, environment `production`, one concurrency group `deploy-production` that queues instead of cancelling) does: checkout the ref, install, `bun run verify`, package builds, `bun run env:sync-convex:prod` (syncs auth, Google OAuth, email provider, `SIGNUP_INVITE_ONLY`, `OPS_API_SECRET` and `TRIAL_*` quota variables from GitHub Environment `production` to the Convex production deployment via `CONVEX_DEPLOY_KEY`, idempotent and fail-closed), `bunx convex deploy --yes` from `packages/convex-api`, web build, then `bun run deploy` in the app (Varlock wraps Wrangler).
- Manual redeploy: Actions, Deploy to Production, Run workflow, optionally a tag or SHA in `ref`.

The `/ops/v1/*` operator HTTP routes are served directly from the Convex deployment's `.convex.site` HTTP actions host (`https://<deployment>.convex.site/ops/v1/<route>`), not proxied through the web app Worker (`app.rumik.dev`), and return the `{ "data": ... }` JSON envelope (matching `/agent/v1/*`).

## Decisions

- **release-please in manifest mode for the root only:** the web app and Convex ship together as one product, so one version and one changelog fit. The desktop app has its own independent `release-please` pipeline (`release-desktop-tauri.yml`) and macOS signing/notarization cadence. _Rejected:_ per-package releases of every workspace (private packages nobody consumes by version); folding the desktop app in (couples expensive macOS builds and Apple notarization to every backend/web release). _Reopen when:_ a workspace package is published or consumed by version, or the desktop app should follow the product version.
- **The deploy is chained inside the release workflow:** tags and releases created with `GITHUB_TOKEN` do not start other workflows, so a deploy listening for the tag would never run. _Rejected:_ a personal access token or GitHub App to make the tag trigger a separate workflow (one more credential to rotate); deploying on every push to `main` (no release boundary). _Reopen when:_ a GitHub App token exists for another reason, or deploys must run without a release.
- **Convex deploys before the Worker, after `verify`:** the new client must not call functions that are not deployed yet, and a red `verify` must ship nothing. _Rejected:_ Worker first (a window where the client calls missing functions); running both in parallel (cannot order them, and a failed Convex deploy would still ship the Worker). _Reopen when:_ a change needs the Worker live before the schema or functions change (two-phase migration).
- **Convex production env vars sync from GitHub Environment `production` on deploy:** `scripts/env-sync-convex-prod.ts` runs right before `convex deploy --yes` using `CONVEX_DEPLOY_KEY`, syncing `SITE_URL` (defaulting to `VITE_WEB_URL`), `BETTER_AUTH_SECRET`, optional Google OAuth credentials, pluggable email provider keys (`cloudflare` reusing `CLOUDFLARE_ACCOUNT_ID` by default, `resend`, or `none`), the sign-up gate (`SIGNUP_INVITE_ONLY`, written only when `true` or `false`, and the operator API secret `OPS_API_SECRET`, which must be at least 32 characters; an unset value keeps the deployment setting), and trial quota flags (`TRIAL_SANDBOX_MODE`, `TRIAL_MAX_WORKSPACES`, `TRIAL_MAX_MEMBERS_PER_WORKSPACE`, `TRIAL_MAX_ISSUES_PER_WORKSPACE`, `TRIAL_MAX_DOCS_PER_WORKSPACE`, `TRIAL_ALLOW_AGENT_KEYS`, writing cap defaults/overrides before `TRIAL_SANDBOX_MODE=true`, writing `false` only when explicitly `"false"`, and failing closed by leaving the deployment setting untouched — or erroring if overrides are set — when `TRIAL_SANDBOX_MODE` is omitted) via stdin without printing secret values. _Rejected:_ hand-running `convex env set --prod` on laptops for every auth/email/quota variable (easy to drift from GitHub `production` and requires local Convex CLI auth); overwriting an omitted `TRIAL_SANDBOX_MODE` with `false` (would silently disable Cloud caps on a deploy where the GitHub variable was not yet set). _Reopen when:_ production values are managed by an external secrets operator directly on Convex.
- **The release pull request is a draft until it is ready for review:** the v0.1.0 failure (a duplicate `convex` instance on a clean install) surfaced only in `deploy-production.yml`, after the tag and GitHub Release existed. With `draft-pull-request: true`, release-please's updates spend no CI minutes, and the "Ready for review" click runs the same `verify` the deploy runs, before the merge cuts the tag. _Rejected:_ a non-draft release pull request (re-verified on every release-please update, which bills each push to `main` twice); relying on the deploy job's `verify` (fails after the tag, so the release must be cut again). _Reopen when:_ branch protection makes `pr-validation.yml` a required check, which would block the merge by itself.
- **`simple` release type:** see How it works. _Rejected:_ `node` (edits a version field no one reads). _Reopen when:_ the root `package.json` version becomes meaningful.
- **Start at `0.1.0` and stay pre-1.0 (`initial-version: "0.1.0"`, `bump-minor-pre-major: true`):** the first production release should be `0.1.0` (matching desktop's `0.1.0`) and breaking changes during early iteration should not jump straight to `1.0.0`. _Rejected:_ leaving release-please's default initial version (`1.0.0` when `.release-please-manifest.json` is `0.0.0` with no prior `v*` tag). _Reopen when:_ Rumik is ready to cut a stable `1.0.0` via `Release-As: 1.0.0`.
- **The public site (`rumik.dev`) is separate from the authenticated app (`app.rumik.dev`, `apps/fullstack-fn-and-convex`) and lives outside this repository:** a separate host keeps Better Auth `HttpOnly` cookies scoped to `app.rumik.dev` and lets signed-in users read the landing page, docs and blog without session redirects. A separate codebase keeps this repository to what someone runs or self-hosts, and leaves one pipeline able to deploy `rumik.dev`. _Rejected:_ serving the landing page from `/` of `apps/fullstack-fn-and-convex` (signed-in users were redirected into their workspace and self-hosters inherited marketing copy); keeping the site as an app here (two pipelines could overwrite each other's deploy, and self-hosters cloned a site they never run). _Reopen when:_ the public site needs server-rendered per-user content.
- **`/join` is live on `rumik.dev` before a product release that emits v2 invite links:** the deploy here ships Convex and the authenticated web app only, and invite emails point at `https://rumik.dev/join#...`. Before merging a product release PR whose commits emit those links, confirm `https://rumik.dev/join` answers. _Rejected:_ deploying the public site from `release.yml` (couples unrelated permissions and release cadence). _Reopen when:_ invite links stop pointing at `rumik.dev`.
- **`/join` is live on `rumik.dev` before a product release that emits v2 invite links:** the deploy here ships Convex and the authenticated web app only, and invite emails point at `https://rumik.dev/join#...`. Before merging a product release PR whose commits emit those links, confirm `https://rumik.dev/join` answers. _Rejected:_ deploying the public site from `release.yml` (couples unrelated permissions and release cadence). _Reopen when:_ invite links stop pointing at `rumik.dev`.

## Variables and secrets

Every variable and secret the deploy reads, with its Infisical folder and tag, its dev and production value or where it is set, and how to rotate it, is listed once in the [env-config inventory](env-config.md#inventory). The deploy reads none of them from Infisical: production values live in the GitHub environment `production`, the repository variables and the Convex production deployment.

## Abuse protection & Cloudflare WAF rate limiting

Authenticated Convex mutations enforce token-bucket limits in `packages/convex-api/convex/lib/rateLimits.ts` (`workspaceCreates` 5/hr per user, `invitationCreates` 30/hr burst 20 per workspace, `testEmailSends` 5/hr burst 3 per workspace, `bodySaves` 60/min per actor, `commentCreates` 30/min burst 20 per actor, `agentKeyWrites` 60/min per agent key, `agentKeyWritesSoftCap` 10/min at the usage soft cap, `githubRepoRefresh` 10/hr burst 5 per installation, and `attachmentUploads` 120/hr burst 30 per member).

Before enabling Cloud signups on `app.rumik.dev`, set `TRIAL_SANDBOX_MODE=true` (and optional `TRIAL_MAX_*` / `TRIAL_ALLOW_AGENT_KEYS=false`) in GitHub Environment `production` so deploys sync caps deterministically.

Unauthenticated web auth endpoints on `app.rumik.dev/api/auth/*` should be rate-limited at the Cloudflare edge (Zone `rumik.dev` → Security → WAF → Rate limiting rules) so automated sign-ups, verification-email bombing, password-reset floods, and email/password credential stuffing are blocked before invoking the Worker.

> **Direct `*.convex.site` bypass (closed by a backend limit, not the edge):** `packages/convex-api/convex/http.ts` also registers Better Auth routes directly on `<deployment>.convex.site/api/auth/*` (`VITE_CONVEX_SITE_URL`, `cors: true`) so the desktop app can authenticate cross-origin, and the WAF rules on `app.rumik.dev` do not see those calls. The routes a script can abuse (`sign-up/email`, `send-verification-email`, `request-password-reset`, `sign-in/email`) therefore also take a token per client address in Convex itself (`lib/authRateLimit.ts`, buckets in the `serverOnly` `rateLimits` table, so every isolate sees one count): sign-up 5 per 10 minutes, the two email senders 3 per 10 minutes, email sign-in 10 per 5 minutes. A refused call is `429` with `Retry-After` and a neutral body. `get-session` and the social sign-in redirect are never limited. Keep the edge rules: they stop the flood before it reaches a Worker, and the backend limit is the floor under a direct call.

Cloudflare WAF Rate Limiting capabilities depend on the zone's plan (characteristic: **IP**, action: **Block** with HTTP `429`):

### Business plan (5 rules, up to 10-minute period) — target configuration

| Rule name                      | Cloudflare filter expression                                                                                                        | Threshold   | Period     | Mitigation timeout |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- | ----------- | ---------- | ------------------ |
| `auth-sign-up`                 | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and starts_with(http.request.uri.path, "/api/auth/sign-up"))`      | 5 requests  | 10 minutes | 10 minutes         |
| `auth-send-verification-email` | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and http.request.uri.path eq "/api/auth/send-verification-email")` | 3 requests  | 10 minutes | 10 minutes         |
| `auth-request-password-reset`  | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and http.request.uri.path eq "/api/auth/request-password-reset")`  | 3 requests  | 10 minutes | 10 minutes         |
| `auth-sign-in-email`           | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and http.request.uri.path eq "/api/auth/sign-in/email")`           | 10 requests | 5 minutes  | 5 minutes          |

(`auth-sign-in-email` scopes to `/api/auth/sign-in/email` rather than `starts_with("/api/auth/sign-in")` so shared office NATs using Google OAuth on `/api/auth/sign-in/social` are not locked out.)

### Pro plan (2 rules, up to 1-minute period)

| Rule name            | Cloudflare filter expression                                                                                                                                                                                                                                    | Threshold   | Period   | Mitigation timeout |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- | -------- | ------------------ |
| `auth-email-actions` | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and (starts_with(http.request.uri.path, "/api/auth/sign-up") or http.request.uri.path eq "/api/auth/send-verification-email" or http.request.uri.path eq "/api/auth/request-password-reset"))` | 3 requests  | 1 minute | 10 minutes         |
| `auth-sign-in-email` | `(http.host eq "app.rumik.dev" and http.request.method eq "POST" and http.request.uri.path eq "/api/auth/sign-in/email")`                                                                                                                                       | 10 requests | 1 minute | 5 minutes          |

### Free plan (1 rule, fixed 10-second period, path-only expression)

Cloudflare Free allows 1 WAF Rate Limiting rule with a fixed 10-second period and 10-second mitigation timeout, and does not allow `http.request.method` in rate-limiting expressions:

| Rule name              | Cloudflare filter expression                                                                                                                                                                                                                                                        | Threshold  | Period     | Mitigation timeout |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | ---------- | ------------------ |
| `auth-endpoints-burst` | `(http.host eq "app.rumik.dev" and (starts_with(http.request.uri.path, "/api/auth/sign-up") or http.request.uri.path eq "/api/auth/send-verification-email" or http.request.uri.path eq "/api/auth/request-password-reset" or http.request.uri.path eq "/api/auth/sign-in/email"))` | 5 requests | 10 seconds | 10 seconds         |

## Gotchas

- A release pull request merged without marking it "Ready for review" was never verified on a clean install: the deploy's own `verify` is then the first check, and it runs after the tag exists. A failed deploy leaves the tag and release in place; fix forward with a `fix:` commit, which makes release-please prepare the next patch.
- The first release needs `main` to contain a releasable commit (`feat` or `fix`) after the manifest's `0.0.0`; release-please opens the release pull request, and nothing deploys until it is merged. Because `release-please` ignores `"0.0.0"` in the manifest when no prior `v*` tag exists and defaults to `1.0.0`, `initial-version: "0.1.0"` is required in `release-please-config.json` to make the first release `0.1.0`.
- `Convex` deploy keys are per deployment: `CONVEX_DEPLOY_KEY` must be the production key, or the deploy updates the wrong deployment.
- `SITE_URL` in Convex production must equal the web app Worker's public URL, `https://app.rumik.dev`: Better Auth trusts only that origin (plus the desktop ones), so sign-in from any other host fails. Changing the domain means updating `routes` in `apps/fullstack-fn-and-convex/wrangler.jsonc`, `SITE_URL` in Convex production, the `VITE_WEB_URL` repository variable, and the Google OAuth Authorized Redirect URI (`https://app.rumik.dev/api/auth/callback/google`) together (inventory in [env-config](env-config.md#inventory)).
- The authenticated app Worker answers only on `app.rumik.dev`, declared in `routes` with `custom_domain: true` and `workers_dev: false`. `rumik.dev` and `www.rumik.dev` belong to the public site, which is deployed outside this repository on the same Cloudflare zone, so never add them to this Worker's routes. The deploy creates the DNS record and certificate, which needs `CLOUDFLARE_API_TOKEN` to be allowed to edit Workers routes on that zone.
- A first workflow run on a repository needs the `production` environment to exist and, if it has required reviewers, someone to approve each deploy.
- See also [ci-and-release](ci-and-release.md), [env-config](env-config.md) and [desktop-tauri](desktop-tauri.md).
