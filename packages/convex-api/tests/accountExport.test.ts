import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { authRows, buildPersonWorld, EMAIL, NAME, OTHER_EMAIL } from "./accountWorld";
import { allRows, drain } from "./deletionWorld";
import { markDeleting, DAY_MS } from "./deletionHelpers";
import type { TestConvex } from "./helpers";

vi.setConfig({ testTimeout: 120_000 });

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const exportAccount = (t: TestConvex, confirmEmail?: string) =>
  t.action(internal.accountExport.exportAccount, {
    email: EMAIL,
    ...(confirmEmail === undefined ? {} : { confirmEmail }),
  });

async function readFiles(t: TestConvex) {
  return await t.run(async (ctx) => {
    const out: { table: string; workspaceId?: string; lines: Record<string, unknown>[] }[] = [];
    for (const file of await ctx.db.query("accountExportFiles").collect()) {
      const text = await (await ctx.storage.get(file.storageId))!.text();
      out.push({
        table: file.table,
        workspaceId: file.workspaceId,
        lines: text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      });
    }
    return out;
  });
}

describe("exporting an account", () => {
  it("only counts until the email is typed again", async () => {
    const world = await buildPersonWorld();
    const result = await exportAccount(world.t);

    expect(result.dryRun).toBe(true);
    expect(result.counts["notes"]).toBe(2);
    expect((await allRows(world.t)).accountExportFiles.map((f) => f["userId"])).not.toContain(
      world.userId,
    );
  });

  it("holds the profile, the memberships, the private scope and what they wrote", async () => {
    const world = await buildPersonWorld();
    await exportAccount(world.t, EMAIL);
    const files = await readFiles(world.t);
    const text = JSON.stringify(files);

    expect(files.find((file) => file.table === "profile")?.lines).toEqual([
      expect.objectContaining({ id: world.userId, email: EMAIL, name: NAME }),
    ]);
    for (const own of [world.acme, world.globex]) {
      for (const expected of [
        `Private doc of ${own.slug}`,
        `private-note-${own.slug}`,
        `private-label-${own.slug}`,
        `what the person wrote in ${own.slug}`,
        "Private folder",
        "Private view",
      ]) {
        expect(text, expected).toContain(expected);
      }
      const memberships = files
        .filter((file) => file.table === "members" && file.workspaceId === own.workspaceId)
        .flatMap((file) => file.lines);
      expect(memberships.map((line) => line["id"])).toEqual([own.member]);
      expect(text).not.toContain(`reply from somebody else in ${own.slug}`);
      expect(text).not.toContain(`second@${own.slug}.example`);
    }
    expect(text).not.toContain(OTHER_EMAIL);
    expect(text).not.toContain("initech.example");
    const auth = await authRows(world.t);
    for (const secret of [
      ...auth["session"]!.map((row) => row["token"]),
      ...auth["account"]!.map((row) => row["password"]),
      ...auth["twoFactor"]!.map((row) => row["secret"]),
      world.acme.agentToken,
    ]) {
      expect(text).not.toContain(String(secret));
    }
    for (const field of ["keyHash", "tokenHash", "expireJobId", "otSession", "userId"]) {
      expect(text, field).not.toContain(`"${field}"`);
    }
  });

  it("holds shared text only where the person wrote it last", async () => {
    const world = await buildPersonWorld();
    const { acme, globex } = world;
    await world.t.run(async (ctx) => {
      const bodyOf = async (rootId: string) =>
        (await ctx.db.query("bodies").collect()).find((row) => row.rootId === rootId)!;
      const rewritten = await bodyOf(acme.doc);
      await ctx.db.patch(rewritten._id, {
        contentJson: "rewritten by somebody else",
        updatedBy: { kind: "member", id: acme.member2 },
      });
      const doc = (await ctx.db.query("docs").collect()).find((row) => row.id === acme.doc)!;
      await ctx.db.patch(doc._id, {
        title: "Renamed by somebody else",
        createdBy: { kind: "member", id: acme.member },
      });
      const kept = await bodyOf(globex.doc);
      await ctx.db.patch(kept._id, {
        contentJson: "last written by the person",
        updatedBy: { kind: "member", id: globex.member },
      });
    });

    await exportAccount(world.t, EMAIL);

    const files = await readFiles(world.t);
    const text = JSON.stringify(files);
    expect(text).not.toContain("rewritten by somebody else");
    expect(text).not.toContain("Renamed by somebody else");
    expect(text).toContain("last written by the person");
    const reference = files
      .filter((file) => file.table === "docs")
      .flatMap((file) => file.lines)
      .find((line) => line["id"] === acme.doc);
    expect(reference).toEqual({
      id: acme.doc,
      number: 1,
      createdAt: expect.any(Number),
      createdBy: { kind: "member", id: acme.member },
    });
  });

  it("reads a private table through the person's scope only", async () => {
    const world = await buildPersonWorld();
    const { workspaceId, member, member2 } = world.acme;
    await world.t.run(async (ctx) => {
      const note = (await ctx.db.query("notes").collect()).find(
        (row) => row.workspaceId === workspaceId,
      )!;
      const { _id, _creationTime, ...fields } = note;
      for (let n = 0; n < 60; n++) {
        await ctx.db.insert("notes", {
          ...fields,
          id: newLogicalId(),
          scopeKey: `user:${member2}`,
        });
      }
    });

    const page = await world.t.query(internal.accountExport.exportPage, {
      workspaceId,
      memberId: member,
      table: "notes",
      cursor: null,
    });

    expect(page.isDone).toBe(true);
    expect(page.lines).toHaveLength(1);
  });

  it("names a partly written export so that it can be deleted", async () => {
    const world = await buildPersonWorld();
    await world.t.run((ctx) =>
      ctx.db.insert("accountDeletions", {
        userId: "invented-other-person",
        requestedAt: Date.now(),
        sessionTokens: [],
        workspaces: [{ workspaceId: world.acme.workspaceId }],
      }),
    );

    const failure = await exportAccount(world.t, EMAIL).then(
      () => null,
      (error: unknown) => String(error),
    );

    const listed = await world.t.query(internal.accountExport.listAccountExports, {
      userId: world.userId,
    });
    expect(listed).toHaveLength(1);
    expect(failure).toContain(listed[0]!.exportId);
    await world.t.action(internal.accountExport.deleteAccountExport, {
      userId: world.userId,
      exportId: listed[0]!.exportId,
    });
    expect(
      await world.t.query(internal.accountExport.listAccountExports, { userId: world.userId }),
    ).toEqual([]);
  });

  it("deletes its files after seven days", async () => {
    const world = await buildPersonWorld();
    await exportAccount(world.t, EMAIL);
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });

    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await world.t.mutation(internal.attachments.collectGarbage, {});
    await drain(world.t);
    const kept = (await allRows(world.t)).accountExportFiles.filter(
      (f) => f["userId"] === world.userId,
    );
    expect(kept.length).toBeGreaterThan(0);
    for (const file of kept) {
      expect(
        await world.t.run((ctx) => ctx.db.system.get(file["storageId"] as never)),
      ).not.toBeNull();
    }

    vi.setSystemTime(Date.now() + 6 * DAY_MS);
    await world.t.mutation(internal.attachments.collectGarbage, {});
    await drain(world.t);
    expect(
      (await allRows(world.t)).accountExportFiles.filter((f) => f["userId"] === world.userId),
    ).toEqual([]);
  });

  it("can be removed by hand, and goes when the account is deleted", async () => {
    const world = await buildPersonWorld();
    const first = await exportAccount(world.t, EMAIL);
    await exportAccount(world.t, EMAIL);
    await world.t.action(internal.accountExport.deleteAccountExport, {
      userId: world.userId,
      exportId: first.exportId!,
    });
    const left = (await allRows(world.t)).accountExportFiles.filter(
      (f) => f["userId"] === world.userId,
    );
    expect(left.length).toBeGreaterThan(0);
    expect(left.some((f) => f["exportId"] === first.exportId)).toBe(false);

    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    await drain(world.t);

    expect(
      (await allRows(world.t)).accountExportFiles.filter((f) => f["userId"] === world.userId),
    ).toEqual([]);
  });

  it("counts each stored export page once in the deletion report", async () => {
    const world = await buildPersonWorld();
    await exportAccount(world.t, EMAIL);
    const stored = (await allRows(world.t)).accountExportFiles.length;

    const report = await world.t.action(internal.accountDeletion.deleteAccount, { email: EMAIL });

    expect(report.rows["accountExportFiles"]).toBe(stored);
  });

  it("writes nothing more once the account is being deleted", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    const storageId = await world.t.run((ctx) => ctx.storage.store(new Blob(["late page\n"])));

    await expect(exportAccount(world.t, EMAIL)).rejects.toThrow(/CONFLICT/);
    expect(
      await world.t.mutation(internal.accountExport.recordFile, {
        userId: world.userId,
        exportId: "late-export",
        storageId,
        table: "profile",
        page: 0,
        rows: 1,
        startedAt: Date.now(),
      }),
    ).toBe(false);
    expect(await world.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  it("drops a workspace export page read before a member was anonymised", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    const startedAt = Date.now();
    const storageId = await world.t.run((ctx) =>
      ctx.storage.store(new Blob([`{"email":"${EMAIL}"}\n`])),
    );
    vi.setSystemTime(startedAt + 1000);
    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    await drain(world.t);

    const recorded = await world.t.mutation(internal.workspaceExport.recordFile, {
      workspaceId: world.acme.workspaceId,
      exportId: "slow-export",
      storageId,
      table: "members",
      page: 0,
      rows: 1,
      startedAt,
    });

    expect(recorded).toBe(false);
    expect(await world.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  it("drops a workspace export page read while the account is still being erased", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    vi.setSystemTime(Date.now() + 1000);
    const startedAt = Date.now();
    const storageId = await world.t.run((ctx) =>
      ctx.storage.store(new Blob([`{"actorName":"${NAME}"}\n`])),
    );

    const recorded = await world.t.mutation(internal.workspaceExport.recordFile, {
      workspaceId: world.acme.workspaceId,
      exportId: "during-export",
      storageId,
      table: "operations",
      page: 0,
      rows: 1,
      startedAt,
    });

    expect(recorded).toBe(false);
    expect(await world.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  it("drops another member's export page read while the account is being erased", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    const storageId = await world.t.run((ctx) =>
      ctx.storage.store(new Blob([`{"actorName":"${NAME}"}\n`])),
    );

    const recorded = await world.t.mutation(internal.accountExport.recordFile, {
      userId: "invented-other-person",
      workspaceId: world.acme.workspaceId,
      exportId: "their-export",
      storageId,
      table: "notifications",
      page: 0,
      rows: 1,
      startedAt: Date.now(),
    });

    expect(recorded).toBe(false);
  });

  it("takes other members' stored export pages of a shared workspace", async () => {
    const world = await buildPersonWorld();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    const storageId = await world.t.run((ctx) =>
      ctx.storage.store(new Blob([`{"actorName":"${NAME}"}\n`])),
    );
    await world.t.mutation(internal.accountExport.recordFile, {
      userId: "invented-other-person",
      workspaceId: world.acme.workspaceId,
      exportId: "their-export",
      storageId,
      table: "notifications",
      page: 0,
      rows: 1,
      startedAt: Date.now(),
    });

    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    await drain(world.t);

    expect(await world.t.run((ctx) => ctx.db.system.get(storageId))).toBeNull();
  });

  it("leaves out a workspace whose purge has started", async () => {
    const world = await buildPersonWorld();
    await markDeleting(world.t, world.acme.workspaceId);
    await world.t.run(async (ctx) => {
      const row = await ctx.db
        .query("workspaces")
        .withIndex("by_logical_id", (q) => q.eq("id", world.acme.workspaceId))
        .first();
      await ctx.db.patch(row!._id, { deletion: { ...row!.deletion!, purgingAt: Date.now() } });
    });

    await exportAccount(world.t, EMAIL);

    const text = JSON.stringify(await readFiles(world.t));
    expect(text).not.toContain("private-note-acme");
    expect(text).toContain("private-note-globex");
  });
});
