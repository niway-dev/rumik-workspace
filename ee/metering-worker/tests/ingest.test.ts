import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { describe, expect, test } from "vitest";
import { flushPending } from "../src/cron";
import { signBody } from "../src/signature";
import {
  createWorld,
  DAY,
  DEPLOYMENT,
  functionExecution,
  HOUR_13,
  meterConsole,
  NOW,
  rows,
  SECRET,
  WS_A,
  WS_B,
  type TestWorld,
} from "./helpers/fixtures";

type Bucket = Record<string, number | string>;
const hourly = (world: TestWorld) =>
  rows<Bucket>(
    world.db,
    "SELECT * FROM usage_buckets_hourly ORDER BY bucket_hour, workspace_id, actor_type, op_class",
  );
const daily = (world: TestWorld) =>
  rows<Bucket>(
    world.db,
    "SELECT * FROM usage_buckets_daily ORDER BY bucket_day, workspace_id, actor_type, op_class",
  );
const count = (world: TestWorld, table: string) =>
  rows<{ n: number }>(world.db, `SELECT count(*) AS n FROM ${table}`)[0]?.n;

describe("authentication (AC11)", () => {
  test("rejects a missing, malformed or wrong signature with 401 and writes nothing", async () => {
    const world = await createWorld();
    const body = JSON.stringify([functionExecution("r1")]);
    const attempts: Array<Record<string, string>> = [
      {},
      { "x-webhook-signature": "sha256=nothex" },
      { "x-webhook-signature": `sha256=${"0".repeat(64)}` },
    ];
    for (const headers of attempts) {
      expect((await world.postRaw(body, headers)).status).toBe(401);
    }
    expect((await world.post([functionExecution("r1")], { secret: "wrong" })).status).toBe(401);
    await world.flush();
    expect(world.db.log).toEqual([]);
    expect(world.r2.objects.size).toBe(0);
  });

  test("a deployment's secret fixes the deployment the batch is billed to", async () => {
    const world = await createWorld({ [DEPLOYMENT]: "s-a", "other-dep": "s-b" });
    const events = [
      functionExecution("r1", { convex: { deployment_name: "other-dep" } }),
      meterConsole("r1"),
    ];
    expect((await world.post(events, { secret: "s-a" })).status).toBe(200);
    expect(hourly(world).map((r) => r.deployment)).toEqual([DEPLOYMENT]);
  });
});

describe("idempotency (AC11)", () => {
  test("a retried batch is acknowledged but never counted twice", async () => {
    const world = await createWorld();
    const events = [functionExecution("r1"), meterConsole("r1")];
    const first = await world.post(events);
    const second = await world.post(events);
    expect(first.status).toBe(200);
    expect(await first.json()).toMatchObject({ status: "ok" });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ status: "duplicate" });
    await world.flush();
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });
    expect(count(world, "ingested_batches")).toBe(1);
    expect(world.r2.objects.size).toBe(1);
  });

  test("the batch hash is the SHA-256 of the raw body as sent", async () => {
    const world = await createWorld();
    const body = JSON.stringify([functionExecution("r1"), meterConsole("r1")]);
    await world.post(body);
    expect(rows(world.db, "SELECT batch_hash FROM ingested_batches")).toEqual([
      { batch_hash: createHash("sha256").update(body).digest("hex") },
    ]);
  });

  test("a failed write leaves no trace, so Convex's retry is counted exactly once", async () => {
    const world = await createWorld();
    const events = [functionExecution("r1"), meterConsole("r1")];
    world.db.failNextBatch(new Error("D1 unavailable"));
    expect((await world.post(events)).status).toBe(500);
    expect(count(world, "ingested_batches")).toBe(0);
    expect(hourly(world)).toHaveLength(0);
    expect((await world.post(events)).status).toBe(200);
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });
  });
});

describe("idempotency when stragglers were claimed", () => {
  test("a failed write puts the claimed pending rows back, so the retry still joins", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    const tag = [meterConsole("r1", WS_B, "agent", "write")];

    // Batch 1 is the claim, batch 2 the write: fail the write after the claim took the call.
    world.db.failNextBatch(new Error("D1 unavailable"), 1);
    expect((await world.post(tag)).status).toBe(500);
    expect(rows(world.db, "SELECT kind FROM pending_correlations")).toEqual([
      { kind: "function_execution" },
    ]);

    expect((await world.post(tag)).status).toBe(200);
    expect(hourly(world).map((r) => [r.workspace_id, r.calls])).toEqual([[WS_B, 1]]);
    expect(count(world, "pending_correlations")).toBe(0);
  });
});

describe("deployment isolation of the idempotency record", () => {
  test("two deployments sending the identical body are both counted", async () => {
    const world = await createWorld({ [DEPLOYMENT]: "s-a", "other-dep": "s-b" });
    const body = JSON.stringify([functionExecution("r1"), meterConsole("r1")]);
    expect((await world.post(body, { secret: "s-a" })).status).toBe(200);
    const second = await world.post(body, { secret: "s-b" });
    expect(await second.json()).toMatchObject({ status: "ok" });
    expect(hourly(world).map((r) => [r.deployment, r.calls])).toEqual([
      [DEPLOYMENT, 1],
      ["other-dep", 1],
    ]);
    expect(count(world, "ingested_batches")).toBe(2);
  });
});

describe("claiming stragglers", () => {
  test("claims every chunk in one batch: one claim plus one write, however many chunks", async () => {
    const world = await createWorld();
    const ids = Array.from({ length: 200 }, (_, i) => `req-${i}`);
    await world.post(ids.map((id) => functionExecution(id)));
    const before = world.db.batchCalls;
    expect((await world.post(ids.map((id) => meterConsole(id)))).status).toBe(200);
    // 200 ids are three chunks of at most 80: one batch each would make four calls with the write.
    expect(world.db.batchCalls - before).toBe(2);
    expect(count(world, "pending_correlations")).toBe(0);
  });

  test("a failed claim takes nothing", async () => {
    const world = await createWorld();
    const ids = Array.from({ length: 200 }, (_, i) => `req-${i}`);
    await world.post(ids.map((id) => functionExecution(id)));
    world.db.failNextBatch(new Error("D1 unavailable"));
    expect((await world.post(ids.map((id) => meterConsole(id)))).status).toBe(500);
    expect(count(world, "pending_correlations")).toBe(200);
  });

  test("a failed write is not mistaken for a concurrent copy's commit: the claimed tag is put back", async () => {
    const world = await createWorld();
    await world.post([meterConsole("r1", WS_B)]);
    const body = JSON.stringify([functionExecution("r1")]);
    // Between this request's claim and its write, a retry of the same batch commits under its own
    // writer id, then this request's write fails for a reason that is not the unique key.
    world.db.beforeBatch(() => {
      world.db.query(
        "INSERT INTO ingested_batches (deployment, batch_hash, writer, received_at) VALUES (?, ?, 'other', 1) RETURNING 1",
        DEPLOYMENT,
        createHash("sha256").update(body).digest("hex"),
      );
    }, 1);
    world.db.failNextBatch(new Error("D1 timeout"), 1);
    expect((await world.post(body)).status).toBe(500);
    expect(rows(world.db, "SELECT kind FROM pending_correlations")).toEqual([{ kind: "meter" }]);
  });

  test("a write whose response was lost is not counted a second time", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    // Batch 1 is the claim, batch 2 the write: the write commits, then the response is lost.
    world.db.loseNextBatchResponse(1);
    const response = await world.post([meterConsole("r1", WS_B)]);
    expect(response.status).toBe(200);
    expect(hourly(world).map((r) => [r.workspace_id, r.calls])).toEqual([[WS_B, 1]]);
    expect(count(world, "pending_correlations")).toBe(0);
  });

  test("rows put back keep the expiry they had", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    const original = rows<{ expires_at: number }>(
      world.db,
      "SELECT expires_at FROM pending_correlations",
    );
    world.setNow(NOW + 60_000);
    world.db.failNextBatch(new Error("D1 unavailable"), 1);
    await world.post([meterConsole("r1")]);
    expect(rows(world.db, "SELECT expires_at FROM pending_correlations")).toEqual(original);
  });

  test("concurrent webhooks carrying the two halves of a call are counted once, in the right workspace", async () => {
    const world = await createWorld();
    const [a, b] = await Promise.all([
      world.post([functionExecution("r1")]),
      world.post([meterConsole("r1", WS_B)]),
    ]);
    expect([a.status, b.status]).toEqual([200, 200]);
    await flushPending(world.db, NOW + 1000);
    expect(hourly(world).map((r) => [r.workspace_id, r.calls])).toEqual([[WS_B, 1]]);
    expect(count(world, "pending_correlations")).toBe(0);
  });

  test("two concurrent copies of one batch are counted once", async () => {
    const world = await createWorld();
    const events = [functionExecution("r1"), meterConsole("r1")];
    const [a, b] = await Promise.all([world.post(events), world.post(events)]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(hourly(world).map((r) => r.calls)).toEqual([1]);
  });
});

describe("raw archive (AC12)", () => {
  test("acknowledges before the R2 write finishes, then stores gzipped NDJSON under the dated key", async () => {
    const world = await createWorld();
    const events = [functionExecution("r1"), meterConsole("r1")];
    const body = JSON.stringify(events);
    const gate = world.r2.hold();

    const response = await world.post(body);
    expect(response.status).toBe(200);
    expect(world.r2.objects.size).toBe(0);

    gate.release();
    await world.flush();
    const hash = createHash("sha256").update(body).digest("hex");
    const key = `logs/${DEPLOYMENT}/2026/12/16/13/${hash}.ndjson.gz`;
    expect([...world.r2.objects.keys()]).toEqual([key]);
    const lines = gunzipSync(world.r2.objects.get(key) as Uint8Array)
      .toString("utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual(events);
  });

  test("an archive failure never fails the webhook", async () => {
    const world = await createWorld();
    world.r2.failPuts(new Error("R2 down"));
    const response = await world.post([functionExecution("r1"), meterConsole("r1")]);
    expect(response.status).toBe(200);
    await expect(world.flush()).resolves.toBeUndefined();
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });
  });
});

describe("aggregation and join (AC13)", () => {
  test("same-batch pairs aggregate into hourly and daily buckets in one D1 transaction", async () => {
    const world = await createWorld();
    const events = [
      functionExecution("r1"),
      meterConsole("r1", WS_A, "member", "read"),
      functionExecution("r2", { usage: { database_read_bytes: 500, database_read_documents: 2 } }),
      meterConsole("r2", WS_A, "member", "read"),
      functionExecution("r3", {
        function: { type: "query", path: "x:y", request_id: "r3", cached: true },
      }),
      meterConsole("r3", WS_A, "member", "read"),
      functionExecution("r4", {
        function: { type: "mutation", path: "x:z", request_id: "r4" },
        status: "failure",
        execution_time_ms: 40,
        usage: { database_write_bytes: 300, database_write_documents: 1 },
      }),
      meterConsole("r4", WS_B, "agent", "write"),
      {
        topic: "console",
        convex: { deployment_name: DEPLOYMENT },
        function: { request_id: "r1" },
        message: "free text",
      },
    ];
    const before = world.db.batchCalls;
    expect((await world.post(events)).status).toBe(200);
    expect(world.db.batchCalls - before).toBe(1);

    expect(hourly(world)).toEqual([
      expect.objectContaining({
        deployment: DEPLOYMENT,
        bucket_hour: HOUR_13,
        workspace_id: WS_A,
        actor_type: "member",
        op_class: "read",
        calls: 3,
        cached_calls: 1,
        error_calls: 0,
        db_read_bytes: 2500,
        db_read_docs: 12,
        exec_time_ms: 30,
        updated_at: NOW,
      }),
      expect.objectContaining({
        workspace_id: WS_B,
        actor_type: "agent",
        op_class: "write",
        calls: 1,
        error_calls: 1,
        db_write_bytes: 300,
        db_write_docs: 1,
        exec_time_ms: 40,
      }),
    ]);
    expect(daily(world).map((r) => [r.bucket_day, r.workspace_id, r.calls])).toEqual([
      [DAY, WS_A, 3],
      [DAY, WS_B, 1],
    ]);
  });

  test("buckets by the event timestamp and accumulates across batches", async () => {
    const world = await createWorld();
    const at = (ms: number, id: string) => [
      functionExecution(id, { timestamp: ms }),
      meterConsole(id),
    ];
    await world.post([...at(HOUR_13 - 1, "a"), ...at(HOUR_13, "b")]);
    await world.post([...at(HOUR_13 + 60_000, "c")]);
    expect(hourly(world).map((r) => [r.bucket_hour, r.calls])).toEqual([
      [HOUR_13 - 3_600_000, 1],
      [HOUR_13, 2],
    ]);
    expect(daily(world).map((r) => [r.bucket_day, r.calls])).toEqual([[DAY, 3]]);
  });

  test("a function_execution that arrives before its tag waits in pending_correlations, then joins", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    expect(hourly(world)).toHaveLength(0);
    expect(rows(world.db, "SELECT kind, expires_at FROM pending_correlations")).toEqual([
      { kind: "function_execution", expires_at: NOW + 120_000 },
    ]);

    await world.post([meterConsole("r1", WS_B, "agent", "write")]);
    expect(count(world, "pending_correlations")).toBe(0);
    expect(hourly(world)).toEqual([
      expect.objectContaining({
        workspace_id: WS_B,
        actor_type: "agent",
        op_class: "write",
        calls: 1,
        db_read_bytes: 1000,
      }),
    ]);
  });

  test("a tag that arrives before its function_execution waits, then joins", async () => {
    const world = await createWorld();
    await world.post([meterConsole("r1")]);
    expect(rows(world.db, "SELECT kind FROM pending_correlations")).toEqual([{ kind: "meter" }]);
    expect(hourly(world)).toHaveLength(0);

    await world.post([functionExecution("r1")]);
    expect(count(world, "pending_correlations")).toBe(0);
    expect(hourly(world)).toEqual([expect.objectContaining({ workspace_id: WS_A, calls: 1 })]);
  });

  test("a duplicated tag for one request counts the call once", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1"), meterConsole("r1"), meterConsole("r1", WS_B)]);
    expect(hourly(world).map((r) => [r.workspace_id, r.calls])).toEqual([[WS_A, 1]]);
  });

  test("the same request id in two deployments never joins across them", async () => {
    const world = await createWorld({ [DEPLOYMENT]: "s-a", "other-dep": "s-b" });
    await world.post([functionExecution("r1")], { secret: "s-a" });
    await world.post([meterConsole("r1")], { secret: "s-b" });
    expect(hourly(world)).toHaveLength(0);
    expect(
      rows(world.db, "SELECT deployment, kind FROM pending_correlations ORDER BY deployment"),
    ).toEqual([
      { deployment: DEPLOYMENT, kind: "function_execution" },
      { deployment: "other-dep", kind: "meter" },
    ]);
  });

  test("a large batch of stragglers stays within D1's bound-parameter limit", async () => {
    const world = await createWorld();
    const ids = Array.from({ length: 450 }, (_, i) => `req-${i}`);
    await world.post(ids.map((id) => functionExecution(id)));
    expect(count(world, "pending_correlations")).toBe(450);
    await world.post(ids.map((id) => meterConsole(id)));
    expect(count(world, "pending_correlations")).toBe(0);
    expect(hourly(world)[0]).toMatchObject({ calls: 450 });
  });
});

describe("payload handling and privacy (AC15)", () => {
  test("accepts gzip-encoded POSTs, verifying the signature over the bytes as sent", async () => {
    const world = await createWorld();
    const compressed = gzipSync(JSON.stringify([functionExecution("r1"), meterConsole("r1")]));
    const response = await world.postRaw(compressed, {
      "content-encoding": "gzip",
      "x-webhook-signature": await signBody(compressed, SECRET),
    });
    expect(response.status).toBe(200);
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });
  });

  test("malformed bodies and events never break a valid batch", async () => {
    const world = await createWorld();
    const junk = [null, 7, "x", [], {}, { topic: "audit_log" }, { topic: "function_execution" }];
    expect((await world.post([...junk, functionExecution("r1"), meterConsole("r1")])).status).toBe(
      200,
    );
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });

    expect((await world.post("{not json")).status).toBe(400);
    expect((await world.post('"a string"')).status).toBe(200);
    expect((await world.post("[]")).status).toBe(200);
    const badGzip = await world.postRaw("not gzip", {
      "content-encoding": "gzip",
      "x-webhook-signature": await signBody("not gzip", SECRET),
    });
    expect(badGzip.status).toBe(400);
    const br = await world.post("[]", { headers: { "content-encoding": "br" } });
    expect(br.status).toBe(400);
  });

  test("rejects an oversized body with 413 before reading it", async () => {
    const world = await createWorld();
    const response = await world.postRaw("[]", {
      "content-length": String(64 * 1024 * 1024),
      "x-webhook-signature": await signBody("[]", SECRET),
    });
    expect(response.status).toBe(413);
  });

  test("an unsigned request is rejected without its body ever being read", async () => {
    const world = await createWorld();
    let pulled = false;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulled = true;
          controller.enqueue(new Uint8Array(1024));
        },
      },
      { highWaterMark: 0 },
    );
    const response = await world.postRaw(body, { "x-webhook-signature": "sha256=nothex" });
    expect(response.status).toBe(401);
    expect(pulled).toBe(false);
  });

  test("a body past the cap is cut off while streaming, with no content-length to trust", async () => {
    const world = await createWorld();
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        sent += 256 * 1024;
        controller.enqueue(new Uint8Array(256 * 1024));
        if (sent > 64 * 1024 * 1024) controller.close();
      },
    });
    const response = await world.postRaw(body, {
      "x-webhook-signature": `sha256=${"0".repeat(64)}`,
      "content-length": "not-a-number",
    });
    expect(response.status).toBe(413);
    expect(sent).toBeLessThan(8 * 1024 * 1024);
  });

  test("a gzip bomb is a 413, not a 400", async () => {
    const world = await createWorld();
    const bomb = gzipSync(Buffer.alloc(9 * 1024 * 1024, 0x20));
    const response = await world.postRaw(bomb, {
      "content-encoding": "gzip",
      "x-webhook-signature": await signBody(bomb, SECRET),
    });
    expect(response.status).toBe(413);
  });

  test("a console line that merely starts like a tag never reaches D1", async () => {
    const world = await createWorld();
    const lines = [
      JSON.stringify({ _m: 1, ws: "alice@example.com", act: "member", op: "read" }),
      JSON.stringify({ _m: 1, ws: "__unattributed__", act: "member", op: "read" }),
      JSON.stringify({ _m: 1, ws: WS_A, act: "root", op: "read" }),
      JSON.stringify({ _m: 1, ws: WS_A, act: "member", op: "payroll-export" }),
      JSON.stringify({ _m: 1, ws: WS_A, act: "member", op: "read", note: "x".repeat(200) }),
    ];
    const events = [
      functionExecution("r1"),
      ...lines.map((message) => ({ ...meterConsole("r1"), message })),
    ];
    await world.post(events);
    expect(hourly(world).map((r) => [r.workspace_id, r.calls])).toEqual([]);
    expect(rows(world.db, "SELECT kind FROM pending_correlations")).toEqual([
      { kind: "function_execution" },
    ]);
  });

  test("persists no PII: no console text, function path or user data reaches D1 (a request id waits only while pending)", async () => {
    const world = await createWorld();
    const secretText = "alice@example.com opened /docs/payroll-2026.md";
    await world.post([
      functionExecution("req-pii-1", {
        function: { type: "query", path: "docs:alice@example.com", request_id: "req-pii-1" },
      }),
      meterConsole("req-pii-1"),
      { ...meterConsole("req-pii-1"), message: secretText },
      functionExecution("req-straggler-9"),
      {
        topic: "console",
        convex: { deployment_name: DEPLOYMENT },
        function: { request_id: "req-x" },
        message: secretText,
      },
    ]);
    const dump = JSON.stringify([
      rows(world.db, "SELECT * FROM usage_buckets_hourly"),
      rows(world.db, "SELECT * FROM usage_buckets_daily"),
      rows(world.db, "SELECT kind, payload_json FROM pending_correlations"),
      rows(world.db, "SELECT * FROM ingested_batches"),
    ]);
    for (const forbidden of [
      "alice",
      "payroll",
      "example.com",
      "docs:",
      "sync:syncPull",
      "req-pii-1",
    ]) {
      expect(dump).not.toContain(forbidden);
    }
  });
});
