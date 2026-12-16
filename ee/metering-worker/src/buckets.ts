import { DAY_MS, HOUR_MS } from "./constants";
import type { FunctionExecution } from "./wire";

/** A function_execution joined to the workspace, actor and operation of its meter tag. */
export type Attributed = { fe: FunctionExecution; ws: string; act: string; op: string };

type Counters = {
  calls: number;
  cached_calls: number;
  error_calls: number;
  db_read_bytes: number;
  db_write_bytes: number;
  db_read_docs: number;
  db_write_docs: number;
  file_read_bytes: number;
  file_write_bytes: number;
  egress_bytes: number;
  exec_time_ms: number;
  action_gb_seconds: number;
};

export type Delta = Counters & {
  deployment: string;
  bucket: number;
  workspaceId: string;
  actorType: string;
  opClass: string;
};

const COUNTER_COLUMNS = [
  "calls",
  "cached_calls",
  "error_calls",
  "db_read_bytes",
  "db_write_bytes",
  "db_read_docs",
  "db_write_docs",
  "file_read_bytes",
  "file_write_bytes",
  "egress_bytes",
  "exec_time_ms",
  "action_gb_seconds",
] as const satisfies readonly (keyof Counters)[];

const zero = (): Counters => ({
  calls: 0,
  cached_calls: 0,
  error_calls: 0,
  db_read_bytes: 0,
  db_write_bytes: 0,
  db_read_docs: 0,
  db_write_docs: 0,
  file_read_bytes: 0,
  file_write_bytes: 0,
  egress_bytes: 0,
  exec_time_ms: 0,
  action_gb_seconds: 0,
});

/** Sums joined calls per `(deployment, bucket, workspace, actor, op)` for one bucket width. */
export function aggregate(
  items: readonly Attributed[],
  bucketMs: number,
  fallbackTimestamp: number,
): Delta[] {
  const out = new Map<string, Delta>();
  for (const { fe, ws, act, op } of items) {
    const at = fe.timestampMs ?? fallbackTimestamp;
    const bucket = Math.floor(at / bucketMs) * bucketMs;
    const key = [fe.deployment, bucket, ws, act, op].join("\u0000");
    let delta = out.get(key);
    if (delta === undefined) {
      delta = {
        deployment: fe.deployment,
        bucket,
        workspaceId: ws,
        actorType: act,
        opClass: op,
        ...zero(),
      };
      out.set(key, delta);
    }
    delta.calls += 1;
    if (fe.cached) delta.cached_calls += 1;
    if (fe.failed) delta.error_calls += 1;
    delta.db_read_bytes += fe.dbReadBytes;
    delta.db_write_bytes += fe.dbWriteBytes;
    delta.db_read_docs += fe.dbReadDocs;
    delta.db_write_docs += fe.dbWriteDocs;
    delta.file_read_bytes += fe.fileReadBytes;
    delta.file_write_bytes += fe.fileWriteBytes;
    delta.egress_bytes += fe.egressBytes;
    delta.exec_time_ms += fe.execTimeMs;
    delta.action_gb_seconds += fe.actionGbSeconds;
  }
  return [...out.values()];
}

function upsertSql(table: string, bucketColumn: string): string {
  const columns = [
    "deployment",
    bucketColumn,
    "workspace_id",
    "actor_type",
    "op_class",
    ...COUNTER_COLUMNS,
    "updated_at",
  ];
  const updates = COUNTER_COLUMNS.map((c) => `${c} = ${c} + excluded.${c}`).join(", ");
  return (
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) ` +
    `ON CONFLICT (deployment, ${bucketColumn}, workspace_id, actor_type, op_class) ` +
    `DO UPDATE SET ${updates}, updated_at = excluded.updated_at`
  );
}

const HOURLY_SQL = upsertSql("usage_buckets_hourly", "bucket_hour");
const DAILY_SQL = upsertSql("usage_buckets_daily", "bucket_day");

function bind(db: D1Database, sql: string, delta: Delta, now: number): D1PreparedStatement {
  return db
    .prepare(sql)
    .bind(
      delta.deployment,
      delta.bucket,
      delta.workspaceId,
      delta.actorType,
      delta.opClass,
      ...COUNTER_COLUMNS.map((c) => (c === "action_gb_seconds" ? delta[c] : Math.round(delta[c]))),
      now,
    );
}

/** The hourly and daily upserts for a set of joined calls, ready for one `db.batch`. */
export function bucketStatements(
  db: D1Database,
  items: readonly Attributed[],
  now: number,
): D1PreparedStatement[] {
  return [
    ...aggregate(items, HOUR_MS, now).map((d) => bind(db, HOURLY_SQL, d, now)),
    ...aggregate(items, DAY_MS, now).map((d) => bind(db, DAILY_SQL, d, now)),
  ];
}
