---
title: Environment configuration (Varlock and Infisical)
description: Varlock declares, validates and delivers environment variables from a committed schema; Infisical holds every value, and its dev environment fills local development
lastVerified: 2026-12-11
paths:
  - .infisical.json
  - apps/fullstack-fn-and-convex/.env.schema
  - apps/fullstack-fn-and-convex/src/env.generated.ts
  - apps/fullstack-fn-and-convex/src/env
  - apps/fullstack-fn-and-convex/vite.config.ts
  - scripts/infisical.ts
  - scripts/env-check.ts
  - scripts/env-pull.ts
  - scripts/env-sync-convex.ts
  - scripts/env-sync-convex-prod.ts
  - scripts/setup.ts
  - scripts/require-env.ts
  - bunfig.toml
---

## What it does

Every variable a Cloudflare app reads is declared once, in a committed `.env.schema`: its type, whether it is required, and whether it is sensitive or public. Code reads typed values through a generated `ENV` object, sensitive values are redacted from logs and kept out of client bundles, and the same declaration drives delivery to the Worker in dev and on deploy. Today one app has a schema, `apps/fullstack-fn-and-convex`.

Every value, dev and prod, is kept in the Infisical project `rumik-workspace` (its id is in `.infisical.json`). Infisical `dev` feeds local development: `bun run setup` on a new machine writes each app's `.env` and copies the Convex server values to your dev deployment. Production values are not read from Infisical by any workflow; they were set by hand in the GitHub environment `production`, the repository variables and the Convex production deployment, and Infisical keeps the copy of record.

## How it works

- The schema defaults every item to sensitive and required; client values are marked `@public` (`VITE_CONVEX_URL`, `VITE_CONVEX_SITE_URL`). A `@generateTsTypes` header writes `src/env.generated.ts` (local exposure, no icons), which is committed.
- App code imports `src/env/server.ts` (re-exports `ENV`) or `src/env/client.ts`, which builds an object from explicit `ENV.X` reads so the Vite plugin inlines public values at build time.
- `vite.config.ts` uses `varlockCloudflareVitePlugin` instead of `cloudflare()`. In dev it merges the resolved values into the worker's vars; `bun run deploy` runs `varlock-wrangler deploy`, which sends non-sensitive values as vars and sensitive ones as secrets. The production deploy workflow runs it.
- Varlock reads the dotenv files next to `wrangler.jsonc`: `.env`, then `.env.local` (later wins), and `process.env` beats both. `bunfig.toml` sets `env = false` so Bun does not load them a second time.
- `bun run env:check` (part of `verify`) runs each app's `env:generate` (`varlock codegen`, schema only, no values) and fails when the committed generated file is stale or untracked; it restores the file it checked.
- `bun run env:pull [--app=apps/<name>]` writes the app's `.env` from Infisical `dev`. `APP_TAGS` in `scripts/env-pull.ts` maps each app folder to its tag (`apps/fullstack-fn-and-convex` to `rumik-web`, `apps/desktop-tauri` to `rumik-desktop`); an app is pullable once it ships an `.env.schema` or `.env.example`. It exports that tag from each folder (`/public`, `/auth`, `/deploy`, `/signing`), then checks every key the contract file requires and fails naming the key and tag (`missing VITE_WEB_URL under tag rumik-desktop in Infisical dev.`). It writes atomically with mode 600, never touches `.env.local`, refuses `--env=prod`, and prints key names and counts only.
- `bun run env:sync-convex` exports tag `rumik-api` from Infisical `dev` and, from `packages/convex-api`, runs `convex env get` and, when the value differs, `convex env set NAME --deployment dev` with the value on stdin. A second run reports every key unchanged. It refuses to run when `CONVEX_DEPLOY_KEY` is set or when `packages/convex-api/.env.local` does not name a `dev:` deployment.
- `bun run setup` runs `env:pull` for every pullable app, then `env:sync-convex`. Every step runs, and each failure names its fix: `infisical login`, `npx convex login`, or `bun run --cwd packages/convex-api dev:setup`.
- Every Infisical CLI call has a timeout and no stdin. The first call checks the session (`infisical user get token`, 10 seconds), because without a session the CLI opens a browser login flow and waits forever. The check is skipped when `INFISICAL_TOKEN` is set.
- The web app's `dev` script runs `scripts/require-env.ts .env` first, which stops with "run `bun run env:pull --app=apps/fullstack-fn-and-convex`" when the file is missing. It passes when `CI` is set.

## Inventory

The one list of every variable. Folders say what a leak enables; tags say who reads the value. Tags use the app's short name ([app-naming](https://github.com/csdev19/general-knowledge/blob/main/conventions/app-naming.md)). A secret's value is never written in the repository.

| Variable                                                                                      | Folder     | Tags                         | Dev value                                     | Prod: value or where it is set                                                                                                                                                         |
| --------------------------------------------------------------------------------------------- | ---------- | ---------------------------- | --------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_CONVEX_URL`                                                                             | `/public`  | `rumik-web`, `rumik-desktop` | `https://valiant-blackbird-130.convex.cloud`  | `https://deafening-kangaroo-399.convex.cloud`; GitHub repository variable                                                                                                              |
| `VITE_CONVEX_SITE_URL`                                                                        | `/public`  | `rumik-web`, `rumik-desktop` | `https://valiant-blackbird-130.convex.site`   | `https://deafening-kangaroo-399.convex.site`; GitHub repository variable                                                                                                               |
| `VITE_WEB_URL`                                                                                | `/public`  | `rumik-desktop`              | `http://localhost:3004`                       | `https://rumik.dev`; GitHub repository variable                                                                                                                                        |
| `SITE_URL`                                                                                    | `/public`  | `rumik-api`                  | `http://localhost:3004`                       | `https://rumik.dev`; synced to Convex prod by `deploy-production.yml` (defaults to `VITE_WEB_URL`)                                                                                     |
| `BETTER_AUTH_SECRET`                                                                          | `/auth`    | `rumik-api`                  | the dev deployment's own value                | its own value; GitHub environment `production` secret → synced to Convex prod (or kept if already set on deployment)                                                                   |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                                    | `/auth`    | `rumik-api`                  | Google OAuth client for `localhost:3004`      | Google OAuth client for `rumik.dev`; GitHub environment `production` secrets → synced to Convex prod (optional; set both or neither)                                                   |
| `EMAIL_PROVIDER`                                                                              | `/auth`    | `rumik-api`                  | `resend` (or unset for console log)           | `resend` initially (`cloudflare` also supported); GitHub environment `production` variable/secret → synced to Convex prod; unset there is written as `none` (email off), never skipped |
| `MAIL_FROM`                                                                                   | `/auth`    | `rumik-api`                  | `Rumik Workspace <noreply@updates.niway.dev>` | `Rumik Workspace <noreply@updates.niway.dev>` (works for Resend and Cloudflare); GitHub environment `production` variable/secret → synced to Convex prod                               |
| `MAIL_REPLY_TO`                                                                               | `/auth`    | `rumik-api`                  | `contacto@niway.dev`                          | `contacto@niway.dev`; GitHub environment `production` variable/secret → synced to Convex prod (optional)                                                                               |
| `RESEND_API_KEY`                                                                              | `/auth`    | `rumik-api`                  | Resend API key                                | Resend API key (`re_...`); GitHub environment `production` secret → synced to Convex prod (required when `EMAIL_PROVIDER=resend`)                                                      |
| `CF_ACCOUNT_ID`, `CF_EMAIL_API_TOKEN`                                                         | `/auth`    | `rumik-api`                  | unset                                         | Cloudflare Email Service; GitHub environment `production` (`CF_ACCOUNT_ID` defaults to `CLOUDFLARE_ACCOUNT_ID`) → synced to Convex prod (`cloudflare` provider)                        |
| `CONVEX_DEPLOY_KEY`                                                                           | `/deploy`  | `rumik-deploy`               | dev deploy key                                | prod deploy key; GitHub environment `production`                                                                                                                                       |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`                                               | `/deploy`  | `rumik-deploy`               | none                                          | GitHub environment `production`                                                                                                                                                        |
| `RELEASE_PLEASE_TOKEN`                                                                        | `/deploy`  | `rumik-deploy`               | none                                          | GitHub repository secret                                                                                                                                                               |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, `TAURI_SIGNING_PUBLIC_KEY` | `/signing` | `rumik-desktop-sign`         | none                                          | GitHub environment `production`; the public key is also `plugins.updater.pubkey` in `tauri.conf.json`                                                                                  |
| `CSC_LINK`, `CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`       | `/signing` | `rumik-desktop-sign`         | none                                          | GitHub environment `production`                                                                                                                                                        |

Not in Infisical:

- `GITHUB_TOKEN`: provided by Actions.
- `CONVEX_SITE_URL`, `CONVEX_CLOUD_URL`: Convex built-ins on every deployment, not editable.
- `CONVEX_DEPLOYMENT` and the other keys `convex dev` writes to `packages/convex-api/.env.local`: written by `bun run --cwd packages/convex-api dev:setup`, never committed.

Rotation:

- `BETTER_AUTH_SECRET`: from `packages/convex-api`, `bunx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)" --prod` (or without `--prod` for dev), then update Infisical. Existing sessions become invalid. Production also has the GitHub Environment `production` secret of the same name, and `env:sync-convex:prod` writes it to Convex on every deploy: update it too (`gh secret set BETTER_AUTH_SECRET --env production`) or the next deploy restores the old value. Leave it unset in GitHub instead to let the deployment own the secret; the deploy then only checks that one exists.
- `CONVEX_DEPLOY_KEY`: from `packages/convex-api`, `bunx convex deployment token create github-actions-production --prod --save-env <file>`, pipe the value into `gh secret set CONVEX_DEPLOY_KEY --env production --repo niway-dev/rumik-workspace`, delete the file, remove the old key with `bunx convex deployment token delete`, then update Infisical. Deploy keys are per deployment.
- `CLOUDFLARE_API_TOKEN`: Cloudflare dashboard, My Profile, API Tokens, "Edit Cloudflare Workers" template limited to the account, with zone resources covering `rumik.dev` (the deploy attaches the custom domain); `gh secret set CLOUDFLARE_API_TOKEN --env production`. `CLOUDFLARE_ACCOUNT_ID` is on the Workers & Pages overview.
- `RELEASE_PLEASE_TOKEN`: a fine-grained personal access token for this repository with contents and pull requests write; `gh secret set RELEASE_PLEASE_TOKEN --repo niway-dev/rumik-workspace`. The organization does not let `GITHUB_TOKEN` open pull requests.
- `TAURI_SIGNING_*`: `bun run tauri signer generate` in `apps/desktop-tauri`. A new pair means a new `pubkey` in `tauri.conf.json`, and installs signed with the old key no longer accept updates.
- The Apple signing secrets are described in the header of `release-desktop-tauri.yml`.

## Contracts

- **Never create `.dev.vars`:** Varlock's Cloudflare integration throws when one exists, because its values would disagree with the dotenv files.
- **Never add `vars`, `[vars]` or `[env.*]` to `wrangler.jsonc`:** it drifts from the schema.
- **Reading `ENV` early or reading an unknown key throws:** it is a proxy initialized from `__VARLOCK_ENV`.
- **A new app with an env contract gets a tag in `APP_TAGS`:** `env:pull` refuses an app with a contract file and no tag.
- **`packages/linear-importer` has its own `.env.schema` (`LINEAR_API_KEY`) and no `APP_TAGS` entry:** it is a personal developer tool, so `env:pull` skips it. The owner puts the key in the shell or in the package's git-ignored local dotenv file, from Infisical. See [linear-importer](linear-importer.md).
- **A new Infisical folder is added to `FOLDERS`** in `scripts/infisical.ts`: a folder that is not listed is never read.

## Decisions

- **Infisical holds every value, dev and prod, and its dev environment feeds local development:** the owner works on several machines (M5, goodspeed, kurapika), and one store means a new machine is `infisical login` plus `bun run setup` instead of copying files by hand. This departs from the hub page [infisical-secrets](https://github.com/csdev19/general-knowledge/blob/main/infra/infisical-secrets.md), which says Convex local development needs no secrets manager. Production is still not fed from Infisical: its values are set by hand in GitHub and Convex, and Infisical keeps the copy of record. _Rejected:_ local development without a secrets manager (each machine drifts); feeding production from Infisical (a second path to production to secure, for values that change rarely). _Reopen when:_ the project is developed on a single machine, or production values change often enough that hand-setting them drifts from Infisical.
- **Folders by what a leak enables, tags by who reads the value:** `/public` (safe to ship in a bundle), `/auth`, `/deploy`, `/signing`; tags `rumik-web`, `rumik-desktop`, `rumik-api`, `rumik-deploy`, `rumik-desktop-sign`. One value read by two consumers carries two tags instead of being copied. _Rejected:_ folders per app (a shared value is duplicated and drifts); tags derived from the app folder name (`rumik-fullstack-fn-and-convex` leaks the template's folder name and breaks when the folder is renamed). _Reopen when:_ Infisical access control must differ per consumer in a way tags cannot express.
- **Outbound email variables are optional and live on the Convex deployment, in `/auth` with tag `rumik-api`:** `EMAIL_PROVIDER` (`none | cloudflare | resend`), `MAIL_FROM`, `CF_ACCOUNT_ID`, `CF_EMAIL_API_TOKEN` and `RESEND_API_KEY` are read by `readEmailConfig` (`packages/convex-api/convex/lib/email.ts`), which fails closed naming the missing variable once a provider is selected, and sends nothing for `none` or unset. The production deploy (`env:sync-convex:prod`) treats an unset `EMAIL_PROVIDER` as `none` and writes it, so removing the GitHub variable turns email off instead of leaving the previous provider live; it writes a provider's credentials and `MAIL_FROM` before `EMAIL_PROVIDER`, so a failed sync never selects a provider whose credentials are missing. They have no `.env.schema` entry because Convex functions read `process.env`, not Varlock. _Rejected:_ a separate folder (a leak of these keys lets someone send mail as the product, the same class as the auth secret). _Reopen when:_ a provider other than these two is added. See [auth](auth.md).
- **Required keys come from the app's contract file:** the `.env.schema` (or `.env.example`) already says what the app needs, so a missing value fails at pull time naming the key and tag. _Rejected:_ a hand-kept `REQUIRED_KEYS` list (it was empty and drifts from the schema). _Reopen when:_ an app needs a key at runtime that its contract cannot declare.
- **`env:sync-convex` uses the logged-in Convex CLI with `--deployment dev`:** every developer already logs in to run `convex dev`, the target is always the personal dev deployment, and no deploy key has to sit on a laptop. _Rejected:_ `CONVEX_DEPLOY_KEY` from tag `rumik-deploy` (a key that can push code, stored on every machine, and the deployment it targets is whatever key was pulled); a `--prod` flag (production values are set by hand). _Reopen when:_ a machine must sync without an interactive Convex login, such as a CI job.
- **`env:pull` stays a script:** it writes `.env`, which Varlock reads. _Rejected:_ the Varlock Infisical plugin, deferred and not evaluated. _Reopen when:_ moving to the Varlock Infisical plugin is worth the change.
- **Varlock instead of Zod schemas:** the Zod package validated at startup but could not mark a value secret, redact it, keep it out of a client bundle or deliver it to a deploy. _Rejected:_ keeping Zod; Varlock beside Zod (two declarations drift). _Reopen when:_ Varlock's Cloudflare integration stops supporting the Vite shape or a release breaks `verify` with no fix in a release cycle, Cloudflare ships typed, sensitivity-aware env config, or maintenance cost exceeds what redaction and leak checks catch.
- **One schema per app, not a shared package:** Varlock loads from the working directory and `@import` takes relative paths only, so a shared package would couple every app to a folder path. _Rejected:_ a shared `packages/env`. _Reopen when:_ Varlock accepts non-relative `@import` paths, or a second app needs most of the same variables.
- **Generated types are local, per app:** a global exposure would let one app's keys type-check in another. _Rejected:_ `exposeEnv=global`. _Reopen when:_ shared library code must read several apps' keys with types.
- **Versions pinned exactly** in the root catalog, because Varlock is young and a breaking release lands in every app at once. Check the installed source, not the website, before adding a decorator, because the docs lag the code. _Rejected:_ caret ranges. _Reopen when:_ Varlock's release cadence settles and `env:check` plus `verify` catch breaks before they ship.

## Gotchas

- **Varlock, not Wrangler, reads dotenv files:** a bare `wrangler deploy` ships a Worker without `__VARLOCK_ENV` and the first `ENV` read throws. Use the `deploy` script.
- **`src/env.generated.ts` is generated and committed:** after editing the schema run `bun run env:generate` in the app and commit the result. Never edit it by hand. `env:check` needs no dotenv file or secret. oxlint and oxfmt skip these files on purpose.
- **Re-exporting `ENV` from the client module** leaves a runtime lookup in the browser bundle; keep the explicit `ENV.X` reads.
- **Listing both `cloudflare()` and the Varlock plugin** makes the plugin throw; keep one.
- **`.env.local` may belong to another tool** (the Convex CLI writes it there), which can hide a pulled key; `env:pull` warns about it.
- **The Infisical CLI hangs without a session:** any command can start a browser login flow and wait. The scripts check the session first with a short timeout; a hand-run `infisical` command has no such guard.
- **The desktop app is pullable only once it ships `apps/desktop-tauri/.env.example`;** until then `env:pull` and `setup` skip it.
- `pr-validation.yml` does not run `env:check`; see [ci-and-release](ci-and-release.md).
