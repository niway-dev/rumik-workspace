import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import * as censusModule from "../convex/meteringCensus";
import { CENSUS_MAX_PAGE_ROWS, CENSUS_TABLES } from "../convex/meteringCensus";
import { newTest, testId, type TestConvex } from "./helpers";

afterEach(() => {
  vi.unstubAllEnvs();
});

const WS_A = testId(1);
const WS_B = testId(5);
const actor = { kind: "system", id: "system" } as const;
const now = 1_700_000_000_000;

async function insertDocRows(t: TestConvex, table: string, workspaceIds: string[]) {
  await t.run(async (ctx) => {
    for (const [index, workspaceId] of workspaceIds.entries()) {
      const logical = testId(100 + index);
      const row: Record<string, unknown> =
        table === "comments"
          ? {
              id: logical,
              workspaceId,
              rootKind: "issue",
              rootId: testId(200),
              body: "hello",
              author: actor,
              createdAt: now,
            }
          : table === "bodies"
            ? {
                id: logical,
                workspaceId,
                rootKind: "issue",
                rootId: testId(200 + index),
                rev: 1,
                headRev: 1,
                schemaVersion: 1,
                contentJson: "x".repeat(1000),
                updatedAt: now,
                updatedBy: actor,
              }
            : {
                workspaceId,
                operationId: logical,
                scopeKey: "ws",
                seq: index,
                kind: "create",
                rootKind: "issue",
                rootId: testId(200),
                entityKind: "issue",
                entityId: testId(200),
                patch: { title: "t" },
                actor,
                source: "test",
                createdAt: now,
              };
      await ctx.db.insert(table as "comments", row as never);
    }
  });
}

type Page = {
  enabled: boolean;
  table: string;
  workspaces: { workspaceId: string; rows: number; bytes: number }[];
  isDone: boolean;
  continueCursor: string | null;
};

const snapshot = (t: TestConvex, args: Record<string, unknown>) =>
  t.query(internal.meteringCensus.workspaceStorageSnapshot, args as never) as Promise<Page>;

describe("meteringCensus:workspaceStorageSnapshot (AC16)", () => {
  it("is an internal query: registered as internal and never public", () => {
    const fn = censusModule.workspaceStorageSnapshot as unknown as {
      isInternal?: boolean;
      isPublic?: boolean;
    };
    expect(fn.isInternal).toBe(true);
    expect(fn.isPublic).not.toBe(true);
  });

  it("covers exactly the six tables the spec names", () => {
    expect([...CENSUS_TABLES]).toEqual([
      "issues",
      "docs",
      "bodies",
      "docRevisionBodies",
      "comments",
      "operations",
    ]);
  });

  it("is gated by METERING_LOG_STREAMS and reads nothing when it is not 'true'", async () => {
    const t = newTest();
    await insertDocRows(t, "bodies", [WS_A, WS_A]);
    vi.stubEnv("METERING_LOG_STREAMS", "false");
    const page = await snapshot(t, { table: "bodies" });
    expect(page).toMatchObject({ enabled: false, workspaces: [], isDone: true });
  });

  it("returns per-workspace row counts and approximate bytes for one table page", async () => {
    const t = newTest();
    await insertDocRows(t, "bodies", [WS_A, WS_A, WS_B]);
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const page = await snapshot(t, { table: "bodies" });
    expect(page.enabled).toBe(true);
    expect(page.isDone).toBe(true);
    const byWs = new Map(page.workspaces.map((w) => [w.workspaceId, w]));
    expect(byWs.get(WS_A)?.rows).toBe(2);
    expect(byWs.get(WS_B)?.rows).toBe(1);
    // Each body carries 1,000 bytes of contentJson, so the approximation is at least that.
    expect(byWs.get(WS_A)!.bytes).toBeGreaterThanOrEqual(2000);
    expect(byWs.get(WS_B)!.bytes).toBeGreaterThanOrEqual(1000);
    expect(byWs.get(WS_A)!.bytes).toBeGreaterThan(byWs.get(WS_B)!.bytes);
  });

  it("paginates with a cursor and the pages add up to the whole table", async () => {
    const t = newTest();
    await insertDocRows(t, "comments", [WS_A, WS_B, WS_A, WS_A, WS_B]);
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const totals = new Map<string, number>();
    let cursor: string | null = null;
    let pages = 0;
    for (;;) {
      const page: Page = await snapshot(t, { table: "comments", numItems: 2, cursor });
      pages += 1;
      for (const w of page.workspaces)
        totals.set(w.workspaceId, (totals.get(w.workspaceId) ?? 0) + w.rows);
      if (page.isDone) break;
      cursor = page.continueCursor;
      expect(pages).toBeLessThan(10);
    }
    expect(pages).toBe(3);
    expect(totals.get(WS_A)).toBe(3);
    expect(totals.get(WS_B)).toBe(2);
  });

  it("clamps an oversized numItems so one call stays under the Convex read limits", async () => {
    const t = newTest();
    await insertDocRows(
      t,
      "operations",
      Array.from({ length: CENSUS_MAX_PAGE_ROWS + 5 }, () => WS_A),
    );
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const page = await snapshot(t, { table: "operations", numItems: 10_000_000 });
    expect(page.workspaces[0]?.rows).toBe(CENSUS_MAX_PAGE_ROWS);
    expect(page.isDone).toBe(false);
    expect(CENSUS_MAX_PAGE_ROWS).toBeLessThanOrEqual(256);
  });

  it("writes nothing: table contents are identical before and after", async () => {
    const t = newTest();
    await insertDocRows(t, "bodies", [WS_A, WS_B]);
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    const dump = () => t.run(async (ctx) => JSON.stringify(await ctx.db.query("bodies").collect()));
    const before = await dump();
    await snapshot(t, { table: "bodies" });
    expect(await dump()).toBe(before);
  });

  it("rejects a table outside the census list", async () => {
    const t = newTest();
    vi.stubEnv("METERING_LOG_STREAMS", "true");
    await expect(snapshot(t, { table: "agentKeys" })).rejects.toThrow();
  });
});
