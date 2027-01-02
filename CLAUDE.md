# Development Rules

This is **Rumik** (`rumik-workspace`): a local-first, keyboard-first workspace for docs, specs and
issues, built for human and AI agent teams on Convex. The repository was generated from
`niway-dev/monorepo-template` and customized to the **Fullstack serverFn + Convex** pattern
(TanStack Start, StyleX) with the **Tauri v2** desktop app (DDD + Hexagonal
Architecture, TypeScript, Bun, Turborepo).

Read `AGENTS.md` first. Repo-wide invariants live in `docs/architecture.md`; each feature's
current behavior and its decisions live in `docs/features/<slug>.md` (`## Decisions`). Record a new
decision there, or in `docs/architecture.md` when it spans 3 or more features; never create
ADR files (there are none left). Layers 0 to 3b of the scoped data model (auth, workspaces/teams,
issues, private drafts, scoped sync and the desktop SQLite replica) are implemented on `main`, and so are
Layer 8a (the agents server: keys, `/agent/v1` routes, leases, the Agents screen; see
`docs/features/agents.md`) and Layer 9a (branch names and the issue-reference parser), and Layer 7 (the docs bank: documents, live
editing, offline drafts, agent routes and the desktop `.md` mirror; see `docs/features/docs-bank.md`);
Layer 9b (the GitHub App, pull request links and status rules; see
`docs/features/github-integration.md`) is shipped too; Layer 8b is shipped too: the `rumik-cli` package (`packages/cli`: config, issues, comments, leases, online docs, the session snapshot, the Git-style document checkout, `import linear` and `skill install` with its first-minute benchmark; see `docs/features/cli.md`) and the `rumik-mcp` server (`packages/mcp`: ten tools over `stdio`; see `docs/features/mcp.md`) are published to npm (the MCP server is frozen at 0.1.1 and outside the Bun workspace: never build, test or release it), and so is the publishing of a changeset that holds a document edit, reviewed in the Offline 3-way merge screen. Layer 5 (views, Today, This week and the month calendar; see `docs/features/views.md`) and Layer 6 (sprints with manual and scheduled rollover, the Calendar area of team lanes and sprint bands on the month calendar; see `docs/features/sprints.md`) are shipped, and the rail + panel navigation shell is shipped too; the workspaces-not-servers stack (workspace-first sign-in, invites, `/join` and the rail workspace switcher; see `docs/features/desktop-tauri.md`, `docs/features/auth.md` and `docs/features/production-deploy.md`) is built on its stack branches, not shipped yet; so is the new Home (see `docs/features/home.md`).

## Knowledge lives in the hub, not here

Reusable, product-agnostic knowledge is **not** duplicated in this file — it lives in the
[general-knowledge hub](https://github.com/csdev19/general-knowledge). The README has the full stack
recipe table; start from the recipe matching your chosen pattern. Key topics (don't re-document them
here):

- **Feature workflow** — [MVP first, then refactor](https://github.com/csdev19/general-knowledge/blob/main/conventions/mvp-first-then-refactor.md).
- **Architecture & the dependency rule** — [architecture/](https://github.com/csdev19/general-knowledge/blob/main/architecture/README.md)
  (`domain <- application <- infra-*`; `infra-*` naming convention; import rules).
- **Client-Server proxy (Elysia/Hono patterns)** — the web app proxies `/api/auth/*` and `/api/v1/*`
  to the API Worker via Cloudflare Service Bindings (same-origin cookies on Workers). See
  [api/](https://github.com/csdev19/general-knowledge/blob/main/api/README.md) and the
  [elysia](https://github.com/csdev19/general-knowledge/blob/main/stacks/fullstack-elysia-eden.md) /
  [hono](https://github.com/csdev19/general-knowledge/blob/main/stacks/fullstack-hono-orpc.md) recipes.
- **Backend-only pattern (no web app)** — every consumer calls the service cross-origin, so there is
  no proxy and CORS becomes the real access boundary. The allowlist (`CORS_ORIGIN`), Better Auth's
  `trustedOrigins`, and `sameSite: "none"` cookies must all agree. See
  [service-only-hono](https://github.com/csdev19/general-knowledge/blob/main/stacks/service-only-hono.md)
  and [centralized auth service](https://github.com/csdev19/general-knowledge/blob/main/api/centralized-auth-service.md).
- **Convex (realtime pattern)** — [convex/](https://github.com/csdev19/general-knowledge/blob/main/convex/README.md)
  (client connection, Better Auth hosted in Convex, pinned SDK versions).
- **web-ui `dist/` build strategy** — [web/web-ui-package.md](https://github.com/csdev19/general-knowledge/blob/main/web/web-ui-package.md).
- **Cloudflare Wrangler & env config** — [monorepos/wrangler-env-config.md](https://github.com/csdev19/general-knowledge/blob/main/monorepos/wrangler-env-config.md).

## Package Import Rules

- `domain` never imports from `application` or `infra-*`
- `application` never imports from `infra-*` (uses domain interfaces)
- `infra-*` never imports from `application`
- In `apps/desktop-tauri/`, the `application` sync engine and use cases run in the webview over
  typed Rust commands (`TauriLocalStore`); the Rust core owns SQLite and the webview never sends SQL. See `docs/features/desktop-tauri.md`.

## Project-specific rules

- **Write code without explanatory comments:** before you finish, reread the comments you added. Delete
  one that repeats the code. Move a real "why" to `docs/features/<slug>.md` and leave a pointer
  (`// See docs/features/<slug>.md`). When breaking it would cause a bug, the pointer says it in one
  sentence: `// Keep this order: docs/features/<slug>.md`. Tool directives (`@ts-expect-error <reason>`)
  stay.
- **Open the linked document before you edit:** when the code you are about to change points to a
  document, read the section it names first.
- **Feature flags are declared in `packages/domain/src/flags`, dev builds only:** never add a
  server-side or environment-variable flag; see `docs/features/developer-tools.md`.
- **Skill Configuration:** Skills in `.claude/skills/` may have a **Configuration** table with paths
  (e.g. `DOCS_BASE`). If a skill's configured path no longer matches the actual project path, update
  the skill's Configuration table directly so future sessions don't re-discover it.
- **Env / Varlock (sharp gotcha):** every Cloudflare app owns a committed `.env.schema`, read by
  Varlock (`docs/features/env-config.md`). Varlock, not Wrangler, reads the
  dotenv files: `.env`, then `.env.local` (the later one wins), next to each app's
  `wrangler.jsonc`; `process.env` beats both. NEVER create a `.dev.vars` file (Varlock refuses to
  run when one exists) and NEVER add a `vars` / `[vars]` / `[env.*]` block to `wrangler.jsonc`: it
  would drift from the schema. Deploy with `varlock-wrangler deploy` (the `deploy` scripts do); a
  bare `wrangler deploy` ships a Worker without `__VARLOCK_ENV` and the first `ENV` read throws.
  Vite apps use `varlockCloudflareVitePlugin` instead of `cloudflare()` (never both); client code
  reads `ENV.X` (not `import.meta.env`) so `@public` values are inlined. Wrangler is pinned in the
  root catalog; keep `compatibility_date` current in `wrangler.jsonc` (today one app has it). Full
  rules in `docs/features/env-config.md` and the hub link above.
- **`src/env.generated.ts` is generated and committed (sharp gotcha):** after editing an app's
  `.env.schema`, run `bun run env:generate` in that app and commit the result. Never edit it by
  hand. `bun run env:check` (part of `verify`) regenerates every app's file and fails when it
  differs; it needs no dotenv file or secret. oxlint and oxfmt skip these files on purpose.
- **No lifecycle scripts — `bun install` never downloads or compiles (sharp gotcha):** there is no
  `postinstall` anywhere, by the hub rule in `desktop/native-dependencies.md`. A native step needs
  an explicit script, never a `postinstall` (`docs/features/ci-and-release.md`).
- **`bun run verify` is the one definition of green:** lint, format check, `env:check`,
  `tokens:check`, package builds, type-check, tests. The Lefthook pre-push runs it (plus the Tauri app's `verify:rust` when a push
  touches its Rust core or the i18n catalogs), and the desktop release workflow runs the same
  checks in Linux jobs that the macOS, Windows and Linux build jobs `needs:`. The list of checks lives in
  `scripts/verify.ts`, which names and times each one; `verify:pr` is that list without the tests. `pr-validation.yml` runs `verify:pr` on every non-draft pull request
  and the full gate on a release pull request, or only the CLI's tests on a `rumik-cli` one (drafts skip it; release-please opens its release
  pull request as a draft, so mark it "Ready for review" before merging); `test-main.yml` runs the
  full gate after each merge to `main`, without blocking, and daily without the cache. In CI the full
  gate is `check-everything.yml`: the same checks split over several machines
  (`scripts/verify.ts --part=<name>`). `ci-desktop-tauri.yml` is
  `workflow_dispatch`, `release-desktop-tauri.yml` maintains its own release-please PR (`desktop-tauri-v*`) and chains the macOS, Windows and Linux release builds, and
  `release.yml` calls `deploy-production.yml` after a release is cut. See
  `docs/features/ci-and-release.md`.
  Change the checks in `verify`, never in one caller.
- **Shared singletons come from the catalog (sharp gotcha):** `react`, `react-dom`, their `@types`,
  `convex`, `convex-helpers`, `@convex-dev/*`, `better-auth`, `@sqlite.org/sqlite-wasm`, `@tiptap/*`
  and friends are pinned once in the root `workspaces.catalog` (peers also in `overrides`) and
  listed as `"catalog:"`. Two versions of a peer make the isolated linker install two copies of
  `convex`, which broke a clean-CI `tsc` while local `verify` passed.
  `scripts/check-dependency-singletons.ts` (in `verify`, or `bun run deps:check`) enforces it. The
  Bun version lives only in `packageManager`; workflows read it with `bun-version-file`.
- **TypeScript 7 has no JS API (sharp gotcha):** the catalog's `typescript` is the native 7.x, for
  type checks and builds. A tool that imports `typescript` as a library (`vite-plugin-dts`, for
  one) fails at config load; emit declarations with `tsdown` instead. No `baseUrl` in a tsconfig:
  7 removed it. See `docs/features/ci-and-release.md`.
- **Tauri bindings are generated and committed:** `apps/desktop-tauri/src/bindings.ts` comes from
  the Rust command signatures (tauri-specta). After changing a command, run `bun run bindings` in
  that app and commit the result; `ci-desktop-tauri.yml` fails on a stale file. The tauri-specta
  crates are release candidates pinned with `=` — bump all three together.
- **Desktop renderers need one React (sharp gotcha):** workspace packages (e.g. `i18n` via
  `use-intl`) can resolve a different React copy than the app. The desktop app dedupes
  `react`/`react-dom` in their Vite and Vitest configs; without it the window renders blank with
  `dispatcher.useContext` on null.
- **Convex file names are camelCase only (sharp gotcha):** every file and directory under `convex/`
  (except `_generated/`) is bundled and must match `[A-Za-z0-9_.]`. A hyphen (`employee-events.ts`,
  `_lib/my-helper.ts`) passes tsc, lint, and Vitest but fails the first `convex dev` push with
  `InvalidConfig: Invalid module path`. `packages/*/tests/modulePaths.test.ts` enforces it in
  `bun run verify`. Reasoning in the hub: [convex/](https://github.com/csdev19/general-knowledge/blob/main/convex/README.md).
- **StyleX: every app's PostCSS `include` must cover web-ui (sharp gotcha):** each web app's
  `postcss.config.cjs` lists `../../packages/web-ui/src/components/**/*.{ts,tsx}`,
  `../../packages/web-ui/src/lib/**/*.stylex.ts` and `../../packages/tokens/stylex/*.stylex.ts`.
  Drop the `lib` glob and the `defineConsts` that registry components read are never compiled:
  their rules point at undefined variables, and buttons and inputs render unstyled, while build,
  type-check and tests stay green. A new web app copies these globs. Reasoning in
  `docs/features/web-ui-and-tokens.md`.
- **Global CSS goes inside `@layer` (sharp gotcha):** the StyleX PostCSS plugin writes its rules
  into CSS layers, and unlayered CSS beats every layer. A plain global rule (`a { color: inherit }`,
  `* { border-color }`) silently overrides component styles. Put base rules in the `reset` layer of
  `packages/web-ui/src/styles.css`, which is declared before StyleX's layers.
- **Do not re-run `shadcn add` over an existing web-ui component:** the registry files in
  `packages/web-ui/src/components/ui` are vendored and carry our fixes, so regenerating one
  overwrites them. Add new components with
  `bunx shadcn@latest add https://shadcn-cssinjs.com/r/<name>.json`, and diff before replacing an
  existing one. Their upstream MIT license sits in that folder's `LICENSE`; keep it.
- **web-ui needs `dist/`:** `@rumik/web-ui` exports point to built files, and `dist/` is
  NOT committed — a fresh clone has none. Run `bun run build --filter='@rumik/*'` before
  `bun run check-types`, or the apps that import web-ui fail with "Cannot find module". CI already
  builds packages first. Rebuild after editing web-ui components.

## Common Commands

- `bun run setup` — new machine: `env:pull` for every app with an env contract, then `env:sync-convex`. Needs `infisical login`, `npx convex login` and a dev deployment (`bun run dev:convex:setup`); each failure names its fix.
- `bun run env:pull [--app=apps/<name>]` — write that app's local dotenv file from Infisical `dev`, by the app's tag in `APP_TAGS` (`scripts/env-pull.ts`); fails naming any key the app's `.env.schema` requires that is missing. Refuses `--env=prod`; never writes the `.env.local` file.
- `bun run env:sync-convex` — copy the `rumik-api` values from Infisical `dev` to your Convex dev deployment (logged-in CLI, `--deployment dev`, idempotent). Inventory of keys, folders and tags: `docs/features/env-config.md`.
- `bun run test:e2e` — the web app in Chromium against a disposable Convex backend (about a minute, no secrets, not part of `verify`). How to write and debug one: `docs/features/ci-and-release.md`.
