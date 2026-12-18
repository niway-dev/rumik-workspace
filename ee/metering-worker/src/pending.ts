import { IN_CHUNK, INSERT_CHUNK } from "./constants";
import { USAGE_KEYS, validateTag, type FunctionExecution, type MeterTagEvent } from "./wire";

export type PendingKind = "function_execution" | "meter";

export type PendingRow = {
  requestId: string;
  kind: PendingKind;
  payload: string;
  expiresAt: number;
};

/** Serializes only numbers and flags: no function path, no console text, no request metadata. */
export function callPayload(fe: FunctionExecution): string {
  const payload: Record<string, number | boolean> = { cached: fe.cached, failed: fe.failed };
  if (fe.timestampMs !== undefined) payload.timestampMs = fe.timestampMs;
  for (const key of USAGE_KEYS) payload[key] = fe[key];
  return JSON.stringify(payload);
}

export const tagPayload = (tag: MeterTagEvent): string =>
  JSON.stringify({ ws: tag.ws, act: tag.act, op: tag.op });

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export function parseCallPayload(
  deployment: string,
  requestId: string,
  payload: string,
): FunctionExecution | null {
  try {
    const p = JSON.parse(payload) as Record<string, unknown>;
    if (typeof p !== "object" || p === null) return null;
    const fe: FunctionExecution = {
      kind: "function_execution",
      deployment,
      requestId,
      cached: p.cached === true,
      failed: p.failed === true,
      ...(isNumber(p.timestampMs) ? { timestampMs: p.timestampMs } : {}),
      dbReadBytes: 0,
      dbWriteBytes: 0,
      dbReadDocs: 0,
      dbWriteDocs: 0,
      fileReadBytes: 0,
      fileWriteBytes: 0,
      egressBytes: 0,
      execTimeMs: 0,
      actionGbSeconds: 0,
    };
    for (const key of USAGE_KEYS) {
      const value = p[key];
      if (isNumber(value)) fe[key] = Math.max(0, value);
    }
    return fe;
  } catch {
    return null;
  }
}

export function parseTagPayload(payload: string): { ws: string; act: string; op: string } | null {
  try {
    const p: unknown = JSON.parse(payload);
    if (typeof p !== "object" || p === null || Array.isArray(p)) return null;
    // Stored tags were validated on the way in; check again so a bad row cannot reach a bucket.
    return validateTag({ _m: 1, ...(p as Record<string, unknown>) });
  } catch {
    return null;
  }
}

export type ClaimedPending = { payload: string; expiresAt: number };
export type ClaimRequest = { kind: PendingKind; requestIds: readonly string[] };

/**
 * Takes (reads and deletes) the pending rows of the given kinds for these request ids in ONE
 * `db.batch`: a D1 transaction, so a failure claims nothing and a success claims every chunk.
 * Whoever deletes a row owns it, so the Cron flush and a concurrent webhook never both count it.
 * Returns one map per request, in the same order.
 */
export async function claimPending(
  db: D1Database,
  deployment: string,
  requests: readonly ClaimRequest[],
): Promise<Map<string, ClaimedPending>[]> {
  const statements: D1PreparedStatement[] = [];
  const owners: number[] = [];
  requests.forEach((request, index) => {
    for (let i = 0; i < request.requestIds.length; i += IN_CHUNK) {
      const chunk = request.requestIds.slice(i, i + IN_CHUNK);
      statements.push(
        db
          .prepare(
            `DELETE FROM pending_correlations WHERE deployment = ? AND kind = ? ` +
              `AND request_id IN (${chunk.map(() => "?").join(", ")}) ` +
              `RETURNING request_id, payload_json, expires_at`,
          )
          .bind(deployment, request.kind, ...chunk),
      );
      owners.push(index);
    }
  });
  const claimed = requests.map(() => new Map<string, ClaimedPending>());
  if (statements.length === 0) return claimed;
  const results = await db.batch<{ request_id: string; payload_json: string; expires_at: number }>(
    statements,
  );
  results.forEach((result, i) => {
    for (const row of result.results) {
      claimed[owners[i] as number]?.set(row.request_id, {
        payload: row.payload_json,
        expiresAt: row.expires_at,
      });
    }
  });
  return claimed;
}

/** Multi-row `INSERT OR IGNORE` statements, chunked under D1's bound-parameter limit. */
export function insertPendingStatements(
  db: D1Database,
  deployment: string,
  rows: readonly PendingRow[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const chunk = rows.slice(i, i + INSERT_CHUNK);
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO pending_correlations (deployment, request_id, kind, payload_json, expires_at) VALUES ` +
            chunk.map(() => "(?, ?, ?, ?, ?)").join(", "),
        )
        .bind(...chunk.flatMap((r) => [deployment, r.requestId, r.kind, r.payload, r.expiresAt])),
    );
  }
  return statements;
}
