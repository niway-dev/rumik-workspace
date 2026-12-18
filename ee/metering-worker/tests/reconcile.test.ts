import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { reconcileMonthlyInvoice, ReconcileError } from "../src/reconcile";
import { DEPLOYMENT, NOW, rows, WS_A, WS_B } from "./helpers/fixtures";
import {
  invoice,
  MONTH,
  seedDaily,
  seedNovember,
  seedNovemberCensus,
} from "./helpers/reconcileFixtures";
import { createMockD1, type MockD1 } from "./helpers/sqliteD1";

let db: MockD1;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(async () => {
  db = await createMockD1();
  seedNovember(db);
  seedNovemberCensus(db);
  warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

const reconcile = (input: unknown, options: { dryRun?: boolean; now?: number } = {}) =>
  reconcileMonthlyInvoice(db, input, { now: options.now ?? NOW, dryRun: options.dryRun ?? false });

type Monthly = Record<string, number | string>;
const monthly = () =>
  rows<Monthly>(
    db,
    "SELECT * FROM usage_reconciled_monthly ORDER BY workspace_id, actor_type, op_class",
  );
const sum = (list: Monthly[], key: string) => list.reduce((a, r) => a + Number(r[key]), 0);

describe("reconcileMonthlyInvoice (AC18)", () => {
  test("writes final rows linked to the invoice id that add up to every billed resource", async () => {
    const result = await reconcile(invoice({ billed_calls: 2000, billed_egress_bytes: 3000 }));
    expect(result.outcome).toBe("reconciled");

    const all = monthly();
    expect(all.length).toBeGreaterThan(0);
    for (const row of all) {
      expect(row.status).toBe("final");
      expect(row.invoice_id).toBe("in_nov_001");
      expect(row.billing_month).toBe(MONTH);
      expect(row.deployment).toBe(DEPLOYMENT);
      expect(row.reconciled_at).toBe(NOW);
    }
    expect(sum(all, "calls")).toBeCloseTo(2000);
    expect(sum(all, "db_io_bytes")).toBeCloseTo(6_000_000);
    expect(sum(all, "db_storage_bytes")).toBeCloseTo(7000);
    expect(sum(all, "egress_bytes")).toBeCloseTo(3000);
    expect(sum(all, "action_gb_seconds")).toBeCloseTo(1.5);

    // Calls were scaled by billed / attributed = 2: workspace A's member reads 600 -> 1200.
    const aRead = all.find((r) => r.workspace_id === WS_A && r.actor_type === "member");
    expect(aRead?.calls).toBeCloseTo(1200);
  });

  test("keeps the human and agent split of a workspace and the unattributed overhead", async () => {
    await reconcile(invoice());
    const all = monthly();
    const keys = all
      .filter((r) => Number(r.calls) > 0)
      .map((r) => `${r.workspace_id}|${r.actor_type}|${r.op_class}`)
      .sort();
    expect(keys).toEqual(
      [
        `${WS_A}|agent|write`,
        `${WS_A}|member|read`,
        `${WS_B}|member|read`,
        `__unattributed__|unknown|unknown`,
      ].sort(),
    );
  });

  test("allocates resting storage from the average of the month's census snapshots", async () => {
    await reconcile(invoice({ billed_db_storage_bytes: 14_000 }));
    const storage = monthly().filter((r) => r.op_class === "storage");
    const a = storage.find((r) => r.workspace_id === WS_A);
    const b = storage.find((r) => r.workspace_id === WS_B);
    // Averages 3000 and 4000 (attributed 7000), billed 14000: factor 2.
    expect(a).toMatchObject({ actor_type: "all" });
    expect(Number(a?.db_storage_bytes)).toBeCloseTo(6000);
    expect(Number(b?.db_storage_bytes)).toBeCloseTo(8000);
  });

  test("records billed, attributed and factor per resource on the invoice row", async () => {
    await reconcile(invoice({ billed_calls: 1050 }));
    const [row] = rows<Record<string, number | string | null>>(
      db,
      "SELECT * FROM invoice_reconciliations",
    );
    expect(row).toMatchObject({
      deployment: DEPLOYMENT,
      billing_month: MONTH,
      invoice_id: "in_nov_001",
      status: "final",
      billed_calls: 1050,
      attributed_calls: 1000,
      attributed_db_io_bytes: 6_000_000,
      attributed_db_storage_bytes: 7000,
      attributed_egress_bytes: 1500,
      census_snapshots: 2,
    });
    expect(Number(row?.factor_calls)).toBeCloseTo(1.05);
    expect(Number(row?.factor_db_io_bytes)).toBeCloseTo(1);
  });

  test("spreads the invoice total over workspaces as COGS that add back to the invoice", async () => {
    await reconcile(invoice({ billed_total_usd: 42.5 }));
    expect(sum(monthly(), "cogs_usd")).toBeCloseTo(42.5, 6);
  });

  test("ignores usage outside the billing month and on other deployments", async () => {
    await reconcile(invoice({ billed_calls: 1000 }));
    const [row] = rows<{ attributed_calls: number }>(
      db,
      "SELECT attributed_calls FROM invoice_reconciliations",
    );
    expect(row?.attributed_calls).toBe(1000);
  });

  test("with no census snapshot in the month the storage lands on __unattributed__", async () => {
    const empty = await createMockD1();
    seedNovember(empty);
    const result = await reconcileMonthlyInvoice(empty, invoice(), { now: NOW, dryRun: false });
    expect(result.drift.map((d) => d.resource)).toContain("db_storage_bytes");
    const storage = rows<Monthly>(
      empty,
      "SELECT * FROM usage_reconciled_monthly WHERE op_class = 'storage'",
    );
    expect(storage).toHaveLength(1);
    expect(storage[0]).toMatchObject({ workspace_id: "__unattributed__" });
    expect(Number(storage[0]?.db_storage_bytes)).toBe(7000);
  });
});

describe("drift alerting and idempotency (AC19)", () => {
  const alerts = () =>
    (warn.mock.calls as unknown[][])
      .map((call) => String(call[0]))
      .filter((line) => line.includes("DRIFT_ALERT"))
      .map((line) => JSON.parse(line) as Record<string, unknown>);

  test("no alert when every factor is exactly 1", async () => {
    const result = await reconcile(invoice());
    expect(result.drift).toEqual([]);
    expect(alerts()).toEqual([]);
  });

  test("exactly 10% apart is not drift, just over 10% is (both directions)", async () => {
    expect((await reconcile(invoice({ billed_calls: 1100 }))).drift).toEqual([]);

    db = await createMockD1();
    seedNovember(db);
    seedNovemberCensus(db);
    const over = await reconcile(invoice({ billed_calls: 1101 }));
    expect(over.drift.map((d) => d.resource)).toEqual(["calls"]);

    db = await createMockD1();
    seedNovember(db);
    seedNovemberCensus(db);
    const under = await reconcile(invoice({ billed_db_io_bytes: 5_340_000 }));
    expect(under.drift.map((d) => d.resource)).toEqual(["db_io_bytes"]);
  });

  test("emits one structured DRIFT_ALERT line per drifting resource and stores it", async () => {
    await reconcile(invoice({ billed_calls: 2000, billed_egress_bytes: 3000 }));
    const lines = alerts();
    expect(lines.map((l) => l.resource).sort()).toEqual(["calls", "egress_bytes"]);
    expect(lines[0]).toMatchObject({
      event: "DRIFT_ALERT",
      deployment: DEPLOYMENT,
      billing_month: MONTH,
      invoice_id: "in_nov_001",
      threshold: 0.1,
    });
    const calls = lines.find((l) => l.resource === "calls");
    expect(calls).toMatchObject({ billed: 2000, attributed: 1000, factor: 2 });
    const [stored] = rows<{ drift_json: string }>(
      db,
      "SELECT drift_json FROM invoice_reconciliations",
    );
    expect(JSON.parse(stored!.drift_json)).toHaveLength(2);
  });

  test("billed usage nothing explains is drift with a null factor", async () => {
    const result = await reconcile(invoice({ billed_file_storage_bytes: 5_000 }));
    expect(result.drift).toEqual([
      expect.objectContaining({
        resource: "file_storage_bytes",
        factor: null,
        billed: 5000,
        attributed: 0,
      }),
    ]);
  });

  test("a repeated import is idempotent: same rows, no second alert", async () => {
    const input = invoice({ billed_calls: 2000 });
    await reconcile(input);
    const before = monthly();
    const alertCount = alerts().length;

    const again = await reconcile(input, { now: NOW + 86_400_000 });
    expect(again.outcome).toBe("already_reconciled");
    expect(monthly()).toEqual(before);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(1);
    expect(alerts()).toHaveLength(alertCount);
  });

  test("the same invoice id with different billed numbers is a conflict, not an overwrite", async () => {
    await reconcile(invoice());
    await expect(reconcile(invoice({ billed_calls: 5 }))).rejects.toMatchObject({
      code: "invoice_conflict",
    });
    expect(sum(monthly(), "calls")).toBeCloseTo(1000);
  });

  test("a corrected invoice (new invoice id) adds a second set of rows and keeps the first", async () => {
    await reconcile(invoice());
    await reconcile(invoice({ invoice_id: "in_nov_002", billed_calls: 1000 }));
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(2);
  });

  test("a dry run computes the result and writes and logs nothing", async () => {
    const result = await reconcile(invoice({ billed_calls: 2000 }), { dryRun: true });
    expect(result.outcome).toBe("dry_run");
    expect(result.drift.map((d) => d.resource)).toEqual(["calls"]);
    expect(monthly()).toEqual([]);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toEqual([]);
    expect(alerts()).toEqual([]);
  });
});

describe("reconciled records are immutable (AC18)", () => {
  test("neither table accepts an UPDATE or a DELETE", async () => {
    await reconcile(invoice());
    for (const table of ["usage_reconciled_monthly", "invoice_reconciliations"]) {
      expect(() => db.query(`UPDATE ${table} SET status = 'final'`)).toThrow(/immutable/);
      expect(() => db.query(`DELETE FROM ${table}`)).toThrow(/immutable/);
    }
    expect(monthly().length).toBeGreaterThan(0);
  });

  test("a status other than 'final' is refused by the schema", () => {
    expect(() =>
      db.query(
        `INSERT INTO usage_reconciled_monthly (deployment, billing_month, invoice_id, workspace_id, actor_type, op_class, status, reconciled_at)
         VALUES ('d', '2026-11', 'i', 'w', 'a', 'o', 'draft', 0)`,
      ),
    ).toThrow();
  });
});

describe("input validation", () => {
  test.each([
    ["a malformed month", { billing_month: "2026-13" }],
    ["a non-string month", { billing_month: 202611 }],
    ["a blank invoice id", { invoice_id: " " }],
    ["an invoice id with odd characters", { invoice_id: "in 1;DROP" }],
    ["a missing deployment", { deployment: "" }],
    ["a negative quantity", { billed_calls: -1 }],
    ["a NaN quantity", { billed_egress_bytes: Number.NaN }],
    ["a string quantity", { billed_calls: "1000" }],
    ["a negative total", { billed_total_usd: -0.01 }],
  ])("rejects %s", async (_label, patch) => {
    await expect(reconcile(invoice(patch))).rejects.toMatchObject({ code: "invalid_invoice" });
    expect(monthly()).toEqual([]);
  });

  test("rejects a body that is not an object", async () => {
    await expect(reconcile(null)).rejects.toBeInstanceOf(ReconcileError);
    await expect(reconcile([])).rejects.toBeInstanceOf(ReconcileError);
  });

  test("a month that has not ended cannot be reconciled", async () => {
    await expect(reconcile(invoice({ billing_month: "2026-12" }))).rejects.toMatchObject({
      code: "month_not_closed",
    });
    // The first instant after the month is fine.
    await expect(
      reconcile(invoice({ billing_month: "2026-12" }), { now: Date.UTC(2027, 0, 1) }),
    ).resolves.toMatchObject({ outcome: "reconciled" });
  });

  test("a failed write leaves nothing behind (one transaction)", async () => {
    db.failNextBatch(new Error("D1_ERROR: boom"));
    await expect(reconcile(invoice())).rejects.toThrow(/boom/);
    expect(monthly()).toEqual([]);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toEqual([]);
    // And the retry succeeds.
    await expect(reconcile(invoice())).resolves.toMatchObject({ outcome: "reconciled" });
  });

  test("a concurrent import of the same invoice resolves to already_reconciled", async () => {
    // The second writer finds the invoice row already there when its batch fails on the primary key.
    const [a, b] = await Promise.all([reconcile(invoice()), reconcile(invoice())]);
    expect([a.outcome, b.outcome].sort()).toEqual(["already_reconciled", "reconciled"]);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(1);
  });

  test("a concurrent import with different billed numbers is a conflict, not a raw database error", async () => {
    const results = await Promise.allSettled([
      reconcile(invoice()),
      reconcile(invoice({ billed_calls: 5 })),
    ]);
    const rejected = results.filter((r) => r.status === "rejected") as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toMatchObject({ code: "invoice_conflict" });
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(1);
  });

  test("warns when more than 10% of the telemetry sits on __unattributed__, even though the factor stays 1", async () => {
    seedDaily(db, {
      day: Date.UTC(2026, 10, 12),
      ws: "__unattributed__",
      act: "unknown",
      op: "unknown",
      calls: 600,
    });
    const result = await reconcile(invoice({ billed_calls: 1600 }));
    expect(result.factors.calls).toBe(1);
    const lines = (warn.mock.calls as unknown[][]).map(
      (call) => JSON.parse(String(call[0])) as Record<string, unknown>,
    );
    expect(
      lines.find((l) => l.event === "UNATTRIBUTED_ALERT" && l.resource === "calls"),
    ).toMatchObject({
      unattributed: 700,
      attributed: 1600,
      share: 0.4375,
    });
    expect(result.drift.map((d) => d.resource)).not.toContain("calls");
  });
});
