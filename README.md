# Rumik (`rumik-workspace`)

A local-first, keyboard-first workspace for docs, specs and issues, built for human and AI agent
teams on Convex. Open-source core under the [MIT License](LICENSE).

> **Status:** pre-implementation. The data model is designed and approved (see the
> [scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md)), and the UI is
> designed ([v5](docs/design/v5/README.md)). The code in `apps/` and `packages/` is still the
> starter Todo app from [`niway-dev/monorepo-template`](https://github.com/niway-dev/monorepo-template);
> none of the Rumik data model is implemented yet.

Agents: read [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) first.

## Architecture and decisions

- [Architecture invariants](docs/architecture.md): the repo-wide rules, split into what holds today
  and what is planned.
- [Scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md): the approved
  design (scopes, teams, sync, documents, agents, GitHub) and the layers that build it.
- [Design v5](docs/design/v5/README.md): the approved interface design. The earlier
  [design brief](docs/design/rumik-design-system-and-dashboard-prompt.md) is kept for context.
- [Feature docs](docs/features/): how each part works today, with its decisions:
  [desktop-tauri](docs/features/desktop-tauri.md),
  [ci-and-release](docs/features/ci-and-release.md),
  [web-ui-and-tokens](docs/features/web-ui-and-tokens.md) and
  [env-config](docs/features/env-config.md).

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
- `packages/`: application, config, convex-api, domain, i18n, infra-auth, infra-db, tokens, web-ui.

The dependency rule is strict: `domain <- application <- infra-*`, and only apps wire them
together. See [CLAUDE.md](CLAUDE.md) and [.claude/architecture.md](.claude/architecture.md).

## Local development

```bash
bun install
# fill in each app's .env (or .env.local) next to its .env.schema, or run `bun run env:pull`
bun run dev:convex:setup   # first run: link a local Convex deployment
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
- `bun run db:push` / `db:studio` / `db:generate` / `db:migrate`: database
- `bun run bundle:desktop-tauri`: build the desktop bundle
