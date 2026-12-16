import { describe, expect, test } from "vitest";
import { flushPending } from "../src/cron";
import {
  createWorld,
  functionExecution,
  meterConsole,
  NOW,
  rows,
  type TestWorld,
} from "./helpers/fixtures";

const hourly = (world: TestWorld) =>
  rows<Record<string, number | string>>(
    world.db,
    "SELECT * FROM usage_buckets_hourly ORDER BY workspace_id, actor_type, op_class",
  );
const pending = (world: TestWorld) =>
  rows<{ kind: string; request_id: string }>(
    world.db,
    "SELECT kind, request_id FROM pending_correlations ORDER BY request_id",
  );

describe("flushPending (AC14)", () => {
  test("moves expired unmatched function_execution rows to __unattributed__ and purges expired tags", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r-fe"), meterConsole("r-tag")]);
    expect(pending(world)).toHaveLength(2);

    const result = await flushPending(world.db, NOW + 120_001);

    expect(result).toMatchObject({ flushed: 1, purgedTags: 1 });
    expect(pending(world)).toEqual([]);
    expect(hourly(world)).toEqual([
      expect.objectContaining({
        workspace_id: "__unattributed__",
        actor_type: "unknown",
        op_class: "unknown",
        calls: 1,
        db_read_bytes: 1000,
      }),
    ]);
    expect(rows(world.db, "SELECT workspace_id, calls FROM usage_buckets_daily")).toEqual([
      { workspace_id: "__unattributed__", calls: 1 },
    ]);
  });

  test("leaves rows that have not expired yet", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r-fe"), meterConsole("r-tag")]);
    const result = await flushPending(world.db, NOW + 119_000);
    expect(result).toMatchObject({ flushed: 0, purgedTags: 0 });
    expect(pending(world)).toHaveLength(2);
    expect(hourly(world)).toHaveLength(0);
  });

  test("is idempotent: a second run counts nothing twice", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r-fe")]);
    await flushPending(world.db, NOW + 200_000);
    await flushPending(world.db, NOW + 400_000);
    expect(hourly(world)[0]).toMatchObject({ calls: 1 });
  });

  test("a late partner after the flush starts a new wait and never double counts", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    await flushPending(world.db, NOW + 200_000);
    world.setNow(NOW + 201_000);
    await world.post([meterConsole("r1")]);
    expect(hourly(world)).toHaveLength(1);
    expect(hourly(world)[0]).toMatchObject({ workspace_id: "__unattributed__", calls: 1 });
    expect(pending(world)).toEqual([{ kind: "meter", request_id: "r1" }]);
  });

  test("drains more rows than one chunk", async () => {
    const world = await createWorld();
    const ids = Array.from({ length: 1300 }, (_, i) => `r-${i}`);
    await world.post(ids.map((id) => functionExecution(id)));
    const result = await flushPending(world.db, NOW + 200_000);
    expect(result.flushed).toBe(1300);
    expect(hourly(world)[0]).toMatchObject({ calls: 1300 });
    expect(pending(world)).toEqual([]);
  });

  test("drops idempotency records older than the retry window", async () => {
    const world = await createWorld();
    await world.post([functionExecution("r1")]);
    await world.db
      .prepare("INSERT INTO ingested_batches (batch_hash, received_at) VALUES ('old', ?)")
      .bind(NOW - 8 * 86_400_000)
      .run();
    const result = await flushPending(world.db, NOW + 1000);
    expect(result.purgedBatches).toBe(1);
    expect(rows(world.db, "SELECT batch_hash FROM ingested_batches")).toHaveLength(1);
  });
});
