# Rumik (`rumik-workspace`)

A local-first, keyboard-first workspace for docs, specs and issues, built for human and AI agent
teams on Convex. Open-source core under the [MIT License](LICENSE)
([ADR-0007](docs/adr/0007-open-source-license-and-commercial-boundary.md)).

> **Status:** pre-implementation. The architecture is ~90% specified and waiting for an external
> audit. The code in `apps/` and `packages/` is still the starter Todo app from
> [`niway-dev/monorepo-template`](https://github.com/niway-dev/monorepo-template); none of the Rumik
> architecture below is implemented yet.

Agents: read [AGENTS.md](AGENTS.md) and [CLAUDE.md](CLAUDE.md) first.

## Architecture and decisions

- [Architecture invariants](docs/architecture.md): the repo-wide rules.
- [Architecture audit brief](docs/audits/rumik-architecture-audit-brief.md): the decision map and
  the audit prompt.
- Master spec: [docs/specs/2026-12-08-open-linear-architecture-design.md](docs/specs/2026-12-08-open-linear-architecture-design.md),
  plus the [layered stack and tools](docs/specs/2026-12-08-layered-stack-and-tools.md) and the
  [brand and design system](docs/specs/2026-12-08-brand-and-design-system.md).
- Plans: [docs/plans/](docs/plans/), starting with the
  [Phase 0 validation and MVP roadmap](docs/plans/2026-12-08-validation-and-mvp-roadmap.md).
- Design brief: [docs/design/rumik-design-system-and-dashboard-prompt.md](docs/design/rumik-design-system-and-dashboard-prompt.md).
- Visual: [tiered sync and private drafts flow](docs/visuals/sync-and-drafts-flow.html).

### ADRs (`docs/adr/`)

Each file declares its own status.

1. [0001: Stable logical IDs, revision model and operation log](docs/adr/0001-logical-ids-and-operation-model.md)
2. [0002: Tiered local-first sync over Convex](docs/adr/0002-tiered-local-first-sync-over-convex.md)
3. [0003: Private drafts and agent changesets](docs/adr/0003-confluence-style-private-drafts-and-changesets.md)
4. [0004: Shared core SDK, CLI + MCP surfaces and agent playbooks](docs/adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md)
5. [0005: Decentralized auth, enterprise OIDC/SAML and BYOC isolation](docs/adr/0005-decentralized-auth-better-auth-and-byoc.md)
6. [0006: Zero-write-amplification metering, multi-tenancy and tenant migration](docs/adr/0006-zero-write-amplification-metering-and-tenancy.md)
7. [0007: MIT open-source core and commercial services boundary](docs/adr/0007-open-source-license-and-commercial-boundary.md)
8. [0008: Frontend, desktop/mobile shell, editor and SQLite drivers](docs/adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md)

Decisions inherited from the template (Tauri desktop app, CI tiers, StyleX, Varlock) are kept in
[docs/template/adr/](docs/template/adr/).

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
