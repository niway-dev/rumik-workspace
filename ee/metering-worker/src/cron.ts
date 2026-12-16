import { bucketStatements, type Attributed } from "./buckets";
import {
  BATCH_RETENTION_MS,
  FLUSH_CHUNK,
  FLUSH_MAX_ROUNDS,
  UNATTRIBUTED_WORKSPACE,
  UNKNOWN_CLASS,
} from "./constants";
import {
  claimPending,
  insertPendingStatements,
  parseCallPayload,
  parseTagPayload,
  type ClaimedPending,
  type PendingKind,
  type PendingRow,
} from "./pending";

export type FlushResult = {
  /** Expired calls with no tag, moved to `__unattributed__`. */
  flushed: number;
  /** Pending pairs the Cron found and attributed to their workspace. */
  joined: number;
  /** Expired tags whose call never arrived, deleted. */
  purgedTags: number;
  /** Idempotency records past the retry window, deleted. */
  purgedBatches: number;
  /** Expired rows whose payload could not be read. */
  dropped: number;
};

type Claimed = { deployment: string; request_id: string; payload_json: string; expires_at: number };

/** A row taken from `pending_correlations`, kept so it can be put back if the write fails. */
type Taken = { deployment: string; kind: PendingKind; row: PendingRow };

const takenFrom = (kind: PendingKind, deployment: string, row: PendingRow): Taken => ({
  deployment,
  kind,
  row,
});

/**
 * The 5-minute Cron. It does three things, always claiming rows with `DELETE ... RETURNING` so a
 * webhook racing the flush cannot count the same row a second time:
 *
 * 1. Joins pending pairs: a `function_execution` row whose tag is also pending is attributed to
 *    its workspace. Two webhooks that carry the halves of one request concurrently each miss the
 *    other's insert and leave both rows behind; this pass pairs them.
 * 2. Books expired `function_execution` rows with no tag to `__unattributed__` (auth overhead,
 *    rejections, dropped tags).
 * 3. Purges expired orphan tags and idempotency records past the retry window, in bounded chunks.
 */
export async function flushPending(db: D1Database, now: number): Promise<FlushResult> {
  const result: FlushResult = {
    flushed: 0,
    joined: 0,
    purgedTags: 0,
    purgedBatches: 0,
    dropped: 0,
  };

  for (let round = 0; round < FLUSH_MAX_ROUNDS; round += 1) {
    const claim = await db
      .prepare(
        `DELETE FROM pending_correlations WHERE rowid IN (` +
          `SELECT f.rowid FROM pending_correlations f WHERE f.kind = 'function_execution' AND (` +
          `f.expires_at <= ? OR EXISTS (SELECT 1 FROM pending_correlations m ` +
          `WHERE m.deployment = f.deployment AND m.request_id = f.request_id AND m.kind = 'meter')) ` +
          `ORDER BY f.expires_at LIMIT ?) RETURNING deployment, request_id, payload_json, expires_at`,
      )
      .bind(now, FLUSH_CHUNK)
      .all<Claimed>();
    const rows = claim.results;
    if (rows.length === 0) break;

    const taken: Taken[] = rows.map((r) =>
      takenFrom("function_execution", r.deployment, {
        requestId: r.request_id,
        kind: "function_execution",
        payload: r.payload_json,
        expiresAt: r.expires_at,
      }),
    );
    // A marker row travels in the write batch, so a failure that may have committed can be told
    // apart from one that did not (a lost response must not be restored and counted again).
    const marker = crypto.randomUUID();
    try {
      const { statements, outcome } = await attribute(db, rows, taken, now);
      result.flushed += outcome.flushed;
      result.joined += outcome.joined;
      result.dropped += outcome.dropped;
      await db.batch([markerStatement(db, marker, now), ...statements]);
    } catch (error) {
      if (!(await committed(db, marker))) {
        // The rows are claimed but not counted: put them back so the next run retries them.
        await restore(db, taken).catch(() => undefined);
        throw error;
      }
    }
    if (rows.length < FLUSH_CHUNK) break;
  }

  result.purgedTags = await purge(
    db,
    "pending_correlations",
    "kind = 'meter' AND expires_at <= ?",
    now,
  );
  result.purgedBatches = await purge(
    db,
    "ingested_batches",
    "received_at < ?",
    now - BATCH_RETENTION_MS,
  );
  return result;
}

/** Claims the tags of `rows`, attributes each call, and writes the buckets in one transaction. */
async function attribute(
  db: D1Database,
  rows: readonly Claimed[],
  taken: Taken[],
  now: number,
): Promise<{
  statements: D1PreparedStatement[];
  outcome: { flushed: number; joined: number; dropped: number };
}> {
  const byDeployment = new Map<string, string[]>();
  for (const row of rows)
    byDeployment.set(row.deployment, [...(byDeployment.get(row.deployment) ?? []), row.request_id]);

  const tags = new Map<string, ClaimedPending>();
  for (const [deployment, requestIds] of byDeployment) {
    const [claimed] = await claimPending(db, deployment, [{ kind: "meter", requestIds }]);
    for (const [requestId, tag] of claimed ?? []) {
      tags.set(`${deployment}\u0000${requestId}`, tag);
      taken.push(
        takenFrom("meter", deployment, {
          requestId,
          kind: "meter",
          payload: tag.payload,
          expiresAt: tag.expiresAt,
        }),
      );
    }
  }

  const items: Attributed[] = [];
  const putBack: Taken[] = [];
  let joined = 0;
  let dropped = 0;
  for (const row of rows) {
    const fe = parseCallPayload(row.deployment, row.request_id, row.payload_json);
    if (fe === null) {
      dropped += 1;
      continue;
    }
    const tag = tags.get(`${row.deployment}\u0000${row.request_id}`);
    const parsed = tag === undefined ? null : parseTagPayload(tag.payload);
    if (parsed !== null) {
      items.push({ fe, ...parsed });
      joined += 1;
    } else if (row.expires_at <= now) {
      items.push({ fe, ws: UNATTRIBUTED_WORKSPACE, act: UNKNOWN_CLASS, op: UNKNOWN_CLASS });
    } else {
      // Not expired and its tag is gone (a webhook took it): leave the call for that webhook.
      putBack.push(
        takenFrom("function_execution", row.deployment, {
          requestId: row.request_id,
          kind: "function_execution",
          payload: row.payload_json,
          expiresAt: row.expires_at,
        }),
      );
    }
  }
  return {
    statements: [...bucketStatements(db, items, now), ...insertStatements(db, putBack)],
    outcome: { flushed: items.length - joined, joined, dropped },
  };
}

/** Cron rounds share `ingested_batches` with the webhook, under a deployment no Convex one can be. */
const CRON_MARKER_DEPLOYMENT = "__cron__";

const markerStatement = (db: D1Database, marker: string, now: number): D1PreparedStatement =>
  db
    .prepare(
      "INSERT INTO ingested_batches (deployment, batch_hash, writer, received_at) VALUES (?, ?, ?, ?)",
    )
    .bind(CRON_MARKER_DEPLOYMENT, marker, marker, now);

const committed = (db: D1Database, marker: string): Promise<boolean> =>
  db
    .prepare("SELECT 1 AS seen FROM ingested_batches WHERE deployment = ? AND batch_hash = ?")
    .bind(CRON_MARKER_DEPLOYMENT, marker)
    .first()
    .then((row) => row !== null)
    .catch(() => false);

/** Deletes expired rows in bounded chunks so one run never holds a long write. */
async function purge(db: D1Database, table: string, where: string, bound: number): Promise<number> {
  let total = 0;
  for (let round = 0; round < FLUSH_MAX_ROUNDS; round += 1) {
    const done = await db
      .prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} WHERE ${where} LIMIT ?)`,
      )
      .bind(bound, FLUSH_CHUNK)
      .run();
    const changes = done.meta.changes ?? 0;
    total += changes;
    if (changes < FLUSH_CHUNK) break;
  }
  return total;
}

function insertStatements(db: D1Database, taken: readonly Taken[]): D1PreparedStatement[] {
  const byDeployment = new Map<string, PendingRow[]>();
  for (const { deployment, row } of taken)
    byDeployment.set(deployment, [...(byDeployment.get(deployment) ?? []), row]);
  return [...byDeployment].flatMap(([deployment, group]) =>
    insertPendingStatements(db, deployment, group),
  );
}

async function restore(db: D1Database, taken: readonly Taken[]): Promise<void> {
  const statements = insertStatements(db, taken);
  if (statements.length > 0) await db.batch(statements);
}
