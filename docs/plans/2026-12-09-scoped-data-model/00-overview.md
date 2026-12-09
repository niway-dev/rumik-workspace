# Execution plan — scoped data model, layers 0 to 3b and the desktop replica

Base commit `92f921b` on `main`. Plan branch `plan/scoped-data-model`; it never merges.
Tracker: [NIW2-956](https://linear.app/niway/issue/NIW2-956/rumik-design-the-scoped-data-model-teams-issues-sprints-docs-bank).
Source of every rule: the spec `docs/specs/2026-12-09-scoped-data-model-design.md` on `main`
(cited below as "spec §N"). Measurable results: [outcomes.md](./outcomes.md).

## Problems

The approved v5 design (`docs/design/v5/README.md`) shows workspaces, teams, issues, private drafts
and a synced desktop, and the repository has none of it:

- The Convex schema holds only the template's `categories` and `todos`
  (`packages/convex-api/convex/schema.ts:4-14`), and its 8 public functions read and write with no
  tenant or membership check (`categories.ts:11,27,46,70`, `todos.ts:12,27,45,72`).
- Auth runs in the web app's server on Postgres: `betterAuth(` at
  `apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts:26` with the Drizzle `pg` adapter
  (`packages/infra-auth/src/config/base-config.ts:9-10`); Convex only validates a JWT
  (`packages/convex-api/convex/auth.config.ts:3-13`). The spec needs users and verified emails in
  Convex (spec §11) and the "No mandatory Niway service" planned invariant forbids a second database.
- The desktop opens one fixed `app.db` (`apps/desktop-tauri/src-tauri/src/lib.rs:30`) for one local
  user; there is no replica, no outbox and no account.
- `packages/web-ui` has only the vendored shadcn components (`src/components/ui/`); none of the v5
  components (sidebar, board card, list row, status glyph, chips, peek drawer) exists.

What works and must not regress: `bun run verify` and `verify:rust` are green at the base, and the
desktop Todo starter (`todos.rs`, `db.rs`) keeps working on its own `app.db`.

## Objective

A member signs in with a verified email, belongs to a workspace and to teams, and creates and edits
issues with workspace-wide keys, live or as private drafts. Every read and write passes the guard.
The web and the desktop follow a feed per scope; losing a team purges it locally before anything
else happens; bodies and comments load on open. The desktop keeps a per-profile SQLite replica.
Each layer ships a thin web screen built from the v5 components.

## Layers and build order

| Layer                                     | Issues                 | Spec criteria proven here                         |
| ----------------------------------------- | ---------------------- | ------------------------------------------------- |
| 0 — prerequisites                         | 01–04                  | —                                                 |
| 1 — spike (no code dependency on layer 0) | 05–06                  | AC1, AC11 (classifier only)                       |
| 2 — contract, workspaces, teams           | 07–10 (07b follows 07) | AC2, AC3, AC5, AC19                               |
| 3a — issues core, private drafts          | 11–13                  | AC6 (server and drafts)                           |
| 3b — scoped sync                          | 14–17                  | AC4 (web and engine), AC6 (offline `DRAFT`), AC22 |
| Desktop                                   | 18–20                  | AC4 (SQLite and search)                           |

Layers 4 to 9 of the spec are outside this plan (see Deferred).

## Shared invariants

Every issue keeps these. An issue doc repeats only what it adds.

- **Reading an issue doc.** A path an issue modifies that does not exist at `92f921b` is created
  by an earlier issue in this index; read that issue's doc for its contract. Line numbers cite
  `92f921b`; an earlier issue may shift them, so match the quoted text, not the number.
- **Library APIs.** Every library API a doc names is for the version it pins (convex-helpers
  0.1.139, `@convex-dev/better-auth` 0.13.1, convex-test 0.0.76, tiptap, uuidv7,
  fractional-indexing, fontsource); none is installed at `92f921b`. After `bun install`, confirm the
  export and option names in `node_modules/<pkg>/dist` (or its `.d.ts`) before writing code against
  them. A name that is missing or shaped differently is a Stop: report the doc, the name and what the
  package exports instead. Do not adapt the design.
- **Criterion labels.** `mechanical`: a literal edit, a fixture, a rename, wiring, or a doc edit
  whose text the doc gives. `judgment`: logic, a contract, or a non-trivial test whose cases the
  builder must design. A named test can be either: what decides the label is how much the builder
  must design, not whether a command checks it. A manual end-to-end check (a person drives the
  app, or a script exercises a live deployment) that proves a contract is `judgment`: the builder
  decides what to observe and how.
- **Logical ids.** Every entity and child row (the tables in `ENTITY_TABLES`, defined in issue 15,
  and `CHILD_TABLES`, defined in issue 16, plus `workspaces`) has `id: v.string()`, a UUIDv7 from `newLogicalId()` (issue 01), and every
  foreign key is a logical id, never a Convex `_id`. The bookkeeping tables `issueCounters`,
  `scopeSequences` and `operations` have no logical id. Every table has
  `workspaceId: v.string()` (the workspace's logical id); in `workspaces` it equals the row's own
  `id` (issue 07). No table is deployment-wide.
- **Root fields.** A root row (spec §1) also has `scopeKey: v.string()`, `rev: v.number()`
  (starts at 1, +1 per change), `createdAt: v.number()`, `updatedAt: v.number()` (epoch ms from
  `Date.now()`), `archivedAt: v.optional(v.number())` and `createdBy: actorValidator` (issue 07).
- **The guard is the only door.** Every public Convex function is built with `guardedQuery` or
  `guardedMutation` from `packages/convex-api/convex/lib/guard.ts`, or is listed in
  `convex/lib/publicAllowlist.ts` (issue 07b). The `guardCoverage` test (issue 07b) enforces it.
- **Synced-root exception.** The `workspaces` row writes no `create` operation: no cursor exists
  before it. Clients get it from the `ws` bootstrap (issue 14), and every later patch to it writes an
  `update` operation as usual.
- **Logic in `convex/model/`, wrappers thin.** A mutation's logic lives in a plain function in
  `convex/model/<area>.ts` taking `(ctx, auth, input)`, so other mutations can call it too (changeset publish in issue 12 applies issue writes this way).
- **One operation per changed root.** Every mutation that creates, changes or archives a synced row
  (except the `workspaces` insert, see the exception above) calls `ctx.sys.appendOperation(...)` (issue 07) once per changed root, in the same mutation. The one exception: a scope move writes two operations for its root, `exit` then `enter`.
- **Errors.** Throw `new ConvexError({ code, message })` with a `code` from the closed list in
  `convex/lib/errors.ts` (issue 07). Never throw a bare `Error` for a business rule. A test asserts
  a code with `await expect(promise).rejects.toMatchObject({ data: { code: "X" } })`.
- **No deployment, no network edits.** Issues 02 and 07 stop after their non-network edits and report
  blocked when no Convex deployment is reachable (see "Generated Convex code" below). A failing
  `bun install` (no network) is a Stop too. Names defined in an earlier issue are not guesses: the
  build reads the docs a later issue depends on; a doc may point to them ("Names from earlier
  issues") but never redefines them.
- **Readers.** The `serverOnly` tables (`issueCounters`, `scopeSequences`, `teamJoinRequests`,
  `invitations`, `operations`, per issue 07's policy table) are read and written only through
  `ctx.sys.db`; every other table only through the guarded `ctx.db`, except functions that run before the caller is a member: issue 08's `createWorkspace`, issue 09's
  `previewInvitation` and `acceptInvitation`. They use their raw `ctx.db` for every table they touch and check
  workspace and membership themselves. A wrong reader returns
  `null` or `[]` silently, so each doc names the reader for every table it touches.
- **Error precedence.** For every guarded function: `UNAUTHENTICATED` → `NOT_FOUND` (unknown or
  unreadable target) → `FORBIDDEN` (readable but not writable, or role too low) → `VALIDATION`
  (argument content) → domain codes (`CONFLICT`, `LAST_OWNER`, `ALREADY_MEMBER`, …). Convex's own
  argument-validator errors come before all of these and are not `appError`s. `ACCESS_LOST` is used
  only by changeset publish (issue 12, carries `opSeq`), `bootstrapScope` on a scope that is not warm (issue 14) and the client purge (issue 15); direct
  writes use `NOT_FOUND` or `FORBIDDEN`.
  Teams are workspace-visible (`listTeams` lists every team), so a team named by `teamId` or by a
  `team:<id>` scope key that exists but that the caller may not read or write is `FORBIDDEN`; a team id
  with no row in the workspace is `NOT_FOUND`. A row inside a team scope the caller cannot read (an
  issue, a status, a label) is `NOT_FOUND`.
- **App build without a deployment.** `vite build` of the web app (`package.json:6`, `"build":
"vite build"`) regenerates `routeTree.gen.ts`. Its `.env.schema` declares (names and decorators
  only; values never read) `DATABASE_URL`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `VITE_CONVEX_URL`
  (`@public @type=url`), `JWT_PRIVATE_JWK` and `JWT_KID` at `92f921b`; after issues 02 and 03 only
  `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL`. Without a deployment, run the build with the CI
  placeholders: `VITE_CONVEX_URL=https://placeholder.convex.cloud
VITE_CONVEX_SITE_URL=https://placeholder.convex.site bun run --cwd apps/fullstack-fn-and-convex
build` (`.github/workflows/pr-validation.yml:70-85` does this in "Build app"; issue 03 adds the
  `.site` line there).
- **Manual evidence.** Browser and desktop checks (every `judgment` criterion that says "in a
  browser", plus O3 and O13) are captured with `cs-capture-evidence` and attached to the layer PR's
  `## Evidence` section. No other location.
- **Generated Convex code is committed.** `packages/convex-api/convex/_generated/` is tracked, and
  `convex codegen` needs a running deployment (convex `src/cli/codegen.ts`: it loads deployment
  credentials). After adding, renaming or deleting a module or a component under `convex/`, run
  `CONVEX_AGENT_MODE=anonymous bunx convex dev --once` in `packages/convex-api` (it creates or reuses
  an anonymous local deployment, recorded in the git-ignored `.env.local`, and regenerates
  `_generated/`), then commit `_generated/`. The command needs network. If it fails, finish the edits
  that do not need `_generated`, then stop and report blocked; the owner runs
  `bun run dev:convex:setup` once.
- **File names under `convex/` are camelCase** (`[A-Za-z0-9_.]` only), enforced by
  `packages/convex-api/tests/modulePaths.test.ts`.
- **v5 is the visual source.** Web screens use components in
  `packages/web-ui/src/components/rumik/` styled with StyleX and the v5 tokens (issue 04). The spec
  for each component is `docs/design/v5/README.md` §6 (lines 253-286); its screens are §5
  (lines 210-252). Interface text is English literals in this plan (no i18n catalog yet in the web
  app).
- **Docs land with the code.** Each issue edits the feature doc it names, describing only what is
  on its branch. A feature doc (`docs/features/<slug>.md`) has this outline as the required
  minimum: `# <Feature>`, a one-paragraph summary, `## How it works`, and `## Decisions` (one bullet
  each: the decision and its reason; the rejected alternative; the signal that reopens it). A doc may
  add `## Setup` and `## Gotchas` after How it works. A Decisions bullet that an
  issue doc lists is the acceptance; the prose around it is the builder's. The spec stays on `main`;
  spec layer 9's last PR deletes it.
- **Dependencies.** An issue that adds or removes a dependency runs `bun install` and commits
  `bun.lock`.
- **Red first.** A new test file's first red may be "No test files found" (Vitest exits `1`), a
  missing module or a missing function; either counts. The named assertion must then go red at least
  once before green: export a stub that throws `new Error("not implemented")`, or returns a wrong
  value, before the real body.
- **Green means `bun run verify`.** `verify` is oxlint, `oxfmt --check .`, `env:check`, the package
  builds, `turbo run check-types` (which includes each app's `tsc -b`) and the tests (root
  `package.json:42`). Every issue's Verification block ends with `bun run format` (`oxfmt --write .`,
  `package.json:39`; commit its output, or the format check fails) and then `bun run verify`. An
  issue that touches `apps/desktop-tauri/src-tauri/` also runs
  `bun run --cwd apps/desktop-tauri verify:rust` (`apps/desktop-tauri/package.json:16`).

## Decisions for the owner

| Issue | Decision                                                           | Default                                                                                                                                                                                                          | Alternative                                                                         |
| ----- | ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Stack | Where the spike sits                                               | One stack; issues 05–06 use no code from 02–04, but the build still runs the stack in index order: when an issue blocks (for example 02 without a deployment), the stack stops there until the owner unblocks it | Build 05–06 in a separate thread and stack, in parallel with 01–04                  |
| 01    | Home of the shared primitives (spec layer 0 "shared core package") | `@rumik/domain` gains a `./scope` export; no new package                                                                                                                                                         | A new `@rumik/core` package                                                         |
| 02    | Verification mail                                                  | The link is written to the Convex logs; no mail provider yet                                                                                                                                                     | Add a mail provider (Resend) now                                                    |
| 03    | The Postgres Todo path and `infra-auth`, `infra-db`                | Deleted with every reference; the desktop keeps the domain's `ITodoRepository`                                                                                                                                   | Keep Postgres for the web Todo page                                                 |
| 03    | CI variable `VITE_CONVEX_SITE_URL`                                 | The owner sets it as a GitHub repository variable (`vars.VITE_CONVEX_SITE_URL`); issue 03 documents it. The production deploy fails until it is set; accepted, because deploy is `workflow_dispatch`             | The builder sets it                                                                 |
| 04    | Web palette                                                        | v5 values replace the Niway purple behind the shadcn variable names, so registry components match v5 screens; rewrites the web-ui decision in place                                                              | Keep two palettes                                                                   |
| 05    | Markdown dialect                                                   | Callouts as GitHub alerts (`> [!NOTE]`), no block ids in the file, `[[KEY]]` wiki links                                                                                                                          | HTML comment block ids                                                              |
| 05    | Body storage (spec open question 7)                                | ProseMirror JSON snapshot with an integer revision; Yjs later                                                                                                                                                    | Yjs document as the stored form                                                     |
| 08    | First team                                                         | `createWorkspace` also creates the first team, named by the creator, who becomes its lead                                                                                                                        | Workspace without a team until an admin creates one                                 |
| 08    | Admin writes in a team they are not in (spec open question 3)      | Refused until the admin adds themselves; managing the team needs no membership. Deleting a comment is a write (issue 16)                                                                                         | Admins write everywhere                                                             |
| 08    | Admin acting on an owner (deviation from spec §2, `:195`)          | Only an owner may suspend or remove an owner; an admin gets `FORBIDDEN`                                                                                                                                          | Spec as written: owner or admin acts on any member                                  |
| 09    | Re-inviting a removed member                                       | A new member row and id; the old row stays `removed` for history                                                                                                                                                 | Reactivate the old row                                                              |
| 11    | Default statuses                                                   | Backlog (backlog), Todo (unstarted), Spec Review (unstarted), In Progress (started), In Review (review), Done (completed), Canceled (canceled); new issues start in Backlog                                      | Another default set                                                                 |
| 15    | Web replica                                                        | In memory for the tab's life; reload bootstraps again                                                                                                                                                            | `wa-sqlite` on OPFS                                                                 |
| 15    | Home of the sync adapters                                          | New package `@rumik/infra-sync` (memory store, Convex transport), whose only workspace dependency is `@rumik/domain`; the transport port lives in `domain`                                                       | One copy inside each app                                                            |
| 17    | Home of the React sync bindings                                    | New package `@rumik/sync-react`, a composition package (not `infra-*`) that may import `@rumik/application`, shared by web and desktop                                                                           | Put them in `@rumik/infra-sync`, which would break the dependency rule (outcome N7) |
| 18    | Desktop replica tables                                             | One generic `rows` table (JSON per row) plus the sync tables                                                                                                                                                     | One SQLite table per synced Convex table (spec §10 wording)                         |
| 19    | Desktop sign-in                                                    | Better Auth's `crossDomain` plugin with the Tauri origins trusted                                                                                                                                                | Sign in through a system browser hand-off                                           |
| 20    | Desktop styling                                                    | The desktop renders the v5 components from `@rumik/web-ui` through StyleX; rewrites the "Desktop uses CSS Modules" decision                                                                                      | Rebuild the v5 components in CSS Modules                                            |

The default applies unless the owner vetoes it in a PR comment. The spec's own open questions keep
their defaults (spec "Open questions" 1–8); the ones this plan touches are 3, 4, 6, 7 and 8.

## Issue index

| ID  | Issue                                                                          | Priority | Depends on             |
| --- | ------------------------------------------------------------------------------ | -------- | ---------------------- |
| 01  | [Scope primitives in `@rumik/domain`](./01-domain-scope-primitives.md)         | P0       | None                   |
| 02  | [Better Auth inside Convex, verified email only](./02-auth-in-convex.md)       | P0       | 01                     |
| 03  | [Remove Postgres from the repository](./03-remove-postgres.md)                 | P1       | 02                     |
| 04  | [v5 tokens and the app shell](./04-v5-tokens-and-app-shell.md)                 | P1       | 03                     |
| 05  | [Spike: Markdown round trip](./05-markdown-round-trip.md)                      | P0       | None (stacked on 04)   |
| 06  | [Spike: classify a mirrored file edit](./06-file-edit-classifier.md)           | P1       | 05                     |
| 07  | [Convex schema and the guard](./07-schema-and-guard.md)                        | P0       | 01, 02 (stacked on 06) |
| 07b | [Guard coverage test and public allowlist](./07b-guard-coverage.md)            | P0       | 07                     |
| 08  | [Workspaces, members and teams](./08-workspaces-members-teams.md)              | P0       | 07b                    |
| 09  | [Invitations and join requests](./09-invitations-and-join-requests.md)         | P0       | 08                     |
| 10  | [Layer 2 web screens](./10-layer2-web-screens.md)                              | P1       | 09                     |
| 11  | [Issues core: statuses, labels, projects, issues, keys](./11-issues-core.md)   | P0       | 10                     |
| 12  | [Private drafts: changesets](./12-private-drafts.md)                           | P0       | 11                     |
| 13  | [Layer 3a web screens: board, list, peek, drafts](./13-layer3a-web-screens.md) | P1       | 12                     |
| 14  | [Scoped feed on the server](./14-scoped-feed-server.md)                        | P0       | 13                     |
| 15  | [Sync engine and adapters](./15-sync-engine.md)                                | P0       | 14                     |
| 16  | [Bodies and comments off the feed](./16-bodies-and-comments.md)                | P1       | 15                     |
| 17  | [Web on the sync engine](./17-web-on-sync-engine.md)                           | P1       | 16                     |
| 18  | [Desktop per-profile SQLite replica](./18-desktop-replica.md)                  | P0       | 17                     |
| 19  | [Desktop sign-in and sync](./19-desktop-sign-in-and-sync.md)                   | P0       | 18                     |
| 20  | [Desktop issue screen with the v5 components](./20-desktop-issue-screen.md)    | P1       | 19                     |

Index order is build order: the issues form one chain, and "Depends on" is the previous issue unless
stated.

## Deferred

- **Spec layers 4–9** (moving issues, views, sprints, docs bank and mirror, agents, GitHub): a later
  plan, after 3b ships. Layer 3a already defines `sprintId` and `lease` on issues (spec "Layers"
  note) so layer 4 can test its guards with fixtures.
- **Issue relations, key aliases, attachments, sub-issue display** (`issueRelations`,
  `issueKeyAliases`, `attachments`, `pendingUploads`, spec §3.2): no layer 0–3b screen needs them;
  they join the plan that builds the move (layer 4), where the existence-oracle rule (spec failure 7)
  is tested.
- **Purging the file mirror on access loss** (AC4 "and the mirror"): the mirror ships in spec
  layer 7; issue 15's `reconcile` port leaves a hook for it.
- **An admin reading a non-member team on the desktop in memory only** (spec §4, last paragraph):
  the web does it through direct guarded queries in issue 17; the desktop version waits for a
  screen that needs it.
- **Deleting statuses with a replacement, and dangling pointers** (review nit N2): statuses can be
  created and renamed in this plan, not deleted.
- **A cooldown on declined join requests** (review, layer 2 defaults): the spec only asks for one
  pending request per member and team.
- **Changing the workspace issue prefix** (`previousPrefixes`): the field exists from issue 07;
  the rename flow is not needed yet.
- **Bodies larger than 512 KB in file storage**: issue 16 refuses them with `VALIDATION`.
- **Operation log retention and compaction** (spec §4 point 8): nothing is purged in this plan, so
  every cursor stays valid; the "cursor too old" reconcile path waits for the first purge job.
- **A production mail provider**: see the decision on issue 02.
- **A lint rule banning raw `_generated/server` imports** (review, layer 2 risk): the
  `guardCoverage` test covers public functions; internal functions do not exist yet.
- **Measuring Convex contention on `scopeSequences` and `issueCounters`** (review, layer 3 risk): no
  load test exists; spec decision 5 reopens on measured contention.
- **Moving the desktop Todo starter onto the replica**: it keeps its own `app.db` until it is
  removed with the template starter.
