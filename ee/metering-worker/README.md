# Metering Worker (commercial, outside the open-source core)

Standalone Cloudflare Worker that ingests Convex Log Streams webhooks and turns them into live
usage telemetry per workspace. Design: `docs/specs/2026-12-16-convex-log-streams-metering-design.md`
(sections 4.3 and 4.4). It lives in `ee/` on purpose: `packages/*` and `apps/*` are open source and never
import it (`bun run boundary:check`, also part of `bun run verify`). The license of `ee/` is still
the owner's decision, so the package is `UNLICENSED` and private.

## What it does

| Piece                             | Behavior                                                                                                                                                                          |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /ingest/convex-logs`        | Verifies `x-webhook-signature` (`sha256=<hex>`, HMAC-SHA256 over the bytes as sent, constant time). The secret that matches also decides which deployment the batch is billed to. |
| `ingested_batches`                | `(deployment, batch_hash)` (SHA-256 of the raw body) makes Convex retries harmless, per deployment.                                                                               |
| Archive                           | `ctx.waitUntil` writes gzipped NDJSON to R2 at `logs/<deployment>/YYYY/MM/DD/HH/<batchHash>.ndjson.gz` after the `200`.                                                           |
| Join                              | `console` meter tags and `function_execution` events join by `request_id`: in the batch first, then through `pending_correlations` (120 s TTL).                                   |
| `usage_buckets_hourly` / `_daily` | One D1 transaction per POST upserts the counters.                                                                                                                                 |
| Cron (`*/5 * * * *`)              | Moves expired unmatched calls to `__unattributed__`, deletes expired orphan tags and idempotency records older than 7 days.                                                       |

Zero PII reaches D1: only workspace id, actor class, operation class, deployment name and numbers.
A pending row holds counters and flags, never the function path or any console text.

## Month-end reconciliation and the `/v1` API

The live buckets are estimates. At month end the operator imports the finalized Convex invoice and
the Worker allocates it to workspaces (spec 4.4). Every route needs `Authorization: Bearer <token>`:
`METERING_OPERATOR_TOKEN` reaches all of them, `METERING_USAGE_READ_TOKEN` only the workspace usage
route (401 without a valid token, 403 for the wrong scope). Nothing runs on its own: there is no
Convex billing API to poll, so the operator posts the numbers.

| Route                            | What it does                                                                                                                                                                                                                                                                                                                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /v1/census`                | Stores one resting-storage snapshot: `{ deployment, snapshot_at?, tables: { issues: [{ workspace_id, rows, bytes }], ... } }`, the per-workspace totals of the Convex `meteringCensus:workspaceStorageSnapshot` query summed over its pages. Posting the same `snapshot_at` again replaces that snapshot.                                                                                |
| `POST /v1/invoices`              | Reconciles one closed month: `{ deployment, billing_month, invoice_id, billed_calls, billed_db_io_bytes, billed_db_storage_bytes, billed_file_storage_bytes, billed_egress_bytes, billed_action_gb_seconds, billed_total_usd }`. `201` when written, `200` on a repeat, `409` for a different invoice under the same id or a month still open. `?dry_run=1` computes and writes nothing. |
| `GET /v1/workspaces/:wsId/usage` | `estimated` (live telemetry per day, actor and operation; `from`, `to`, at most 93 days, default the last 31) and `reconciled` (final monthly rows; `months`, default 12), as two separate series. Never carries cost.                                                                                                                                                                   |
| `GET /v1/operator/summary`       | Per-workspace COGS for a month (`month`, default the latest reconciled), `isolation` flags (`investigate` above $50, `prioritize` above $100), each invoice's factors and drift alerts, and the overhead on `__unattributed__`. `workspace_price_usd` adds an estimated gross margin.                                                                                                    |

How an invoice is allocated:

- For each of the six resources, `factor = billed / attributed`, where attributed is the sum of the
  month's `usage_buckets_daily` (calls, DB read + write bytes, egress, action GB-seconds) and, for
  resting DB storage, the average of the month's census snapshots. Every attributed amount is scaled
  by its factor, so each resource adds up to the invoice and `__unattributed__` overhead is absorbed
  proportionally. Resting storage rows use actor `all` and operation `storage`.
- A resource whose factor is more than 10% from 1 raises a `DRIFT_ALERT` (one JSON line on
  `console.warn`, also kept on the invoice row and shown in the operator summary). Billed usage that
  nothing attributes (a null factor, for example file storage, which has no census) goes to
  `__unattributed__` and always alerts.
- Because the factor absorbs `__unattributed__` overhead, a resource whose telemetry carries more
  than 10% on `__unattributed__` (missing correlation tags, for example) raises an
  `UNATTRIBUTED_ALERT` of its own, on the same channels.
- COGS splits the invoice's `billed_total_usd` by each row's share of the weighted billed usage
  (`COGS_WEIGHT_PER_UNIT`, the spec's unvalidated list rates). The weights only decide how the
  total is shared between resources: the rows always add up to the invoice.
- Rows are final and immutable (database triggers refuse UPDATE and DELETE). A reconciliation is
  idempotent per `(deployment, billing_month, invoice_id)`; a corrected invoice is a new
  `invoice_id`, and reads then use the most recent one per deployment and month.
- The billed numbers must be the invoice's total metered usage, not only the overage above the
  plan's included amount; otherwise every factor reads as drift.

## Develop

- `bun run test` runs Vitest against an in-memory SQLite that applies `migrations/` (so the real
  SQL runs) with a mock R2.
- `bun run env:generate` after editing the Varlock schema; commit `src/env.generated.ts`.
- No `vars` in `wrangler.jsonc`, no `.dev.vars`: Varlock delivers `METERING_LOG_STREAM_SECRETS`.
- Nothing here is deployed. Before a deploy the owner creates the D1 database and R2 bucket, puts
  the real `database_id` in `wrangler.jsonc`, runs `wrangler d1 migrations apply METERING_DB`, adds
  a 90-day lifecycle rule on the `logs/` prefix, and deploys with `bun run deploy`.

## Known limits (reopen with Spike S1 data)

- Egress and file counters accept several candidate wire keys; the exact keys are confirmed in Spike
  S1 (`scripts/bench-metering-egress.ts` is the matching probe).
- Several `function_execution` events sharing one `request_id` count as one call (first wins) when
  they arrive in the same batch or while one is still pending, as in the benchmark. Once a call
  has been joined and counted, a later event with the same `request_id` in another batch starts a
  new wait and is counted again. Reopen if S1 shows action sub-calls reuse the request id.
- A meter tag is accepted only in the M1 shape: at most 99 bytes, exactly `_m`, `ws` (a UUID),
  `act` (`member`, `agent`, `system`) and `op` (`read`, `write`, `http`, `rate_limit`, `key_touch`,
  `job`). Any other console line is ignored, so free text never reaches D1.
- Two webhooks that carry the halves of one call at the same moment can each miss the other's
  pending row. The Cron pairs such rows (before or after they expire) instead of booking them to
  `__unattributed__`.
- Bodies are capped at 2 MiB as sent and 8 MiB after gunzip (`413`), enforced while streaming, and
  a request without a well-formed `x-webhook-signature` is rejected before its body is read.
- A pending row is claimed (`DELETE ... RETURNING`) before its usage is written, so a webhook and
  the Cron can never count it twice. When the write fails, the row is put back with its original
  expiry (unless the write turns out to have committed); a Worker that is
  killed between the claim and the write loses that row's usage. The live numbers are estimates,
  reconciled against the Convex invoice at month end (spec 4.4).
