---
title: Security log
description: Workspace access changes and account events, append-only, readable by owners and admins
lastVerified: 2026-12-31
paths:
  - packages/domain/src/audit/index.ts
  - packages/convex-api/convex/auditLog.ts
  - packages/convex-api/convex/auditRetention.ts
  - packages/convex-api/convex/lib/auditLog.ts
  - packages/convex-api/convex/lib/securityLogPlugin.ts
  - packages/convex-api/convex/model/auditLog.ts
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/convex/auth.ts
  - packages/convex-api/convex/crons.ts
  - apps/fullstack-fn-and-convex/src/components/security-log/security-log-settings.tsx
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w/$slug/settings/security-log.tsx
---

# Security log

## What it does

Every access change in a workspace writes one append-only `auditEvents` row in the same
transaction as the change: membership roles, suspensions and removals; invitations, teams and
join requests; agents and their keys; document grants; GitHub installations, repositories and
rules; workspace creation and settings; the export, deletion request, cancellation and purge of a
workspace ([data export and deletion](data-export-and-deletion.md)); and the operator routes. Account events (sign-in success
and failure, password reset requested and completed, email verified, and the two-step sign-in
events below) are recorded without a workspace. Owners and admins read the workspace's log on Settings → Security log, newest first,
with load more; plain members, agents and other workspaces' admins are refused.

## How it works

- `packages/domain/src/audit/index.ts` declares the closed `AUDIT_ACTIONS` union, actor kinds,
  outcomes and target kinds once; the schema validators and the web page import the same union.
- `convex/lib/auditLog.ts` has the single `writeAuditEvent(db, event)` insert helper, called after
  the change succeeds and only when something actually changed. Idempotent no-ops write nothing.
- `convex/schema.ts` defines `auditEvents` with optional `workspaceId`, `at`, `action`, `actor`,
  `onBehalfOf`, `target`, `outcome` and a closed `metadata` object (ids, roles before and after,
  scope keys, counts and an agent key's personal-scope flag only). Indexes: `by_ws_at` and
  `by_at`. The table is `serverOnly` in `convex/lib/policy.ts`.
- `convex/lib/securityLogPlugin.ts` is our Better Auth `hooks.after` plugin, after the `convex`
  and `twoFactor` plugins and before `crossDomain` in `convex/auth.ts`. It sees successes and the `APIError` on
  failures, guards the write with `canRunMutations(ctx)`, calls the internal
  `auditLog:recordAccountEvent` mutation and swallows write failures with a PII-free
  `console.error` so sign-in never fails because of the log. Sign-in records a failure only for
  an `APIError` (the second-step response is not a failure, and not yet a success); reset reads the token
  from body or query; verify-email logs only on a response that proves success (a redirect with
  a readable Location and no `error=`), never from the token payload alone.
- Two-step sign-in adds `account.two_factor_enabled`, `account.two_factor_disabled`,
  `account.two_factor_failed`, `account.recovery_codes_regenerated` and
  `account.recovery_code_used`. `account.two_factor_enabled` is written only for an account that
  did not have two-step sign-in yet: a code check from a session old enough to be refreshed also
  hands out a new session, and that is not an enrolment. A sign-in that needs a code writes `account.signed_in` only when
  the code is accepted. The server ignores `disableSession` on the code checks, so no recovery code
  is used up without its event (see [auth](auth.md#how-it-works)). A wrong code is `failure`, a code refused because the account is locked is
  `denied`, and both name the account of the pending sign-in. A code sent with an expired attempt,
  or after the attempt ran out of tries, writes nothing: the failures before it are already
  recorded.
- Failed OAuth callback redirects log `account.sign_in_failed` with the hashed client address in
  the `authCallbackFailures` bucket (5 per 10 minutes per address); non-error redirects and
  successful callback sessions log nothing or a sign-in. Account failures without a known user
  store no address; no event ever stores a title, body, name, email, token, secret, IP or user
  agent.
- Operator routes record `actor` as `{ kind: "operator", id }`, where `id` is the SHA-256 of
  the trimmed, lower-case `x-ops-operator` email (`hashToken`) or `unknown` when the header is
  absent; the email itself is never stored (see [auth](auth.md) for matching a person's address
  to the hash).
- `model/workflow.ts` and `githubRules.ts` record rule create, update and archive events,
  including `workflow.apply` and `seedDefaultRules`; a GitHub-removed installation records a
  system disconnect; accepted invitations list only teams actually joined.
- `auditLog:listAuditEvents` is a guarded query: `requireMemberActor` then `requireAdmin`, strictly
  filtered by `workspaceId === ctx.access.workspaceId` on `by_ws_at`, newest first, paginated.
  Names are resolved at read time through `ctx.sys.auditName`; a removed or missing member shows
  as "Deleted user". Account and workspace-less operator events never appear in a workspace.
  `auditLog:listAuditEventsForOperator` is the internal all-events query. The operator allowlist
  status read stays a query; its event is written by a separate small mutation.
- `auditRetention.ts` deletes events older than 400 days from `by_at` in batches of 200 and
  schedules the next batch while more remain; `crons.ts` runs it daily at 04:55 UTC. A purge keeps
  `auditEvents` rows (ids, roles, scope keys and counts only) for that 400-day window.
- The web route `settings/security-log` is registered in `packages/web-ui` Settings (web only,
  admin), `settings-nav.ts`, `web-nav.ts`, `workspace-shell.tsx` and the i18n catalogs. Desktop
  has no page; its navigation treats the target as one it does not open.

## Decisions

- **Append-only `serverOnly` table with a closed action union in `@rumik/domain/audit`:** one
  typed union drives both writers and the page, so a new action cannot be written without a label
  or displayed without a writer. _Rejected:_ free-form action strings (unsearchable and typo-prone)
  and a client-readable table (events are server-managed evidence). _Reopen when:_ an external
  compliance integration needs a different event schema or an export stream.
- **Write from the owning mutation in the same transaction with one helper:** a failed write rolls
  back both the change and its event, so there are no success events for refused calls. _Rejected:_
  a scheduled audit job (can miss or misorder events and cannot prove atomicity). _Reopen when:_
  an event needs asynchronous enrichment that cannot be computed in the transaction.
- **Account events come from a Better Auth plugin placed before `crossDomain`, not top-level
  `hooks.after`:** top-level hooks run before every plugin's after hooks, so a later plugin that
  turns a sign-in into a second step would already be logged as done; the plugin also sees
  `APIError` failures and stays in the plugin list for later sign-in steps. _Rejected:_
  `databaseHooks` or top-level hooks after sign-in only (blind to failures and to later plugin
  outcomes). _Reopen when:_ Better Auth exposes a first-class post-outcome hook that runs after all
  plugins and before the cross-domain cookie plugin.
- **No personal data in events; resolve current names at read time:** the log keeps ids, roles,
  scope keys and counts only, and the query resolves living members, teams, agents, docs and
  repositories, showing "Deleted user" for a gone member. _Rejected:_ snapshotting display names
  or emails into rows (leaks PII into an append-only table and goes stale). _Reopen when:_ a
  regulated retention rule requires immutable snapshots of names at event time.
- **400-day retention in resumable daily batches on `by_at`:** the bound limits storage while each
  cron transaction stays small and reschedules itself when a backlog remains. _Rejected:_
  unbounded retention (grows forever) and one-shot full-table delete (exceeds transaction
  limits). _Reopen when:_ a compliance requirement changes the retention period or needs exports
  before deletion.
- **Workspace query is admin-only, paginated newest first; operator/account events live without a
  workspace:** members see only what they need to operate, and workspace-less events are served
  only through the internal operator query. `operator.quota_overridden` carries the target
  workspace id; allowlist events carry none. _Rejected:_ returning all workspace events including
  workspace-less ones or letting agents read the log (access governance is a human admin act).
  _Reopen when:_ a workspace-level audit viewer role is added separately from admin.

## Gotchas

- **Refused or idempotent calls write nothing:** write the event only after the mutation's own
  checks and writes succeed, and only when a value or row actually changed; a second identical
  approve, revoke, suspend, archive or quota override must add no row.
- **No email or address on unknown-account failures:** the sign-in failure event uses actor
  `user:unknown` when the address matches no account, and no event field may carry the address,
  password, token, key or display name.
- **Retention boundary is strict:** an event is deleted when `at < now - 400 days`; an event
  exactly at the cutoff or newer stays. The cron deletes 200 rows per transaction and schedules
  the next batch while a full batch was deleted.
- **Auth outcomes are proven by the response, not inferred:** a second-step sign-in response is
  not a failure; a callback success redirect is not a failure; only an error redirect writes a
  callback failure, and it is throttled by the hashed address; verify-email needs a success JSON
  response or a readable redirect Location without `error=`.
