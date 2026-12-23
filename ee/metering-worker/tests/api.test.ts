import { beforeEach, describe, expect, test, vi } from "vitest";
import { createWorker } from "../src/app";
import { DEPLOYMENT, NOW, rows, WS_A, WS_B } from "./helpers/fixtures";
import {
  day,
  invoice,
  MONTH,
  seedDaily,
  seedNovember,
  seedNovemberCensus,
} from "./helpers/reconcileFixtures";
import { createMockR2 } from "./helpers/memoryR2";
import { createMockD1, type MockD1 } from "./helpers/sqliteD1";

const OPERATOR = "op_".padEnd(40, "o");
const READER = "rd_".padEnd(40, "r");
const DAY_MS = 86_400_000;

let db: MockD1;
let env: never;
let now = NOW;

const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
const worker = () =>
  createWorker({
    readSecrets: () => JSON.stringify({ [DEPLOYMENT]: "whsec_x" }),
    readApiTokens: () => ({ operator: OPERATOR, usageRead: READER }),
    now: () => now,
  });

beforeEach(async () => {
  db = await createMockD1();
  env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
  now = NOW;
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

type Reply = { status: number; headers: Headers; body: any };
async function call(
  method: string,
  path: string,
  options: { token?: string | null; body?: unknown; raw?: string } = {},
): Promise<Reply> {
  const headers: Record<string, string> = {};
  const token = options.token === undefined ? OPERATOR : options.token;
  if (token !== null) headers.authorization = `Bearer ${token}`;
  const response = await worker().fetch(
    new Request(`https://m.test${path}`, {
      method,
      headers,
      ...(method !== "GET" && (options.body !== undefined || options.raw !== undefined)
        ? { body: options.raw ?? JSON.stringify(options.body) }
        : {}),
    }),
    env,
    ctx,
  );
  const text = await response.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, headers: response.headers, body };
}

describe("authentication on /v1", () => {
  const routes: [string, string][] = [
    ["GET", `/v1/workspaces/${WS_A}/usage`],
    ["GET", "/v1/operator/summary"],
    ["POST", "/v1/invoices"],
    ["POST", "/v1/census"],
  ];

  test.each(routes)("%s %s answers 401 without a valid token", async (method, path) => {
    for (const token of [null, "wrong-token"]) {
      const reply = await call(method, path, { token, body: {} });
      expect(reply.status).toBe(401);
      expect(reply.headers.get("www-authenticate")).toMatch(/^Bearer/);
      expect(JSON.stringify(reply.body)).not.toContain(OPERATOR);
    }
  });

  test("the read token reaches the workspace usage and nothing else", async () => {
    expect((await call("GET", `/v1/workspaces/${WS_A}/usage`, { token: READER })).status).toBe(200);
    for (const [method, path] of routes.slice(1)) {
      expect((await call(method, path, { token: READER, body: {} })).status).toBe(403);
    }
  });

  test("the operator token reaches every route", async () => {
    expect((await call("GET", `/v1/workspaces/${WS_A}/usage`)).status).toBe(200);
    expect((await call("GET", "/v1/operator/summary")).status).toBe(200);
  });

  test("a broken token configuration answers 500 without a leak", async () => {
    const broken = createWorker({
      readSecrets: () => "{}",
      readApiTokens: () => ({ operator: "short", usageRead: "short" }),
      now: () => now,
    });
    const response = await broken.fetch(
      new Request("https://m.test/v1/operator/summary", {
        headers: { authorization: "Bearer short" },
      }),
      env,
      ctx,
    );
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("short");
  });

  test("unknown /v1 routes answer 404 and wrong methods 405", async () => {
    expect((await call("GET", "/v1/nope")).status).toBe(404);
    expect((await call("POST", `/v1/workspaces/${WS_A}/usage`, { body: {} })).status).toBe(405);
    expect((await call("GET", "/v1/invoices")).status).toBe(405);
  });
});

describe("POST /v1/invoices (AC18, AC19)", () => {
  beforeEach(() => {
    seedNovember(db);
    seedNovemberCensus(db);
  });

  test("reconciles a closed month: 201 on the first import, 200 on a repeat", async () => {
    const first = await call("POST", "/v1/invoices", { body: invoice({ billed_calls: 2000 }) });
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({
      outcome: "reconciled",
      invoice_id: "in_nov_001",
      status: "final",
      drift: [expect.objectContaining({ event: "DRIFT_ALERT", resource: "calls" })],
    });
    const second = await call("POST", "/v1/invoices", { body: invoice({ billed_calls: 2000 }) });
    expect(second.status).toBe(200);
    expect(second.body.outcome).toBe("already_reconciled");
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(1);
  });

  test("dry_run=1 returns the result and writes nothing", async () => {
    const reply = await call("POST", "/v1/invoices?dry_run=1", { body: invoice() });
    expect(reply.status).toBe(200);
    expect(reply.body.outcome).toBe("dry_run");
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toEqual([]);
  });

  test.each(["1", "true"])("dry_run=%s returns dry_run and writes nothing", async (value) => {
    const reply = await call("POST", `/v1/invoices?dry_run=${value}`, { body: invoice() });
    expect(reply.status).toBe(200);
    expect(reply.body.outcome).toBe("dry_run");
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toEqual([]);
  });

  test.each(["0", "false"])("dry_run=%s reconciles and writes one row", async (value) => {
    const reply = await call("POST", `/v1/invoices?dry_run=${value}`, { body: invoice() });
    expect(reply.status).toBe(201);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toHaveLength(1);
  });

  test.each([
    "?dry-run=1",
    "?dryRun=1",
    "?dry_run=yes",
    "?dry_run=TRUE",
    "?dry_run=",
    "?dry_run=on",
    "?dry_run=2",
    "?dry_run=1&dry_run=0",
  ])("rejects %s with 400 and writes nothing", async (query) => {
    const reply = await call("POST", `/v1/invoices${query}`, { body: invoice() });
    expect(reply.status).toBe(400);
    expect(rows(db, "SELECT 1 FROM invoice_reconciliations")).toEqual([]);
  });

  test("validates the query before reading the body", async () => {
    const reply = await call("POST", "/v1/invoices?dry_run=bogus", { raw: "{oops" });
    expect(reply.status).toBe(400);
    expect(reply.body).toMatchObject({ error: "invalid_dry_run" });
  });

  test.each([
    ["an invalid invoice", invoice({ billing_month: "nope" }), 422, "invalid_invoice"],
    ["an open month", invoice({ billing_month: "2026-12" }), 409, "month_not_closed"],
  ])("answers %s with %i", async (_label, body, status, code) => {
    const reply = await call("POST", "/v1/invoices", { body });
    expect(reply.status).toBe(status);
    expect(reply.body).toMatchObject({ error: code });
  });

  test("a conflicting repeat answers 409", async () => {
    await call("POST", "/v1/invoices", { body: invoice() });
    const reply = await call("POST", "/v1/invoices", { body: invoice({ billed_calls: 1 }) });
    expect(reply.status).toBe(409);
    expect(reply.body.error).toBe("invoice_conflict");
  });

  test("a body that is not JSON answers 400 and an oversized body 413", async () => {
    expect((await call("POST", "/v1/invoices", { raw: "{oops" })).status).toBe(400);
    const big = JSON.stringify({ pad: "x".repeat(300_000) });
    expect((await call("POST", "/v1/invoices", { raw: big })).status).toBe(413);
  });
});

describe("POST /v1/census (AC18 input)", () => {
  const body = (overrides: Record<string, unknown> = {}) => ({
    deployment: DEPLOYMENT,
    snapshot_at: day(2026, 12, 1),
    tables: {
      issues: [{ workspace_id: WS_A, rows: 10, bytes: 5000 }],
      bodies: [
        { workspace_id: WS_A, rows: 4, bytes: 2000 },
        { workspace_id: WS_B, rows: 1, bytes: 300 },
      ],
    },
    ...overrides,
  });

  test("stores one row per workspace and table", async () => {
    const reply = await call("POST", "/v1/census", { body: body() });
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ rows: 3, snapshot_at: day(2026, 12, 1) });
    expect(
      rows(
        db,
        "SELECT workspace_id, table_name, row_count, approx_bytes FROM storage_census_snapshots ORDER BY 1, 2",
      ),
    ).toEqual([
      { workspace_id: WS_A, table_name: "bodies", row_count: 4, approx_bytes: 2000 },
      { workspace_id: WS_A, table_name: "issues", row_count: 10, approx_bytes: 5000 },
      { workspace_id: WS_B, table_name: "bodies", row_count: 1, approx_bytes: 300 },
    ]);
  });

  test("posting the same snapshot again replaces it instead of doubling it", async () => {
    await call("POST", "/v1/census", { body: body() });
    await call("POST", "/v1/census", {
      body: body({ tables: { issues: [{ workspace_id: WS_A, rows: 11, bytes: 5500 }] } }),
    });
    expect(
      rows(db, "SELECT row_count FROM storage_census_snapshots WHERE table_name = 'issues'"),
    ).toEqual([{ row_count: 11 }]);
  });

  test("defaults the snapshot time to now", async () => {
    const reply = await call("POST", "/v1/census", { body: body({ snapshot_at: undefined }) });
    expect(reply.body.snapshot_at).toBe(NOW);
  });

  test("a census it stored feeds the next reconciliation", async () => {
    seedNovember(db);
    await call("POST", "/v1/census", {
      body: body({
        snapshot_at: day(2026, 11, 15),
        tables: { bodies: [{ workspace_id: WS_A, rows: 1, bytes: 7000 }] },
      }),
    });
    const reply = await call("POST", "/v1/invoices", {
      body: invoice({ billed_db_storage_bytes: 7000 }),
    });
    expect(reply.body.attributed.db_storage_bytes).toBe(7000);
    expect(reply.body.census_snapshots).toBe(1);
  });

  test.each([
    ["an unknown table", { tables: { agentKeys: [{ workspace_id: WS_A, rows: 1, bytes: 1 }] } }],
    [
      "a non-uuid workspace",
      { tables: { issues: [{ workspace_id: "x'; DROP", rows: 1, bytes: 1 }] } },
    ],
    ["a negative count", { tables: { issues: [{ workspace_id: WS_A, rows: -1, bytes: 1 }] } }],
    ["a fractional count", { tables: { issues: [{ workspace_id: WS_A, rows: 1.5, bytes: 1 }] } }],
    ["a future snapshot", { snapshot_at: NOW + 3 * DAY_MS }],
    ["a missing deployment", { deployment: "" }],
    ["no tables", { tables: {} }],
  ])("rejects %s with 422 and stores nothing", async (_label, patch) => {
    const reply = await call("POST", "/v1/census", { body: body(patch) });
    expect(reply.status).toBe(422);
    expect(rows(db, "SELECT 1 FROM storage_census_snapshots")).toEqual([]);
  });

  test("more rows than one request may carry are refused", async () => {
    const many = Array.from({ length: 5001 }, (_, i) => ({
      workspace_id: `0197a1c2-0000-7000-8000-${String(i).padStart(12, "0")}`,
      rows: 1,
      bytes: 1,
    }));
    const reply = await call("POST", "/v1/census", { body: body({ tables: { issues: many } }) });
    expect(reply.status).toBe(422);
  });
});

describe("GET /v1/workspaces/:wsId/usage (AC20)", () => {
  test("separates the estimate from the reconciled series", async () => {
    seedNovember(db);
    seedNovemberCensus(db);
    seedDaily(db, {
      day: day(2026, 12, 15),
      ws: WS_A,
      act: "agent",
      op: "write",
      calls: 7,
      dbRead: 70,
      dbWrite: 30,
      egress: 5,
    });
    await call("POST", "/v1/invoices", { body: invoice() });

    const reply = await call("GET", `/v1/workspaces/${WS_A}/usage?from=2026-12-10&to=2026-12-16`, {
      token: READER,
    });
    expect(reply.status).toBe(200);
    expect(reply.body.workspace_id).toBe(WS_A);

    expect(reply.body.estimated.label).toBe("Estimated usage (live telemetry)");
    // The window is Dec 10 to Dec 16: only workspace A's Dec 15 row and the Dec 1 row stay out.
    expect(reply.body.estimated.series).toEqual([
      expect.objectContaining({
        day: "2026-12-15",
        actor_type: "agent",
        op_class: "write",
        calls: 7,
        db_read_bytes: 70,
        db_write_bytes: 30,
        egress_bytes: 5,
      }),
    ]);

    expect(reply.body.reconciled.label).toBe("Reconciled monthly usage (final)");
    const series = reply.body.reconciled.series as Record<string, unknown>[];
    expect(series.length).toBeGreaterThan(0);
    for (const row of series) {
      expect(row).toMatchObject({
        billing_month: MONTH,
        invoice_id: "in_nov_001",
        status: "final",
      });
    }
    expect(series.reduce((a, r) => a + Number(r.calls), 0)).toBeCloseTo(800);
  });

  test("never returns another workspace's data or the internal cost", async () => {
    seedNovember(db);
    seedNovemberCensus(db);
    await call("POST", "/v1/invoices", { body: invoice({ billed_total_usd: 123.45 }) });
    const reply = await call("GET", `/v1/workspaces/${WS_B}/usage?from=2026-11-01&to=2026-11-30`, {
      token: READER,
    });
    const text = JSON.stringify(reply.body);
    expect(text).not.toContain(WS_A);
    expect(text).not.toContain("cogs");
    expect(text).not.toContain("123.45");
    expect(reply.body.estimated.series).toEqual([
      expect.objectContaining({ day: "2026-11-05", calls: 100 }),
    ]);
  });

  test("honors from, to and months, and refuses bad ones", async () => {
    seedNovember(db);
    const ranged = await call("GET", `/v1/workspaces/${WS_A}/usage?from=2026-11-19&to=2026-11-20`);
    expect(ranged.body.estimated.series).toEqual([
      expect.objectContaining({ day: "2026-11-20", actor_type: "agent" }),
    ]);
    for (const query of [
      "from=nope",
      "from=2026-11-20&to=2026-11-01",
      "from=2026-01-01&to=2026-12-01",
      "months=0",
      "months=25",
      "months=abc",
    ]) {
      expect((await call("GET", `/v1/workspaces/${WS_A}/usage?${query}`)).status).toBe(400);
    }
  });

  test("a malformed workspace id answers 400, even with broken percent-encoding", async () => {
    expect((await call("GET", "/v1/workspaces/not-a-uuid/usage")).status).toBe(400);
    expect((await call("GET", "/v1/workspaces/%ZZ/usage")).status).toBe(400);
  });

  test("months counts closed months back from the current one, which is never reconciled", async () => {
    seedNovember(db);
    seedNovemberCensus(db);
    await call("POST", "/v1/invoices", { body: invoice() });
    // NOW is 2026-12-16: one month back is November, the month just closed.
    const one = await call("GET", `/v1/workspaces/${WS_A}/usage?months=1`);
    expect(one.status).toBe(200);
    expect((one.body.reconciled.series as { billing_month: string }[]).length).toBeGreaterThan(0);
    expect(
      (one.body.reconciled.series as { billing_month: string }[]).every(
        (r) => r.billing_month === "2026-11",
      ),
    ).toBe(true);
  });

  test("a later invoice for the same month supersedes the earlier one on reads", async () => {
    seedNovember(db);
    seedNovemberCensus(db);
    await call("POST", "/v1/invoices", { body: invoice() });
    now = NOW + 1000;
    await call("POST", "/v1/invoices", {
      body: invoice({ invoice_id: "in_nov_002", billed_calls: 2000 }),
    });
    const reply = await call("GET", `/v1/workspaces/${WS_A}/usage`);
    const ids = new Set(
      (reply.body.reconciled.series as { invoice_id: string }[]).map((r) => r.invoice_id),
    );
    expect([...ids]).toEqual(["in_nov_002"]);
  });

  test("a workspace with nothing answers empty series", async () => {
    const reply = await call("GET", `/v1/workspaces/${WS_B}/usage`);
    expect(reply.body.estimated.series).toEqual([]);
    expect(reply.body.reconciled.series).toEqual([]);
  });
});

describe("GET /v1/operator/summary (AC20)", () => {
  /** One heavy workspace and a light one, so COGS lands on both sides of $50 and $100. */
  async function reconcileWith(totalUsd: number, heavyShare = 0.9) {
    const heavy = 1_000_000 * heavyShare;
    const light = 1_000_000 - heavy;
    seedDaily(db, { day: day(2026, 11, 5), ws: WS_A, act: "member", op: "read", calls: heavy });
    seedDaily(db, { day: day(2026, 11, 5), ws: WS_B, act: "agent", op: "write", calls: light });
    await call("POST", "/v1/invoices", {
      body: invoice({
        billed_calls: 1_000_000,
        billed_db_io_bytes: 0,
        billed_db_storage_bytes: 0,
        billed_egress_bytes: 0,
        billed_action_gb_seconds: 0,
        billed_total_usd: totalUsd,
      }),
    });
  }
  const summary = (query = "") => call("GET", `/v1/operator/summary${query}`);
  const byWs = (body: any, id: string) => body.workspaces.find((w: any) => w.workspace_id === id);

  test("reports per-workspace COGS that add back to the invoice", async () => {
    await reconcileWith(200);
    const { status, body } = await summary();
    expect(status).toBe(200);
    expect(body.month).toBe(MONTH);
    expect(body.total_cogs_usd).toBeCloseTo(200);
    expect(byWs(body, WS_A).cogs_usd).toBeCloseTo(180);
    expect(byWs(body, WS_B).cogs_usd).toBeCloseTo(20);
    expect(body.workspaces[0].workspace_id).toBe(WS_A);
    expect(body.thresholds).toEqual({ investigate_usd: 50, prioritize_usd: 100 });
  });

  test("flags investigate above $50 and prioritize above $100, never at the boundary", async () => {
    await reconcileWith(100, 0.5); // A: 50, B: 50: both exactly on the investigate line
    let body = (await summary()).body;
    expect(byWs(body, WS_A).isolation).toBeNull();
    expect(byWs(body, WS_B).isolation).toBeNull();

    db = await createMockD1();
    env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
    await reconcileWith(300, 0.5); // 150 each: prioritize
    body = (await summary()).body;
    expect(byWs(body, WS_A).isolation).toBe("prioritize");

    db = await createMockD1();
    env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
    await reconcileWith(160, 0.5); // 80 each: investigate
    body = (await summary()).body;
    expect(byWs(body, WS_A).isolation).toBe("investigate");
    expect(byWs(body, WS_B).isolation).toBe("investigate");

    db = await createMockD1();
    env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
    await reconcileWith(200.02, 0.5); // 100.01 each: prioritize just over the line
    expect(byWs((await summary()).body, WS_A).isolation).toBe("prioritize");

    db = await createMockD1();
    env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
    await reconcileWith(200, 0.5); // exactly 100 each: investigate, not prioritize
    expect(byWs((await summary()).body, WS_A).isolation).toBe("investigate");
  });

  test("estimates gross margin from an assumed workspace price and never flags overhead", async () => {
    seedDaily(db, { day: day(2026, 11, 5), ws: WS_A, act: "member", op: "read", calls: 800 });
    seedDaily(db, {
      day: day(2026, 11, 6),
      ws: "__unattributed__",
      act: "unknown",
      op: "unknown",
      calls: 200,
    });
    await call("POST", "/v1/invoices", {
      body: invoice({
        billed_calls: 1000,
        billed_db_io_bytes: 0,
        billed_db_storage_bytes: 0,
        billed_egress_bytes: 0,
        billed_action_gb_seconds: 0,
        billed_total_usd: 500,
      }),
    });
    const { body } = await summary(`?workspace_price_usd=1000`);
    const a = byWs(body, WS_A);
    expect(a.cogs_usd).toBeCloseTo(400);
    expect(a.estimated_margin_usd).toBeCloseTo(600);
    expect(a.estimated_gross_margin).toBeCloseTo(0.6);
    expect(a.isolation).toBe("prioritize");
    expect(body.unattributed_cogs_usd).toBeCloseTo(100);
    expect(body.workspaces.map((w: any) => w.workspace_id)).not.toContain("__unattributed__");

    const noPrice = (await summary()).body;
    expect(byWs(noPrice, WS_A).estimated_gross_margin).toBeNull();
    expect(noPrice.workspace_price_usd).toBeNull();
  });

  test("lists each invoice's factors and drift alerts", async () => {
    seedNovember(db);
    seedNovemberCensus(db);
    await call("POST", "/v1/invoices", { body: invoice({ billed_calls: 2000 }) });
    const { body } = await summary(`?month=${MONTH}`);
    expect(body.invoices).toEqual([
      expect.objectContaining({
        deployment: DEPLOYMENT,
        invoice_id: "in_nov_001",
        factors: expect.objectContaining({ calls: 2 }),
        drift: [expect.objectContaining({ resource: "calls" })],
      }),
    ]);
  });

  test("defaults to the latest reconciled month and answers empty when there is none", async () => {
    const empty = (await summary()).body;
    expect(empty).toMatchObject({ month: null, workspaces: [], invoices: [], total_cogs_usd: 0 });
    await reconcileWith(10);
    expect((await summary()).body.month).toBe(MONTH);
    expect((await summary("?month=2026-10")).body.workspaces).toEqual([]);
  });

  test("refuses a bad month or price", async () => {
    for (const query of [
      "?month=2026-13",
      "?workspace_price_usd=0",
      "?workspace_price_usd=abc",
      "?workspace_price_usd=-5",
    ]) {
      expect((await summary(query)).status).toBe(400);
    }
  });
});

describe("the default usage window", () => {
  test("covers the 31 days up to today", async () => {
    seedDaily(db, { day: day(2026, 11, 16), ws: WS_A, act: "member", op: "read", calls: 1 });
    seedDaily(db, { day: day(2026, 11, 15), ws: WS_A, act: "member", op: "read", calls: 1 });
    const reply = await call("GET", `/v1/workspaces/${WS_A}/usage`);
    expect(reply.body.estimated).toMatchObject({ from: "2026-11-16", to: "2026-12-16" });
    expect(reply.body.estimated.series.map((r: { day: string }) => r.day)).toEqual(["2026-11-16"]);
  });
});
