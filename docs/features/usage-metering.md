---
title: Usage metering (Convex Log Streams)
description: Where usage per workspace is measured and stored, the commercial ingestion Worker in ee/metering-worker, and where that code lives
lastVerified: 2026-12-23
paths:
  - ee/metering-worker
  - scripts/check-license-boundary.ts
  - docs/specs/2026-12-16-convex-log-streams-metering-design.md
---

# Usage metering (Convex Log Streams)

## What it does

Usage per workspace, actor class and operation class is measured from Convex Log Streams plus a
compact correlation tag, never from a counter row written to Convex on each read or write. Live
numbers are estimates; billing uses the monthly usage reconciled against the real Convex invoice.

Status on this branch: the metering Worker (`ee/metering-worker` — ingestion, census, monthly
reconciliation and read API, layers M3–M5 of the design spec) is built and tested offline against a
mock D1 and R2. It is **not deployed**. The full design, acceptance criteria and layer table are in
`docs/specs/2026-12-16-convex-log-streams-metering-design.md`, which is deleted when the stack ships
and its surviving decisions land here.

## How it works

- Convex streams `function_execution` and `console` logs to `POST /ingest/convex-logs` on the
  Worker. The Worker verifies the HMAC signature, joins each execution to its meter tag by
  `request_id`, and upserts hourly and daily buckets in D1. A gzipped copy of each batch goes to R2.
- A Cron (`*/5 * * * *`) pairs the calls whose tag arrived late and moves the rest to
  `__unattributed__`.
- The open-source core only emits the tag and exposes read-only queries. It never imports the Worker:
  `bun run boundary:check` (part of `bun run verify`) fails when a file under `packages/` or
  `apps/` reaches `ee/`.
- Details of the Worker (tables, size caps, retries, deploy steps) are in
  `ee/metering-worker/README.md`.

## Contracts

- The tag is one console line, under 100 bytes: `{"_m":1,"ws","act","op"}`. The Worker validates
  it again on arrival and drops anything that does not match.
- One secret per deployment, `METERING_LOG_STREAM_SECRETS`; the secret that matches also decides
  which deployment a batch is billed to.

## Decisions

- **The metering Worker lives in `ee/` of the public repository, not in a private one:** nothing is
  deployed and the license of `ee/` is undecided, so exposing it costs nothing, while a second
  repository would cost a copy of the tag contract that can drift without any test failing, a second
  CI with its own deploy secrets, and the single `verify`. Moving it later is cheap: the boundary
  check guarantees the core does not depend on it, so the move is copying the folder. _Rejected:_ a
  private repository now. _Rejected:_ a hybrid now, with the public core owning the tag contract and
  a private repository owning the Worker (the best layout once billing logic exists, but its only
  real risk, a tag shape that drifts silently, is not worth paying before then). _Reopen when:_
  reconciliation or billing logic (layer M4 onwards) is about to land in the Worker, or the license
  of `ee/` is decided. Reconciliation (M4) has since landed here undeployed, so this is due for
  review together with the license. If reopened, take the hybrid: keep the tag, the egress bench and
  the read-only census query in the core, move the Worker and the reconciliation to the private
  repository, and copy a tag fixture into it so its tests fail when the shape changes.
- **Public provider list prices live in the open-source web app; internal margins and customer pricing stay
  out of the public repository:** Settings → Usage & Quotas estimates cost from measured quantities
  at public Convex Professional and Cloudflare R2 list rates (checked 2026-12-23 in
  `apps/fullstack-fn-and-convex/src/lib/usage/usage-prices.ts`; `ee/metering-worker/src/constants.ts`
  uses the same public Convex rates as relative invoice-splitting weights, and the core never
  imports `ee/`). Self-hosters need to do their own math, and the provider prices are public.
  _Rejected:_ quantities only. _Reopen when:_ Rumik sells a hosted plan whose price differs from
  the provider's.
- **A separate D1 and R2 for metering, not Convex tables:** a counter row in Convex on each read or
  write would add the cost and the writes the metering exists to measure. _Reopen when:_ Log Stream
  egress exceeds 2% of a tenant's attributable Convex spend, or Convex ships per-tenant metering.

## Gotchas

- Nothing in `ee/metering-worker` is deployed. The owner creates the D1 database and the R2 bucket,
  puts the real `database_id` in `wrangler.jsonc`, applies the migration, adds the 90-day lifecycle
  rule on `logs/` and sets `METERING_LOG_STREAM_SECRETS` before the first deploy.
- The Convex wire shape is not confirmed against a real Log Stream yet (Spike S1 of the spec).
