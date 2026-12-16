---
title: Usage and quotas
description: The opt-in graceful degradation ladder for agent writes, the workspaceQuotas table and the Settings → Usage & Quotas screen
lastVerified: 2026-12-16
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

A BYOC, self-hosted or local deployment sets nothing and has none of this: no cap, no extra database
read, no menu entry.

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
- `workspaceQuotas:getWorkspaceQuota` is the live query behind the banner (member access, read-only).
- The web app reads usage on the server (`lib/usage/usage-fns.ts`): it checks that the caller is an
  owner or admin of the workspace, then calls `GET /v1/workspaces/:wsId/usage` of the metering API with
  the read-only token. The browser never sees the URL or the token.

## Contracts

- Env, web app (optional, both or neither): `METERING_API_URL`, `METERING_USAGE_READ_TOKEN`. Env,
  Convex deployment: `USAGE_DEGRADATION_ENFORCED`. Inventory in [env-config](env-config.md).
- The screen shows **Live estimated usage** and **Reconciled monthly invoices** as two sections that
  never share a number, each split into humans and agents. It carries no cost field.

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
- **The usage screen is for owners and admins and reads through the server:** the metering read token
  is one secret for every workspace, so the app is what checks the workspace. _Rejected:_ a browser
  call to the metering API (a shared token in the bundle), and member-level access (it shows spend
  patterns). _Reopen when:_ the metering API issues per-workspace tokens.

## Gotchas

- Setting a tier does not email anyone; the owner alert in the design (`docs/specs/2026-12-16-convex-log-streams-metering-design.md`, 5.2) is not built.
- `leases.release` is paused at the hard cap with the other agent writes.
- Not built here: the push of tiers from the metering Worker into `setWorkspaceQuota`, the paused
  outbound webhooks and automations of the soft cap, and a one-click full export (the screen links to
  the docs bank).
