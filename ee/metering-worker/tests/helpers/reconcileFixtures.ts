import { DEPLOYMENT, WS_A, WS_B } from "./fixtures";
import type { MockD1 } from "./sqliteD1";

/** The billing month the fixtures close (2026-11) and the clock the tests use (2026-12-16). */
export const MONTH = "2026-11";
export const OTHER_DEPLOYMENT = "other-deploy-456";
export const day = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

type Bucket = {
  deployment?: string;
  day: number;
  ws: string;
  act: string;
  op: string;
  calls?: number;
  dbRead?: number;
  dbWrite?: number;
  egress?: number;
  gbSeconds?: number;
};

export function seedDaily(db: MockD1, b: Bucket): void {
  void db
    .prepare(
      `INSERT INTO usage_buckets_daily (deployment, bucket_day, workspace_id, actor_type, op_class,
       calls, db_read_bytes, db_write_bytes, egress_bytes, action_gb_seconds, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    )
    .bind(
      b.deployment ?? DEPLOYMENT,
      b.day,
      b.ws,
      b.act,
      b.op,
      b.calls ?? 0,
      b.dbRead ?? 0,
      b.dbWrite ?? 0,
      b.egress ?? 0,
      b.gbSeconds ?? 0,
    )
    .run();
}

/** Attributed telemetry for 2026-11: calls 1000, db io 6,000,000, egress 1500, 1.5 GB-seconds. */
export function seedNovember(db: MockD1): void {
  seedDaily(db, {
    day: day(2026, 11, 5),
    ws: WS_A,
    act: "member",
    op: "read",
    calls: 600,
    dbRead: 3_000_000,
    egress: 1000,
  });
  seedDaily(db, {
    day: day(2026, 11, 20),
    ws: WS_A,
    act: "agent",
    op: "write",
    calls: 200,
    dbRead: 500_000,
    dbWrite: 500_000,
    gbSeconds: 1.5,
  });
  seedDaily(db, {
    day: day(2026, 11, 5),
    ws: WS_B,
    act: "member",
    op: "read",
    calls: 100,
    dbRead: 1_000_000,
    egress: 500,
  });
  seedDaily(db, {
    day: day(2026, 11, 20),
    ws: "__unattributed__",
    act: "unknown",
    op: "unknown",
    calls: 100,
    dbRead: 1_000_000,
  });
  // Outside the month or on another deployment: never part of this reconciliation.
  seedDaily(db, {
    day: day(2026, 10, 31),
    ws: WS_A,
    act: "member",
    op: "read",
    calls: 9999,
    dbRead: 9999,
  });
  seedDaily(db, {
    day: day(2026, 12, 1),
    ws: WS_A,
    act: "member",
    op: "read",
    calls: 9999,
    dbRead: 9999,
  });
  seedDaily(db, {
    deployment: OTHER_DEPLOYMENT,
    day: day(2026, 11, 5),
    ws: WS_A,
    act: "member",
    op: "read",
    calls: 9999,
  });
}

export function seedCensus(
  db: MockD1,
  snapshotAt: number,
  entries: [workspace: string, table: string, rows: number, bytes: number][],
  deployment = DEPLOYMENT,
): void {
  for (const [ws, table, rows, bytes] of entries) {
    void db
      .prepare(
        `INSERT INTO storage_census_snapshots (deployment, snapshot_at, workspace_id, table_name, row_count, approx_bytes)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(deployment, snapshotAt, ws, table, rows, bytes)
      .run();
  }
}

/** Two November snapshots: workspace A averages 3,000 bytes, workspace B 4,000. */
export function seedNovemberCensus(db: MockD1): void {
  seedCensus(db, day(2026, 11, 10), [
    [WS_A, "issues", 10, 1000],
    [WS_A, "bodies", 5, 1000],
    [WS_B, "bodies", 5, 4000],
  ]);
  seedCensus(db, day(2026, 11, 24), [
    [WS_A, "issues", 12, 2000],
    [WS_A, "bodies", 6, 2000],
    [WS_B, "bodies", 5, 4000],
  ]);
}

/** An invoice whose billed totals equal the seeded attribution (every factor is exactly 1). */
export function invoice(overrides: Record<string, unknown> = {}) {
  return {
    deployment: DEPLOYMENT,
    billing_month: MONTH,
    invoice_id: "in_nov_001",
    billed_calls: 1000,
    billed_db_io_bytes: 6_000_000,
    billed_db_storage_bytes: 7000,
    billed_file_storage_bytes: 0,
    billed_egress_bytes: 1500,
    billed_action_gb_seconds: 1.5,
    billed_total_usd: 10,
    ...overrides,
  };
}
