# GitHub integration (Layer 9b)

- **Status:** proposed (2026-12-16), revised after one high-effort verifier review (`claude-opus-5-5`). Tracker: [#119](https://github.com/niway-dev/rumik-workspace/issues/119).
- **Parent:** Layer 9b delta of the approved [scoped data model design](2026-12-09-scoped-data-model-design.md) (§9.1–§9.4, Decisions 11–12, AC15–AC18, AC25). Layer 9a (`formatBranchName`, `extractIssueReferences`) shipped in PR #36 ([github-integration](../features/github-integration.md)).

## Summary (one minute)

Layer 9b connects each deployment to a read-only GitHub App so pull request activity moves linked Rumik issues automatically. Credentials load from deployment env vars first, or from an operator-gated Manifest Flow stored AES-256-GCM encrypted in a `serverOnly` table. OAuth and install callbacks use a two-step session confirmation to prevent hijacking. Webhooks verify HMAC-SHA256, deduplicate deliveries with a processing lease, and trigger ordered GitHub API re-reads using pure Web Crypto. Team leads link installation repos and configure strict forward-only glob rules; `pullRequestLinks` stays a `child` table preserving constant-write team moves.

```mermaid
---
title: How does a GitHub pull request event move a Rumik issue? (proposal)
---
flowchart LR
  GH["GitHub PR / Review"] --> WH["POST /webhooks/github (HMAC + inbox)"]
  CRON["Sweeper + safe redelivery"] --> WH
  WH --> READ["Re-read PR + reviews (Web Crypto JWT)"]
  READ --> CURSOR["Reject stale fetch + update pullRequestLinks"]
  CURSOR --> RULES["Evaluate glob rules (dynamic trust, edge-triggered)"]
  RULES --> OP["Live issue update (actor: github)"]
```

## What changes

| Thing             | Today (on `main`)                        | After                                                                    |
| ----------------- | ---------------------------------------- | ------------------------------------------------------------------------ |
| GitHub App setup  | None; only Layer 9a pure functions ship  | Env vars or operator-gated Manifest Flow (encrypted `serverOnly` config) |
| GitHub accounts   | `externalIdentities` patchable by member | Verified two-step OAuth callback only; member disconnect via governance  |
| HTTP routes       | Better Auth + `AGENT_ROUTES`             | Adds `GITHUB_ROUTES` (webhook, manifest, unified OAuth/install callback) |
| PR linking        | `extractIssueReferences` unused          | `pullRequestLinks` child rows updated from ordered API re-reads          |
| Status automation | Manual moves only                        | Per-team glob rules, strict forward-only, edge-triggered                 |
| Recovery          | None                                     | Backoff scheduler, stuck-lease sweeper, safe redelivery, daily refresh   |
| UI                | Copy branch button in peeks              | Web Settings (App, repos, rules, OAuth) + Web/Desktop peek PR list       |

## Decisions

| #   | Decision                                                                                                   | Why                                                                                                                                              | Reopen when                                   | Lands in                              |
| --- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------- | ------------------------------------- |
| 1   | Env vars first, else AES-256-GCM `githubAppConfig` via operator-gated Manifest Flow (amends umbrella §9.1) | Convex actions cannot write `process.env`; gating blocks multi-tenant takeover. Rejected: owner-open setup or CLI-only.                          | Convex adds runtime env-var writes            | `docs/features/github-integration.md` |
| 2   | Scope stays pull requests only, read-only; no GitHub Issues sync                                           | Internal teams originate work in Rumik; avoids write loops. Rejected: GitHub Issues sync in 9b.                                                  | External/OSS issue intake is prioritized      | `docs/features/github-integration.md` |
| 3   | Unified `/integrations/github/oauth/callback` + two-step guarded `confirmFlow` for install and user OAuth  | `request_oauth_on_install` ignores `setup_url`; session confirmation blocks account-link theft and install capture. Rejected: one-step callback. | GitHub adds session-bound callbacks           | `docs/features/github-integration.md` |
| 4   | Pure Web Crypto runtime: convert PKCS#1 PEM to PKCS#8 DER once at load                                     | Avoids `"use node"` and `@types/node`, keeping `convex-test` and `edge-runtime` green. Rejected: Node action split.                              | A GitHub crypto primitive lacks Web Crypto    | `docs/features/github-integration.md` |
| 5   | `pullRequestLinks` is `mode: "child"`; settings tables stay unsynced `mode: "rule"`                        | Preserves O(1) `moveIssue` (AC7) and avoids replica bloat for admin-only settings. Rejected: synced root tables.                                 | Offline PR badges in issue lists are needed   | `docs/features/github-integration.md` |
| 6   | Cache installation repos in `installationRepos` (`serverOnly`) for guarded query and `linkRepo` validation | Keeps every public endpoint guarded with zero `PUBLIC_ALLOWLIST` additions. Rejected: unguarded action or new `guardedAction`.                   | Convex adds native guarded actions            | `docs/features/github-integration.md` |
| 7   | Guard re-reads with `pullRequestSyncCursors` (`lastFetchStartedAt`) and compute fork trust dynamically     | Stops slow concurrent fetches overwriting newer state and avoids stale trust after team removal. Rejected: frozen trust.                         | GitHub provides monotonic per-PR sequence ids | `docs/features/github-integration.md` |
| 8   | Register `GITHUB_ROUTES` in `http.ts`, enforce in `agentRoutes.test.ts`, release `safe` per PR             | Exhaustive route allowlist keeps webhooks isolated from agents; dormant until configured. Rejected: feature flag.                                | Managed cloud needs per-workspace gating      | `docs/architecture.md`                |

## Layers

| #    | Goal                                                                                                                                                                                                                                                                                                                                                                      | Criteria  | Risk      | Depends on               |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------- | ------------------------ |
| 9b.1 | Core foundation: schema, policy (`externalIdentities` locked), `functionClasses`, `GITHUB_ROUTES` + `agentRoutes.test.ts` + `docs/architecture.md`, Web Crypto PKCS#1→PKCS#8 JWT + GitHub client + token cache, env-var credentials + `env-config.md`, HMAC webhook inbox with processing lease                                                                           | AC1–AC4   | 🔴 High   | Umbrella 4, 9a (shipped) |
| 9b.2 | Setup & OAuth: operator-gated Manifest Flow + AES-256-GCM encrypted `githubAppConfig`, unified `/integrations/github/oauth/callback` + two-step `confirmFlow`, `installationRepos` cache + `linkRepo` validation, verified `externalIdentities` upsert and disconnect                                                                                                     | AC5–AC7   | 🔴 High   | 9b.1                     |
| 9b.3 | Linking, rules & recovery: PR + reviews re-read with `pullRequestSyncCursors`, `extractIssueReferences` (cap 50/issue), `@rumik/domain/git` glob + rule engine (strict forward-only, dynamic fork trust, non-flickering `reviewState`), `"integration"` source, `github` actor writes, backoff + sweeper + safe redelivery + daily refresh, permutation/concurrency tests | AC8–AC14  | 🟡 Medium | 9b.2                     |
| 9b.4 | UI & docs: Web Settings (App, org, team repos, glob rules, personal GitHub link), Web & Desktop Issue Peek PR list, `docs/features/github-integration.md`, umbrella spec update, delta spec deletion                                                                                                                                                                      | AC15–AC17 | 🟡 Medium | 9b.3                     |

## Open questions

None — owner approved all defaults on 2026-12-16 and requested launching `cs-cook` (Sonnet high) after planning.

## Out of scope

- GitHub Issues linking or syncing (titles, descriptions, comments, labels, states). Deferred to Phase 5.
- Writing to GitHub from Rumik (closing PRs/issues, posting comments, creating branches).
- Scanning Git commit messages or branches without a pull request.
- GitHub check-suite / CI status triggers ("ready for merge").
- GitLab, Bitbucket, or other Git providers (tables stay provider-tagged).
- CLI `rumik setup github` command (Layer 8b).
- Offline PR badges in issue lists/boards (PRs load on Issue Peek open, like comments).

## Failures this must protect against

- A self-serve workspace owner overwrites or clears the deployment-wide GitHub App on a shared deployment: Manifest setup requires `GITHUB_APP_MANIFEST_SETUP_ENABLED="true"`, no existing config, `access.isOwner`, and optional `INSTANCE_OPERATOR_EMAILS`; clearing is internal-only.
- An attacker tricks a teammate into clicking their OAuth/install URL to steal their GitHub identity or capture an org installation: callbacks only save `pendingResult`, and guarded `confirmFlow` verifies the completing user matches `state.userId` and `workspaceId`.
- `request_oauth_on_install: true` ignores `setup_url` and dead-ends installation: unified `/integrations/github/oauth/callback` handles both `install` (`install`/`update`) and `user_oauth` states.
- Two concurrent re-reads commit out of order so an older snapshot overwrites a merge: `pullRequestSyncCursors.lastFetchStartedAt` rejects any snapshot fetched before the latest applied one.
- A crashed action leaves an event stuck in `processing`, or a duplicate delivery inserts a second row while `pending`: `ingestWebhook` deduplicates `pending`, and a 5-minute `processingStartedAt` lease lets the sweeper recover crashed runs.
- An untrusted open fork PR from a stranger blocks `all_closing_merged`, or fork spam bloats `pullRequestLinks`: blocking checks trusted links only, and links per issue cap at 50 (untrusted dropped first).
- A member spoofs another person's GitHub login via `ctx.db.patch`: `externalIdentities` denies both `insert` and `modify` in `policy.ts`; only `confirmFlow` (raw db) writes and `disconnectExternalIdentity` archives.
- A `COMMENTED`-only review removes the reviewer from `requested_reviewers` and flickers `reviewState` back to `none`: `reviewState` retains `requested` when comment-only reviews exist.
- Adding `GITHUB_APP_ENCRYPTION_KEY` later breaks config encrypted under `BETTER_AUTH_SECRET`: envelope stores `keySource` and binds field name as AES-GCM AAD, trying the recorded key source.
- The redelivery cron loops forever on our own `413`/`503` responses: only 5xx/timeout deliveries are redelivered, at most once per `delivery.guid`, skipping already-handled deliveries.
- A forged webhook, ReDoS branch pattern, terminal 404/403, or prompt-injected agent compromises the deployment: `crypto.subtle.verify` over raw bytes, DP glob matcher, terminal handling, and `governance` classification with `requireMemberActor` first in every `convex/model/github*.ts` entry.
- A PR event touches a private draft or re-fires rules after a team move: private drafts live only in `changesets` (`issues.number` is required), `moveIssue` stays O(1), and rules evaluate only repos linked to the issue's current team.

## Acceptance criteria

- [ ] **AC1** App credentials load from env vars (`GITHUB_APP_*`) via pure Web Crypto (PKCS#1→PKCS#8 DER conversion), failing closed on partial env config.
- [ ] **AC2** `POST /webhooks/github` verifies `X-Hub-Signature-256` with `crypto.subtle.verify` over raw bytes (<=5 MiB), rejects invalid with 401, deduplicates `pending`/`processing`/`processed`, skips `synchronize` without DB writes.
- [ ] **AC3** `externalIdentities` denies client `insert` and `modify` in `policy.ts`; `tests/guard.test.ts` is updated to assert denial.
- [ ] **AC4** `GITHUB_ROUTES`, `tests/agentRoutes.test.ts`, `guardCoverage.test.ts`, `functionClasses.test.ts`, and `docs/architecture.md` cover all new routes/functions; agents fail with `FORBIDDEN` on every governance model entry.
- [ ] **AC5** Manifest Flow requires `GITHUB_APP_MANIFEST_SETUP_ENABLED="true"`, no existing config, owner role (and optional `INSTANCE_OPERATOR_EMAILS`), encrypts secrets with AES-256-GCM (`keySource` + field AAD), and clearing is internal-only.
- [ ] **AC6** Unified `/integrations/github/oauth/callback` plus guarded `github:confirmFlow` verify session user and workspace, bind each `installationId` uniquely among non-removed installations, and block cross-user OAuth/install theft.
- [ ] **AC7** `installationRepos` (`serverOnly`) caches installation repos; `github:listAvailableRepos` is a guarded query, `linkRepo` validates membership in it, and verified OAuth upserts/disconnects `externalIdentities` without storing user tokens.
- [ ] **AC8** `applyPullRequestSnapshot` enforces `pullRequestSyncCursors.lastFetchStartedAt` so sequential delivery permutations and interleaved concurrent re-reads converge identically (proven with stubbed `fetch` tests).
- [ ] **AC9** Terminal 404/403 responses stop retries (`handled_terminal` / `degraded` installation, recoverable on next success); high-volume `synchronize` events never insert inbox rows.
- [ ] **AC10** Linking runs `extractIssueReferences` (umbrella AC25) over branch, title, body, caps active links at 50/issue, refreshes `repoFullName`, and sets `unlinkedAt` on removal/`skip`.
- [ ] **AC11** Default rules move issues strictly forward by category (`open→started`, `review→review`, `all_closing_merged→completed`); `COMMENTED` keeps `requested`; closed/untrusted PRs never block; manual moves stick.
- [ ] **AC12** Unlinked-repo PRs and dynamically evaluated untrusted fork PRs fire no rule until merged; moved issues keep links visible with O(1) `moveIssue` writes.
- [ ] **AC13** Private drafts in `changesets` stay untouched until published; integration updates emit `source: "integration"`, `actor: { kind: "integration", id: "github" }`, `onBehalfOf`, and `ruleId`.
- [ ] **AC14** Failed events retry via `scheduler.runAfter` backoff; crons sweep stuck leases, redeliver 5xx/timeout deliveries once per guid, refresh open links daily, and prune old rows.
- [ ] **AC15** Web Settings let operators/owners configure App and org install, leads/admins link repos and edit glob rules, and members link/unlink GitHub accounts.
- [ ] **AC16** Issue Peek on Web and Desktop renders linked PRs (state, review badge, external fork indicator) under `child` read scope; Desktop preferences displays synced GitHub login.
- [ ] **AC17** Layer 9b.4 updates `docs/features/github-integration.md`, marks 9b shipped in the umbrella spec, documents new env vars in `docs/features/env-config.md`, and deletes this delta spec.

---

# Detail

Standalone implementation contracts for Layers 9b.1–9b.4. Each `cs-cook` build thread executes one layer row from `## Layers` using these contracts.

## 1. Data model, indexes, guard policy, and function classes

### 1.1 New tables in `packages/convex-api/convex/schema.ts`

1. **`githubAppConfig`** (`mode: "serverOnly"` — deployment singleton, never synced, never returned to clients):
   - `singletonKey: v.literal("default")`
   - `appId: v.string()`
   - `slug: v.string()`
   - `htmlUrl: v.string()`
   - `clientId: v.string()`
   - `encryptedPem: v.string()` (`v1:<keySource>:<iv_b64>:<ct_b64>`)
   - `encryptedWebhookSecret: v.string()`
   - `encryptedClientSecret: v.string()`
   - `createdByUserId: v.string()`
   - `createdAt: v.number()`, `updatedAt: v.number()`
   - Index: `by_singleton` (`["singletonKey"]`).

2. **`githubOAuthStates`** (`mode: "serverOnly"` — short-lived two-step confirmation tokens, 15-minute TTL):
   - `stateHash: v.string()` (SHA-256 hex of 32-byte random token)
   - `kind: v.union(v.literal("manifest"), v.literal("install"), v.literal("user_oauth"))`
   - `workspaceId: v.string()`
   - `memberId: v.string()`
   - `userId: v.string()` (Better Auth `tokenIdentifier`)
   - `returnPath: v.string()` (validated `/w/...` path; rejects `//`, `/\`, whitespace, control chars)
   - `pendingResult: v.optional(v.any())` (GitHub-verified non-token metadata saved by HTTP callback: for `manifest` → encrypted `githubAppConfig` fields; for `install` → `{ installationId, accountLogin, accountType, setupAction }`; for `user_oauth` → `{ externalUserId, login }`; **never** stores user OAuth tokens)
   - `callbackCompletedAt: v.optional(v.number())`
   - `expiresAt: v.number()`
   - `consumedAt: v.optional(v.number())`
   - Indexes: `by_state_hash` (`["stateHash"]`), `by_expires` (`["expiresAt"]`).

3. **`githubInstallationTokens`** (`mode: "serverOnly"` — short-lived installation access token cache):
   - `installationId: v.string()` (GitHub numeric installation id)
   - `encryptedToken: v.string()` (AES-256-GCM encrypted token, AAD `"installToken"`)
   - `expiresAt: v.number()` (GitHub expiry minus 5-minute safety buffer)
   - Index: `by_installation_id` (`["installationId"]`).

4. **`githubInstallations`** (`mode: "rule"` — unsynced; `read`: `() => true` within workspace; `insert`/`modify`: `allow(a.actor.kind === "member" && a.isOwner, "Owner role required")`):
   - `id: v.string()` (UUIDv7)
   - `workspaceId: v.string()`
   - `provider: v.literal("github")`
   - `installationId: v.string()` (GitHub numeric id as string)
   - `accountLogin: v.string()`
   - `accountType: v.union(v.literal("Organization"), v.literal("User"))`
   - `status: v.union(v.literal("active"), v.literal("suspended"), v.literal("degraded"), v.literal("removed"))`
   - `statusMessage: v.optional(v.string())`
   - `installedByMemberId: v.string()`
   - `createdAt: v.number()`, `updatedAt: v.number()`, `archivedAt: v.optional(v.number())`
   - Indexes: `by_logical_id` (`["id"]`), `by_ws` (`["workspaceId"]`), `by_installation_id` (`["installationId"]`).
   - **Uniqueness invariant:** at most one non-removed (`status !== "removed"`) row per `installationId` across the deployment, and at most one non-removed row per `workspaceId`. Checking `status !== "removed"` consistently prevents suspended/degraded installations from being hijacked by another workspace.

5. **`installationRepos`** (`mode: "serverOnly"` — cache of repositories accessible to a workspace's installation):
   - `workspaceId: v.string()`
   - `installationLogicalId: v.string()` (`githubInstallations.id`)
   - `repoExternalId: v.string()` (GitHub numeric repo id as string)
   - `repoFullName: v.string()`
   - `defaultBranch: v.string()`
   - `isPrivate: v.boolean()`
   - `syncedAt: v.number()`
   - Indexes: `by_ws_installation` (`["workspaceId", "installationLogicalId"]`), `by_ws_repo` (`["workspaceId", "repoExternalId"]`).

6. **`repoLinks`** (`mode: "rule"` — unsynced; `read`: `(a, row) => canRead(a, "team:" + row.teamId)` — note admins already have every team in `readableScopes`; `insert`/`modify`: `allow(a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId)), "Team lead or admin required")`):
   - `id: v.string()` (UUIDv7)
   - `workspaceId: v.string()`
   - `teamId: v.string()`
   - `installationLogicalId: v.string()` (`githubInstallations.id`)
   - `provider: v.literal("github")`
   - `repoExternalId: v.string()`
   - `repoFullName: v.string()`
   - `defaultBranch: v.string()`
   - `createdBy: actorValidator`, `createdAt: v.number()`, `updatedAt: v.number()`, `archivedAt: v.optional(v.number())`
   - Indexes: `by_logical_id` (`["id"]`), `by_ws_team` (`["workspaceId", "teamId"]`), `by_ws_repo` (`["workspaceId", "repoExternalId"]`).
   - Unique active link per `(workspaceId, teamId, repoExternalId)`; one repo may link to multiple teams (monorepo).

7. **`pullRequestLinks`** (`mode: "child"`, `rootTables: ["issues"]` — exact match to `bodies` and `comments`):
   - `id: v.string()` (UUIDv7)
   - `workspaceId: v.string()`
   - `rootKind: v.literal("issue")`
   - `rootId: v.string()` (logical `issues.id`)
   - `provider: v.literal("github")`
   - `externalId: v.string()`
   - `repoExternalId: v.string()`
   - `repoFullName: v.string()`
   - `number: v.number()`
   - `url: v.string()`
   - `title: v.string()`
   - `state: v.union(v.literal("draft"), v.literal("open"), v.literal("merged"), v.literal("closed"))`
   - `reviewState: v.union(v.literal("none"), v.literal("requested"), v.literal("changes_requested"), v.literal("approved"))`
   - `targetBranch: v.string()`
   - `isClosing: v.boolean()`
   - `isFork: v.boolean()`
   - `authorExternalId: v.string()`
   - `authorLogin: v.string()`
   - `trusted: v.boolean()` (cached display snapshot; rule evaluation always recomputes dynamically!)
   - `externalUpdatedAt: v.number()`
   - `unlinkedAt: v.optional(v.number())`
   - `createdAt: v.number()`, `updatedAt: v.number()`
   - Indexes: `by_logical_id` (`["id"]`), `by_root` (`["rootId"]`), `by_ws_repo_number` (`["workspaceId", "repoExternalId", "number"]`), `by_ws_state` (`["workspaceId", "state"]`).
   - **Caps:** at most 10 issues per PR (`extractIssueReferences`) and at most **50 active PR links per issue** (if at cap, new untrusted fork PRs are dropped first; trusted PRs replace oldest unlinked/closed untrusted links if needed).

8. **`pullRequestSyncCursors`** (`mode: "serverOnly"` — monotonic fetch watermark preventing stale concurrent snapshots from overwriting newer ones):
   - `workspaceId: v.string()`
   - `repoExternalId: v.string()`
   - `number: v.number()`
   - `lastFetchStartedAt: v.number()`
   - Index: `by_ws_repo_number` (`["workspaceId", "repoExternalId", "number"]`).

9. **`automationRules`** (`mode: "rule"` — unsynced; `read`: `(a, row) => canRead(a, "team:" + row.teamId)`; `insert`/`modify`: `allow(a.actor.kind === "member" && (a.isAdmin || a.leadTeamIds.has(row.teamId)), "Team lead or admin required")`):
   - `id: v.string()` (UUIDv7)
   - `workspaceId: v.string()`
   - `teamId: v.string()`
   - `provider: v.literal("github")`
   - `trigger: v.union(v.literal("all_draft"), v.literal("any_open"), v.literal("any_in_review"), v.literal("all_closing_merged"), v.literal("all_closed_unmerged"))`
   - `repoLinkId: v.optional(v.string())`
   - `targetBranchGlob: v.optional(v.string())` (max 128 chars)
   - `action: v.union(v.object({ kind: v.literal("set_status"), statusId: v.string() }), v.object({ kind: v.literal("no_action") }))`
   - `position: v.number()`
   - `enabled: v.boolean()`
   - `createdBy: actorValidator`
   - `createdAt: v.number()`, `updatedAt: v.number()`, `archivedAt: v.optional(v.number())`
   - Indexes: `by_logical_id` (`["id"]`), `by_ws_team` (`["workspaceId", "teamId"]`).

10. **`ruleEvaluationState`** (`mode: "serverOnly"` — edge-trigger memory per `(issueId, ruleId)`):
    - `workspaceId: v.string()`
    - `issueId: v.string()`
    - `ruleId: v.string()`
    - `lastTargetStatusId: v.optional(v.string())`
    - `evaluatedAt: v.number()`
    - Indexes: `by_ws_issue_rule` (`["workspaceId", "issueId", "ruleId"]`), `by_ws_issue` (`["workspaceId", "issueId"]`).

11. **`externalEvents`** (`mode: "serverOnly"` — webhook inbox deduplicated by delivery id):
    - `provider: v.literal("github")`
    - `deliveryId: v.string()` (`X-GitHub-Delivery`)
    - `event: v.string()` (`X-GitHub-Event`)
    - `action: v.optional(v.string())`
    - `installationId: v.optional(v.string())`
    - `repoExternalId: v.optional(v.string())`
    - `prNumber: v.optional(v.number())`
    - `status: v.union(v.literal("pending"), v.literal("processing"), v.literal("processed"), v.literal("failed"), v.literal("handled_terminal"))`
    - `attempts: v.number()`
    - `processingStartedAt: v.optional(v.number())` (5-minute lease)
    - `nextRetryAt: v.optional(v.number())`
    - `lastError: v.optional(v.string())`
    - `receivedAt: v.number()`, `processedAt: v.optional(v.number())`
    - Indexes: `by_provider_delivery` (`["provider", "deliveryId"]`), `by_status_processing` (`["status", "processingStartedAt"]`), `by_received` (`["receivedAt"]`).
    - Skipped events (`pull_request.synchronize`, unsupported events) are NEVER inserted.

12. **`webhookDeliveryCursors`** (`mode: "serverOnly"` — tracks `/app/hook/deliveries` recovery watermark and one-shot redelivery guard):
    - `provider: v.literal("github")`
    - `singletonKey: v.literal("default")`
    - `lastCheckedAt: v.number()`
    - `lastDeliveryId: v.optional(v.number())`
    - Index: `by_provider_singleton` (`["provider", "singletonKey"]`).

13. **`webhookRedeliveries`** (`mode: "serverOnly"` — guarantees at-most-once redelivery per failed `delivery.guid`):
    - `provider: v.literal("github")`
    - `deliveryGuid: v.string()`
    - `redeliveredAt: v.number()`
    - Indexes: `by_provider_guid` (`["provider", "deliveryGuid"]`), `by_redelivered` (`["redeliveredAt"]`).

**Umbrella deviation note:** Umbrella §3.3 modeled `integrations`, `repoLinks`, and `automationRules` as synced root tables. Here they are unsynced `mode: "rule"` tables (queried live on Settings screens only) to avoid `BOOTSTRAP_TABLES`/`ENTITY_TABLES` bloat and unnecessary client re-bootstraps. `externalIdentities` remains synced in `ws`.

### 1.2 Tightening `externalIdentities` policy (Layer 9b.1)

In `packages/convex-api/convex/lib/policy.ts`:

- `read: () => true` (synced in `ws`).
- `insert: () => allow(false, "External identities are created by verified OAuth only")`.
- `modify: () => allow(false, "External identities are managed through OAuth disconnect only")`.
- Update `packages/convex-api/tests/guard.test.ts:793` (explicitly listed as an intentional test update) to assert that patching `ownExternal` returns `FORBIDDEN`.
- Verified OAuth creation (`confirmFlow`) writes via raw `ctx.db` inside a `ctx.sys` helper (`ctx.sys.upsertExternalIdentity`, guarded by `requireMemberSys(access)`), and disconnect uses `ctx.sys.archiveOwnExternalIdentity` (guarded by `requireMemberSys(access)` and verifying `row.memberId === access.member.id`), emitting a `ws` operation so all synced clients observe it.

### 1.3 Function classes & `convex/model/github*.ts`

Every public Convex function in `packages/convex-api/convex/github.ts` is `guardedQuery` or `guardedMutation` (**zero** additions to `PUBLIC_ALLOWLIST`).
Every governance entry point lives in `packages/convex-api/convex/model/github*.ts` with signature `(ctx, access, input)` and `requireMemberActor(access)` as its first statement, classified as `"governance"` in `convex/lib/functionClasses.ts` (so `tests/functionClasses.test.ts` automatically executes every one with an agent `Access` and verifies `FORBIDDEN` `reason: "agent"`):

- **`governance` (public `github:*` + `model/github*:*`):**
  - `getSetupStatus` (any active member — returns `{ configured, source, appSlug, appHtmlUrl, manifestSetupAllowed, installation }`, never secrets)
  - `startManifestSetup` (operator-gated owner only)
  - `startInstallation` (owner only)
  - `confirmFlow` (any active member — verifies `state.userId === identity.tokenIdentifier`, `workspaceId`, `memberId`, and role for `manifest`/`install`)
  - `disconnectInstallation` (owner only)
  - `refreshInstallationRepos` (owner/admin/lead — schedules `githubActions:syncInstallationRepos`)
  - `listAvailableRepos` (owner/admin/lead — guarded query over `installationRepos`)
  - `linkRepo`, `unlinkRepo` (admin or team lead; `linkRepo` validates `repoExternalId` exists in `installationRepos`)
  - `createRule`, `updateRule`, `archiveRule`, `seedDefaultRules` (admin or team lead)
  - `startUserOAuth` (any active member)
  - `disconnectExternalIdentity` (any active member — archives only their own GitHub row)
- **`content` (read-only reads):**
  - `listRepoLinks` (team readers)
  - `listRules` (team readers)
  - `listIssuePullRequests` (child read under `pullRequestLinks` `mode: "child"`, returning active `unlinkedAt === undefined` links for an issue)
- **`internal` only (never public):**
  - `githubInternal:clearStoredAppConfig` (operator CLI/dashboard rotation only)
  - `githubInternal:getAppConfig`, `ingestWebhook`, `claimEvent`, `markEventResult`, `completeOAuthCallback`, `replaceInstallationRepos`, `applyPullRequestSnapshot`, `applyInstallationState`, `sweepStuckEvents`, `pruneOldRecords`, etc.

## 2. Credentials, encryption, Manifest Flow & two-step OAuth confirmation

### 2.1 Pure Web Crypto credential loader & AES-256-GCM encryption

Everything runs in the **default Convex runtime** (Web Crypto `crypto.subtle`, zero `"use node"`, zero `@types/node`, 100% testable in `convex-test` / `edge-runtime`).

1. **PKCS#1 → PKCS#8 DER conversion (`lib/githubCrypto.ts`):**
   - GitHub App private keys are PKCS#1 (`-----BEGIN RSA PRIVATE KEY-----`), while `crypto.subtle.importKey("pkcs8", ...)` expects PKCS#8.
   - If the PEM header is `BEGIN PRIVATE KEY`, import directly as PKCS#8.
   - If `BEGIN RSA PRIVATE KEY`, base64-decode to `pkcs1Bytes` and wrap in standard RFC 5208 PKCS#8 `PrivateKeyInfo` ASN.1 DER: `SEQUENCE { INTEGER 0, SEQUENCE { OID rsaEncryption, NULL }, OCTET STRING pkcs1Bytes }` (using a small pure DER length encoder). Unit-test with both 2048-bit and 4096-bit PKCS#1 and PKCS#8 keys.
2. **AES-256-GCM encryption (`lib/githubCrypto.ts`):**
   - Envelope: `v1:<keySource>:<iv_b64>:<ct_b64>` where `keySource` is `"dedicated"` (`process.env.GITHUB_APP_ENCRYPTION_KEY`) or `"auth"` (`process.env.BETTER_AUTH_SECRET`).
   - Key derivation: HKDF-SHA256 with salt `"rumik:github-app:salt:v1"` and info `"rumik:github-app-config:v1"`.
   - Bind field name (`"pem" | "webhookSecret" | "clientSecret" | "installToken"`) as AES-GCM `additionalData` (AAD) to prevent ciphertext field swapping.
   - On encrypt: prefer `"dedicated"` if `GITHUB_APP_ENCRYPTION_KEY` is set, else `"auth"`.
   - On decrypt: derive key from envelope's `keySource` (trying the alternate key only if primary fails), returning `CONFIG_DECRYPT_FAILED` on failure without throwing uncaught exceptions on unrelated routes.
3. **Precedence (`resolveGitHubAppCredentials`):**
   - Read `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` from `process.env`.
   - All 6 present → `{ source: "env", ... }` (normalizing `\n` escapes in PEM).
   - Partial (1–5 present) → fail closed naming missing keys.
   - None present → read `githubAppConfig` (`by_singleton`) and decrypt → `{ source: "manifest", ... }`.
   - Neither → `{ configured: false }`.
4. **Env inventory & deploy sync:**
   - Add `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_PRIVATE_KEY`, `GITHUB_APP_WEBHOOK_SECRET`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET`, `GITHUB_APP_ENCRYPTION_KEY`, `GITHUB_APP_MANIFEST_SETUP_ENABLED`, `INSTANCE_OPERATOR_EMAILS` (all optional, `/auth`, tag `rumik-api`) to `docs/features/env-config.md` and `scripts/env-sync-convex-prod.ts` (syncing optional vars when set without failing when absent).

### 2.2 Operator-gated Manifest Flow (Layer 9b.2)

`github:startManifestSetup({ workspaceId, orgLogin?, isPublic?, returnPath })`:

1. Checks `requireMemberActor(access)` and `access.isOwner`.
2. Checks `process.env.GITHUB_APP_MANIFEST_SETUP_ENABLED === "true"` (else `FORBIDDEN`: `"Manifest setup is disabled on this deployment"`).
3. If `process.env.INSTANCE_OPERATOR_EMAILS` is non-empty, checks caller's verified email (case-insensitive) is in the comma-separated allowlist (else `FORBIDDEN`).
4. Checks no env-var config AND no `githubAppConfig` row already exists (else `CONFLICT`).
5. Validates `returnPath` (must start with `/w/`, no `//`, `/\`, whitespace, or control chars).
6. Inserts `githubOAuthStates` (`kind: "manifest"`, 15-min TTL) and returns:
   - `formActionUrl`: if `orgLogin` provided (validated `^[A-Za-z0-9-]+$`), `https://github.com/organizations/${orgLogin}/settings/apps/new?state=${state}`; else `https://github.com/settings/apps/new?state=${state}`.
   - `manifestJson`:
     - `url`: `SITE_URL`
     - `hook_attributes`: `{ url: "${CONVEX_SITE_URL}/webhooks/github", active: true }`
     - `redirect_url`: `${CONVEX_SITE_URL}/integrations/github/manifest/callback`
     - `callback_urls`: `[`${CONVEX_SITE_URL}/integrations/github/oauth/callback`]`
     - `request_oauth_on_install`: `true`
     - `public`: `orgLogin ? Boolean(isPublic) : (isPublic ?? true)` (defaults `public: true` when registered under personal account so it can be installed on orgs; defaults `public: false` when registered directly under the target org!)
     - `default_permissions`: `{ pull_requests: "read", metadata: "read" }`
     - `default_events`: `["pull_request", "pull_request_review"]`
7. **HTTP callback** `GET /integrations/github/manifest/callback?code=...&state=...`:
   - Looks up unexpired, uncompleted `githubOAuthStates` (`kind: "manifest"`).
   - Calls `POST https://api.github.com/app-manifests/${code}/conversions`.
   - Encrypts `pem`, `webhook_secret`, `client_secret`, stores encrypted config payload in `state.pendingResult`, stamps `callbackCompletedAt = now`.
   - Redirects (`302`) via `new URL(returnPath, SITE_URL)` with `?github_confirm=${state}`.
8. **Session confirmation** `github:confirmFlow({ workspaceId, state })`:
   - Re-checks `state.userId === access.identity.tokenIdentifier`, `state.workspaceId === access.workspaceId`, `state.memberId === access.member.id`, `access.isOwner`, operator gate, and still no `githubAppConfig`.
   - Atomically sets `consumedAt = now` and inserts `githubAppConfig`.

### 2.3 Unified OAuth & Install callback + two-step confirmation (Layer 9b.2)

- **Install start** (`github:startInstallation`): owner only; mints `githubOAuthStates` (`kind: "install"`), returns `https://github.com/apps/${slug}/installations/new?state=${state}`.
- **User OAuth start** (`github:startUserOAuth`): active member; mints `githubOAuthStates` (`kind: "user_oauth"`), returns `https://github.com/login/oauth/authorize?client_id=${clientId}&redirect_uri=${encodeURIComponent(callbackUrl)}&state=${state}`.
- **Unified HTTP callback** `GET /integrations/github/oauth/callback?code=...&state=...&installation_id=...&setup_action=...`:
  1. Looks up unexpired, uncompleted `githubOAuthStates` by `sha256(state)`.
  2. Exchanges `code` at `POST https://github.com/login/oauth/access_token` (`Accept: application/json`) using App `client_id` + `client_secret`. User token lives in memory only and is **never** stored.
  3. Branches on `state.kind`:
     - **`install`**: requires `installation_id` (digits only) and `setup_action` in `["install", "update"]`. Calls `GET https://api.github.com/user/installations` (paginating up to 5 pages) with the user token to prove the completing GitHub user can access `installation_id`. Calls `GET https://api.github.com/app/installations/${installation_id}` with App JWT to read `account.login` and `account.type`. Saves `{ installationId, accountLogin, accountType, setupAction }` in `state.pendingResult`.
     - **`user_oauth`**: calls `GET https://api.github.com/user` with the user token. Saves `{ externalUserId: String(user.id), login: user.login }` in `state.pendingResult`.
  4. Stamps `callbackCompletedAt = now`, re-keys the row to the hash of a **fresh confirmation token** (the original `state` stops working: whoever started the flow knows it, and could finish a flow a victim completed), and redirects (`302`) via `new URL(returnPath, SITE_URL)` with `?github_confirm=${confirmToken}`. A callback without a `code` (cancelled authorization, `setup_action=request`) redirects with `github_error`, and the install parameters are validated before the one-time code is spent.
- **Session confirmation** (`github:confirmFlow({ workspaceId, state })`):
  1. Verifies `state` exists, unexpired, `callbackCompletedAt !== undefined`, `consumedAt === undefined`, `state.userId === identity.tokenIdentifier`, `state.workspaceId === access.workspaceId`, `state.memberId === access.member.id`.
  2. Atomically stamps `consumedAt = now` on success. On a `userId`/`workspaceId`/`memberId` mismatch it throws `FORBIDDEN` and leaves the state untouched: a thrown mutation rolls back, so "burning" the state is impossible, and it is not needed because the commit is refused to anyone but the user the state was minted for (an attacker also cannot burn a victim's state by guessing: the token is 256 bits). Layer 9b.2 ships it this way.
  3. Commits by `kind`:
     - **`install`**: requires `access.isOwner`. Checks no other workspace holds a non-removed (`status !== "removed"`) binding for `installationId` (else `CONFLICT`). Upserts `githubInstallations` (`status: "active"`), schedules `githubActions:syncInstallationRepos`.
     - **`user_oauth`**: checks no other active member in `workspaceId` already owns `(provider: "github", externalUserId)` (else `CONFLICT`). Archives member's previous GitHub `externalIdentities` row (if any) and inserts/updates the verified row via raw db + `ws` operation.

## 3. HTTP routes & security invariants (Layer 9b.1)

In `packages/convex-api/convex/lib/githubRoutes.ts`, export `GITHUB_ROUTES`:

- `POST /webhooks/github`
- `GET /integrations/github/manifest/callback`
- `GET /integrations/github/oauth/callback`

Register in `packages/convex-api/convex/http.ts` via `for (const route of GITHUB_ROUTES) githubRoute(http, route);` (keeping `http.ts` completely free of `ctx.auth`, `getUserIdentity`, and `requireVerifiedIdentity` so `agentRoutes.test.ts` AC6 stays green!).
Update `packages/convex-api/tests/agentRoutes.test.ts`:

- `unregisteredRoutes` accepts Better Auth routes + `AGENT_ROUTES` + `GITHUB_ROUTES`.
- Assert zero path overlap between `AGENT_ROUTES` and `GITHUB_ROUTES`.
- Update `docs/architecture.md:67-68` to document `GITHUB_ROUTES` beside Better Auth and `AGENT_ROUTES`.

### Webhook endpoint contract (`POST /webhooks/github`)

1. Read raw bytes (`ArrayBuffer`), rejecting payloads > 5 MiB (`413`).
2. Require `X-Hub-Signature-256`, `X-GitHub-Delivery`, `X-GitHub-Event` (missing → `400`).
3. Load `webhookSecret` via `ctx.runQuery(internal.githubInternal.getAppConfig)` + env precedence (unconfigured → `503`).
4. Verify signature with Web Crypto `crypto.subtle.importKey("raw", ..., { name: "HMAC", hash: "SHA-256" })` and `crypto.subtle.verify("HMAC", key, sigBytes, rawBodyBytes)` (constant-time inside Web Crypto). Mismatch → `401`.
5. Parse minimal fields (`action`, `installation.id`, `repository.id`, `pull_request.number`).
6. Short-circuit skipped events BEFORE any DB write:
   - Supported events: `pull_request` (excluding `action === "synchronize"`), `pull_request_review`, `installation` (`deleted`, `suspend`, `unsuspend`), `installation_repositories` (`added`, `removed`).
   - Anything else → return `200 { ok: true, skipped: true }` with zero DB writes.
7. Call `ctx.runMutation(internal.githubInternal.ingestWebhook, ...)`:
   - Lookup `externalEvents` by `("github", deliveryId)`.
   - If existing row has `status` in `["pending", "processed", "handled_terminal"]` → return `{ deduplicated: true }`.
   - If existing row has `status === "processing"` and `now - processingStartedAt < 5 * 60_000` → return `{ deduplicated: true }`.
   - If existing row has `status === "failed"` OR expired `processing` lease → reset to `status: "pending"`, `processingStartedAt: undefined`, `nextRetryAt: undefined`, schedule `processEvent`.
   - Otherwise insert `status: "pending"`, `attempts: 0`, and schedule `ctx.scheduler.runAfter(0, internal.githubActions.processEvent, { eventId })`.
8. Return `200 { ok: true }` well under 10s.

## 4. GitHub API client & token caching (Layer 9b.1 & 9b.3)

`packages/convex-api/convex/lib/githubClient.ts` (accepting injectable `fetchImpl = fetch` for `convex-test` stubbing):

- **App JWT:** RS256 signed via `lib/githubCrypto.ts` (`iat = now - 60`, `exp = now + 540`, `iss = appId`).
- **Installation token cache:** check `githubInstallationTokens` by `installationId`; if cached and `expiresAt > now`, decrypt and reuse; else `POST /app/installations/${installationId}/access_tokens`, encrypt and cache with `expiresAt = parsedExpiry - 5 * 60_000`.
- **Canonical PR endpoint (survives repo renames):**
  - `GET /repositories/${repoExternalId}/pulls/${prNumber}`
  - `GET /repositories/${repoExternalId}/pulls/${prNumber}/reviews?per_page=100` (follow `Link: rel="next"`, max 5 pages)
  - Update `repoLinks.repoFullName` whenever `pr.base.repo.full_name` differs from the stored name.
- **Installation re-reads:**
  - `GET /app/installations/${installationId}` (verify status/suspension rather than trusting webhook payload).
  - `GET /installation/repositories?per_page=100` (paginate up to 10 pages to sync `installationRepos`).
- **Review state derivation (non-flickering):**
  - Sort reviews chronologically by `submitted_at` (tie-break numeric `id`).
  - Maintain `latestByReviewer = new Map<string, "approved" | "changes_requested" | null>()` and `hasCommentReview = false`:
    - `APPROVED` → `latestByReviewer.set(userId, "approved")`
    - `CHANGES_REQUESTED` → `latestByReviewer.set(userId, "changes_requested")`
    - `DISMISSED` → `latestByReviewer.set(userId, null)`
    - `COMMENTED` → `hasCommentReview = true`
  - Compute `reviewState`:
    1. Any reviewer value is `"changes_requested"` → `"changes_requested"`
    2. Else any reviewer value is `"approved"` → `"approved"`
    3. Else if `(pr.requested_reviewers?.length ?? 0) > 0 || (pr.requested_teams?.length ?? 0) > 0 || hasCommentReview` → `"requested"`
    4. Else → `"none"`.
- **Error classification & recovery:**
  - `404` on PR/repo → mark event `handled_terminal`.
  - `401`/`403` on installation token or installation read (not rate limit) → mark `githubInstallations.status = "degraded"` with `statusMessage` and event `handled_terminal`.
  - Any subsequent successful API call on a `degraded` installation restores `status = "active"` and clears `statusMessage`.
  - `429` or `403` with `x-ratelimit-remaining === "0"` → mark `failed`, schedule retry via `ctx.scheduler.runAfter` at `x-ratelimit-reset + 5s` (capped at 1 hour).
  - `5xx` / network error → increment `attempts`; if `attempts < 5`, schedule `ctx.scheduler.runAfter` with backoff `[30s, 2m, 10m, 30m, 2h]`; else leave `failed` (terminal after 5 attempts).

## 5. Linking, glob matching, rule engine & integration writes (Layer 9b.3)

### 5.1 Pure domain modules in `@rumik/domain/git`

1. **`branch-glob.ts`:**
   - `matchBranchGlob(pattern: string, branch: string): boolean` — DP matching supporting `*` (no `/`), `**` (including `/`), `?` (single non-`/`). Guaranteed O(N×M), zero regex / zero ReDoS.
   - `validateBranchGlob(pattern: string)` — non-empty, max 128 chars, no control chars or whitespace.
2. **`rule-engine.ts`:**
   - `CATEGORY_RANK = { backlog: 0, unstarted: 1, started: 2, review: 3, completed: 4 }` (`canceled` is terminal, rank `null`).
   - `evaluateGitHubRules(input)`:
     - Inputs: `links` (active `unlinkedAt === undefined` links with **dynamically computed** `trusted`), `linkedRepoExternalIds`, `rules` (enabled, non-archived, sorted ascending by `position`, tie-break `id`), `statusesById` (team's non-archived statuses), `currentStatusId`, `previousTargets` (`Map<ruleId, string | undefined>`).
     - Per rule:
       1. If `rule.repoLinkId` points to an archived/missing repo link, or `action.kind === "set_status"` names an archived/non-team `statusId` → `computedTarget = undefined`.
       2. Filter `links` to `linkedRepoExternalIds.has(l.repoExternalId)` and optional `rule.repoLinkId` / `rule.targetBranchGlob`.
       3. `trustedLinks = filtered.filter(l => l.trusted)`.
       4. Trigger evaluation:
          - `all_draft`: `trustedLinks.length > 0 && trustedLinks.every(l => l.state === "draft")`
          - `any_open`: `trustedLinks.some(l => l.state === "open")`
          - `any_in_review`: `trustedLinks.some(l => l.state === "open" && l.reviewState !== "none")`
          - `all_closing_merged`: `filtered.some(l => l.isClosing && l.state === "merged") && !trustedLinks.some(l => l.state === "open" || l.state === "draft")`
          - `all_closed_unmerged`: `trustedLinks.length > 0 && trustedLinks.every(l => l.state === "closed")`
       5. `computedTarget = matched && rule.action.kind === "set_status" ? rule.action.statusId : undefined`.
       6. **Edge trigger:** persist `computedTarget` in updated `ruleEvaluationState`. Only emit a transition candidate when `computedTarget !== previousTargets.get(rule.id)` and `computedTarget !== undefined`.
     - Apply winning candidates in ascending `position` order against `runningStatusId`:
       - If current category is `completed` or `canceled` → never move.
       - If target category is `canceled` → allowed only from `0..3` when explicitly configured by the team.
       - Otherwise move **strictly forward** (`targetRank > currentRank`).
       - Return final `{ nextStatusId, winningRuleId, nextTargets }` (at most one issue patch per evaluation).

### 5.2 Default team rules (`seedDefaultRules`)

Inserted when a team links its first repo (or manually seeded):

1. `pos 10`: `all_draft` → `no_action`
2. `pos 20`: `any_open` → first `started` status (or `no_action` if team lacks one)
3. `pos 30`: `any_in_review` → first `review` status (or `no_action` if team lacks one)
4. `pos 40`: `all_closing_merged` → first `completed` status (or `no_action` if team lacks one)
5. `pos 50`: `all_closed_unmerged` → `no_action`

### 5.3 Applying a PR snapshot & `OperationSource`

- Add `"integration"` to `OPERATION_SOURCES` in `packages/domain/src/scope/operation.ts` (keep `changesetSourceValidator` unchanged).
- `applyPullRequestSnapshot(ctx, { workspaceId, repoExternalId, repoFullName, pr, reviewState, fetchStartedAt })`:
  1. Check `pullRequestSyncCursors` for `(workspaceId, repoExternalId, pr.number)`: if `existing && fetchStartedAt < existing.lastFetchStartedAt`, return `{ stale: true }` without mutating anything! Else upsert `lastFetchStartedAt = fetchStartedAt`.
  2. Refresh `repoLinks.repoFullName` for matching `(workspaceId, repoExternalId)` rows if renamed.
  3. Run `extractIssueReferences({ prefixes: [ws.issuePrefix, ...ws.previousPrefixes], branch: pr.headRef, title: pr.title, body: pr.body, rumikOrigins: [SITE_URL] })`.
  4. Resolve each extracted `number` via `issues.by_ws_number`. (Private drafts live exclusively in `changesets` and `issues.number` is required in `schema.ts:173`, so unpublished drafts are naturally absent; skip archived issues.)
  5. Mark removed/skipped previously linked `pullRequestLinks` rows with `unlinkedAt = now` and include their `issueId`s for re-evaluation.
  6. Compute `isFork = pr.headRepoId === null || pr.headRepoId !== pr.baseRepoId`.
  7. Resolve `authorMemberId` via active `externalIdentities` (`by_provider_external`, `workspaceId`, `archivedAt === undefined`) where member is `active`.
  8. For each matched issue, compute dynamic trust per umbrella §9.2: `!isFork || state === "merged" || (authorMemberId !== null && isActiveTeamMember(authorMemberId, issue.teamId))`. Enforce the **50 active PR links per issue** cap before inserting a new link. Upsert `pullRequestLinks`.
  9. For each affected issue, compute dynamic trust across ALL its active `pullRequestLinks` against the issue's current `teamId` and current `teamMembers`, then run `evaluateGitHubRules`.
  10. If `nextStatusId` wins: patch `issues` (`statusId`, `completedAt`/`canceledAt` via `completionFor`, `rev + 1`, `updatedAt`), update `ruleEvaluationState`, and call `appendOperationWith` with `actor: { kind: "integration", id: "github" }`, `source: "integration"`, `onBehalfOf: authorMemberId ? { kind: "member", id: authorMemberId } : undefined`, and `ruleId: winningRuleId`.
- **`moveIssue.ts` requires ZERO changes:** `pullRequestLinks` is `mode: "child"` (inherits scope automatically), `ruleEvaluationState` is keyed by `ruleId` (team-scoped, so old team's rows are never read in the new team), and rules filter by `repoLinks` of the issue's current team.

### 5.4 Testing & permutation proof (Layer 9b.3)

- Stub `fetch` in `convex-test` with deterministic GitHub API fixtures (PR open, draft, review requested, commented review, approved, changes requested, closed unmerged, merged, fork PR, 404, 403 degraded, 429 rate limit).
- **Permutation proof (AC8 / umbrella AC15):** replay all 6 permutations of `[opened, review_requested, merged]` deliveries against a stateful stub returning current PR state and assert identical final `pullRequestLinks` and issue status; plus test an **interleaved concurrent race** where fetch `t1` (open) starts before `t2` (merged) and commits after `t2`, asserting `pullRequestSyncCursors` rejects `t1` and preserves `merged`/`completed`.
- Test private draft in `changesets` is untouched while unpublished, then linked on the next webhook after publish.

## 6. Recovery & scheduled jobs (`packages/convex-api/convex/crons.ts`)

- Failed `externalEvents` retry via `ctx.scheduler.runAfter(backoffMs, ...)` directly from `processEvent` (no polling retry cron!).
- Three crons in `packages/convex-api/convex/crons.ts` (all clean no-ops when GitHub App is unconfigured):
  1. **Stuck-lease sweeper (`every 10 minutes`):** finds `externalEvents` with `status === "processing"` and `processingStartedAt < now - 5 * 60_000` (batch 20), resets to `pending`, increments `attempts`, and schedules `processEvent` (or marks `failed` if `attempts >= 5`).
  2. **Safe failed-delivery redelivery (`every 15 minutes`):** pages `GET /app/hook/deliveries?per_page=50` newest-first until `delivery.id <= cursor.lastDeliveryId` or older than `cursor.lastCheckedAt - 5m` (max 3 pages). For deliveries with `status_code >= 500 || status_code === 0` (never 4xx/413/503), skips any `guid` already in `externalEvents` (`processed`/`handled_terminal`/`processing`) or in `webhookRedeliveries`, records `webhookRedeliveries`, and calls `POST /app/hook/deliveries/${id}/attempts` (max 20/run). Advances cursor.
  3. **Daily open-link refresh & cleanup (`daily` at `03:15 UTC`):** refreshes active `open`/`draft` `pullRequestLinks` in batches of 50 while `x-ratelimit-remaining > 500`, and prunes expired `githubOAuthStates` (>24h), `processed`/`handled_terminal` `externalEvents` (>30d), and `webhookRedeliveries` (>30d).

## 7. Web & Desktop UI + Final cleanup (Layer 9b.4)

- **Web Workspace Settings (`/w/$slug/settings/integrations`):** App status (`Env`, `Manifest`, or `Not configured`), operator-gated Manifest Flow form (with optional GitHub Org slug + `public` toggle explanation), **"Install on GitHub"** button, org connection card (`active`/`degraded`/`suspended` + `statusMessage`), **"Disconnect"**, and `?github_confirm=<state>` auto-confirmation handler calling `github:confirmFlow`.
- **Web Team Settings (`/w/$slug/team/$teamKey/settings`):** Linked repositories (using `listAvailableRepos` + **"Refresh repos"** button calling `refreshInstallationRepos`, link/unlink), and GitHub automation rules editor (trigger, optional repo filter, validated branch glob, action `Set status` / `No action`, enable toggle, add/archive, seed defaults).
- **Web Personal Preferences (`/w/$slug/preferences`):** GitHub account card showing synced `@login` with **"Disconnect"**, or **"Connect GitHub account"** (`startUserOAuth`) + `?github_confirm=<state>` auto-confirmation.
- **Web & Desktop Issue Peek:** shared `@rumik/web-ui` `PullRequestLinksSection` wired into `peek-drawer.tsx` and `issue-peek.tsx` via `github:listIssuePullRequests` (showing `#number`, title, link, state pill, review pill, `External fork` badge when `!trusted`; gracefully hidden/muted offline). Desktop `member-preferences-card.tsx` shows synced GitHub `@login` with link to web preferences.
- **Final docs cleanup (Layer 9b.4):** update `docs/features/github-integration.md` in place (absorbing surviving decisions), update `docs/specs/2026-12-09-scoped-data-model-design.md` (mark Layer 9b shipped, note Decision 1), verify `docs/features/env-config.md` lists all `GITHUB_APP_*` vars, and delete `docs/specs/2026-12-16-github-integration-design.md`.
