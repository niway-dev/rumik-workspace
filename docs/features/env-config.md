---
title: Environment configuration (Varlock)
description: Varlock declares, validates and delivers environment variables from a committed schema; Infisical fills the local file
lastVerified: 2026-12-09
paths:
  - apps/fullstack-fn-and-convex/.env.schema
  - apps/fullstack-fn-and-convex/src/env.generated.ts
  - apps/fullstack-fn-and-convex/src/env
  - apps/fullstack-fn-and-convex/vite.config.ts
  - scripts/env-check.ts
  - scripts/env-pull.ts
  - bunfig.toml
---

## What it does

Every variable a Cloudflare app reads is declared once, in a committed `.env.schema`: its type, whether it is required, and whether it is sensitive or public. Code reads typed values through a generated `ENV` object, sensitive values are redacted from logs and kept out of client bundles, and the same declaration drives delivery to the Worker in dev and on deploy. Today one app has a schema, `apps/fullstack-fn-and-convex`.

## How it works

- The schema defaults every item to sensitive and required; client values are marked `@public` (`BETTER_AUTH_URL`, `VITE_CONVEX_URL`). A `@generateTsTypes` header writes `src/env.generated.ts` (local exposure, no icons), which is committed.
- App code imports `src/env/server.ts` (re-exports `ENV`) or `src/env/client.ts`, which builds an object from explicit `ENV.X` reads so the Vite plugin inlines public values at build time.
- `vite.config.ts` uses `varlockCloudflareVitePlugin` instead of `cloudflare()`. In dev it merges the resolved values into the worker's vars; `bun run deploy` runs `varlock-wrangler deploy`, which sends non-sensitive values as vars and sensitive ones as secrets.
- Varlock reads the dotenv files next to `wrangler.jsonc`: `.env`, then `.env.local` (later wins), and `process.env` beats both. `bunfig.toml` sets `env = false` so Bun does not load them a second time.
- `bun run env:check` (part of `verify`) runs each app's `env:generate` (`varlock codegen`, schema only, no values) and fails when the committed generated file is stale or untracked; it restores the file it checked.
- `bun run env:pull [--app=apps/<name>]` writes the app's `.env` from the Infisical `dev` environment, filtered by the app's tag across fixed folders. It writes atomically with mode 600, never touches `.env.local`, never pulls production, and prints key names and counts only.
- The root `db:*` scripts run `varlock run --filter=DATABASE_URL` against this app's schema so Drizzle commands resolve `DATABASE_URL` the way the app does.

## Contracts

- **Never create `.dev.vars`:** Varlock's Cloudflare integration throws when one exists, because its values would disagree with the dotenv files.
- **Never add `vars`, `[vars]` or `[env.*]` to `wrangler.jsonc`:** it drifts from the schema.
- **Reading `ENV` early or reading an unknown key throws:** it is a proxy initialized from `__VARLOCK_ENV`.

## Decisions

- **Varlock instead of Zod schemas:** the Zod package validated at startup but could not mark a value secret, redact it, keep it out of a client bundle or deliver it to a deploy. _Rejected:_ keeping Zod; Varlock beside Zod (two declarations drift). _Reopen when:_ Varlock's Cloudflare integration stops supporting the Vite shape or a release breaks `verify` with no fix in a release cycle, Cloudflare ships typed, sensitivity-aware env config, or maintenance cost exceeds what redaction and leak checks catch.
- **One schema per app, not a shared package:** Varlock loads from the working directory and `@import` takes relative paths only, so a shared package would couple every app to a folder path. _Rejected:_ a shared `packages/env`. _Reopen when:_ Varlock accepts non-relative `@import` paths, or a second app needs most of the same variables.
- **Generated types are local, per app:** a global exposure would let one app's keys type-check in another. _Rejected:_ `exposeEnv=global`. _Reopen when:_ shared library code must read several apps' keys with types.
- **`env:pull` stays a script:** it writes `.env`, which Varlock reads. _Rejected:_ the Varlock Infisical plugin, deferred and not evaluated. _Reopen when:_ moving to the Varlock Infisical plugin is worth the change.
- **Versions pinned exactly** in the root catalog, because Varlock is young and a breaking release lands in every app at once. Check the installed source, not the website, before adding a decorator, because the docs lag the code. _Rejected:_ caret ranges. _Reopen when:_ Varlock's release cadence settles and `env:check` plus `verify` catch breaks before they ship.

## Gotchas

- **Varlock, not Wrangler, reads dotenv files:** a bare `wrangler deploy` ships a Worker without `__VARLOCK_ENV` and the first `ENV` read throws. Use the `deploy` script.
- **`src/env.generated.ts` is generated and committed:** after editing the schema run `bun run env:generate` in the app and commit the result. Never edit it by hand. `env:check` needs no dotenv file or secret. oxlint and oxfmt skip these files on purpose.
- **Re-exporting `ENV` from the client module** leaves a runtime lookup in the browser bundle; keep the explicit `ENV.X` reads.
- **Listing both `cloudflare()` and the Varlock plugin** makes the plugin throw; keep one.
- **`.env.local` may belong to another tool** (the Convex CLI writes it there), which can hide a pulled key; `env:pull` warns about it.
- `pr-validation.yml` does not run `env:check`; see [ci-and-release](ci-and-release.md).
