---
title: Fork and self-host
description: How a team forks Rumik under the AGPL-3.0 license, deploys it to its own Convex and Cloudflare account, customizes it safely and pulls upstream changes
lastVerified: 2026-12-16
paths:
  - LICENSE
  - package.json
  - apps/fullstack-fn-and-convex
  - apps/desktop-tauri
  - packages/web-ui
  - packages/tokens
  - packages/domain
  - packages/application
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/convex/lib/guard.ts
  - packages/convex-api/convex/lib/policy.ts
  - packages/convex-api/convex/model/sync.ts
---

# Fork and self-host

Rumik is licensed under the AGPL-3.0 (`LICENSE`); the CLI, the MCP server, the SDK and the packages
they use are MIT. You can fork it, deploy the fork to your own Convex deployment and Cloudflare
account, and customize it, including with coding agents. If people use your modified version over a
network, the AGPL requires the fork to offer them its source code: for an internal fork, those users
are your own team, and you do not have to publish it. Nothing in the core calls a
Niway service or a central user database, so a fork has no runtime dependency on Niway.

This guide is the practical companion to the [cloud-first strategy](specs/2026-12-16-cloud-first-three-track-strategy.md),
which sets the policy: Rumik does not promise fork compatibility. Keeping your fork stable is your
responsibility, and this guide shows how to make that cheap.

## Status

- **Available now:** forking, deploying to your own Convex and Cloudflare account, customizing the
  safe zones below, and pulling upstream with `bun run verify` as the gate.
- **Not available yet:** the `rumik` CLI and the MCP server (Layer 8b), and the self-hosted
  workspace setup command (`@rumik/server`, Phase 2). A fork cannot yet be upgraded with a
  one-line command; you merge upstream as described below.

## What you deploy

A Rumik deployment has three parts. Each one runs on your own account.

1. **A Convex deployment.** It holds the data, the sync feed and Better Auth. The Convex functions
   live in `packages/convex-api`. Auth runs inside the deployment, not in a separate service.
2. **A Cloudflare Worker** serving the web app (`apps/fullstack-fn-and-convex`, configured by its
   `wrangler.jsonc`). Its routes and domain are yours to set.
3. **Optionally, the Desktop app** (`apps/desktop-tauri`), which connects to the Convex URL you give
   it. It is released separately and is not required to run the web app.

The variables each part reads, their folders in the secret store and their tags are in the
[env-config inventory](features/env-config.md#inventory). The production release path, which
deploys Convex first and then the Worker, is in [production-deploy](features/production-deploy.md).

### Secrets: use your own store

The repository's `bun run setup` and `bun run env:pull` read the owner's Infisical project
(`.infisical.json`). A fork does not have access to it, and should not change those scripts to
point at its own store unless it also adopts an equivalent process. Instead:

1. Read `apps/fullstack-fn-and-convex/.env.schema` and `apps/desktop-tauri/.env.example` for the
   names each app requires.
2. Put your values in the app's local `.env` (or `.env.local`) file, next to its `wrangler.jsonc`.
3. Set the Convex variables on your deployment with the Convex CLI, or with your own script.
4. Never create a `.dev.vars` file. Varlock refuses to run when one exists.

Production deploys read their values from your repository's GitHub environment named `production`,
through `scripts/env-sync-convex-prod.ts`. Create that environment and its secrets before the first
deploy. A new repository needs that environment to exist before its first production run.

## Safe customization zones

These are the places a fork is expected to change. Changes here merge cleanly with upstream in
normal use.

| Zone          | Path                           | What you can change                                                                                                                                                                                       |
| ------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app       | `apps/fullstack-fn-and-convex` | Routes, screens, branding, workflows in the UI                                                                                                                                                            |
| Desktop app   | `apps/desktop-tauri`           | Screens and settings. The Rust replica and the generated `src/bindings.ts` are shared with the core: after changing a Tauri command, run `bun run bindings` in `apps/desktop-tauri` and commit the result |
| UI library    | `packages/web-ui`              | Components and their styles. Vendored shadcn components carry local fixes; diff before you replace one                                                                                                    |
| Design tokens | `packages/tokens`              | Colors, spacing and type scale                                                                                                                                                                            |

Rules that bite in these zones (all in [CLAUDE.md](../CLAUDE.md)):

- Keep `packages/web-ui` in the PostCSS `include` globs of every web app, or buttons render unstyled
  while the build stays green.
- Put global CSS inside a `@layer`, or it overrides every component style.
- Convex file names under `packages/convex-api/convex/` are camelCase only (`[A-Za-z0-9_.]`), or the
  first `convex dev` push fails.
- Run `bun run build --filter='@rumik/*'` before `check-types` when a fresh clone has no `dist/`.

## Core invariant zones: modify at your own merge risk

These files carry the rules that make the core independent, safe and syncable. Changing them is
allowed, but it is the fork owner's risk. Upstream changes to the same lines will conflict, and a
change that breaks an invariant can pass the build and still be wrong.

| Zone                      | Path                                       | Why it is core                                                                                                   |
| ------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Domain rules              | `packages/domain`                          | The shared entities and the scope model. It must import no workspace package                                     |
| Use cases and sync engine | `packages/application`                     | Shared by the web app, the desktop app and any future adapter                                                    |
| Schema                    | `packages/convex-api/convex/schema.ts`     | The data model. Changing a field shapes every client and every migration                                         |
| Guard                     | `packages/convex-api/convex/lib/guard.ts`  | Every public function passes through it. It decides access for people and agents                                 |
| Policy                    | `packages/convex-api/convex/lib/policy.ts` | The row-level rules for scopes, teams and grants                                                                 |
| Sync feed                 | `packages/convex-api/convex/model/sync.ts` | The scoped feed that keeps clients in step. Its cursors and the `workspaceId`, `scopeKey` pairs are load-bearing |

The invariants behind these files are listed in [architecture](architecture.md). If you change one,
keep its tests green: `tests/guardCoverage.test.ts` fails on a public function that is neither
guarded nor allowlisted, and `tests/functionClasses.test.ts` fails on an unclassified function.

## Upstream sync workflow

Work on a branch, and keep your customizations in the safe zones where you can. Then pull upstream
on a schedule, not only when you need a fix.

```bash
# once: add the upstream repository as a remote
git remote add upstream <upstream-url>

# each sync
git fetch upstream
git switch main
git merge upstream/main
```

1. **Resolve conflicts.** Keep your version where you deliberately changed a safe zone. Take
   upstream's version where you did not. A coding agent can resolve the mechanical ones, but review
   every change it makes inside a core zone.
2. **Run the gate.** `bun run verify` is the one definition of green. It runs lint, the format
   check, the environment contract check, the package builds, type-checking and the tests. A merge
   is done when it passes. (`bun run verify:pr` is the same without the tests, the quicker check
   that upstream's pull requests run; it is not enough for a merge.)
3. **Deploy.** Deploy Convex first, then the Worker, the same order the production workflow uses.

If `bun run verify` fails after a merge, the failure names the check. Fix it in the same merge
commit before you push.

## Compatibility contract

Stated plainly:

- **No compatibility guarantee for a modified core.** Rumik does not promise that a fork which
  changes the core zones can take upstream changes, and does not support custom merge conflicts.
- **Respecting the boundaries keeps merges predictable.** If your changes stay in the safe zones,
  an upstream pull is a normal merge, and a green `bun run verify` means your cloud keeps working.
- **Modifying the core is your risk.** The trade-off is yours to make. You take on the merges and
  the migrations yourself.

## Gotchas

- **A fork needs its own Convex and Cloudflare accounts.** Deploy keys are per deployment. A
  production key pointed at the wrong deployment updates the wrong database.
- **`SITE_URL` must equal your Worker's public URL.** Better Auth trusts only that origin, so
  sign-in from any other host fails.
- **Do not add a `[vars]` block to `wrangler.jsonc`.** Variables come from `.env` files through
  Varlock. A `[vars]` block drifts from the schema.
- **`bun install` never runs a build step.** There is no `postinstall`. A native step needs an
  explicit script.
- **Schema changes go in two steps.** Add new fields as optional and deploy; migrate the data
  with an idempotent, resumable script; make the fields required in a later change. The deploy
  order (Convex before the Worker) does not cover data that is still in the old shape.
