# Metering Worker (commercial, outside the MIT core)

Standalone Cloudflare Worker that ingests Convex Log Streams webhooks and turns them into live
usage telemetry per workspace. Design: `docs/specs/2026-12-16-convex-log-streams-metering-design.md`
(sections 4.3 and 4.4). It lives in `ee/` on purpose: `packages/*` and `apps/*` are MIT and never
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
