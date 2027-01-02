# Invite-Only Sign-Up Gate, Scoped Ops API, and Trial Readiness

- **Status:** shipped (2026-12-20; all five layers merged in PRs #230–#234). Tracker: [NIW2-1006](https://linear.app/niway/issue/NIW2-1006/rumik-invite-only-sign-up-gate-scoped-ops-api-trial-quota-meter-and).

## Summary (one minute)

Add strictly opt-in, server-enforced controls so a managed or private Rumik deployment can onboard users in controlled batches without affecting open self-hosted or BYOC instances. When `SIGNUP_INVITE_ONLY="true"`, Better Auth rejects new accounts across email/password, Google OAuth, and desktop sign-in unless the normalized email appears in a server-only `signupAllowlist` table or holds an active workspace invitation. A least-privilege `/ops/v1/*` HTTP API (404 when `OPS_API_SECRET` is unset) lets an external operator console approve/revoke allowlist emails, inspect aggregate activation counts, and adjust per-workspace `workspaceQuotas` without a deploy key or access to user content. Alongside the gate, ship the trial quota meter with cap-proof export (R1) and backend auth rate limiting for direct `*.convex.site/api/auth/*` traffic.

```mermaid
flowchart LR
  User["Browser / Desktop"] -->|"/api/auth/*"| BA["Better Auth in Convex"]
  BA -->|"user.create.before"| Gate{"SIGNUP_INVITE_ONLY?"}
  Gate -->|"false / unset (default)"| Allow["Create User"]
  Gate -->|"true"| Check{"In signupAllowlist OR active invitations?"}
  Check -->|"yes"| Allow
  Check -->|"no"| Reject["422 SIGNUP_WAITLIST_ONLY (assumption A1)"]
  Ops["External Operator Tool"] -->|"Bearer OPS_API_SECRET"| OpsAPI["Convex /ops/v1/* (404 if unset)"]
  OpsAPI -->|"approve / revoke / status"| AllowDB[("signupAllowlist (serverOnly)")]
  OpsAPI -->|"quotas.override"| QuotaDB[("workspaceQuotas (serverOnly)")]
```

## What changes

| Thing                                                        | Today                                                                   | After                                                                                                                                                                    |
| ------------------------------------------------------------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| New user registration (`packages/convex-api/convex/auth.ts`) | Open to anyone via email/password or Google OAuth                       | Still open by default; when `SIGNUP_INVITE_ONLY="true"`, requires an approved `signupAllowlist` row or an active workspace `invitations` row                             |
| Operator allowlist & quota control                           | Manual `npx convex run` with `CONVEX_DEPLOY_KEY` only                   | Optional `/ops/v1/*` HTTP routes gated by `OPS_API_SECRET` (404 when unset), scoped to allowlist and quota metadata only                                                 |
| Sign-up UI (`apps/fullstack-fn-and-convex`)                  | Always shows open sign-up form                                          | Reads `inviteOnly` from `auth:getAuthProviders`, displays an invite-only notice + optional `VITE_WAITLIST_URL` link, and renders clear errors for `SIGNUP_WAITLIST_ONLY` |
| Prod Convex env sync (`scripts/env-sync-convex-prod.ts`)     | Syncs auth, email, GitHub, R2, and `TRIAL_*`                            | Also validates and syncs `SIGNUP_INVITE_ONLY` (fail-closed) and `OPS_API_SECRET` (min 32 chars, via stdin)                                                               |
| Trial quota visibility (`Settings -> Usage & Quotas`)        | Trial caps enforced silently until `TRIAL_LIMIT_REACHED`                | Shows used vs. limit for workspaces, members, issues, docs, and `allowAgentKeys`; full export verified even at 100% cap (R1)                                             |
| Direct `*.convex.site/api/auth/*` protection                 | Only Cloudflare WAF on `app.rumik.dev` (bypassable via `*.convex.site`) | Backend Convex-persisted rate limits cover unauthenticated auth endpoints directly in Convex                                                                             |

## Decisions

| #   | Decision                                                                                                                                                            | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Reopen when                                                                                                                          |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | Enforce invite-only gating inside Better Auth `databaseHooks.user.create.before` in Convex, behind opt-in `SIGNUP_INVITE_ONLY="true"`                               | Covers email/password, Google OAuth, desktop sign-in, and direct `*.convex.site/api/auth/*` calls in one server-authoritative boundary while keeping self-host/BYOC 100% open by default. _Rejected:_ UI-only hiding or Worker proxy check (bypassable via `*.convex.site` and Google OAuth); calling an external SaaS webhook on sign-up (violates the no-mandatory-Niway-service invariant).                                                                      | Better Auth removes or changes `databaseHooks.user.create.before` semantics in `@convex-dev/better-auth`.                            |
| 2   | Allow emails with an active, unexpired row in `invitations` to bypass `signupAllowlist`                                                                             | An approved workspace founder must be able to invite teammates without sending them through a separate allowlist step; still respects `maxMembersPerWorkspace` trial quotas. _Rejected:_ forcing every invited teammate through the allowlist (breaks team onboarding).                                                                                                                                                                                             | Invite-spam abuse occurs from already-approved accounts (already mitigated by `invitationCreates` rate limit and trial member caps). |
| 3   | Expose operator actions via a scoped `/ops/v1/*` HTTP route table authenticated by `OPS_API_SECRET`, returning `404` when unset                                     | Enforces least privilege: unlike `CONVEX_DEPLOY_KEY`, a leaked `OPS_API_SECRET` cannot push code or read private issues, doc bodies, comments, or attachments; returning `404` when unset keeps self-hosted attack surface at zero. _Rejected:_ using `CONVEX_DEPLOY_KEY` from an external web service (super-admin blast radius).                                                                                                                                  | Convex introduces native function-scoped admin API tokens.                                                                           |
| 4   | Keep the waitlist form, operator panel, CRM metadata and commercial invite emails outside `rumik-workspace`; store waitlist entries in an isolated Convex component | Preserves the open-source core boundary: `packages/convex-api` keeps only normalized email allowlist entries and operational timestamps in its own tables, and no commercial email templates. Form answers live in the optional `adminKit` component, whose tables product functions never read (`docs/features/operator-waitlist.md`). _Rejected:_ waitlist fields in product tables; a second backend for the waitlist (an approval and the gate could disagree). | One waitlist has to serve more than one product.                                                                                     |
| 5   | Expose `inviteOnly: boolean` on existing `auth:getAuthProviders` and read waitlist CTA URL from optional `VITE_WAITLIST_URL` in web app env                         | Reuses an already allowlisted boolean-only public query (`lib/publicAllowlist.ts`) and keeps any external waitlist URL deployment-configured rather than hardcoded in the open-source core. _Rejected:_ hardcoding a commercial domain in `apps/fullstack-fn-and-convex`.                                                                                                                                                                                           | Sign-up needs richer per-deployment public branding metadata.                                                                        |
| 6   | Persist unauthenticated auth rate limits in Convex (closing the `*.convex.site` bypass noted in `docs/features/production-deploy.md`)                               | Better Auth's default in-memory rate limiter does not survive across Convex isolates, leaving `sign-in/email` and `request-password-reset` exposed on `*.convex.site`. _Rejected:_ relying solely on Cloudflare WAF on `app.rumik.dev` (bypassed by calling `*.convex.site` directly).                                                                                                                                                                              | Convex adds native edge rate limiting on `.convex.site` hosts.                                                                       |

## Layers

| #   | What it builds                                                                                                                                                                             | Criteria           | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------ | --------- | ---------- |
| 1   | `signupAllowlist` schema, pure normalization/policy helpers, `internalMutation`/`internalQuery` primitives, and Better Auth `user.create.before` gate                                      | AC1, AC2, AC3, AC4 | 🟡 Medium | —          |
| 2   | Scoped `/ops/v1/*` HTTP routes (`lib/opsRoutes.ts`), constant-time `OPS_API_SECRET` auth, `http.ts` registration, and `tests/agentRoutes.test.ts` + `tests/guardCoverage.test.ts` coverage | AC5, AC6, AC7      | 🟡 Medium | 1          |
| 3   | Prod env sync (`scripts/env-sync-convex-prod.ts`) + `docs/features/env-config.md` + Web sign-up UX (`VITE_WAITLIST_URL`, `inviteOnly` banner, `SIGNUP_WAITLIST_ONLY` error copy)           | AC8, AC9           | 🟢 Low    | 1          |
| 4   | Trial quota usage query (`workspaces:getTrialQuotaUsage`), `Settings -> Usage & Quotas` meter UI, and cap-proof full-export verification (R1)                                              | AC10, AC11         | 🟢 Low    | —          |
| 5   | Backend Convex-persisted rate limiting on direct `*.convex.site/api/auth/*` endpoints + tests                                                                                              | AC12               | 🟡 Medium | —          |

## Implementation assumptions (GSD)

The owner answered no question while this was built, so each choice that a question would have settled is a row here. Veto any of them on the PR.

| #   | Decision                                                                                           | Options considered                                  | Chosen, and why                                                                                                                                                                                                  | Assumed? | Reopen when                                                                         |
| --- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------- |
| A1  | A refused sign-up answers `422` with `code: "SIGNUP_WAITLIST_ONLY"`                                | `403`, `422`                                        | `422`: Better Auth turns a `403` from the email route into a fake `200` duplicate-account response, so the screen would show success                                                                             | No       | Better Auth stops rewriting `403`                                                   |
| A2  | A live invitation lets its email sign up even after its allowlist entry was revoked                | Revocation wins, invitation wins                    | The invitation path is independent: the founder who invited someone chose them; revocation only closes the waitlist door                                                                                         | Yes      | An operator needs to block one person completely                                    |
| A3  | New indexes `members.by_email` and `invitations.by_email`                                          | Scan, new index                                     | Index: the hook runs on every sign-up while the gate is on, and a scan grows with the deployment                                                                                                                 | Yes      | The tables stay small enough that the index cost is not worth it                    |
| A4  | `SIGNUP_INVITE_ONLY` and `OPS_API_SECRET` unset in the env sync keep the deployment's value        | Unset means off, unset means keep                   | Keep: an unset local variable must not silently reopen a closed production sign-up                                                                                                                               | Yes      | The sync becomes the only writer of these two values                                |
| A5  | The ops API reuses the CLI's quota functions and never touches the tier or the plan's storage cap  | New code path, shared helpers                       | Shared helpers (`lib/quotaOverrides.ts`, `applyWorkspacePlan`): one rule for what an override means                                                                                                              | Yes      | The operator console needs a field the CLI does not have                            |
| A6  | Auth rate limits are keyed per client address only, not per email                                  | Per address, per email, both                        | Per address: it needs no body parsing; a per-email limit is a follow-up                                                                                                                                          | Yes      | A botnet spreads sign-ups across addresses                                          |
| A7  | The address is the last `x-forwarded-for` hop, else a shared bucket; `cf-connecting-ip` is ignored | First hop, last hop, `cf-connecting-ip`             | Last hop is the one the platform proxy appended; the first hop and `cf-connecting-ip` are client-written on a direct call. A missing header shares one bucket and fails closed                                   | Yes      | Production shows every bucket as `unknown`, or the platform forwards another header |
| A8  | The trial meter counts members as active members plus live pending invitations                     | Active only                                         | Same counting as the create path, so the meter reaches 100% exactly when creating one more is refused                                                                                                            | No       | The create path changes its counting                                                |
| A9  | The Trial quotas card shows on any trial deployment, with or without a metering API                | Only where metering is configured                   | The trial is the case that needs it, and it reads Convex only                                                                                                                                                    | Yes      | A trial is run without the Usage screen on purpose                                  |
| A10 | Validation ran on the M5 with `TMPDIR=/private/tmp`, not on the Mac mini                           | Mac mini, M5                                        | The mini script is not part of this repository; the one macOS-only failure (a symlink test under `$TMPDIR`) passes with the override                                                                             | Yes      | A mini run is available                                                             |
| A11 | Wachiman reviews the whole range at once after the five layers, not each layer                     | Per layer, whole range                              | One pass over the range sees cross-layer interactions (the gate, the ops API and the meter share helpers) and costs one run                                                                                      | Yes      | A layer ships on its own                                                            |
| A12 | The auth limit has an off switch, `AUTH_RATE_LIMIT_DISABLED=true`                                  | None, a trusted-proxy header, a signed proxy header | A switch: the web Worker may hide the browser address from Convex, which would put many users in one bucket; the switch needs no deploy. A signed header needs a secret shared with the web Worker, out of scope | Yes      | Production shows buckets collapsing, then add the signed header and drop the switch |

- **Better Auth DB rate-limit adapter compatibility (answered in Layer 5):** not tried. `@convex-dev/better-auth` ships a `rateLimit` table, but Layer 5 wraps the four abusable routes with the repo's own `convex-helpers` limiter instead (exact `POST` routes beat the `/api/auth/` prefix route). See the `auth.md` decision "Direct `*.convex.site/api/auth/*` calls are rate limited in Convex".

## Out of scope

- Public waitlist form UI, operator web dashboard UI, and commercial marketing email templates (these live outside this open-source repository). Lead storage and Turnstile verification were out of scope here too, and were added later: see [operator waitlist](../features/operator-waitlist.md).
- Automated billing, Stripe/checkout integration, and commercial pricing tiers (still gated on Log Streams metering benchmarks in `docs/specs/2026-12-16-cloud-first-three-track-strategy.md`).
- BYOC CLI (`@rumik/server`) and `system:getMeta` versioning contract (Phase 2).
- Changes to `apps/web` landing copy or removal of `apps/web` from this repository (handled in a separate migration PR after the external public site deploy is verified).

## Failures this must protect against

- **Self-host / BYOC regression:** An instance without `SIGNUP_INVITE_ONLY` or `OPS_API_SECRET` must keep open registration and return `404` on `/ops/v1/*`; restoring a managed database backup containing `signupAllowlist` rows onto a self-hosted instance must not lock out sign-ups.
- **Google OAuth or direct `.convex.site` bypass:** Calling `POST https://<deployment>.convex.site/api/auth/sign-up/email` directly or signing in with an unapproved Google account must fail before creating a Better Auth user row or sending a verification email.
- **Email casing / whitespace mismatch:** Approving `Alice@Example.com ` must allow `alice@example.com` to register without duplicate allowlist rows.
- **Invited teammate locked out:** A user invited via an active workspace `invitations` row must be able to create an account under `SIGNUP_INVITE_ONLY="true"` without being added manually to `signupAllowlist`, while expired or revoked invitations must NOT bypass the gate.
- **Timing attack or over-privileged ops token:** `OPS_API_SECRET` must be compared in constant time, reject short/blank secrets fail-closed, never accept `rmk_` agent keys or Better Auth JWTs, and never return private content (issue titles, doc bodies, comments, attachments).
- **Redeemed allowlist revocation race:** Revoking an allowlist entry after the user already created an account must not break existing sign-in (`user.create.before` only runs on account creation); revoking before registration must block sign-up immediately.
- **Export blocked at trial cap:** Reaching `maxWorkspaces`, `maxMembersPerWorkspace`, `maxIssuesPerWorkspace`, or `maxDocsPerWorkspace` must never block reading or exporting workspace data.
- **License boundary & route audit drift:** `bun run verify` (`check-license-boundary.ts`, `guardCoverage.test.ts`, `functionClasses.test.ts`, `agentRoutes.test.ts`, `modulePaths.test.ts`, `env:check`) must stay 100% green.

## Acceptance criteria

- [x] **AC1** When `SIGNUP_INVITE_ONLY` is unset or anything other than `"true"`, email/password and Google OAuth sign-ups succeed with no allowlist lookup, even if `signupAllowlist` rows exist.
- [x] **AC2** When `SIGNUP_INVITE_ONLY="true"`, Better Auth rejects creating a new user (email/password and Google OAuth) for an unapproved email with error code `SIGNUP_WAITLIST_ONLY`, without inserting a user row or triggering a verification email.
- [x] **AC3** When `SIGNUP_INVITE_ONLY="true"`, an email present in `signupAllowlist` with `status: "approved"` (case-insensitive, trimmed) succeeds in creating an account and records `redeemedAt`; a row with `status: "revoked"` is rejected.
- [x] **AC4** When `SIGNUP_INVITE_ONLY="true"`, an email not in `signupAllowlist` but holding at least one active, non-revoked, unexpired row in `invitations` succeeds in creating an account; expired or revoked invitations are rejected.
- [x] **AC5** All `/ops/v1/*` routes (`allowlist.approve`, `allowlist.revoke`, `allowlist.status`, `quotas.override`) return `404` when `OPS_API_SECRET` is unset or shorter than 32 characters, and `401` on missing/invalid bearer token (constant-time comparison).
- [x] **AC6** `/ops/v1/*` routes execute idempotently: `allowlist.approve` normalizes and upserts emails (returning per-email status), `allowlist.revoke` marks pending entries revoked, `allowlist.status` returns aggregate operational state without any issue/doc/comment content, and `quotas.override` delegates to the existing `workspaceQuotas` override logic.
- [x] **AC7** `packages/convex-api/tests/agentRoutes.test.ts`, `tests/guardCoverage.test.ts`, and `tests/functionClasses.test.ts` explicitly account for `OPS_ROUTES` (verifying no `ctx.auth` in transport) and all new public/internal functions.
- [x] **AC8** `scripts/env-sync-convex-prod.ts` validates and syncs `SIGNUP_INVITE_ONLY` (fail-closed strict bool; omitted preserves deployment value) and `OPS_API_SECRET` (min 32 chars when set, piped via stdin without logging values), with unit tests and updated `docs/features/env-config.md`.
- [x] **AC9** `auth:getAuthProviders` returns `{ google: boolean, inviteOnly: boolean }`; `sign-up-form.tsx` (with `components/auth/invite-only-notice.tsx`) and `authErrorMessage` show a clear invite-only notice, optional `ENV.VITE_WAITLIST_URL` link (declared `@optional @public` in `.env.schema` with regenerated `src/env.generated.ts`), and friendly error copy for `SIGNUP_WAITLIST_ONLY`.
- [x] **AC10** A workspace-guarded query `workspaces:getTrialQuotaUsage` returns `{ enforced: false }` when `TRIAL_SANDBOX_MODE !== "true"`, and `{ enforced: true, limits, usage }` (owned workspaces, active+pending members, total allocated issues, total allocated docs, `allowAgentKeys`) when enforced; `Settings -> Usage & Quotas` displays the trial meter when `enforced: true`.
- [x] **AC11** An automated test proves that when a workspace reaches 100% of trial caps (`issues`, `docs`, `members`, `workspaces`), read queries and full workspace export paths (`issues`, `docs`, `bodies`, `sync`) still succeed without throwing `TRIAL_LIMIT_REACHED`.
- [x] **AC12** Unauthenticated auth endpoints on `*.convex.site/api/auth/*` (`sign-up/*`, `sign-in/email`, `request-password-reset`, `send-verification-email`) enforce Convex-persisted rate limiting (returning HTTP `429` with `Retry-After` on abuse) and are verified by automated tests.

---

## Detailed Design

### 1. Schema (`packages/convex-api/convex/schema.ts`)

Add one `serverOnly` table (never synced to client replicas, never read by agents):

```ts
// serverOnly and never synced: deployment-level sign-up allowlist enforced only when
// `SIGNUP_INVITE_ONLY === "true"`. Managed by `signupAllowlist:*` internal functions and
// the optional `/ops/v1/allowlist.*` operator routes.
signupAllowlist: defineTable({
  /** Lowercase trimmed email address (unique logical key). */
  emailNormalized: v.string(),
  status: v.union(v.literal("approved"), v.literal("revoked")),
  /** Optional operator tag (e.g., "batch-01", "founder"). */
  batchLabel: v.optional(v.string()),
  /** Optional short operational note (max 240 chars). */
  note: v.optional(v.string()),
  approvedAt: v.number(),
  revokedAt: v.optional(v.number()),
  /** First time a user account was created under this allowlist entry. */
  redeemedAt: v.optional(v.number()),
  updatedAt: v.number(),
})
  .index("by_email", ["emailNormalized"])
  .index("by_status_updated", ["status", "updatedAt"]),
```

Keep all Convex module filenames strictly camelCase (`signupAllowlist.ts`, `lib/signupGate.ts`, `lib/opsRoutes.ts`) per `CLAUDE.md` and `tests/modulePaths.test.ts`.

### 2. Invite-Only Sign-Up Gate (`convex/lib/signupGate.ts` & `convex/auth.ts`)

- Pure helpers in `convex/lib/signupGate.ts`:
  - `isSignupInviteOnly(env)`: `env.SIGNUP_INVITE_ONLY === "true"` (strictly `"true"`, matching `TRIAL_SANDBOX_MODE`).
  - `normalizeAllowlistEmail(raw)`: `raw.trim().toLowerCase()`, validated against basic email format.
- Inside `createAuth(ctx)` in `packages/convex-api/convex/auth.ts`:
  - Register `databaseHooks.user.create.before`:
    1. If `!isSignupInviteOnly(process.env)` → return `{ data: user }`.
    2. Normalize `user.email`.
    3. Query `ctx.db` via an internal helper (or directly on `ctx` when `ctx` is a mutation context — verify whether Better Auth's `ctx` in `@convex-dev/better-auth` is an `ActionCtx` calling `ctx.runMutation` or a `MutationCtx`; handle cleanly using `internal.signupAllowlist.checkAndConsumeForSignup`!).
       - **Important implementation check:** `@convex-dev/better-auth` HTTP routes execute inside an `ActionCtx`, so calling `ctx.runMutation(internal.signupAllowlist.checkAndConsumeForSignup, { email })` works atomically in both email/password and Google OAuth flows!
    4. Inside `checkAndConsumeForSignup(ctx, { email })`:
       - Normalize email.
       - Look up `signupAllowlist` by `by_email`. If `row?.status === "approved"`, patch `redeemedAt: row.redeemedAt ?? now`, `updatedAt: now` and return `{ allowed: true, reason: "allowlist" }`.
       - Otherwise, scan `invitations` for an active invitation matching `emailNormalized` (add index `by_email` on `invitations` if not already present — verify `schema.ts` first!) where `acceptedAt === undefined && revokedAt === undefined && expiresAt >= now`. If found, return `{ allowed: true, reason: "invitation" }`.
       - Otherwise return `{ allowed: false }`.
    5. When `!allowed`, throw `new APIError("UNPROCESSABLE_ENTITY", { code: "SIGNUP_WAITLIST_ONLY", message: "Sign-up on this instance is currently invite-only." })` from `better-auth/api`.
- Verify that `auth:getAuthProviders` returns `{ google: isGoogleOAuthEnabled(process.env), inviteOnly: isSignupInviteOnly(process.env) }`. Update `tests/guardCoverage.test.ts` / `lib/publicAllowlist.ts` comment if needed (still booleans only, zero secrets/PII).

### 3. Scoped Operator HTTP API (`convex/lib/opsRoutes.ts` & `convex/http.ts`)

Follow the exact conventions of `lib/agentRoutes.ts`, `lib/githubRoutes.ts`, and `lib/fileRoutes.ts`:

- Export `OPS_ROUTES: readonly OpsRouteDef[]` and `opsRoute(http, route)` from `convex/lib/opsRoutes.ts`.
- Register all `OPS_ROUTES` in `convex/http.ts`, and add `OPS_ROUTES` + `"lib/opsRoutes.ts"` to `packages/convex-api/tests/agentRoutes.test.ts` (including the `FORBIDDEN_IN_TRANSPORT` check confirming `lib/opsRoutes.ts` never references `ctx.auth`, `getUserIdentity`, or `requireVerifiedIdentity`).
- **Fail-closed auth:**
  - Read `process.env.OPS_API_SECRET?.trim()`.
  - If unset or `< 32` characters → return `404 Not Found` immediately (endpoint does not exist on self-hosted/unconfigured deployments).
  - Require `Authorization: Bearer <token>` and compare using constant-time byte equality (`timingSafeEqual` / XOR accumulator over UTF-8 bytes after fixed-length SHA-256 hash in Web Crypto so length never leaks). Invalid/missing header → `401 Unauthorized`.
  - No CORS headers (`ops` is strictly server-to-server, never called from browsers).
  - Cap request body size (e.g., 64 KiB max) and validate JSON payloads strictly (max 100 emails per batch).
- **Routes (4 total, POST JSON):**
  1. `POST /ops/v1/allowlist.approve`
     - Input: `{ emails: string[], batchLabel?: string, note?: string }` (1..100 emails).
     - Behavior: calls `internal.signupAllowlist.approveEmails`. Idempotent upsert: sets `status: "approved"`, `approvedAt` (preserved if already approved), clears `revokedAt`, updates `batchLabel`/`note`/`updatedAt`.
     - Output: `{ results: Array<{ emailNormalized: string, state: "created" | "updated" | "already_approved" | "reapproved", redeemedAt: number | null }> }`.
  2. `POST /ops/v1/allowlist.revoke`
     - Input: `{ email: string, note?: string }`.
     - Behavior: calls `internal.signupAllowlist.revokeEmail`. Sets `status: "revoked"`, `revokedAt: now`. Does not delete existing Better Auth users.
     - Output: `{ emailNormalized: string, status: "revoked" | "not_found", alreadyRedeemed: boolean }`.
  3. `POST /ops/v1/allowlist.status`
     - Input: `{ emails?: string[], status?: "approved" | "revoked", limit?: number }` (default limit 100, max 250).
     - Behavior: calls `internal.signupAllowlist.getAllowlistStatus`. Returns allowlist entries plus **aggregate-only** operational metrics for redeemed emails (e.g., workspace IDs/slugs owned, member count, issue counter, doc counter, effective trial limits) — **strictly zero content** (never issue titles, descriptions, doc titles, doc bodies, comments, or attachment names).
  4. `POST /ops/v1/quotas.override`
     - Input: `{ workspaceId?: string, workspaceSlug?: string, maxMembers?: number | null, maxIssues?: number | null, maxDocs?: number | null, allowAgentKeys?: boolean | null, plan?: "free" | "pro" | "enterprise", note?: string | null }`.
     - Behavior: calls `internal.opsApi.overrideQuota`, which reuses `lib/quotaOverrides.ts` and `applyWorkspacePlan` (assumption A5). Returns the updated quota configuration row.

### 4. Sign-Up UI & Env Contract (`apps/fullstack-fn-and-convex` & `scripts/env-sync-convex-prod.ts`)

- **`apps/fullstack-fn-and-convex/.env.schema`:**
  - Add optional `@optional @public @type=url` variable `VITE_WAITLIST_URL=` (blank/unset by default).
  - Run `bun run env:generate` in `apps/fullstack-fn-and-convex` and commit `src/env.generated.ts`.
- **Web sign-up UX:**
  - `apps/fullstack-fn-and-convex/src/components/sign-up-form.tsx` and the new `src/components/auth/invite-only-notice.tsx`:
    - Query `api.auth.getAuthProviders`.
    - When `inviteOnly === true`, show a subtle, calm banner above the form explaining that account creation is invite-only (approved email or workspace invitation required) and, if `ENV.VITE_WAITLIST_URL` is set, link to it (`Request access`).
    - Map `SIGNUP_WAITLIST_ONLY` in `src/lib/auth/auth-errors.ts` (and Google OAuth callback error handling in `oauthErrorNotice` in `src/lib/auth/auth-errors.ts`) to clear, actionable copy. The refusal itself reveals that an unapproved email has no account (a 422 versus the generic answer for an existing one); see the sign-up gate decision in `docs/features/auth.md`.
- **`scripts/env-sync-convex-prod.ts` & `docs/features/env-config.md`:**
  - Add `SIGNUP_INVITE_ONLY`: parsed with `parseStrictBool`. Like `TRIAL_SANDBOX_MODE`, omitting it in CI prints a notice and keeps the existing deployment value (fail-closed: never silently disables invite-only mode on prod). Explicit `"true"` or `"false"` writes it.
  - Add `OPS_API_SECRET`: optional; if set, validate length ≥ 32 chars (fail-closed on weak secret) and sync via stdin without logging value. If omitted, leave deployment unchanged (or explicit `"__CLEAR__"` not needed—document manual removal if retiring).
  - Verify `TRIAL_ALLOW_AGENT_KEYS` already syncs cleanly when `TRIAL_SANDBOX_MODE="true"` (already present at `scripts/env-sync-convex-prod.ts:229-249`; document setting it to `"true"` for invite-only Early Access batches).

### 5. Trial Quota Meter & Cap-Proof Export (R1)

- Add `workspaces:getTrialQuotaUsage` (`guardedQuery` in `packages/convex-api/convex/workspaces.ts`, classified `"governance"` in `lib/functionClasses.ts`):
  - Reads `effectiveWorkspaceTrialLimits(ctx.sys.db, ctx.access.workspaceId)`.
  - If `null` → returns `{ enforced: false }`.
  - Otherwise computes:
    - `workspaces`: `{ used: ownedWorkspaceCount, limit: limits.maxWorkspaces }` (for the calling user's active owner memberships)
    - `members`: `{ used: activeMembers + activePendingInvitations, limit: limits.maxMembersPerWorkspace }`
    - `issues`: `{ used: issueCounter, limit: limits.maxIssuesPerWorkspace }`
    - `docs`: `{ used: docCounter, limit: limits.maxDocsPerWorkspace }`
    - `allowAgentKeys`: `limits.allowAgentKeys`
  - Read-only; writes zero rows.
- Render a compact **Trial Quotas** card in `apps/fullstack-fn-and-convex/src/components/usage/usage-settings.tsx` when `enforced === true` (using StyleX + `@rumik/tokens/v5.stylex` tokens, no unlayered CSS) with progress bars and clear guidance on exporting data or upgrading/self-hosting.
- Add an integration test in `packages/convex-api/tests/` confirming that at 100% of every trial cap, `sync`, `issues`, `docs`, and `bodies` reads (and `docs.list`/`docs.get` export paths) continue to succeed without hitting `TRIAL_LIMIT_REACHED`.

### 6. Direct `*.convex.site/api/auth/*` Backend Rate Limiting

- Close the known bypass documented in `docs/features/production-deploy.md` ("Direct `*.convex.site` bypass"):
  1. First check whether `@convex-dev/better-auth` cleanly supports `rateLimit: { enabled: true, storage: "database", ... }`.
  2. If the Better Auth component schema does not expose or reliably persist `rateLimit` rows in Convex, add dedicated token-bucket entries in `packages/convex-api/convex/lib/rateLimits.ts`:
     - `authSignUp`: 5 per 10 min, capacity 5 (keyed by client IP hash)
     - `authVerificationEmail`: 3 per 10 min, capacity 3 (keyed by client IP hash)
     - `authPasswordReset`: 3 per 10 min, capacity 3 (keyed by client IP hash)
     - `authSignInEmail`: 10 per 5 min, capacity 10 (keyed by client IP hash)
       and enforce them in a thin HTTP wrapper around the Better Auth routes in `convex/http.ts` (before delegating to Better Auth, returning HTTP `429` with `Retry-After` header and neutral JSON error body). Never rate-limit `/api/auth/get-session` or `/api/auth/sign-in/social` aggressively so office NATs and active sessions stay smooth.
  3. Extract the client address from the last `x-forwarded-for` hop (assumption A7), hashed with SHA-256 so raw IPs are never stored in the `rateLimits` table.

### 7. Verification Plan (`bun run verify`)

Every layer must pass:

- `bun run verify` (oxlint, oxfmt, `env:check`, `deps:check`, `boundary:check`, package builds, type-check, and all Vitest suites across `packages/*` and `apps/*`).
- Specifically verify:
  - `packages/convex-api`: unit + `convex-test` suites for `signupAllowlist`, `signupGate`, `opsRoutes`, `trialQuotaUsage`, cap-proof export, auth rate limiting, `agentRoutes.test.ts`, `guardCoverage.test.ts`, `functionClasses.test.ts`, `modulePaths.test.ts`.
  - `scripts/`: `env-sync-convex-prod` tests for `SIGNUP_INVITE_ONLY` and `OPS_API_SECRET`.
  - `apps/fullstack-fn-and-convex`: sign-up invite-only UI test + trial meter rendering test + `bun run env:check`.
