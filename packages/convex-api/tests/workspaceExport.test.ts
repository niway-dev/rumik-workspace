import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { MANIFEST_TABLES, ruleOf } from "../convex/lib/workspaceManifest";
import schema from "../convex/schema";
import { OMITTED_FIELDS } from "../convex/workspaceExport";
import { outcomeOf } from "./crossTeamWorld";
import { DAY_MS } from "./deletionHelpers";
import {
  allRows,
  drain,
  fillWorkspace,
  newDeletionTest,
  seedDeploymentRows,
  TABLES,
} from "./deletionWorld";
import type { TestConvex } from "./helpers";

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

const exportWorkspace = (t: TestConvex, slug: string, confirmSlug: string | null = slug) =>
  t.action(internal.workspaceExport.exportWorkspace, {
    slug,
    ...(confirmSlug === null ? {} : { confirmSlug }),
  });

const storedFiles = (t: TestConvex) =>
  t.run(async (ctx) => (await ctx.db.system.query("_storage").collect()).map((file) => file._id));

const textOf = (t: TestConvex, storageId: Id<"_storage">) =>
  t.run(async (ctx) => {
    const blob = await ctx.storage.get(storageId);
    if (blob === null) throw new Error("the export file is gone");
    return await blob.text();
  });

async function exported(t: TestConvex, slug: string) {
  const result = await exportWorkspace(t, slug);
  const rows: Record<string, Record<string, unknown>[]> = {};
  let text = "";
  for (const file of result.files ?? []) {
    const content = await textOf(t, file.storageId);
    text += content;
    const lines = content.split("\n").filter((line) => line !== "");
    expect(lines).toHaveLength(file.rows);
    (rows[file.table] ??= []).push(
      ...lines.map((line) => JSON.parse(line) as Record<string, unknown>),
    );
  }
  return { result, rows, text };
}

function fieldNames(value: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) fieldNames(item, into);
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      into.add(key);
      fieldNames(item, into);
    }
  }
  return into;
}

describe("exporting a workspace", () => {
  it("only counts without the typed slug, and writes nothing", async () => {
    const { t } = await twoWorkspaces();
    const rows = await allRows(t);
    const files = await storedFiles(t);

    const result = await exportWorkspace(t, "acme", null);

    expect(result.dryRun).toBe(true);
    expect(result.counts.docs).toBe(1);
    expect(result.counts.issues).toBe(1);
    expect(result.files).toBeUndefined();
    expect(await codeOf(() => exportWorkspace(t, "acme", "globex"))).toBe("VALIDATION");
    expect(await codeOf(() => exportWorkspace(t, "nope"))).toBe("NOT_FOUND");
    expect(await allRows(t)).toEqual(rows);
    expect(await storedFiles(t)).toEqual(files);
  });

  it("writes a row of every exported table and lists what it leaves out", async () => {
    const { t, acme } = await twoWorkspaces();

    const { result, rows } = await exported(t, "acme");

    expect([...Object.keys(rows), ...result.excluded.tables].sort()).toEqual([...TABLES].sort());
    for (const [table, list] of Object.entries(rows)) expect(list.length, table).toBeGreaterThan(0);
    expect(result.excluded.scopes).toBe("user:");
    expect(rows["workspaces"]).toEqual([expect.objectContaining({ id: acme.workspaceId })]);
    expect(rows["attachments"]).toEqual([
      expect.objectContaining({ id: acme.attachment, storageId: acme.storageId }),
    ]);
    expect(rows["bodies"]?.map((row) => row["rootId"]).sort()).toEqual(
      [acme.doc, acme.issue].sort(),
    );
  });

  it("holds no secret field, no private content and nothing of another workspace", async () => {
    const { t, other } = await twoWorkspaces();

    const { rows, text } = await exported(t, "acme");

    const names = [...fieldNames(Object.values(rows), new Set())];
    expect(
      names.filter((name) => /hash|token|secret|encrypted|^userId$|JobId/i.test(name)),
    ).toEqual(["contentHash"]);
    for (const value of [
      "invitation-hash",
      "key-hash",
      "lease-hash",
      "state-hash",
      "encrypted-",
      "private-note-acme",
      "operator-note",
      "imported@acme.example",
      "private-label-acme",
      "Private doc of acme",
      "globex",
      other.workspaceId,
    ]) {
      expect(text, value).not.toContain(value);
    }
  });

  it("leaves out every secret field the schema declares for an exported table", () => {
    for (const table of MANIFEST_TABLES) {
      if (ruleOf(table).exported === "none") continue;
      const declared = schema.tables[table].validator;
      if (declared.kind !== "object") throw new Error(`${table} is not an object`);
      const omitted: readonly string[] = OMITTED_FIELDS[table] ?? [];
      const kept = Object.keys(declared.fields).filter((field) => !omitted.includes(field));
      expect(
        kept.filter((field) => /hash|token|secret|encrypted|^userId$|JobId/i.test(field)),
        table,
      ).toEqual(table === "docRevisions" ? ["contentHash"] : []);
    }
  });

  it("is recorded, and can be deleted afterwards", async () => {
    const { t, acme } = await twoWorkspaces();
    const files = await storedFiles(t);
    const result = await exportWorkspace(t, "acme");
    const exportId = result.exportId ?? "";

    expect(
      (await allRows(t)).auditEvents.filter((row) => row["action"] === "workspace.exported"),
    ).toEqual([expect.objectContaining({ workspaceId: acme.workspaceId })]);
    expect(
      await codeOf(() =>
        t.action(internal.workspaceExport.deleteExport, {
          slug: "globex",
          exportId,
          confirmSlug: "globex",
        }),
      ),
    ).toBe("NOT_FOUND");
    const dry = await t.action(internal.workspaceExport.deleteExport, { slug: "acme", exportId });
    expect(dry).toEqual({ dryRun: true, files: result.files?.length });
    await t.action(internal.workspaceExport.deleteExport, {
      slug: "acme",
      exportId,
      confirmSlug: "acme",
    });

    expect((await storedFiles(t)).sort()).toEqual([...files].sort());
    expect(
      (await allRows(t)).workspaceExportFiles.filter((row) => row["exportId"] === exportId),
    ).toEqual([]);
  });

  it("is kept from the daily file cleanup for seven days, then removed by it", async () => {
    const { t } = await twoWorkspaces();
    const result = await exportWorkspace(t, "acme");
    const ids = (result.files ?? []).map((file) => file.storageId);

    vi.setSystemTime(Date.now() + 6 * DAY_MS);
    await t.mutation(internal.attachments.collectGarbage, {});
    await drain(t);
    for (const id of ids) expect(await storedFiles(t)).toContain(id);

    vi.setSystemTime(Date.now() + 2 * DAY_MS);
    await t.mutation(internal.attachments.collectGarbage, {});
    await drain(t);
    for (const id of ids) expect(await storedFiles(t)).not.toContain(id);
    expect((await allRows(t)).workspaceExportFiles).toEqual([]);
  });

  it("works while a deletion is waiting, and not once the purge has started", async () => {
    const { t } = await twoWorkspaces();
    await t.action(internal.workspaceDeletion.requestWorkspaceDeletion, {
      slug: "acme",
      confirmSlug: "acme",
    });
    expect((await exportWorkspace(t, "acme")).files?.length).toBeGreaterThan(0);

    vi.setSystemTime(Date.now() + 15 * DAY_MS);
    await t.action(internal.workspaceDeletion.purgeWorkspace, {
      slug: "acme",
      confirmSlug: "acme",
    });

    expect(await codeOf(() => exportWorkspace(t, "acme"))).toBe("CONFLICT");
  });

  it("splits a table larger than a page into several files", async () => {
    const { t, acme } = await twoWorkspaces();
    const many = 120;
    await t.run(async (ctx) => {
      for (let index = 0; index < many; index++) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: acme.workspaceId,
          rootKind: "issue",
          rootId: acme.issue,
          body: `comment ${index}`,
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

    const { result, rows } = await exported(t, "acme");

    for (const table of ["comments", "labels"]) {
      expect(result.files?.filter((file) => file.table === table).length).toBeGreaterThan(2);
      expect(new Set(rows[table]?.map((row) => row["id"])).size).toBe(rows[table]?.length);
    }
    expect(rows["comments"]).toHaveLength(result.counts.comments ?? 0);
    expect(rows["comments"]?.length).toBeGreaterThan(many);
    expect(rows["labels"]?.length).toBeGreaterThan(many);
  });

  it("reads a child table from this workspace's rows, not the whole deployment", async () => {
    const t = newDeletionTest();
    const other = await fillWorkspace(t, { slug: "globex" });
    await t.run(async (ctx) => {
      for (let index = 0; index < 120; index++) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: other.workspaceId,
          rootKind: "issue",
          rootId: other.issue,
          body: "elsewhere",
          author: { kind: "system", id: "system" },
          createdAt: index,
        });
      }
    });
    const acme = await fillWorkspace(t, { slug: "acme" });

    const page = await t.query(internal.workspaceExport.exportPage, {
      workspaceId: acme.workspaceId,
      table: "comments",
      cursor: null,
    });

    expect(page.isDone).toBe(true);
    expect(page.lines).toHaveLength(2);
  });

  it("lists an export that failed part of the way, so it can be deleted", async () => {
    const { t } = await twoWorkspaces();
    const files = await storedFiles(t);
    const RealBlob = Blob;
    let written = 0;
    vi.stubGlobal(
      "Blob",
      class extends RealBlob {
        constructor(parts: BlobPart[], options?: BlobPropertyBag) {
          if (++written > 3) throw new Error("the storage is unavailable");
          super(parts, options);
        }
      },
    );
    await expect(exportWorkspace(t, "acme")).rejects.toThrow("unavailable");
    vi.unstubAllGlobals();

    const listed = await t.action(internal.workspaceExport.listExports, { slug: "acme" });
    expect(listed).toHaveLength(2);
    const partial = listed.find((entry) => entry.files === 3);
    expect(partial).toBeDefined();
    await t.action(internal.workspaceExport.deleteExport, {
      slug: "acme",
      exportId: partial?.exportId ?? "",
      confirmSlug: "acme",
    });
    expect((await storedFiles(t)).sort()).toEqual([...files].sort());
  });

  it("counts every file of a large export in a dry run", async () => {
    const { t, acme } = await twoWorkspaces();
    const exportId = newLogicalId();
    await t.run(async (ctx) => {
      for (let page = 0; page < 450; page++) {
        await ctx.db.insert("workspaceExportFiles", {
          workspaceId: acme.workspaceId,
          exportId,
          storageId: acme.exportStorageId,
          table: "comments",
          page,
          rows: 1,
          createdAt: Date.now(),
        });
      }
    });

    expect(
      await t.action(internal.workspaceExport.deleteExport, { slug: "acme", exportId }),
    ).toEqual({ dryRun: true, files: 450 });
  });
});
