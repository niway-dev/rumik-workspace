import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { STORAGE_PLANS, formatBytes } from "../convex/lib/storagePlans";
import { newTest, seedWorkspace } from "./helpers";
import { reserve } from "./reservations";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const bytesOf = (head: number[], size = head.length) => {
  const out = new Uint8Array(Math.max(size, head.length));
  out.set(head);
  return out;
};
const code = (c: string, extra: Record<string, unknown> = {}) => ({ data: { code: c, ...extra } });

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const alice = t.withIdentity(s.alice.identity);
  const bob = t.withIdentity(s.bob.identity);
  const target = { teamId: s.teamA, rootKind: "issue" as const, rootId: newLogicalId() };
  /** `generateUploadUrl` for `size` bytes of PNG, on its own root so the 25-file cap never interferes. */
  const ask = (size: number, who = alice, over: Record<string, unknown> = {}) =>
    who.mutation(api.attachments.generateUploadUrl, {
      ...w,
      ...target,
      rootId: newLogicalId(),
      contentType: "image/png",
      size,
      ...over,
    });
  const store = (bytes: Uint8Array) =>
    t.run(async (ctx) => await ctx.storage.store(new Blob([bytes as BlobPart])));
  const finalize = (
    who: typeof alice,
    storageId: Id<"_storage">,
    attachmentId: string,
    root: { rootKind: "issue"; rootId: string },
  ) =>
    who.action(api.attachments.finalize, {
      ...w,
      teamId: s.teamA,
      ...root,
      storageId,
      attachmentId,
    });
  /** The whole client path for one stored file: reserve its size, then finalize. */
  const upload = async (bytes: Uint8Array, declared?: number) => {
    const root = { rootKind: "issue" as const, rootId: newLogicalId() };
    const storageId = await store(bytes);
    const attachmentId = await reserve(
      t,
      alice,
      { ...w, teamId: s.teamA, ...root },
      storageId,
      declared === undefined ? {} : { size: declared },
    );
    return await finalize(alice, storageId, attachmentId, root);
  };
  const rows = () => t.run((ctx) => ctx.db.query("attachments").collect());
  const counter = async () =>
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("workspaceStorage")
        .withIndex("by_ws", (q) => q.eq("workspaceId", s.workspaceId))
        .first();
      return { bytes: row?.bytes ?? 0, files: row?.files ?? 0 };
    });
  /** The counter must equal the real rows: this is AC13's invariant. */
  const expectCounterMatchesRows = async () => {
    const all = await rows();
    expect(await counter()).toEqual({
      bytes: all.reduce((total, row) => total + row.size, 0),
      files: all.length,
    });
  };
  const setCounter = (bytes: number, files = 1) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query("workspaceStorage")
        .withIndex("by_ws", (q) => q.eq("workspaceId", s.workspaceId))
        .first();
      if (row === null) {
        await ctx.db.insert("workspaceStorage", {
          workspaceId: s.workspaceId,
          bytes,
          files,
          updatedAt: Date.now(),
        });
      } else await ctx.db.patch(row._id, { bytes, files });
    });
  const setPlan = (plan: "free" | "pro" | "enterprise") =>
    t.mutation(internal.workspaceQuotas.setWorkspacePlan, { ...w, plan });
  return {
    t,
    s,
    w,
    alice,
    bob,
    target,
    ask,
    store,
    finalize,
    upload,
    rows,
    counter,
    expectCounterMatchesRows,
    setCounter,
    setPlan,
  };
}

const env = () => {
  beforeEach(() => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-attachments");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });
};

describe("decision 10: plans are configuration", () => {
  it("keeps one table in decimal units: free 512 MB, pro 250 GB, enterprise unlimited", () => {
    expect(STORAGE_PLANS.free.bytes).toBe(512_000_000);
    expect(STORAGE_PLANS.pro.bytes).toBe(250_000_000_000);
    expect(STORAGE_PLANS.enterprise.bytes).toBeNull();
    expect(formatBytes(512_000_000)).toBe("512 MB");
    expect(formatBytes(250_000_000_000)).toBe("250 GB");
  });

  it("reads a workspace with no row as free, and setWorkspacePlan keeps the degradation tier", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes);
    await expect(x.ask(1)).rejects.toMatchObject(code("QUOTA_EXCEEDED", { plan: "free" }));

    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      ...x.w,
      tier: "soft_cap",
      budgetUsedPct: 80,
    });
    await x.setPlan("pro");
    // The tier setter after the plan setter keeps the plan, and the plan setter kept the tier.
    await x.t.mutation(internal.workspaceQuotas.setWorkspaceQuota, { ...x.w, tier: "soft_cap" });
    const [row] = await x.t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(row).toMatchObject({ plan: "pro", tier: "soft_cap" });
    await expect(x.ask(1)).resolves.toMatchObject({ store: "convex" });
  });
});

describe("AC11: the plan quota is reserved at generateUploadUrl", () => {
  env();

  it("refuses an upload past the plan with QUOTA_EXCEEDED naming the limit, and writes nothing", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes - 100);
    await expect(x.ask(64)).resolves.toBeDefined();
    expect(await x.counter()).toEqual({ bytes: STORAGE_PLANS.free.bytes - 36, files: 2 });
    const refused = await x.ask(64).catch((error: unknown) => error);
    expect(refused).toMatchObject(
      code("QUOTA_EXCEEDED", {
        reason: "storage",
        plan: "free",
        limitBytes: 512_000_000,
        usedBytes: STORAGE_PLANS.free.bytes - 36,
      }),
    );
    expect((refused as { data: { message: string } }).data.message).toContain("512 MB");
    // The refusal moved nothing: no row, and the counter is where the first request left it.
    expect(await x.rows()).toHaveLength(1);
    expect(await x.counter()).toEqual({ bytes: STORAGE_PLANS.free.bytes - 36, files: 2 });
  });

  it("lets a request that fills the plan exactly through", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes - 64);
    await expect(x.ask(64)).resolves.toBeDefined();
    await expect(x.ask(1)).rejects.toMatchObject(code("QUOTA_EXCEEDED"));
  });

  it("answers two concurrent requests for the last free bytes with one success and one QUOTA_EXCEEDED", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes - 64);
    const results = await Promise.allSettled([x.ask(64, x.alice), x.ask(64, x.bob)]);
    const refused = results.filter((r) => r.status === "rejected");
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect((refused[0] as PromiseRejectedResult).reason).toMatchObject(code("QUOTA_EXCEEDED"));
    expect(await x.rows()).toHaveLength(1);
    expect(await x.counter()).toEqual({ bytes: STORAGE_PLANS.free.bytes, files: 2 });
  });

  it("creates the first counter row under concurrency without losing a reservation", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await Promise.all([x.ask(10, x.alice), x.ask(20, x.bob), x.ask(30, x.alice)]);
    expect(await x.counter()).toEqual({ bytes: 60, files: 3 });
    expect(await x.t.run((ctx) => ctx.db.query("workspaceStorage").collect())).toHaveLength(1);
  });

  it("applies the cap of each plan: pro holds 250 GB, enterprise has none", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes);
    await expect(x.ask(64)).rejects.toMatchObject(code("QUOTA_EXCEEDED"));
    await x.setPlan("pro");
    await expect(x.ask(64)).resolves.toBeDefined();
    await x.setCounter(STORAGE_PLANS.pro.bytes);
    await expect(x.ask(64)).rejects.toMatchObject(
      code("QUOTA_EXCEEDED", { plan: "pro", limitBytes: 250_000_000_000 }),
    );
    await x.setPlan("enterprise");
    await x.setCounter(10 ** 15);
    await expect(x.ask(64)).resolves.toBeDefined();
  });

  it("counts a workspace on its own: another workspace's bytes do not reach it", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceStorage", {
        workspaceId: newLogicalId(),
        bytes: STORAGE_PLANS.free.bytes,
        files: 1,
        updatedAt: Date.now(),
      }),
    );
    await expect(x.ask(64)).resolves.toBeDefined();
  });

  it("checks the per-type limit before the quota", async () => {
    const x = await setup();
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await x.setCounter(STORAGE_PLANS.free.bytes);
    await expect(x.ask(10 * 1024 * 1024 + 1)).rejects.toMatchObject(
      code("VALIDATION", { reason: "tooLarge" }),
    );
  });
});

describe("AC12: with the variable unset, no quota is read or enforced", () => {
  env();

  it("lets a free workspace far past 512 MB upload, while still counting", async () => {
    const x = await setup();
    await x.setCounter(10 ** 12);
    await expect(x.ask(64)).resolves.toBeDefined();
    expect((await x.counter()).bytes).toBe(10 ** 12 + 64);
  });

  it("ignores a workspaceQuotas row that names the free plan", async () => {
    const x = await setup();
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceQuotas", {
        workspaceId: x.s.workspaceId,
        tier: "normal",
        alertThresholds: [],
        plan: "free",
        updatedAt: 0,
      }),
    );
    await x.setCounter(STORAGE_PLANS.free.bytes);
    await expect(x.ask(64)).resolves.toBeDefined();
  });

  it("enforces only on the exact value true", async () => {
    const x = await setup();
    await x.setCounter(STORAGE_PLANS.free.bytes);
    for (const value of ["TRUE", "1", "false", "", " true"]) {
      vi.stubEnv("STORAGE_QUOTA_ENFORCED", value);
      await expect(x.ask(1), value).resolves.toBeDefined();
    }
    vi.stubEnv("STORAGE_QUOTA_ENFORCED", "true");
    await expect(x.ask(1)).rejects.toMatchObject(code("QUOTA_EXCEEDED"));
  });
});

describe("AC13: the counter equals the sum of the rows", () => {
  env();

  it("holds after uploads, a smaller file, refusals and abandoned reservations", async () => {
    const x = await setup();
    await x.expectCounterMatchesRows();

    await x.upload(bytesOf(PNG, 64));
    await x.expectCounterMatchesRows();

    // Declared 100, uploaded 40: the counter settles to what the row now holds.
    await x.upload(bytesOf([...PNG, 1], 40), 100);
    await x.expectCounterMatchesRows();
    expect((await x.counter()).bytes).toBe(64 + 40);

    // A file that is not an accepted type: refused, its reservation released.
    const root = { rootKind: "issue" as const, rootId: newLogicalId() };
    const svg = await x.store(new TextEncoder().encode("<svg onload=alert(1)></svg>"));
    const svgId = await reserve(x.t, x.alice, { ...x.w, teamId: x.s.teamA, ...root }, svg, {
      contentType: "image/png",
      size: 27,
    });
    await expect(x.finalize(x.alice, svg, svgId, root)).rejects.toMatchObject(
      code("VALIDATION", { reason: "type" }),
    );
    await x.expectCounterMatchesRows();

    // A file larger than its reservation: refused, released.
    const big = await x.store(bytesOf([...PNG, 2], 200));
    const bigId = await reserve(x.t, x.alice, { ...x.w, teamId: x.s.teamA, ...root }, big, {
      size: 100,
    });
    await expect(x.finalize(x.alice, big, bigId, root)).rejects.toMatchObject(
      code("VALIDATION", { reason: "mismatch" }),
    );
    await x.expectCounterMatchesRows();

    // A reservation nobody finalizes still counts until it is collected.
    await x.ask(500);
    await x.expectCounterMatchesRows();
    expect(await x.rows()).toHaveLength(3);
  });

  it("is released by the finalize of an unreserved or replayed upload, and counts it once", async () => {
    const x = await setup();
    const root = { rootKind: "issue" as const, rootId: newLogicalId() };
    const stored = await x.store(bytesOf(PNG, 32));
    const attachmentId = await reserve(
      x.t,
      x.alice,
      { ...x.w, teamId: x.s.teamA, ...root },
      stored,
    );
    await x.finalize(x.alice, stored, attachmentId, root);
    // The same reservation twice: the second call is refused and changes nothing.
    await expect(x.finalize(x.alice, stored, attachmentId, root)).rejects.toMatchObject(
      code("VALIDATION", { reason: "unreserved" }),
    );
    expect(await x.counter()).toEqual({ bytes: 32, files: 1 });
    // Someone else's reservation is not usable, and does not release theirs.
    const other = await x.store(bytesOf([...PNG, 1], 16));
    const bobs = await reserve(x.t, x.bob, { ...x.w, teamId: x.s.teamA, ...root }, other);
    await expect(x.finalize(x.alice, other, bobs, root)).rejects.toMatchObject(
      code("VALIDATION", { reason: "unreserved" }),
    );
    await x.expectCounterMatchesRows();
    expect(await x.counter()).toEqual({ bytes: 32 + 16, files: 2 });
  });

  it("is released by garbage collection: an abandoned reservation after 24 hours, an orphan after 30 days", async () => {
    const x = await setup();
    const kept = await x.upload(bytesOf(PNG, 64));
    const abandoned = await x.ask(500);
    const orphaned = await x.upload(bytesOf([...PNG, 1], 80));
    await x.t.run(async (ctx) => {
      const all = await ctx.db.query("attachments").collect();
      for (const row of all) {
        if (row.id === abandoned.attachmentId)
          await ctx.db.patch(row._id, { createdAt: Date.now() - 25 * HOUR });
        if (row.id === orphaned.attachmentId)
          await ctx.db.patch(row._id, {
            state: "orphaned",
            orphanedAt: Date.now() - 31 * DAY,
          });
        if (row.id === kept.attachmentId) await ctx.db.patch(row._id, { state: "attached" });
      }
    });
    await x.expectCounterMatchesRows();
    expect(await x.counter()).toEqual({ bytes: 64 + 500 + 80, files: 3 });

    await x.t.mutation(internal.attachments.collectGarbage, {});
    expect((await x.rows()).map((row) => row.id)).toEqual([kept.attachmentId]);
    await x.expectCounterMatchesRows();
    expect(await x.counter()).toEqual({ bytes: 64, files: 1 });
  });

  it("keeps an orphaned row's bytes counted until it is collected", async () => {
    const x = await setup();
    const up = await x.upload(bytesOf(PNG, 64));
    await x.t.run(async (ctx) => {
      const [row] = await ctx.db.query("attachments").collect();
      if (row) await ctx.db.patch(row._id, { state: "orphaned", orphanedAt: Date.now() });
    });
    expect(up.size).toBe(64);
    await x.expectCounterMatchesRows();
    expect((await x.counter()).bytes).toBe(64);
  });
});

describe("the reservation row of a Convex upload", () => {
  env();

  it("is a pending row with no file until finalize fills it in, and is never served meanwhile", async () => {
    const x = await setup();
    const root = { rootKind: "issue" as const, rootId: newLogicalId() };
    const start = await x.ask(64, x.alice, root);
    const [row] = await x.rows();
    expect(row).toMatchObject({
      id: start.attachmentId,
      store: "convex",
      state: "pending",
      size: 64,
      contentType: "image/png",
    });
    expect(row?.storageId).toBeUndefined();
    const urls = await x.alice.query(api.attachments.resolveUrls, {
      ...x.w,
      ...root,
      window: 1,
    });
    expect(urls.urls).toEqual({});
  });

  it("is released at once when the client gives up before it has a file", async () => {
    const x = await setup();
    const root = { rootKind: "issue" as const, rootId: newLogicalId() };
    const start = await x.ask(64, x.alice, root);
    expect(await x.counter()).toEqual({ bytes: 64, files: 1 });
    // Someone else naming the id changes nothing; the owner's abort frees the bytes.
    await expect(
      x.bob.action(api.attachments.finalize, {
        ...x.w,
        teamId: x.s.teamA,
        ...root,
        attachmentId: start.attachmentId,
      }),
    ).rejects.toMatchObject(code("VALIDATION", { reason: "missing" }));
    expect(await x.counter()).toEqual({ bytes: 64, files: 1 });
    await expect(
      x.alice.action(api.attachments.finalize, {
        ...x.w,
        teamId: x.s.teamA,
        ...root,
        attachmentId: start.attachmentId,
      }),
    ).rejects.toMatchObject(code("VALIDATION", { reason: "missing" }));
    expect(await x.rows()).toHaveLength(0);
    expect(await x.counter()).toEqual({ bytes: 0, files: 0 });
  });

  it("refuses a finalize that names no reservation", async () => {
    const x = await setup();
    const stored = await x.store(bytesOf(PNG, 32));
    await expect(
      x.alice.action(api.attachments.finalize, {
        ...x.w,
        ...x.target,
        storageId: stored,
      }),
    ).rejects.toMatchObject(code("VALIDATION", { field: "attachmentId" }));
    await expect(x.finalize(x.alice, stored, newLogicalId(), x.target)).rejects.toMatchObject(
      code("VALIDATION", { reason: "unreserved" }),
    );
  });
});

describe("the operator's view of files and bytes per workspace", () => {
  env();

  it("lists plan, cap, reserved bytes and files, largest first, and one workspace on request", async () => {
    const x = await setup();
    await x.upload(bytesOf(PNG, 64));
    await x.ask(100);
    await x.setPlan("pro");
    const all = await x.t.query(internal.workspaceStorage.usage, {});
    expect(all.plans).toEqual({ free: 512_000_000, pro: 250_000_000_000, enterprise: null });
    expect(all.workspaces).toEqual([
      {
        workspaceId: x.s.workspaceId,
        plan: "pro",
        limitBytes: 250_000_000_000,
        reservedBytes: 164,
        files: 2,
      },
    ]);
    const empty = await x.t.query(internal.workspaceStorage.usage, { workspaceId: newLogicalId() });
    expect(empty.workspaces[0]).toMatchObject({ plan: "free", reservedBytes: 0, files: 0 });
  });

  it("recounts a workspace from its rows, for rows written before the counter existed", async () => {
    const x = await setup();
    await x.t.run(async (ctx) => {
      for (const size of [10, 20]) {
        await ctx.db.insert("attachments", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "issue",
          rootId: newLogicalId(),
          storageId: await ctx.storage.store(new Blob([new Uint8Array(size)])),
          contentType: "image/png",
          size,
          sha256: `h${size}`,
          uploadedBy: { kind: "member", id: x.s.alice.memberId },
          state: "attached",
          createdAt: Date.now(),
        });
      }
    });
    expect(await x.counter()).toEqual({ bytes: 0, files: 0 });
    const result = await x.t.mutation(internal.workspaceStorage.recount, x.w);
    expect(result).toEqual({ before: { bytes: 0, files: 0 }, after: { bytes: 30, files: 2 } });
    await x.expectCounterMatchesRows();
  });
});

describe("workspaceQuotas:getWorkspaceStorageUsage", () => {
  env();

  it("returns zero bytes, zero files and the default convex store when no storage row exists", async () => {
    const x = await setup();
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    const carol = x.t.withIdentity(x.s.carol.identity);
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 0,
      files: 0,
      store: "convex",
    });
    expect(await carol.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 0,
      files: 0,
      store: "convex",
    });
  });

  it("returns the workspace's reserved bytes and file count for owners and admins, isolated per workspace", async () => {
    const x = await setup();
    await x.upload(bytesOf(PNG, 64));
    await x.ask(100);
    await x.t.run((ctx) =>
      ctx.db.insert("workspaceStorage", {
        workspaceId: newLogicalId(),
        bytes: 999_999,
        files: 99,
        updatedAt: Date.now(),
      }),
    );
    const olivia = x.t.withIdentity(x.s.olivia.identity);
    const carol = x.t.withIdentity(x.s.carol.identity);
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 164,
      files: 2,
      store: "convex",
    });
    expect(await carol.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 164,
      files: 2,
      store: "convex",
    });
  });

  it("reports r2 when ATTACHMENT_STORE is r2, and null when ATTACHMENT_STORE is invalid", async () => {
    const x = await setup();
    await x.setCounter(2_000, 4);
    const olivia = x.t.withIdentity(x.s.olivia.identity);

    vi.stubEnv("ATTACHMENT_STORE", "r2");
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 2_000,
      files: 4,
      store: "r2",
    });

    vi.stubEnv("ATTACHMENT_STORE", "s3");
    expect(await olivia.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w)).toEqual({
      bytes: 2_000,
      files: 4,
      store: null,
    });
  });

  it("refuses a plain member with FORBIDDEN", async () => {
    const x = await setup();
    await x.setCounter(1_000, 3);
    await expect(
      x.alice.query(api.workspaceQuotas.getWorkspaceStorageUsage, x.w),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });
});
