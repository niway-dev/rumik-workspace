import { bucketStatements, type Attributed } from "./buckets";
import {
  BATCH_RETENTION_MS,
  FLUSH_CHUNK,
  FLUSH_MAX_ROUNDS,
  UNATTRIBUTED_WORKSPACE,
  UNKNOWN_CLASS,
} from "./constants";
import { insertPendingStatements, parseCallPayload } from "./pending";

export type FlushResult = {
  /** Expired calls moved to `__unattributed__`. */
  flushed: number;
  /** Expired tags whose call never arrived, deleted. */
  purgedTags: number;
  /** Idempotency records past the retry window, deleted. */
  purgedBatches: number;
  /** Expired rows whose payload could not be read. */
  dropped: number;
};

type Claimed = { deployment: string; request_id: string; payload_json: string; expires_at: number };

/**
 * The 5-minute Cron. Expired `function_execution` rows never found their tag: they are billed to
 * `__unattributed__` (auth overhead, rejections, dropped tags). Expired orphan tags are deleted so
 * the buffer stays bounded. Rows are claimed with `DELETE ... RETURNING`, so a webhook racing the
 * flush cannot join and count the same row a second time.
 */
export async function flushPending(db: D1Database, now: number): Promise<FlushResult> {
  const result: FlushResult = { flushed: 0, purgedTags: 0, purgedBatches: 0, dropped: 0 };

  for (let round = 0; round < FLUSH_MAX_ROUNDS; round += 1) {
    const claim = await db
      .prepare(
        `DELETE FROM pending_correlations WHERE rowid IN (` +
          `SELECT rowid FROM pending_correlations WHERE kind = 'function_execution' AND expires_at <= ? ` +
          `ORDER BY expires_at LIMIT ?) RETURNING deployment, request_id, payload_json, expires_at`,
      )
      .bind(now, FLUSH_CHUNK)
      .all<Claimed>();
    const rows = claim.results;
    if (rows.length === 0) break;

    const items: Attributed[] = [];
    for (const row of rows) {
      const fe = parseCallPayload(row.deployment, row.request_id, row.payload_json);
      if (fe === null) result.dropped += 1;
      else items.push({ fe, ws: UNATTRIBUTED_WORKSPACE, act: UNKNOWN_CLASS, op: UNKNOWN_CLASS });
    }
    try {
      if (items.length > 0) await db.batch(bucketStatements(db, items, now));
    } catch (error) {
      // The rows are claimed but not counted: put them back so the next run retries them.
      await restore(db, rows).catch(() => undefined);
      throw error;
    }
    result.flushed += items.length;
    if (rows.length < FLUSH_CHUNK) break;
  }

  const tags = await db
    .prepare("DELETE FROM pending_correlations WHERE kind = 'meter' AND expires_at <= ?")
    .bind(now)
    .run();
  result.purgedTags = tags.meta.changes ?? 0;

  const batches = await db
    .prepare("DELETE FROM ingested_batches WHERE received_at < ?")
    .bind(now - BATCH_RETENTION_MS)
    .run();
  result.purgedBatches = batches.meta.changes ?? 0;
  return result;
}

async function restore(db: D1Database, rows: readonly Claimed[]): Promise<void> {
  const byDeployment = new Map<string, Claimed[]>();
  for (const row of rows)
    byDeployment.set(row.deployment, [...(byDeployment.get(row.deployment) ?? []), row]);
  const statements = [...byDeployment].flatMap(([deployment, group]) =>
    insertPendingStatements(
      db,
      deployment,
      group.map((r) => ({
        requestId: r.request_id,
        kind: "function_execution" as const,
        payload: r.payload_json,
        expiresAt: r.expires_at,
      })),
    ),
  );
  await db.batch(statements);
}
