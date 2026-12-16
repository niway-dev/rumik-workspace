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
