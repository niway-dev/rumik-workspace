# Architecture invariants: Rumik (`rumik-workspace`)

> Last verified: 2026-12-20. Repo-wide rules that span 3 or more features. Edited in place; Git holds
> the history. Layers 0 to 3b of the [scoped data model design](specs/2026-12-09-scoped-data-model-design.md)
> (with the desktop SQLite replica), Layer 8a (the agents server, see
> [agents](features/agents.md)) and Layer 9a (branch names and the issue-reference parser) are shipped;
> Layer 7 (the docs bank, with the desktop `.md` mirror, see [docs-bank](features/docs-bank.md)) is
> shipped too; Layer 9b (the GitHub App, see [github-integration](features/github-integration.md)) is
> shipped; Layer 8b (the typed `@rumik/agent-sdk` client, the `rumik` CLI and the `rumik-mcp` server, frozen at 0.1.1, see [cli](features/cli.md) and [mcp](features/mcp.md)) is built, and publishing a changeset that holds a document edit is too; Layer 5 (views, Today, This week and the month calendar, including sprint bands on the month calendar, see [views](features/views.md)) is shipped; Layer 6 (sprints with manual and scheduled rollover, the Calendar area and sprint bands on the month calendar, see [sprints](features/sprints.md)) is shipped.

## Invariants

Rules that hold on this branch today.

- **The dependency rule is strict:** `domain <- application <- infra-*`, and only the apps wire
  them together. `domain` imports no workspace package, `application` imports only `domain`,
  `infra-*` never imports `application`. _Enforced by:_ the `dependencies` and
  `devDependencies` of `packages/domain/package.json` and `packages/application/package.json` (and
  the `package.json` of any future `infra-*` package), with `linker = "isolated"` in `bunfig.toml`
  (an unlisted workspace import does not resolve); there is no lint rule for it yet. _Rejected:_
  letting `infra-*` call use cases. _Reopen when:_ never (it keeps the sync engine and use cases
  shared by the web app, the desktop app and any future adapter).
- **An AGPL-3.0 core with MIT clients, and commercial services outside it:** the apps, the Convex
  functions and the packages behind them are `AGPL-3.0-only`, so whoever sells a modified Rumik
  must give its users the source. The clients other tools integrate (`packages/cli`,
  `packages/mcp`, `packages/agent-sdk`) and the packages they use (`packages/domain`,
  `packages/markdown`, `packages/linear-importer`) are MIT, and never depend on AGPL code: the
  published bundles inline what they import. Commercial services (managed cloud, managed BYOC, an
  optional enterprise pack in `ee/` or a separate repository) stay outside the core, which never
  imports them. The first one is `ee/metering-worker` (the Convex Log Streams ingestion Worker).
  Convex's self-hosted backend has its own license (FSL-1.1-Apache-2.0), which the core does not
  change. Versions published before this change stay MIT. _Enforced by:_ the `LICENSE` files, the
  `license` field of every `package.json`, and `scripts/check-license-boundary.ts` (run by
  `bun run verify` through `test:scripts`), which fails when `packages/` or `apps/` reaches `ee/`,
  when an MIT package reaches an AGPL one, or when a package declares no license. _Rejected:_ MIT
  for the whole core (anyone can sell a closed copy) and FSL (it blocks a competing resale, but is
  not open source). _Reopen when:_ teams decline Rumik because of the AGPL and a commercial license
  does not solve it, or a closed resale shows the AGPL is not enough.
- **No mandatory Niway service:** the core runs on a self-hosted or customer-owned Convex
  deployment without calling a Niway service or a central user database; the sync engine, the CLI
  and the MCP server must keep that property when they are built. _Enforced by:_ auth runs in the
  deployment's Better Auth component (`packages/convex-api/convex/auth.ts`) and Convex is the only
  store; no package calls an external user service. _Rejected:_ a central auth or routing
  database. _Reopen when:_ never.
- **The server is the authority:** UI, CLI and MCP share validation, but sessions, membership,
  scope, conflicts and timestamps are decided on the Convex server; every public function uses
  the guard or is listed, with a reason, in the public allowlist. _Enforced by:_
  `packages/convex-api/convex/lib/guard.ts`, `lib/policy.ts` and `tests/guardCoverage.test.ts`,
  which fails on a public function that is neither guarded nor allowlisted. _Rejected:_ trusting
  client writes or client clocks. _Reopen when:_ never.
- **A cross-team doc grant is a row, and the grantee reads the doc online only:** `docGrants` (a
  `team:` doc, at most 20 per doc, one row per doc and grantee) syncs only a minimal shell to the
  grantee's team scope; the doc and its body are read through guarded live queries, never projected
  into the grantee's replica or mirrored to a file. A revoke keeps the row (a re-grant revives it),
  scrubs the shell with an `archive` event and clears every `issues.specDocId` that can no longer
  read the doc. This avoids breaking the warm-scope and `headRev` rules of the feed, and leaks no
  source folder or revoked title. _Enforced by:_ `convex/model/docGrants.ts`, `convex/lib/policy.ts`
  (`hasDocGrant`), `convex/model/sync.ts` and the grant tests; the desktop mirror skips grants by
  construction (`mirrorScopeDir`). _Rejected:_ a grantee replica projection. _Reopen when:_ teams
  need offline editing or full-text search over shared docs. Features: [docs-bank](features/docs-bank.md),
  [scoped-sync](features/scoped-sync.md), [issues](features/issues.md), [agents](features/agents.md).
- **Scoped, tiered subscriptions:** every root row has one `scopeKey` (`ws`, `team:<id>` or
  `user:<memberId>`). A client follows a feed per scope (`workspaceId`, `scopeKey`, `seq > cursor`)
  with exit and enter events, and document bodies and comments never ride it: they load on open.
  This prevents both leaks across teams and fanout blowup. _Enforced by:_ `convex/sync.ts`,
  `convex/lib/policy.ts`, `@rumik/application/sync`, `apps/desktop-tauri/src-tauri/src/replica/`
  and the sync engine tests. _Rejected:_ one workspace-wide feed, and subscribing everyone to every
  body. _Reopen when:_ Convex stops metering reactive reads.
- **Untrusted workspace instructions, and agents never govern:** skills, playbooks and issue bodies
  are data with explicit tool permissions and human approval gates, never privileged code. An agent
  acts with its delegator's current access cut down by its key (no role, no admin read-all), and
  never performs a governance action (membership, roles, keys, workspace rules) whatever its
  delegator's role, except what an opt-in key scope names in [agents](features/agents.md):
  a team's workflow (`workflow:write`) and creating labels and teams led by the delegator
  (`structure:write`). _Enforced by:_ `convex/lib/guard.ts` (`computeAgentAccess`, the agent `Access`
  and `requireMemberActor` through `model/access.ts`), `convex/lib/functionClasses.ts` with
  `tests/functionClasses.test.ts` (every public and `model/*` function is classified, and each
  governance one refuses an agent first), and `tests/agentRoutes.test.ts` (every `http.getRoutes()`
  entry is a Better Auth route, an `AGENT_ROUTES` entry that calls only `content` functions, the
  one `FILE_ROUTES` entry, `GET /files/v1/*`, which verifies an HMAC-signed URL before it reads
  `attachments` and file storage and never calls `ctx.auth`, or a `GITHUB_ROUTES` entry: the webhook
  GitHub calls, authenticated by its HMAC signature and never by a key, so it carries no `Access` and
  writes only the `externalEvents` inbox, and the two setup callbacks
  (`/integrations/github/manifest/callback` and `/integrations/github/oauth/callback`),
  authenticated by a single-use 15-minute `state` that only holds a hash, which verify GitHub's
  answer and park it on that state: only the guarded, member-only `github:confirmFlow` of the user
  the state was minted for commits anything).
  _Not built yet:_ the playbook and skill approval gates the
  first sentence names. _Rejected:_ implicit full access for agents. _Reopen when:_ automation must
  outlive any one person.
- **The rail lists areas, not teams; teams live in an area's panel.** Home, Inbox, Issues, Docs, Notes
  and Calendar are the rail's items on web and desktop (`AREAS` in `@rumik/web-ui`), and the area is
  derived from the route or the active tab, never stored. A team is a filter on work, not a place,
  so team rows, a team's sprints and the Docs explorer are panel content. The workspace, docs,
  sprints, calendar and desktop features each lean on it. _Rejected:_ teams as top-level rows.
  _Reopen when:_ a team needs a home page beyond its issues. See
  [web-ui-and-tokens](features/web-ui-and-tokens.md) and
  [workspace-and-teams](features/workspace-and-teams.md).
- **Keyboard shortcuts have one pure `as const` source of truth in `@rumik/domain/shortcuts`:** every in-app shortcut's identity, command link, scope, per-app/per-OS bindings, menu surfaces, copy and i18n key lives in `SHORTCUT_CATALOG`, and the OS-global Quick Notes actions live in `GLOBAL_SHORTCUT_CATALOG` mirroring Rust `shortcuts.rs`. Screens and packages read keys, labels and matching through the catalog and must not hardcode shortcut letters, keycaps or shortcut prose. _Enforced by:_ `packages/domain/src/shortcuts/__tests__/`, the web-ui and desktop shortcut registry tests, `packages/i18n/src/__tests__/shortcut-copy.test.ts`, and `apps/desktop-tauri/src/features/settings/__tests__/globalShortcutParity.test.ts`. _Rejected:_ per-app key tables or hardcoded keycaps (changing one key in PR #258 touched 35 files). _Reopen when:_ never for in-app shortcuts; global shortcuts reopen if Rust reads a generated JSON artifact shared at build time.
- **Deleting is soft, and a deleted row is an archived row too:** an issue or a document in the
  Trash has `deletedAt` set and `archivedAt` set (an earlier `archivedAt` is kept), so every list,
  search and mirror that already filters on `archivedAt` hides it without knowing about the Trash.
  On the feed, a delete is an `archive` operation carrying both fields and a restore is an `update`
  operation with both `null`: there is no `delete` operation kind, so an older client applies both.
  A delete and its guards read `deletedAt`, never `archivedAt` (archived work must be deletable).
  Restoring also brings back an archived-only item and never counts against a trial quota. A trashed
  issue takes no body save, comment, update, move, new child or lease claim or renewal. _Enforced
  by:_ `convex/model/issueTrash.ts`, `deleteDoc`/`restoreDoc` in `convex/model/docs.ts`,
  `requireLiveRoot` (`convex/model/children.ts`) and `tests/trash.test.ts`.
  _Rejected:_ a `delete` operation kind (an older client
  would not apply it) and filtering on `deletedAt` in every reader (one missed reader shows deleted
  work). _Reopen when:_ a reader must show archived items and cannot tell a trashed one apart.
  Features: [issues](features/issues.md), [docs-bank](features/docs-bank.md),
  [scoped-sync](features/scoped-sync.md).
- **A purge is final, and replicas learn of it as an `exit`:** an item 30 days in the Trash, or one
  an owner or admin chose **Delete now** for, is deleted for good. Only a row with `deletedAt` is a
  candidate, so archived work is never purged. `purgingAt` is set in the same transaction that writes
  the root's one `exit` operation (from its scope to the same scope): from then on no restore, bootstrap
  or `fetchRoot` answers with it, and a batched job removes its rows, the root last. The root's
  `operations` stay, with `patch.number` and without their text, because replay and id-reuse checks
  read them, and so does `linearImportMap`, so an import does not bring the item back. A new table
  that holds an issue or document id must be handled in `convex/trashRetention.ts`. _Enforced by:_
  `convex/trashRetention.ts`, `convex/lib/trashPurge.ts` and `tests/trashPurge.test.ts`, which scans
  every table of the schema for the purged id. _Rejected:_ a `delete` operation kind (an older replica
  would keep the row), deleting the feed rows (a lagging cursor and a replayed create both read them)
  and an "Empty trash" action (one click for an unbounded loss). _Reopen when:_ a purge must be
  reversible, or a legal request needs the kept rows gone too. Features:
  [issues](features/issues.md#purge), [docs-bank](features/docs-bank.md),
  [scoped-sync](features/scoped-sync.md).

## Planned invariants

Partially built or not built yet. Each names the layer of the design that completes it, and that
layer rewrites the bullet in place into an invariant with a real _Enforced by:_.

- **An agent handoff never runs an agent:** Rumik prepares text (a key, a `rumik` command, a note, an
  optional local file path) that the member pastes into their own agent, or that opens in the composer of a
  known app through its link (`open_agent_app`, fixed schemes built in Rust), where the member reviews and
  sends it. Rumik never sends that text and never spawns a tool-enabled CLI. The only process
  the app starts for AI is the sandboxed `ade_run_task` (no tools, no shell, no network of its own, time and
  size limits). Layer 6 adds one call that is not a process: the Rust core's HTTPS request per
  bring-your-own-key answer, with a key that stays in the OS keychain and never reaches the webview; the
  answer still goes through compare and apply. Reopen when a spawned agent can be confined without trusting its own flags.
- **Open formats and bring-your-own AI:** context is not trapped behind a cloud API. Documents
  mirror to `.md` files with YAML frontmatter, changesets and playbooks are `.json`, and the CLI
  and MCP expose the same contract, so any AI or script works. _Built:_ `@rumik/markdown` round
  trip and file-edit classifier (layer 1) and the desktop file mirror (layer 7.6, `syncMirror`).
  _Built:_ the SDK both call (`@rumik/agent-sdk`), the `rumik` CLI with `docs checkout` and the `@rumik/mcp` server (see [cli](features/cli.md) and [mcp](features/mcp.md)). _Rejected:_ a cloud-only context silo. _Reopen when:_ never.
- **Stable logical IDs:** every entity (workspace, member, team, project, issue, doc, view,
  sprint, changeset) has a portable UUIDv7 independent of Convex's `_id`, and every operation
  carries an `operationId`, so offline creation, idempotent retries and tenant migration work.
  _Built:_ `@rumik/domain/scope`, `rootFields` in `convex/lib/validators.ts`, and layers 2–3b
  (workspaces, members, teams, projects, issues, private drafts, scoped feed) and 8a (agents, keys,
  issue leases) and docs (layer 7, with the desktop `.md` mirror). Sprint bands on the month calendar shipped (2026-12-20) as a pure placement over the team's replica sprints, with the background layer ignoring pointer events so drag-and-drop is unchanged. _Rejected:_ exposing Convex `_id` as a foreign
  key. _Reopen when:_ never.
- **Private drafts:** a draft or an agent changeset lives in the author's `user:<memberId>` scope,
  syncs across their devices and agents, and is visible to nobody else until an explicit publish
  passes server revalidation. _Enforced by:_ `convex/lib/policy.ts` (user scope) and
  `convex/model/changesets.ts` (publish re-check) for issue changesets, and `publishDoc` for a doc
  draft (it takes the draft-era revisions and comments off the doc, and deletes them after the 24-hour undo). _Also enforced:_ a changeset that holds a doc `update` op
  publishes through the same merge as `docs.update` (`applyDocOp`). _Rejected:_ device-local drafts, and auto-publishing agent changes.
  _Reopen when:_ shared draft rooms are needed (`reviewerIds` stays deferred).
- **Metering without write amplification:** usage per tenant and actor comes from Convex Log
  Streams plus a compact correlation tag, reconciled against the provider invoice, never from a
  counter write per read. _Built:_ correlation tags and the ingestion, reconciliation and read API of
  `ee/metering-worker`, plus the opt-in degradation ladder ([usage and quotas](features/usage-and-quotas.md));
  no live Convex Pro spike result is recorded in the repository. The plan is in [usage metering](09-usage-metering.md). _Rejected:_ a counter row per query. _Reopen when:_ Convex
  ships native per-tenant attribution, or Log Stream egress exceeds 2% of a tenant's Convex spend.
