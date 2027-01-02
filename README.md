# Rumik (`rumik-workspace`)

A local-first, keyboard-first workspace for docs, specs and issues, built for human and AI agent
teams on Convex. Open source under the [AGPL-3.0](LICENSE); see [License](#license).

> **Status:** active implementation (Layers 0–4, 7 and 8a shipped on `main`). Auth inside Convex,
> workspaces/teams, issues with workspace-wide keys, private drafts, the scoped sync engine, the
> desktop SQLite replica, the agents server (keys, `/agent/v1` routes, leases), the docs bank (live
> editing, offline drafts, agent routes and the desktop `.md` mirror), team moves and the GitHub
> integration (pull request links and status rules) and Layer 5 (saved views, Today, This week and the
> month calendar) are built; Layer 6 (sprints) is specified in the
> [scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md).

Agents: read [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) first.

## Architecture and decisions

- [Architecture invariants](docs/architecture.md): the repo-wide rules, split into what holds today
  and what is planned.
- [Scoped data model design](docs/specs/2026-12-09-scoped-data-model-design.md): the approved
  design (scopes, teams, sync, documents, agents, GitHub) and the layers that build it.
- [Design v5](docs/design/v5/README.md): the approved interface design. The earlier
  [design brief](docs/design/rumik-design-system-and-dashboard-prompt.md) is kept for context.
- [Feature docs](docs/features/): how each part works today, with its decisions:
  [auth](docs/features/auth.md),
  [operator-waitlist](docs/features/operator-waitlist.md),
  [telemetry](docs/features/telemetry.md),
  [workspace-and-teams](docs/features/workspace-and-teams.md),
  [issues](docs/features/issues.md),
  [scoped-sync](docs/features/scoped-sync.md),
  [desktop-tauri](docs/features/desktop-tauri.md),
  [docs-bank](docs/features/docs-bank.md),
  [cli](docs/features/cli.md),
  [web-ui-and-tokens](docs/features/web-ui-and-tokens.md),
  [env-config](docs/features/env-config.md),
  [data-export-and-deletion](docs/features/data-export-and-deletion.md),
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

- `apps/fullstack-fn-and-convex`: authenticated web app at `https://app.rumik.dev` (TanStack Start server functions + Convex, StyleX).
- `apps/desktop-tauri`: Tauri v2 desktop app; the Rust core owns an on-device SQLite database.
- `packages/`: application, config, convex-api, domain, i18n, infra-sync, linear-importer (one-shot Linear migration script), markdown, sync-react, tokens, web-ui.

The dependency rule is strict: `domain <- application <- infra-*`, and only apps wire them
together. See [CLAUDE.md](CLAUDE.md) and [.claude/architecture.md](.claude/architecture.md).

## Local development

```bash
bun install
infisical login && npx convex login   # once per machine
bun run dev:convex:setup   # first run: link a local Convex deployment
bun run setup              # writes each app's .env from Infisical dev, syncs Convex dev
bun run dev:fullstack-convex # authenticated web app (http://localhost:3004)
bun run dev:desktop-tauri  # needs the Rust toolchain and Tauri's system libraries
```

## Scripts

- `bun run dev`: start the apps in development
- `bun run build`: build for production
- `bun run check-types`: type-check · `bun run test`: tests
- `bun run lint` / `bun run format`: lint / format
- `bun run verify`: the one definition of green (lint, format check, env check, package builds,
  types, tests); the Lefthook pre-push runs it. `bun run verify:pr` is the same without the tests,
  the check every pull request runs
- `bun run bundle:desktop-tauri`: build the desktop bundle

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) before you open an issue or a pull request, and follow the
[code of conduct](CODE_OF_CONDUCT.md). Report vulnerabilities privately, as
[SECURITY.md](SECURITY.md) describes.

## License

Copyright (c) 2026 Cristian Sotomayor / Niway.

| Code                                                                                                                                                | License                                                                      |
| --------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Everything not listed below: the apps, the Convex backend, the sync engine, the interface                                                           | [AGPL-3.0](LICENSE) (`AGPL-3.0-only`)                                        |
| `packages/cli`, `packages/mcp`, `packages/agent-sdk` and the packages they use (`packages/domain`, `packages/markdown`, `packages/linear-importer`) | MIT, in the `LICENSE` file of each package                                   |
| `packages/web-ui/src/components/ui`                                                                                                                 | [MIT](packages/web-ui/src/components/ui/LICENSE), from its upstream registry |
| `ee/`                                                                                                                                               | Commercial, all rights reserved. No license is granted                       |

You can use, modify and sell Rumik. If you distribute a version, or let people use a modified
version over a network, the AGPL requires you to offer those users its complete source code under
the same license. This summary does not replace the license text.

Versions published before the change to the AGPL stay available under the MIT License they shipped
with.
