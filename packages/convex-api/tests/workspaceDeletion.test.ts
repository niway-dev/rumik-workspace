import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { WORKSPACE_MANIFEST } from "../convex/lib/workspaceManifest";
import { outcomeOf } from "./crossTeamWorld";
import { DAY_MS, markDeleting } from "./deletionHelpers";
import {
  allRows,
  belongsTo,
  DEPLOYMENT_TABLES,
  drain,
  fillWorkspace,
  newDeletionTest,
  seedDeploymentRows,
  storesOf,
  TABLES,
  type FilledWorkspace,
} from "./deletionWorld";
import { identityFor, type TestConvex } from "./helpers";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

const codeOf = async (run: () => Promise<unknown>) => {
  const outcome = await outcomeOf(run);
  return outcome.ok ? "ok" : outcome.code;
};

async function twoWorkspaces() {
  const t = newDeletionTest();
  await seedDeploymentRows(t);
  const acme = await fillWorkspace(t, { slug: "acme" });
  const other = await fillWorkspace(t, { slug: "globex" });
  return { t, acme, other };
}

const request = (t: TestConvex, slug: string, confirmSlug: string | null = slug) =>
  t.action(internal.workspaceDeletion.requestWorkspaceDeletion, {
    slug,
    ...(confirmSlug === null ? {} : { confirmSlug }),
  });

const cancel = (t: TestConvex, slug: string, confirmSlug: string | null = slug) =>
  t.action(internal.workspaceDeletion.cancelWorkspaceDeletion, {
    slug,
    ...(confirmSlug === null ? {} : { confirmSlug }),
  });

const purge = (t: TestConvex, slug: string, confirmSlug: string | null = slug) =>
  t.action(internal.workspaceDeletion.purgeWorkspace, {
    slug,
    ...(confirmSlug === null ? {} : { confirmSlug }),
  });

const report = (t: TestConvex, workspaceId: string) =>
  t.action(internal.workspaceDeletion.workspaceDeletionReport, { workspaceId });

async function requestAndWait(t: TestConvex, slug: string) {
  await request(t, slug);
  vi.setSystemTime(Date.now() + 15 * DAY_MS);
}

async function purgeAll(t: TestConvex, slug: string) {
  await requestAndWait(t, slug);
  await purge(t, slug);
  await drain(t);
}

const workspaceRow = async (t: TestConvex, workspaceId: string) =>
  await t.run(
    async (ctx) =>
      await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", workspaceId))
        .first(),
  );

async function cancelPendingBatches(t: TestConvex) {
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending" && job.name.includes("purgeBatch")) {
        await ctx.scheduler.cancel(job._id);
      }
    }
  });
}

async function survivors(t: TestConvex, deleted: FilledWorkspace) {
  const rows = await allRows(t);
  return Object.fromEntries(
    TABLES.filter((table) => table !== "auditEvents").map((table) => [
      table,
      rows[table].filter((row) => !belongsTo(deleted, table, row)),
    ]),
  );
}

async function expectGone(t: TestConvex, world: FilledWorkspace) {
  const rows = await allRows(t);
  for (const table of TABLES) {
    if (table === "auditEvents") continue;
    expect(
      rows[table].filter((row) => belongsTo(world, table, row)),
      table,
    ).toEqual([]);
  }
  const left = await report(t, world.workspaceId);
  expect(left.total).toBe(0);
  expect(Object.values(left.rows).filter((count) => count !== 0)).toEqual([]);
  const stores = await storesOf(t, world);
  expect(stores.syncVersions).toEqual([null, null]);
  expect(stores.presence).toBe(0);
  expect(stores.file).toBe(false);
  expect(stores.exportFile).toBe(false);
  expect(stores.materializeJob).toBe("canceled");
  expect(stores.expireJob).toBe("canceled");
}

const intact = {
  syncVersions: [1, 1],
  presence: 1,
  file: true,
  exportFile: true,
  materializeJob: "pending",
  expireJob: "pending",
};

describe("the manifest", () => {
  it("has a rule for every table in the schema", () => {
    expect(Object.keys(WORKSPACE_MANIFEST).sort()).toEqual([...TABLES].sort());
  });

  it("is exercised by a fixture that fills every table a workspace can own", async () => {
    const { t, acme } = await twoWorkspaces();
    const rows = await allRows(t);
    for (const table of TABLES) {
      if (DEPLOYMENT_TABLES.includes(table)) continue;
      expect(
        rows[table].some((row) => belongsTo(acme, table, row)),
        table,
      ).toBe(true);
    }
    expect(await storesOf(t, acme)).toEqual(intact);
  });
});

describe("requesting a deletion", () => {
  it("only counts without the typed slug", async () => {
    const { t, acme } = await twoWorkspaces();
    const before = await allRows(t);

    const result = await request(t, "acme", null);

    expect(result.dryRun).toBe(true);
    expect(result.workspaceId).toBe(acme.workspaceId);
    expect(result.counts?.docs).toBe(2);
    expect(result.counts?.bodies).toBe(3);
    expect(await allRows(t)).toEqual(before);
  });

  it("refuses a slug typed wrong and changes nothing", async () => {
    const { t } = await twoWorkspaces();
    const before = await allRows(t);

    expect(await codeOf(() => request(t, "acme", "acm"))).toBe("VALIDATION");
    expect(await codeOf(() => request(t, "nope"))).toBe("NOT_FOUND");
    expect(await allRows(t)).toEqual(before);
  });

  it("starts the waiting period, keeps its clock and records it", async () => {
    const { t, acme, other } = await twoWorkspaces();
    const now = Date.now();

    await request(t, "acme");
    const first = (await workspaceRow(t, acme.workspaceId))?.deletion;
    vi.setSystemTime(now + DAY_MS);
    await request(t, "acme");

    expect(first?.requestedAt).toBeGreaterThanOrEqual(now);
    expect(first?.requestedAt).toBeLessThan(now + 1000);
    expect(first?.purgeAfter).toBe((first?.requestedAt ?? 0) + 14 * DAY_MS);
    expect((await workspaceRow(t, acme.workspaceId))?.deletion).toEqual(first);
    expect((await workspaceRow(t, other.workspaceId))?.deletion).toBeUndefined();
    const events = (await allRows(t)).auditEvents.filter(
      (row) => row["action"] === "workspace.deletion_requested",
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      workspaceId: acme.workspaceId,
      actor: { kind: "operator" },
    });
  });
});

describe("cancelling a deletion", () => {
  it("gives the members their access back", async () => {
    const { t, acme } = await twoWorkspaces();
    const member = t.withIdentity(identityFor(acme.email));
    const mine = async () =>
      (await member.query(api.workspaces.listMyWorkspaces, {})).map((w) => w.workspaceId);

    await request(t, "acme");
    expect(await mine()).toEqual([]);
    await cancel(t, "acme");

    expect(await mine()).toEqual([acme.workspaceId]);
    expect((await workspaceRow(t, acme.workspaceId))?.deletion).toBeUndefined();
    expect(
      (await allRows(t)).auditEvents.filter(
        (row) => row["action"] === "workspace.deletion_cancelled",
      ),
    ).toHaveLength(1);
  });

  it("only counts without the typed slug, and needs a pending deletion", async () => {
    const { t, acme } = await twoWorkspaces();
    expect(await codeOf(() => cancel(t, "acme"))).toBe("CONFLICT");
    await request(t, "acme");
    const before = await allRows(t);

    expect((await cancel(t, "acme", null)).dryRun).toBe(true);
    expect(await codeOf(() => cancel(t, "acme", "globex"))).toBe("VALIDATION");

    expect(await allRows(t)).toEqual(before);
    expect((await workspaceRow(t, acme.workspaceId))?.deletion).toBeDefined();
  });

  it("is refused once the purge has started", async () => {
    const { t, acme } = await twoWorkspaces();
    await requestAndWait(t, "acme");
    await purge(t, "acme");

    expect(await codeOf(() => cancel(t, "acme"))).toBe("CONFLICT");
    expect((await workspaceRow(t, acme.workspaceId))?.deletion?.purgingAt).toBeDefined();
  });
});

describe("purging", () => {
  it("is refused during the waiting period and without a request", async () => {
    const { t } = await twoWorkspaces();
    expect(await codeOf(() => purge(t, "acme"))).toBe("CONFLICT");
    await request(t, "acme");
    const before = await allRows(t);

    expect(await codeOf(() => purge(t, "acme"))).toBe("CONFLICT");
    vi.setSystemTime(Date.now() + 15 * DAY_MS);
    expect((await purge(t, "acme", null)).dryRun).toBe(true);
    expect(await codeOf(() => purge(t, "acme", "globex"))).toBe("VALIDATION");

    expect(await allRows(t)).toEqual(before);
  });

  it("ignores a batch for a workspace whose purge has not started", async () => {
    const { t, acme } = await twoWorkspaces();
    await request(t, "acme");
    const before = await allRows(t);

    const result = await t.mutation(internal.workspaceDeletion.purgeBatch, {
      workspaceId: acme.workspaceId,
    });

    expect(result.status).toBe("skipped");
    expect(await allRows(t)).toEqual(before);
  });

  it("empties every table and store of one workspace and leaves the other untouched", async () => {
    const { t, acme, other } = await twoWorkspaces();
    const before = await survivors(t, acme);
    expect((await report(t, acme.workspaceId)).total).toBeGreaterThan(40);

    await purgeAll(t, "acme");

    await expectGone(t, acme);
    expect(await survivors(t, acme)).toEqual(before);
    expect(await storesOf(t, other)).toEqual(intact);
    const events = (await allRows(t)).auditEvents.filter(
      (row) => row["workspaceId"] === acme.workspaceId,
    );
    expect(events.map((row) => row["action"])).toEqual([
      "workspace.created",
      "workspace.deletion_requested",
      "workspace.purged",
    ]);
  });

  it("is started by the daily job only after the waiting period", async () => {
    const { t, acme, other } = await twoWorkspaces();
    await request(t, "acme");

    vi.setSystemTime(Date.now() + 13 * DAY_MS);
    expect(await t.mutation(internal.workspaceDeletion.startDuePurges, {})).toBe(0);
    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    expect(await t.mutation(internal.workspaceDeletion.startDuePurges, {})).toBe(1);
    await drain(t);

    await expectGone(t, acme);
    expect(await workspaceRow(t, other.workspaceId)).not.toBeNull();
    expect(await storesOf(t, other)).toEqual(intact);
  });

  it("resumes after a stop at any batch", async () => {
    let stops = 1;
    let finished = false;
    while (!finished) {
      const { t, acme, other } = await twoWorkspaces();
      const before = await survivors(t, acme);
      await requestAndWait(t, "acme");
      await purge(t, "acme");
      await cancelPendingBatches(t);

      let position: { step: number; epoch?: number } | undefined;
      for (let batch = 0; batch < stops && !finished; batch++) {
        const result = await t.mutation(internal.workspaceDeletion.purgeBatch, {
          workspaceId: acme.workspaceId,
          ...(position === undefined ? {} : { position }),
        });
        await cancelPendingBatches(t);
        finished = result.status === "done";
        position = result.next;
      }

      expect(await t.mutation(internal.workspaceDeletion.startDuePurges, {})).toBe(
        finished ? 0 : 1,
      );
      await drain(t);

      await expectGone(t, acme);
      expect(await survivors(t, acme)).toEqual(before);
      expect(await storesOf(t, other)).toEqual(intact);
      stops += 1;
    }
    expect(stops).toBeGreaterThan(10);
  }, 120_000);

  it("can be run twice, at once and again afterwards", async () => {
    const { t, acme } = await twoWorkspaces();
    const before = await survivors(t, acme);
    await requestAndWait(t, "acme");

    await purge(t, "acme");
    await purge(t, "acme");
    await t.mutation(internal.workspaceDeletion.startDuePurges, {});
    await drain(t);
    const after = await allRows(t);

    await expectGone(t, acme);
    expect(await survivors(t, acme)).toEqual(before);
    expect(await codeOf(() => purge(t, "acme"))).toBe("NOT_FOUND");
    expect(
      (
        await t.mutation(internal.workspaceDeletion.purgeBatch, {
          workspaceId: acme.workspaceId,
        })
      ).status,
    ).toBe("skipped");
    expect(await allRows(t)).toEqual(after);
  });

  it("takes several batches for more rows than one batch may hold", async () => {
    const { t, acme } = await twoWorkspaces();
    const many = 650;
    await t.run(async (ctx) => {
      for (let index = 0; index < many; index++) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: acme.workspaceId,
          rootKind: "doc",
          rootId: acme.doc,
          body: "one of many",
          author: { kind: "system", id: "system" },
          createdAt: index,
        });
        await ctx.db.insert("labels", {
          id: newLogicalId(),
          workspaceId: acme.workspaceId,
          scopeKey: "ws",
          rev: 1,
          createdAt: 0,
          updatedAt: 0,
          createdBy: { kind: "system", id: "system" },
          name: `label ${index}`,
          color: "#000",
        });
      }
    });

    await purgeAll(t, "acme");

    await expectGone(t, acme);
  });

  it("keeps a GitHub token that another workspace's installation still uses", async () => {
    const t = newDeletionTest();
    const acme = await fillWorkspace(t, { slug: "acme", installationId: "shared" });
    const other = await fillWorkspace(t, { slug: "globex", installationId: "shared" });

    await purgeAll(t, "acme");

    const rows = await allRows(t);
    expect(rows.githubInstallationTokens).toHaveLength(1);
    expect(rows.githubInstallations.map((row) => row["workspaceId"])).toEqual([other.workspaceId]);
    expect((await report(t, acme.workspaceId)).total).toBe(0);
  });

  it("never follows a parent id into another workspace's rows", async () => {
    const { t, acme, other } = await twoWorkspaces();
    await t.run(async (ctx) => {
      await ctx.db.insert("comments", {
        id: newLogicalId(),
        workspaceId: other.workspaceId,
        rootKind: "doc",
        rootId: acme.doc,
        body: "same root id, other workspace",
        author: { kind: "system", id: "system" },
        createdAt: 1,
      });
    });
    const before = await survivors(t, acme);

    await purgeAll(t, "acme");

    expect(await survivors(t, acme)).toEqual(before);
    await expectGone(t, acme);
  });

  it("is not raced by the Trash purge", async () => {
    const { t, acme } = await twoWorkspaces();
    await markDeleting(t, acme.workspaceId);
    const target = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", acme.workspaceId))
        .first();
      if (row?.deletion === undefined) throw new Error("not pending");
      await ctx.db.patch(row._id, { deletion: { ...row.deletion, purgingAt: Date.now() } });
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", acme.issue))
        .first();
      if (issue === null) throw new Error("no issue");
      await ctx.db.patch(issue._id, { deletedAt: 1, archivedAt: 1 });
      return issue._id;
    });

    const result = await t.mutation(internal.trashRetention.purgeRoot, {
      target: { table: "issues", id: target },
    });

    expect(result).toBe("skipped");
  });
});
