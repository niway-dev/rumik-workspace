---
title: Usage and quotas
description: The opt-in graceful degradation ladder for agent writes, the workspaceQuotas table and the Settings → Usage & Quotas screen
lastVerified: 2026-12-23
paths:
  - packages/convex-api/convex/lib/usagePolicy.ts
  - packages/convex-api/convex/workspaceQuotas.ts
  - packages/convex-api/convex/agentAuth.ts
  - packages/convex-api/convex/lib/rateLimits.ts
  - apps/fullstack-fn-and-convex/src/lib/usage
  - apps/fullstack-fn-and-convex/src/components/usage
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/settings/usage.tsx
---

# Usage and quotas

## What it does

On Rumik's managed deployment, a workspace that spends its usage budget degrades in steps instead of
being locked out. At 75% and 90% an owner or admin sees a banner on Settings → **Usage & Quotas**.
At the soft cap an agent key may write 10 times a minute instead of 60, and gets
`429 RATE_LIMITED` with `Retry-After` and `data: { reason: "quota" }`. At the hard cap every agent
write is refused with `403 QUOTA_EXCEEDED` and copy that says how to resume. Humans, every read, the
sync feed, exports and governance (revoking a key, raising the cap) are never degraded.

A self-hosted or local deployment sets nothing and enforces no cap (with no extra database read on
writes). Settings → **Usage & Quotas** still appears for workspace owners and admins so they can see
attachment storage and its estimated cost.

## How it works

- `lib/usagePolicy.ts` holds the pure pieces (`usageDegradationEnforced`, `alertLevelFor`) and
  `quotaTierFor(db, workspaceId)`, which returns `normal` with no database access unless
  `USAGE_DEGRADATION_ENFORCED` is exactly `"true"`.
- `workspaceQuotas` (`serverOnly`, one row per workspace: `tier`, `alertThresholds` 75/90/100,
  `budgetUsedPct`) is written only by the internal `workspaceQuotas:setWorkspaceQuota` (an operator or
  a sync from the metering API runs it). Nothing on a read path writes it.
- `agentAuth:debitWrite`, the first step of every agent write route, reads the tier: hard cap makes the
  route answer `QUOTA_EXCEEDED` before taking a token (after tagging the call with its workspace), soft
  cap debits the `agentKeyWritesSoftCap` bucket instead of `agentKeyWrites`. The two buckets are
  separate rows, so a workspace entering the soft cap gets one fresh burst of 10 writes.
- `setWorkspaceQuota` states the whole row (an omitted `budgetUsedPct` clears the old figure) and
  accepts only the 75/90/100 thresholds; a capped tier always reads as alert level 100.
- `workspaceQuotas:getWorkspaceQuota` is the live query behind the banner (member access, read-only),
  and `workspaceQuotas:getWorkspaceStorageUsage` is the guarded query (owners and admins only) that
  reads the workspace's reserved bytes and file count from `workspaceStorage` via `storageUsageOf`
  and the active `ATTACHMENT_STORE` via `configuredStore()` (returning `store: null` if invalid).
- The web app reads usage on the server (`lib/usage/usage-fns.ts`): it checks that the caller is an
  owner or admin of the workspace, then calls `GET /v1/workspaces/:wsId/usage` of the metering API with
  the read-only token. The browser never sees the URL or the token. `lib/usage/usage-prices.ts` maps
  those quantities plus `workspaceStorage` attachment storage (priced at the current store's rate:
  Convex file storage at $0.03 / GB-month by default, or Cloudflare R2 Standard at $0.015 / GB-month
  when `ATTACHMENT_STORE=r2`, or "Not measured" when `store` is `null`) to an **Estimated cost** in
  decimal GB (`1e9`).

## Storage quota

Files have their own budget, separate from the agent write ladder above. A workspace has a plan
(`free` 1 GB, `pro` 250 GB, `enterprise` unlimited; decimal units, one table in
`lib/storagePlans.ts`) stored as the optional `workspaceQuotas.plan` (no row, or no `plan`, reads as
`free`). `workspaceStorage` (`serverOnly`, one row per workspace) holds the reserved bytes and the
file count. `generateUploadUrl` reserves the declared size in the same mutation that inserts the
`pending` attachment row, `finalize` reconciles the counter to the stored size, and a refusal, an
abort, the garbage collector and a draft publish that deletes an orphaned row each release it. Two
requests for the last free bytes serialize on the counter row: one succeeds and one gets
`QUOTA_EXCEEDED` with `data: { reason }` naming the plan and the limit. Nothing is read or written
for a refusal unless `STORAGE_QUOTA_ENFORCED` is exactly `"true"`; the counter itself is kept either
way, so enabling enforcement later starts from real numbers (run `workspaceStorage:recount` first for
rows written before the counter existed).

Operator commands (internal functions, run from the Convex dashboard or `convex run`):
`workspaceStorage:usage` (plan, limit, reserved bytes and files per workspace, largest first; one
workspace with `workspaceId`), `workspaceStorage:recount` (rebuilds a counter from the
`attachments` rows) and `workspaceQuotas:setWorkspacePlan`.

## Contracts

- Env, web app (optional, both or neither): `METERING_API_URL`, `METERING_USAGE_READ_TOKEN`. Env,
  Convex deployment: `USAGE_DEGRADATION_ENFORCED` and `STORAGE_QUOTA_ENFORCED`. Inventory in [env-config](env-config.md).
- The screen shows **Estimated cost** (from live telemetry plus `workspaceStorage` attachment storage,
  including uploads in progress, priced at public Convex Professional list rates — plus Cloudflare R2
  Standard when `ATTACHMENT_STORE=r2` — in decimal GB with unknown quantities shown as "Not measured"
  and left out of the total, never $0), **Live estimated usage** and **Reconciled monthly invoices** as
  separate sections that never share a number, each split into humans and agents. When metering is not
  configured, the screen keeps its unconfigured notice and still shows **Attachment storage** from
  `workspaceStorage`. Rumik's internal cost weights and margins never reach the view.

## Decisions

- **The ladder is gated by one deployment variable, not by plan data:** a row in `workspaceQuotas` means
  nothing until `USAGE_DEGRADATION_ENFORCED` is `"true"`, so a self-hosted deployment that restores a
  managed workspace's data inherits no cap. _Rejected:_ enforcing whenever a row exists. _Reopen when:_
  a plan or billing system becomes the source of the cap.
- **Only the agent write gate and the summary query import `usagePolicy`:** a read, a human write, the
  feed, an export or a governance mutation cannot degrade because none of them reaches the module;
  `tests/usagePolicy.test.ts` fails if another module imports it. _Rejected:_ a check in the shared
  guard (one wrong line would close reads). _Reopen when:_ human writes need a cap.
- **At the hard cap an agent write is refused before it takes a token, and every agent write route is
  paused, `leases.release` included:** the cap is one boundary with no exceptions to reason about, and
  the lease expires by itself. _Rejected:_ letting release through. _Reopen when:_ a held lease blocks
  a human at the hard cap in practice.
- **`QUOTA_EXCEEDED` is a 403, not a 402 or 429:** retrying never helps until someone raises the
  budget, which rules out 429, and 402 is unevenly handled by agent clients. _Reopen when:_ a client
  needs to tell a quota stop from a permission stop without reading the code.
- **The tier is pushed by an internal mutation, not computed on the request path:** the numbers come
  from the metering Worker's D1, and computing them in Convex would add reads to every agent write.
  _Rejected:_ computing from usage on each write. _Reopen when:_ the metering Worker can call Convex
  on a schedule (the sync itself is not built yet).
- **Plans are configuration in one table, set at the market's level and not above it:** `free` 1 GB (room for about ten videos at the 100 MB file limit; it was 512 MB before the public launch), `pro` 250 GB (Jira Standard's, at most about $3.75 a month per full workspace on R2) and `enterprise` unlimited, in decimal units so the product page and the enforced number agree; a workspace with no `plan` reads as `free`, and `STORAGE_QUOTA_ENFORCED` unset means a self-hosted server inherits no cap. Rumik encourages members to run their own Convex backend, so the hosted plans must look reasonable beside that choice. The counter measures the logical bytes of rows, not the bytes physically still in R2 (a failed R2 delete is retried by garbage collection, so the two can differ for a day). _Rejected:_ enforcing whenever a `workspaceStorage` row exists (a restored workspace on a self-hosted server would inherit the hosted cap). _Reopen when:_ a billing system becomes the source of the plan.
- **The usage screen is for owners and admins and reads through the server:** the metering read token
  is one secret for every workspace, so the app is what checks the workspace. _Rejected:_ a browser
  call to the metering API (a shared token in the bundle), and member-level access (it shows spend
  patterns). _Reopen when:_ the metering API issues per-workspace tokens.
- **The storage quota is a reserved counter checked at `generateUploadUrl`, not a sum at finalize:** the
  bytes are claimed before the client sends them, so a burst of uploads cannot overshoot the plan and
  the count is one row read instead of a scan of `attachments`. The counter is gated by its own variable,
  `STORAGE_QUOTA_ENFORCED`, so a restored managed workspace on a self-hosted deployment inherits no cap.
  _Rejected:_ summing `attachments` at finalize (every concurrent upload sees the same free space and the
  bytes are already stored when the refusal comes); reusing `USAGE_DEGRADATION_ENFORCED` (agent write
  throttling and file storage are separate products and one should switch on without the other).
  _Reopen when:_ the counter drifts in production often enough that `recount` is a routine job.
- **Show estimated cost at public Convex and Cloudflare list prices in Settings → Usage & Quotas:**
  self-hosters need to do their own math, and the prices are public (Convex Professional overage and
  Cloudflare R2 Standard, US East, USD); providers bill in decimal GB, so byte math divides by 1e9,
  not 1024³; every figure is labeled as an estimate ("Estimated cost", never a bill); an unknown
  quantity or rate has a `null` cost, shown as "Not measured" and left out of the total, never $0;
  and attachment storage comes once from `workspaceStorage` (including when the metering Worker is
  not configured). _Rejected:_ quantities only. _Reopen when:_ Rumik sells a hosted plan whose price
  differs from the provider's.
- **The trial meter reads the same counters the create paths enforce, and a cap never blocks a read or an export:** `workspaces:getTrialQuotaUsage` (class `governance`) returns `{ enforced: false }` unless the deployment is a trial (`TRIAL_SANDBOX_MODE`), else the workspace's effective limits and how much of each is used: the caller's active owner memberships, active members plus live pending invitations, the teams, and the issue and doc counters (`next - 1`, so archiving frees nothing). It writes nothing and returns no title, name or body, and the Plan limits card in Settings → Usage & Quotas renders from it with no metering API needed (every workspace owner and admin gets the Settings → Usage & Quotas entry). Only create paths import the cap checks; `tests/trialQuotaMeter.test.ts` fills every cap and proves that list, sync, `docs.get` and the full export still succeed while one more create is refused. _Rejected:_ reusing `getWorkspaceUsage` (it needs the metering token, absent on a trial without metering). _Reopen when:_ a cap needs a per-team figure.

## Gotchas

- Setting a tier does not email anyone; the owner alert in the design (`docs/specs/2026-12-16-convex-log-streams-metering-design.md`, 5.2) is not built.
- `leases.release` is paused at the hard cap with the other agent writes.
- Not built here: the push of tiers from the metering Worker into `setWorkspaceQuota`, the paused
  outbound webhooks and automations of the soft cap, and a one-click full export (the screen links to
  the docs bank).
