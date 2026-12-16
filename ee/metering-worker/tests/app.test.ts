import { describe, expect, test } from "vitest";
import { createWorker } from "../src/app";
import { signBody } from "../src/signature";
import { DEPLOYMENT, functionExecution, meterConsole, NOW, rows, SECRET } from "./helpers/fixtures";
import { createMockR2 } from "./helpers/memoryR2";
import { createMockD1 } from "./helpers/sqliteD1";

async function setup() {
  const db = await createMockD1();
  const env = { METERING_DB: db, METERING_ARCHIVE: createMockR2() } as never;
  const ctx = { waitUntil() {}, passThroughOnException() {} } as never;
  const worker = createWorker({
    readSecrets: () => JSON.stringify({ [DEPLOYMENT]: SECRET }),
    readApiTokens: () => ({ operator: "o".repeat(40), usageRead: "r".repeat(40) }),
    now: () => NOW,
  });
  return { db, env, ctx, worker };
}

const ingestRequest = async (body: string) =>
  new Request("https://m.test/ingest/convex-logs", {
    method: "POST",
    body,
    headers: { "x-webhook-signature": await signBody(body, SECRET) },
  });

describe("worker routing", () => {
  test("serves POST /ingest/convex-logs and answers other routes and methods", async () => {
    const { worker, env, ctx, db } = await setup();
    const body = JSON.stringify([functionExecution("r1"), meterConsole("r1")]);
    expect((await worker.fetch(await ingestRequest(body), env, ctx)).status).toBe(200);
    expect(rows(db, "SELECT calls FROM usage_buckets_hourly")).toEqual([{ calls: 1 }]);

    const get = new Request("https://m.test/ingest/convex-logs");
    expect((await worker.fetch(get, env, ctx)).status).toBe(405);
    const other = new Request("https://m.test/nope", { method: "POST" });
    expect((await worker.fetch(other, env, ctx)).status).toBe(404);
  });

  test("a missing or invalid secrets config answers 500 without leaking it", async () => {
    const { env, ctx } = await setup();
    const broken = createWorker({
      readSecrets: () => "{oops",
      readApiTokens: () => ({ operator: "o".repeat(40), usageRead: "r".repeat(40) }),
      now: () => NOW,
    });
    const response = await broken.fetch(await ingestRequest("[]"), env, ctx);
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("oops");
  });

  test("scheduled() flushes expired correlations", async () => {
    const { worker, env, ctx, db } = await setup();
    await worker.fetch(await ingestRequest(JSON.stringify([functionExecution("r1")])), env, ctx);
    const later = createWorker({
      readSecrets: () => "{}",
      readApiTokens: () => ({ operator: "o".repeat(40), usageRead: "r".repeat(40) }),
      now: () => NOW + 300_000,
    });
    await later.scheduled({ cron: "*/5 * * * *", scheduledTime: NOW + 300_000 } as never, env, ctx);
    expect(rows(db, "SELECT workspace_id FROM usage_buckets_hourly")).toEqual([
      { workspace_id: "__unattributed__" },
    ]);
  });
});
