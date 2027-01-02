import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { AUTH_RATE_LIMITED_ROUTES } from "../convex/lib/authRateLimit";
import {
  AUTH_BUCKET_RETENTION_MS,
  AUTH_MAIL_BUCKET_NAMES,
  PRUNED_BUCKET_NAMES,
  bucketRetentionMs,
  AUTH_RATE_LIMIT_NAMES,
  RATE_LIMIT_CONFIGS,
} from "../convex/lib/rateLimits";
import schema from "../convex/schema";
import { modules } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

type RateLimitRow = {
  name: string;
  key?: string;
  value: number;
  ts: number;
};

const newPruneTest = () => convexTest({ schema, modules, transactionLimits: true });

async function insertBuckets(t: ReturnType<typeof newPruneTest>, rows: RateLimitRow[]) {
  await t.run(async (ctx) => {
    for (const row of rows) await ctx.db.insert("rateLimits", row);
  });
}

describe("auth rate-limit bucket pruning", () => {
  it("prunes old buckets for every address-keyed limit and keeps fresh and unrelated ones", async () => {
    vi.useFakeTimers();
    const t = newPruneTest();
    const now = Date.now();
    const rows: RateLimitRow[] = [];
    for (const name of PRUNED_BUCKET_NAMES) {
      const old = now - bucketRetentionMs(name) - 1_000;
      rows.push({ name, key: "old-ip", value: 0, ts: old });
      rows.push({ name, key: "fresh-ip", value: 0, ts: now - 1_000 });
      // A bucket that was spent and partially refilled within the retention window stays.
      rows.push({ name, key: "partial-refill", value: -2, ts: now - 5 * 60_000 });
    }
    const unrelated = ["workspaceCreates", "bodySaves", "agentKeyWrites", "attachmentUploads"];
    for (const name of unrelated) {
      rows.push({ name, key: "unrelated-key", value: 0, ts: 0 });
    }
    await insertBuckets(t, rows);

    await t.mutation(internal.authRateLimit.pruneExpiredBuckets, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const left = await t.run((ctx) => ctx.db.query("rateLimits").collect());
    for (const name of PRUNED_BUCKET_NAMES) {
      expect(
        left
          .filter((row) => row.name === name)
          .map((row) => row.key)
          .sort(),
      ).toEqual(["fresh-ip", "partial-refill"]);
    }
    for (const name of unrelated) {
      expect(left.filter((row) => row.name === name)).toHaveLength(1);
    }
  });

  it("advances past a page with zero eligible rows and deletes expired rows on the next page", async () => {
    vi.useFakeTimers();
    const t = newPruneTest();
    const now = Date.now();
    const freshKeys = Array.from(
      { length: 200 },
      (_, index) => `a-${String(index).padStart(3, "0")}`,
    );
    const rows: RateLimitRow[] = freshKeys.map((key) => ({
      name: "authSignUp",
      key,
      value: 1,
      ts: now,
    }));
    for (const key of ["z-000", "z-001"]) {
      rows.push({ name: "authSignUp", key, value: 0, ts: now - AUTH_BUCKET_RETENTION_MS - 1 });
    }
    await insertBuckets(t, rows);

    expect(await t.mutation(internal.authRateLimit.pruneExpiredBuckets, {})).toEqual({
      deleted: 0,
    });
    expect(
      (await t.run((ctx) => ctx.db.query("rateLimits").collect())).filter(
        (row) => row.name === "authSignUp",
      ),
    ).toHaveLength(202);

    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run((ctx) => ctx.db.query("rateLimits").collect());
    expect(left.map((row) => row.key).sort()).toEqual(freshKeys);
  });

  it("keeps a spent mail bucket for its day of refill, past the retention of the others", async () => {
    vi.useFakeTimers();
    const t = newPruneTest();
    const ts = Date.now() - 24 * 60 * 60 * 1000 + 60_000;
    await insertBuckets(
      t,
      AUTH_MAIL_BUCKET_NAMES.map((name) => ({ name, key: "spent", value: 0, ts })),
    );

    await t.mutation(internal.authRateLimit.pruneExpiredBuckets, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await t.run((ctx) => ctx.db.query("rateLimits").collect())).toHaveLength(
      AUTH_MAIL_BUCKET_NAMES.length,
    );
  });

  it("prunes the invitation buckets after a day, never before they have refilled", async () => {
    vi.useFakeTimers();
    const t = newPruneTest();
    const now = Date.now();
    const HOUR = 60 * 60 * 1000;
    const names = ["invitationCreatesByUser", "invitationMailsByRecipient"];
    await insertBuckets(
      t,
      names.flatMap((name) => [
        { name, key: "day-old", value: 0, ts: now - 25 * HOUR },
        { name, key: "refilling", value: 0, ts: now - 23 * HOUR },
      ]),
    );

    await t.mutation(internal.authRateLimit.pruneExpiredBuckets, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const left = await t.run((ctx) => ctx.db.query("rateLimits").collect());
    expect(left.map((row) => `${row.name}:${row.key}`).sort()).toEqual(
      names.map((name) => `${name}:refilling`),
    );
  });

  it("keeps every allowlisted limit safe to delete after its retention", () => {
    expect([...new Set(AUTH_RATE_LIMITED_ROUTES.map((route) => route.limit))].sort()).toEqual(
      [...AUTH_RATE_LIMIT_NAMES].sort(),
    );
    expect(PRUNED_BUCKET_NAMES).toContain("opsAuthFailures");
    expect(PRUNED_BUCKET_NAMES).toContain("authTwoFactorPassword");
    expect(PRUNED_BUCKET_NAMES).toContain("authTwoFactorAccount");
    for (const name of PRUNED_BUCKET_NAMES) {
      const config = RATE_LIMIT_CONFIGS[name];
      expect(["token bucket", "fixed window"]).toContain(config.kind);
      const capacity = config.capacity ?? config.rate;
      const fullRefillMs =
        config.kind === "token bucket" ? (capacity / config.rate) * config.period : config.period;
      // A deleted bucket must always have fully refilled before retention can remove it.
      expect(fullRefillMs).toBeLessThanOrEqual(bucketRetentionMs(name));
      expect((config as { reserve?: boolean }).reserve).not.toBe(true);
    }
  });
});
