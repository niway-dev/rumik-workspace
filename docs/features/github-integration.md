---
title: GitHub integration (branch names, App, pull request links and status rules)
description: How an issue becomes a git branch name, how a read-only GitHub App links pull requests to issues, how per-team glob rules move them, and the Settings and Issue Peek screens on web and desktop.
lastVerified: 2026-12-21
paths:
  - packages/domain/src/git
  - packages/sync-react/src/branch-copy.ts
  - packages/sync-react/src/github-account.ts
  - packages/convex-api/convex/github.ts
  - packages/convex-api/convex/githubActions.ts
  - packages/convex-api/convex/githubInternal.ts
  - packages/convex-api/convex/model/github.ts
  - packages/convex-api/convex/model/githubRepos.ts
  - packages/convex-api/convex/model/githubRules.ts
  - packages/convex-api/convex/lib/githubClient.ts
  - packages/convex-api/convex/lib/githubCrypto.ts
  - packages/convex-api/convex/lib/githubRoutes.ts
  - packages/convex-api/convex/lib/githubPullRequests.ts
  - packages/convex-api/convex/crons.ts
  - packages/convex-api/convex/model/workspaces.ts
  - packages/convex-api/convex/model/validation.ts
  - packages/web-ui/src/components/rumik/pull-request-links-section.tsx
  - apps/fullstack-fn-and-convex/src/components/github
  - apps/fullstack-fn-and-convex/src/components/issues/pull-requests-section.tsx
  - apps/fullstack-fn-and-convex/src/components/issues/peek-drawer.tsx
  - apps/fullstack-fn-and-convex/src/components/issues/team-issues.tsx
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/settings/integrations.tsx
  - apps/desktop-tauri/src/features/issues/issue-peek.tsx
  - apps/desktop-tauri/src/features/issues/pull-requests-section.tsx
  - apps/desktop-tauri/src/features/issues/team-issues-screen.tsx
  - apps/desktop-tauri/src/features/settings/pages/accounts.tsx
---

## What it does

An issue's branch name is computed on demand, so a branch created from it carries the immutable issue key (`feat/rmk-12-sign-in-on-desktop`) and a pull request can be linked to the issue by that key. A member copies it from the issue peek on the web and on the desktop.

Each deployment can connect one read-only GitHub App. A pull request that names an issue (in its branch, title or description) shows up in that issue's peek with its state, review state and an "External fork" flag, and per-team rules can move the issue as the pull request opens, gets reviewed and merges. Only pull requests are read; Rumik never writes to GitHub and does not sync GitHub Issues.

Nothing runs until the App is configured: with no credentials the webhook answers `503` and every GitHub screen explains what is missing. Nothing in this feature has run against a real GitHub yet; the tests use a stubbed `fetch`.

## How it works

- `formatBranchName` (`@rumik/domain/git`) takes the key, title, label names, team key and the workspace template, and returns the name. Web, desktop and, later, the CLI and MCP call the same function, so they return the same string. Nothing is stored on the issue.
- `{type}` comes from the label names, case-insensitive, by a fixed priority that ignores label order: `bug`/`fix`/`hotfix` give `fix`, then `docs`/`documentation`, `chore`/`maintenance`, `refactor`, `test`/`tests`, `perf`/`performance`; no match gives `feat`. A `typeOverride` beats the labels.
- The slug is the title with accents stripped (NFKD plus a few letters NFKD leaves alone, such as `ß` and `ø`), lowercase ASCII and single hyphens. Symbols-only or non-Latin titles give an empty slug, and the separator before it is dropped (`feat/rmk-12`).
- The whole name is at most 72 characters. Only the slug gives way, cut at a hyphen (or at the budget for one very long word), so `{type}/{key}` is never truncated. The result is also checked against git's ref rules, which the tests cross-check with the real `git check-ref-format`.
- `extractIssueReferences` (`@rumik/domain/git`) matches only `[issuePrefix, ...previousPrefixes]` (longest first), a number with no leading zero, and no ASCII letter or digit on either side. A previous prefix resolves to the current one, so `OLD-7` and `RMK-7` are one issue.
- Before scanning, the description loses HTML comments and fenced code blocks (inline code stays), and every URL is dropped unless it is on one of the deployment's own origins, where only the issue key in it counts. Commits are never scanned.
- Per key: `skip`, `ignore` or `no-link` before it removes it everywhere. An explicit `Fixes`/`Closes`/`Resolves` (also in a comma or `and` list) closes. An explicit `Refs`/`Part of`/`Relates to`/`Towards`/`See` does not close, even when the branch or title names the key. With no keyword, the branch or title closes and a body-only mention does not.
- Keys are merged after canonicalizing and capped at 10, in branch, then title, then body order. The result says if it was cut.
- `workspaces.branchNameTemplate` is optional (absent means `{type}/{key}-{slug}`). `updateWorkspace` is admin only, stores it after `validateBranchTemplate` and sends `null` to go back to the default. `getWorkspace` returns it (`null` for the default) and the `ws` feed carries it to the replica.
- The peek's "Copy branch name" button and `Cmd/Ctrl+Shift+.` call `copyIssueBranch` (`@rumik/sync-react`). It is disabled on an unsynced issue, which has no number. A read-only admin copies and nothing more, with no error.
- The personal toggle "Start the issue when I copy its branch name" (default off) moves a `backlog` or `unstarted` issue to the team's first `started` status (`resolveAutoStartStatus`). A started, review, completed or canceled issue never moves.

### GitHub App, installation and accounts

- **Credentials** come from `GITHUB_APP_*` environment variables (all six, or none) or, with none set, from the encrypted `githubAppConfig` row written by the Manifest Flow. `resolveGitHubAppCredentials` returns `source: "env" | "manifest"` or "not configured", and fails closed naming the missing keys when only some are set.
- **Manifest Flow** (`github:startManifestSetup`) registers the App from the web Settings. It needs `GITHUB_APP_MANIFEST_SETUP_ENABLED="true"`, an owner (and a verified email in `INSTANCE_OPERATOR_EMAILS` when that is set) and no existing config. The manifest asks for read access to pull requests, metadata and organization members (used only to verify org-admin role on install) and subscribes to `pull_request` and `pull_request_review`. Clearing the stored config is internal only.
- **Install and personal link** use one callback, `/integrations/github/oauth/callback`. The callback proves the GitHub user can reach the installation and, for an `Organization` installation, holds an active `admin` membership (`GET /user/memberships/orgs/{org}`), or, for a `User` installation, is that user (`GET /user` id equals the installation account's id); for a personal link it reads their login, saves the result under a fresh confirmation token and redirects to the page with `?github_confirm=<token>` (or `?github_error=<code>`). The signed-in member then calls `github:confirmFlow`, which commits only for the user, member and workspace the flow was minted for. User tokens are never stored.
- **One installation binds to one workspace** (a non-removed binding elsewhere is a `CONFLICT`). `installationRepos` caches the repositories the installation can see; `listAvailableRepos` reads that cache and `linkRepo` validates against it, so no new public endpoint is needed. `refreshInstallationRepos` re-reads GitHub on demand, throttled.
- **`externalIdentities` is written only by `confirmFlow`** (the policy denies client inserts and edits); `disconnectExternalIdentity` archives the member's row. The author of a pull request resolves to a member through the active row.

### Webhooks, links and rules

- `POST /webhooks/github` verifies `X-Hub-Signature-256` over the raw bytes (at most 5 MiB), drops unsupported events and `synchronize` before any write, and stores one `externalEvents` row per delivery id. A `processing` lease of 5 minutes lets a crashed run be taken over.
- `processEvent` re-reads the pull request and its reviews from GitHub instead of trusting the payload, then calls `applyPullRequestSnapshot`. `pullRequestSyncCursors.lastFetchStartedAt` rejects a snapshot fetched before the latest applied one, so any delivery order converges on the same links and status.
- `extractIssueReferences` runs over branch, title and body. Links are `pullRequestLinks` child rows (`unlinkedAt` marks removal or `skip`), at most 50 active per issue, untrusted forks dropped first. A fork pull request is trusted when it is merged or its author is an active member of the issue's current team, computed on every evaluation.
- `reviewState` keeps `requested` while only `COMMENTED` reviews exist, so it does not flicker back to `none`.
- Rules (`automationRules`) are per team: a trigger (`all_draft`, `any_open`, `any_in_review`, `all_closing_merged`, `all_closed_unmerged`), an optional repository and branch glob, and an action (`set_status` or `no_action`). A team's first linked repository seeds five defaults (`seedDefaultRules`, also an "Add default rules" button). A rule fires on the edge where its computed target changes, and the issue only ever moves forward by status category; `completed` and `canceled` issues never move, so a manual move sticks.
- The write is a live issue update with `source: "integration"`, actor `{ kind: "integration", id: "github" }`, `onBehalfOf` the author member when known and the winning `ruleId`. Private drafts live in `changesets`, so they are never linked.
- **Recovery:** a failed event retries with `scheduler.runAfter` backoff. Three crons (all no-ops when unconfigured) release stuck leases every 10 minutes, redeliver failed 5xx (excluding our own `503`) or timeout deliveries once per delivery guid every 15 minutes, and refresh open links and prune old rows daily at 03:15 UTC. A terminal `404`/`403` stops retrying and marks the installation `degraded`; the next success recovers it. Rate-limit responses retry on a separate budget capped at 12 attempts with 5-30 s jitter so they do not spend transient 5xx attempts, and a secondary-limit `403` without `Retry-After` waits 60 s instead of degrading the installation. Repository listings capped at 10 pages (>1,000 repositories) report `truncated`, so the cache keeps repositories those pages did not reach.

### Screens

- **Web Settings, Integrations** (`/w/$slug/settings/integrations`, an admin item in the sidebar): the App (source, the partial-env problem, the Manifest form with organization and public toggle), the organization (Install on GitHub, status chip and message, owner-only Disconnect). When the deployment has no App and manifest setup is not allowed to this member, the App section shows a "Not set up on this instance" status card (the member may simply not be allowed to set it up, and the query does not say which) explaining the read-only App, that branch names already work without it, and a closed operator section with copyable commands (which store no placeholder when pasted unedited) for `GITHUB_APP_MANIFEST_SETUP_ENABLED`, optional `INSTANCE_OPERATOR_EMAILS` and the six `GITHUB_APP_*` credentials. A partial set of credentials shows its problem note with the same six credential commands in a closed operator section. Anyone who is not an operator sees why the form is unavailable.
- **Web team settings** (`/w/$slug/team/$teamKey/settings/github`): the team's linked repositories (Link repository opens a dialog that also holds Refresh repos; Unlink) and its rules (an Enabled switch per row; New rule and a row's Edit open a dialog for trigger, repository, base branch and action, with the same glob validation the server applies; Archive; Add default rules). Editing a rule whose repository was unlinked cannot be saved until another repository, or any, is chosen. Leads and admins get the controls; other members read the same rows. The page is `TeamGitHubSettings` in web-ui, with the Convex calls in `components/github/team-github.tsx`.
- **Desktop team settings, GitHub** (Settings, per team): the same `TeamGitHubSettings` view with the calls in `features/settings/pages/team-github.tsx`. Links and rules are live queries, so offline the page says it needs a connection. When the App is not installed it points to Integrations, which opens in the browser.
- **Web Preferences** has a GitHub account card (Connect, Disconnect, the synced `@login`); it stays hidden until the App is configured, unless the member still has a login to disconnect.
- **Issue Peek** on web and desktop lists the issue's pull requests through the shared `PullRequestLinksSection`: `#number`, title, state, a review badge when there is one and an "External fork" badge for untrusted links. The list is a live query (like comments), not part of the replica, so offline it shows the reason instead of a stale list, and an issue with none shows nothing.
- **Desktop preferences** show the synced `@login` (read from the replica, no fetch) and a copyable link to the web Preferences page; connecting happens on the web because the app has no browser opener.

## Contracts

- **The template always holds `{key}` or `{KEY}`:** linking depends on it. Allowed placeholders are `{type}`, `{key}`, `{KEY}`, `{slug}` (at most once) and `{team}`; literal text may use letters, digits and `. _ / -`. An invalid stored template falls back to the default instead of failing.
- **The cap is on the branch name, not the slug:** a template whose fixed part would leave under 8 characters for the slug is rejected.

- **Every GitHub entry point is `governance` or `content` classified and guarded**: the `convex/model/github*.ts` entries call `requireMemberActor` first, so an agent key gets `FORBIDDEN` on setup, repos and rules. The only unguarded functions are the three `GITHUB_ROUTES` HTTP routes, which `tests/agentRoutes.test.ts` keeps disjoint from `AGENT_ROUTES`.
- **`returnPath` is a `/w/...` path** and every GitHub URL the UI follows must be `https://github.com`; a pull request URL becomes an anchor only if it is an `https://github.com/...` URL with no credentials.
- **The callback's error codes are a closed set** (`invalid_state`, `not_configured`, `manifest_conversion_failed`, `encryption_unavailable`, `oauth_exchange_failed`, `installation_not_accessible`, `org_admin_required`, `installation_unavailable`, `setup_action_unsupported`, `github_unavailable`); the web maps each to a fixed message.

## Decisions

- **Branch names are derived, not stored**: linking uses the immutable key, and every client must emit the same ref. _Rejected:_ a `branchName` field on `issues`. _Reopen when:_ a team needs per-issue custom branch names on the server.
- **Default `{type}/{key}-{slug}`**: readable in `git branch` and fine for branches an agent creates. _Rejected:_ `{user}/{key}-{slug}` (poor fit for agents) and a bare `rmk-12`. _Reopen when:_ teams ask for a per-member default.
- **A key is matched only against the workspace's prefixes**: `UTF-8`, `SHA-256` and other trackers' keys can never link or use up the cap of 10. _Rejected:_ a generic `[A-Z]{2,5}-\d+` or `\b` pattern. _Reopen when:_ a workspace must link several prefixes it does not own.
- **The preference lives in the member's synced `memberPrefs` row**: `autoStartOnBranchCopy` follows the member to every device. A device copies its old `localStorage` value (`rumik.autoStartOnBranchCopy`) only once the replica holds that scope's `memberPrefs` rows (the scope's `syncSchema` record lists the table) and a fresh read of the row has no value, and it sends the value with `ifUnset`, so the server keeps one that another device already stored, and removes the key only once the synced row holds a value with no `memberPrefs` write queued or rejected. Until the scope is ready, a change stays in `localStorage` and the same migration sends it. _Rejected:_ overwriting the row from a device's stale key (a second device would clobber the choice made on the first), and removing the key right after the write is queued (a rejected write would lose the choice). _Reopen when:_ the toggle needs a second scope or a per-team value.
- **Auto-start is skipped while editing into a private draft**: a draft is not a live move. _Reopen when:_ a draft status change needs the same trigger.

- **Credentials: environment variables first, else an encrypted Manifest Flow config**: Convex functions cannot write `process.env`, so a UI-driven setup has to store the App somewhere, encrypted (AES-256-GCM, `keySource` and the field name bound as AAD, so adding a dedicated key later does not strand old rows). Setup is gated by an operator switch, an owner and an optional email allowlist so a self-serve workspace owner cannot take over a shared deployment's App. This amends the umbrella's "values as deployment environment values, never in a table". _Rejected:_ owner-open setup, and CLI-only setup. _Reopen when:_ Convex can write environment variables at runtime.
- **Pull requests only, read-only**: internal teams start work in Rumik, and writing back to GitHub invites loops. _Rejected:_ syncing GitHub Issues in this layer. _Reopen when:_ external or open-source issue intake is prioritized.
- **One unified OAuth callback plus a two-step `confirmFlow`**: with `request_oauth_on_install` GitHub ignores `setup_url`, and a one-step callback lets an attacker send a victim a link that links the attacker's identity or captures an organization install. The callback only records a result under a fresh token; the signed-in member must commit it. _Rejected:_ a one-step callback that writes directly. _Reopen when:_ GitHub offers session-bound callbacks.
- **Pure Web Crypto, with the PKCS#1 key converted to PKCS#8 once at load**: GitHub's keys are PKCS#1, `crypto.subtle` imports PKCS#8, and staying in the default runtime keeps `convex-test` and `edge-runtime` working with no `"use node"`. _Rejected:_ a Node action split. _Reopen when:_ a GitHub primitive is missing from Web Crypto.
- **`pullRequestLinks` is a `child` table; the settings tables are unsynced `rule` tables**: a child inherits its issue's scope, so `moveIssue` stays O(1) and never rewrites links, and admin-only settings stay out of every replica. A moved issue keeps its links visible while rules stop for repositories the new team has not linked. _Rejected:_ synced root tables. _Reopen when:_ issue lists need offline pull request badges.
- **The repository list is cached server-side (`installationRepos`)**: `listAvailableRepos` stays a guarded query and `linkRepo` validates against the cache, so no GitHub function is added to `PUBLIC_ALLOWLIST`. _Rejected:_ an unguarded action or a new `guardedAction`. _Reopen when:_ Convex has native guarded actions.
- **Snapshots are ordered by `lastFetchStartedAt`, and fork trust is computed, not stored**: a slow fetch must not overwrite a newer one (a merge undone by an older "open"), and a stored `trusted` flag goes stale when the author leaves the team. _Rejected:_ trusting webhook order, and freezing trust at link time. _Reopen when:_ GitHub exposes a monotonic per-pull-request sequence.
- **Rules are edge-triggered and strictly forward**: a rule fires when its target changes and never moves an issue back, so a manual move to a later status is never undone by the next event and nothing flickers. _Rejected:_ level-triggered rules that re-assert every event. _Reopen when:_ teams need a pull request to pull an issue back to an earlier status.
- **Editing or archiving a rule versions its edge memory instead of deleting it**: the rule's `stateVersion` goes up, a `ruleEvaluationState` row written under an older `ruleVersion` counts as never evaluated, and `pruneStaleRuleState` deletes the old rows in scheduled batches. A rule keeps one row for each issue it has evaluated, so its state has no bound that one transaction could delete. A later edit can schedule a second prune while the first is still running; each run reads the rule's current `stateVersion`, so neither deletes rows written under the live definition. _Rejected:_ deleting every row inside the edit, which fails the edit once the rows pass Convex's transaction limits. _Reopen when:_ edge memory stops being one row per issue and rule.
- **`GITHUB_ROUTES` sit beside `AGENT_ROUTES` and the integration is dormant until configured**: an exhaustive route list keeps webhooks apart from agent auth, and an unconfigured deployment simply answers `503`. _Rejected:_ a feature flag. _Reopen when:_ a managed cloud needs per-workspace gating.
- **Pull requests in the peek are a live query, not replica data**: the list is only read on opening an issue, as comments are, which keeps links out of every replica. Offline it says so; the desktop reads it with `useLiveQuery`, which swallows any query error (an older server without the function, a transient failure), so a failed load looks like an empty list. The section is only rendered for synced issues. _Rejected:_ syncing `pullRequestLinks`. _Reopen when:_ issue lists need offline badges.
- **Unconfigured screens explain the state instead of dead-ending, and Onboarding Step 9 checks `getSetupStatus` before offering its primary CTA**: a deployment without the App still has working branch names, and a primary button into a not-set-up card read as broken. The screens show only `configured` and `manifestSetupAllowed` from the existing guarded query, leaving the operator gates unchanged. _Rejected:_ always showing the onboarding CTA, or showing deployment commands to every viewer by default. _Reopen when:_ onboarding needs more deployment states or setup runs inside the product.
- **Setup commands pasted unedited store nothing**: the optional `INSTANCE_OPERATOR_EMAILS` line is commented out, because a placeholder allowlist locks out every owner, and credential placeholders are unquoted, because a shell rejects `<id>` as a broken redirect while a quoted one would be saved as the value. The private key is piped through stdin: a PEM starts with `-----BEGIN`, which the Convex CLI reads as an option when it is an argument. _Rejected:_ quoted placeholders with a warning beside them. _Reopen when:_ the server validates these values.
- **The desktop onboarding reads `getSetupStatus` best effort, with `useQueries`**: a server older than the app may lack the query, and `useQueries` returns the error where `useQuery` throws it and takes the flow down. The GitHub step then keeps its plain Integrations link. _Rejected:_ `useQuery`, as the web adapter does, because the web ships with its server. _Reopen when:_ the app enforces a minimum server version.
- **The desktop shows the GitHub login and links to the web, instead of running OAuth**: the app has no browser opener and a deep-link return is a larger change than a copyable URL. _Rejected:_ a desktop OAuth flow. _Reopen when:_ the app gains a browser opener or a custom URL scheme.

## Gotchas

- `@rumik/domain/git` is pure on purpose: no I/O, no clock, no `Intl`. Keep it that way or the CLI and MCP could return a different name.
- `userEvent.setup()` replaces `navigator.clipboard` in tests, so tests read the clipboard back instead of stubbing it.
