# Rumik (`rumik-workspace`)

A local-first, keyboard-first workspace for docs, specs and issues, built for human and AI agent
teams on Convex. Open-source core under the [MIT License](LICENSE).

> **Status:** active implementation (Layers 0–4, 7 and 8a shipped on `main`). Auth inside Convex,
> workspaces/teams, issues with workspace-wide keys, private drafts, the scoped sync engine, the
> desktop SQLite replica, the agents server (keys, `/agent/v1` routes, leases), the docs bank (live
> editing, offline drafts, agent routes and the desktop `.md` mirror), team moves and the GitHub
> integration (pull request links and status rules) are built; Layers 5–6 and 8b (views, sprints and
> CLI/MCP) are specified in the
> [scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md).

Agents: read [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) first.

## Architecture and decisions

- [Architecture invariants](docs/architecture.md): the repo-wide rules, split into what holds today
  and what is planned.
- [Scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md): the approved
  design (scopes, teams, sync, documents, agents, GitHub) and the layers that build it.
- [Tabular & spreadsheet artifacts (`.csv`/`.xlsx`)](docs/specs/2026-12-12-tabular-artifacts-design.md):
  approved direction for the 5-format open workspace (`.md`, `.json`, `.sql`, `.csv`, `.xlsx`) and
  its [Sonnet-ready execution plan](docs/specs/2026-12-12-tabular-artifacts-execution-plan.md).
- [Design v5](docs/design/v5/README.md): the approved interface design. The earlier
  [design brief](docs/design/rumik-design-system-and-dashboard-prompt.md) is kept for context.
- [Feature docs](docs/features/): how each part works today, with its decisions:
  [auth](docs/features/auth.md),
  [workspace-and-teams](docs/features/workspace-and-teams.md),
  [issues](docs/features/issues.md),
  [scoped-sync](docs/features/scoped-sync.md),
  [desktop-tauri](docs/features/desktop-tauri.md),
  [docs-bank](docs/features/docs-bank.md),
  [web-ui-and-tokens](docs/features/web-ui-and-tokens.md),
  [env-config](docs/features/env-config.md),
  [ci-and-release](docs/features/ci-and-release.md) and
  [production-deploy](docs/features/production-deploy.md).

### Product context (`docs/01`–`docs/11`, Spanish)

[Vision](docs/01-product-vision.md) ·
[Market research](docs/02-market-research.md) ·
[Requirements](docs/03-product-requirements.md) ·
[System architecture](docs/04-system-architecture.md) ·
[Local-first and sync](docs/05-local-first-and-sync.md) ·
[Agent-native design](docs/06-agent-native-design.md) ·
[Hosting and tenancy](docs/07-hosting-and-tenancy.md) ·
[Pricing and unit economics](docs/08-pricing-and-unit-economics.md) ·
[Usage metering](docs/09-usage-metering.md) ·
[Roadmap](docs/10-roadmap.md) ·
[Decisions and open questions](docs/11-decisions-and-open-questions.md)

The raw October–December 2026 conversation notes are in [notes/](notes/).

## Stack

Bun + Turborepo monorepo, DDD + Hexagonal Architecture:

- `apps/fullstack-fn-and-convex`: web app (TanStack Start server functions + Convex, StyleX).
- `apps/desktop-tauri`: Tauri v2 desktop app; the Rust core owns an on-device SQLite database.
- `apps/documentation`: docs site (Astro Starlight).
- `packages/`: application, config, convex-api, domain, i18n, infra-sync, linear-importer (one-shot Linear migration script), markdown, sync-react, tokens, web-ui.

The dependency rule is strict: `domain <- application <- infra-*`, and only apps wire them
together. See [CLAUDE.md](CLAUDE.md) and [.claude/architecture.md](.claude/architecture.md).

## Local development

```bash
bun install
infisical login && npx convex login   # once per machine
bun run dev:convex:setup   # first run: link a local Convex deployment
bun run setup              # writes each app's .env from Infisical dev, syncs Convex dev
bun run dev:fullstack-convex
bun run dev:desktop-tauri  # needs the Rust toolchain and Tauri's system libraries
```

## Scripts

- `bun run dev`: start the apps in development
- `bun run build`: build for production
- `bun run check-types`: type-check · `bun run test`: tests
- `bun run lint` / `bun run format`: lint / format
- `bun run verify`: the one definition of green (lint, format check, env check, package builds,
  types, tests); the Lefthook pre-push runs it
- `bun run bundle:desktop-tauri`: build the desktop bundle
