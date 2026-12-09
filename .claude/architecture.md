# Architecture Context

A **Fullstack serverFn + Convex (apps/fullstack-fn-and-convex)** project (DDD + Hexagonal Architecture), generated from `niway-dev/monorepo-template`. Product architecture: `docs/architecture.md`.

> The general architecture knowledge (DDD + hexagonal, bounded contexts, repository pattern, Result
> types, dependency injection, schema-driven validation) lives in the
> [general-knowledge hub](https://github.com/csdev19/general-knowledge) — start at
> [architecture/](https://github.com/csdev19/general-knowledge/blob/main/architecture/README.md).
> This file only maps what is specific to _this project_.

## Shared packages (layer-first)

- `domain/` — Pure: Zod schemas, types, constants, repository interfaces (leaf, no deps)
- `application/` — Use cases (depend only on domain interfaces)
- `infra-db/` — Drizzle schemas, repositories, mappers, Neon client
- `infra-auth/` — Better Auth base config
- `convex-api/` — Convex functions for the web app (Convex pattern)
- `web-ui/` — Shared React UI (shadcn-cssinjs on StyleX) — exports built dist/
- `i18n/` — Message catalogs + React provider; the non-React core export is for non-React consumers, and the Tauri core embeds the JSON catalogs for its tray
- `tokens/` — Design tokens: the Niway StyleX tokens and shadcn variables the web uses, plus a generator for the desktop stylesheet (see `docs/features/web-ui-and-tokens.md`)
- `config/` — Shared tsconfig

**Dependency rule (strict):** `domain <- application <- infra-*`; only apps wire them together.
`domain` is a leaf, so importing it can never transitively pull in server code.

## Apps

- `apps/fullstack-fn-and-convex`
- `apps/documentation`
- `apps/desktop-tauri`

See the [monorepo structure](https://github.com/csdev19/general-knowledge/blob/main/monorepos/monorepo-structure.md)
doc in the hub for the workspace / Turbo / catalog layout.
