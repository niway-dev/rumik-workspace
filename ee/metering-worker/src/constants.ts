/** Workspace that receives usage whose meter tag never arrived (auth overhead, rejections, gaps). */
export const UNATTRIBUTED_WORKSPACE = "__unattributed__";
/** Actor and operation recorded for `__unattributed__` usage: there is no tag to read them from. */
export const UNKNOWN_CLASS = "unknown";

/** How long a straggler waits for its partner event before the Cron flushes it. */
export const PENDING_TTL_MS = 120_000;
/** Convex retries a webhook for minutes, not days; idempotency records older than this are dropped. */
export const BATCH_RETENTION_MS = 7 * 86_400_000;

/** Largest accepted request body as sent (Convex batches are far smaller). */
export const MAX_BODY_BYTES = 2 * 1024 * 1024;
/**
 * Largest accepted body after gunzip, a guard against decompression bombs. Kept well under the
 * 128 MiB isolate: the buffers, the decoded string and the parsed events coexist.
 */
export const MAX_DECODED_BYTES = 8 * 1024 * 1024;

/** D1 allows 100 bound parameters per statement; `IN (...)` lists stay below it. */
export const IN_CHUNK = 80;
/** Rows per multi-row INSERT: 5 columns x 15 rows = 75 parameters. */
export const INSERT_CHUNK = 15;
/** Rows the Cron claims per round and the rounds it may run per invocation. */
export const FLUSH_CHUNK = 500;
export const FLUSH_MAX_ROUNDS = 20;

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;

export const SIGNATURE_HEADER = "x-webhook-signature";
export const INGEST_PATH = "/ingest/convex-logs";

/** A reconciliation flags a resource whose billed total is more than this fraction off the telemetry. */
export const DRIFT_THRESHOLD = 0.1;
/** Convex invoice resources reconciled each month (spec 4.4). */
export const RESOURCES = [
  "calls",
  "db_io_bytes",
  "db_storage_bytes",
  "file_storage_bytes",
  "egress_bytes",
  "action_gb_seconds",
] as const;
export type Resource = (typeof RESOURCES)[number];
/**
 * Relative price weights per unit, from the historical Convex Pro overage rates in the spec (4.2,
 * "unvalidated until Spike S1"): $2/M calls, $0.20/GB I/O and storage, $0.03/GB files, $0.12/GB
 * egress, $0.30/GB-hour compute. They only split an invoice's total between resources: the sum of
 * the COGS always equals the invoice total, so a wrong weight shifts cost between workspaces by
 * their resource mix and never changes what the invoice says.
 */
export const COGS_WEIGHT_PER_UNIT: Readonly<Record<Resource, number>> = {
  calls: 2e-6,
  db_io_bytes: 0.2e-9,
  db_storage_bytes: 0.2e-9,
  file_storage_bytes: 0.03e-9,
  egress_bytes: 0.12e-9,
  action_gb_seconds: 0.3 / 3600,
};
/** Isolation hypotheses from the spec (5.1): monthly COGS above these flags a workspace. */
export const INVESTIGATE_COGS_USD = 50;
export const PRIORITIZE_COGS_USD = 100;
/** Rows one reconciliation may write: 6 per statement, and a D1 invocation allows ~1,000 queries. */
export const MAX_RECONCILED_ROWS = 4000;
export const RECONCILED_INSERT_CHUNK = 6;
/** Census rows per request and per statement (6 columns x 16 = 96 parameters). */
export const MAX_CENSUS_ROWS = 5000;
export const CENSUS_INSERT_CHUNK = 16;
