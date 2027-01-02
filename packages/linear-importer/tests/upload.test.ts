import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLinearClient } from "../src/linear";
import type { ImportKind } from "../src/plan";
import { prepareBundle } from "../src/prepare";
import { ImportBlockedError, formatReport, uploadBundle, type UploadOptions } from "../src/upload";
import { fakeLinear } from "./fixtures/linear";
import { TARGET, fakeConvex, type FakeConvex } from "./fixtures/target";

let dir: string;
let bundleDir: string;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "linear-upload-"));
  bundleDir = join(dir, "bundle");
  await prepareBundle({
    linear: createLinearClient({
      apiKey: "k",
      fetch: fakeLinear().fetch,
      sleep: async () => undefined,
    }),
    teamKeys: ["ENG"],
    includeClosed: false,
    outDir: bundleDir,
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const upload = (convex: FakeConvex, overrides: Partial<UploadOptions> = {}) =>
  uploadBundle({
    bundleDir,
    convex: convex.runner,
    workspaceSlug: "acme",
    teamMap: { ENG: "RMK" },
    dryRun: false,
    log: () => undefined,
    ...overrides,
  });

const writes = (convex: FakeConvex) =>
  convex.calls.filter((c) => c.fn === "linearImport:importBatch");

describe("uploadBundle: dry run", () => {
  it("prints counts and every mapping gap and writes nothing", async () => {
    const convex = fakeConvex();
    const report = await upload(convex, { dryRun: true });
    expect(writes(convex)).toHaveLength(0);
    expect(convex.mapped.size).toBe(0);
    expect(report.dryRun).toBe(true);
    expect(report.counts.issue).toMatchObject({ planned: 2, existing: 0 });
    expect(report.gaps.length).toBeGreaterThan(0);
    const text = formatReport(report);
    expect(text).toContain("DRY RUN: nothing was written.");
    expect(text).toContain("nobody@elsewhere.test");
    expect(text).toMatch(/issues\s+2/);
  });

  it("reports what a previous run already imported", async () => {
    const convex = fakeConvex();
    await upload(convex);
    const report = await upload(convex, { dryRun: true });
    expect(report.counts.issue).toMatchObject({ planned: 2, existing: 2 });
    expect(formatReport(report)).toMatch(/issues\s+2\s+2\s+0/);
  });

  it("prints what it repaired in a description", async () => {
    const report = await upload(fakeConvex(), { dryRun: true });
    const repair = { issue: "ENG-1", line: 2, construct: "htmlComment", action: "removed" };
    const text = formatReport({ ...report, repairs: [repair] });
    expect(text).toContain("Descriptions repaired (1 changes):");
    expect(text).toContain("  - ENG-1 line 2: htmlComment removed");
    const failed = { ...repair, reason: "TypeError" };
    expect(formatReport({ ...report, repairs: [failed] })).toContain("removed (TypeError)");
  });

  it("returns error gaps instead of throwing", async () => {
    const report = await upload(fakeConvex(), { dryRun: true, teamMap: { ENG: "MISSING" } });
    expect(report.gaps.some((g) => g.level === "error")).toBe(true);
    expect(formatReport(report)).toContain("ERROR");
  });
});

describe("uploadBundle: guards", () => {
  it("is an error to map a Linear team the bundle did not fetch", async () => {
    const convex = fakeConvex();
    const report = await upload(convex, { dryRun: true, teamMap: { ENG: "RMK", OPS: "RMK" } });
    expect(report.gaps).toContainEqual(
      expect.objectContaining({
        level: "error",
        message: expect.stringContaining("OPS is not in the bundle"),
      }),
    );
    await expect(upload(convex, { teamMap: { ENG: "RMK", OPS: "RMK" } })).rejects.toBeInstanceOf(
      ImportBlockedError,
    );
    expect(writes(convex)).toHaveLength(0);
  });

  it("reports an item too large for one call and goes on with the rest", async () => {
    const convex = fakeConvex();
    const report = await upload(convex, { maxBatchBytes: 350 });
    expect(report.failures.length).toBeGreaterThan(0);
    expect(report.failures[0]!.error).toContain("too large to send");
    expect(report.counts.status.created).toBe(3);
    expect(report.counts.issue.failed + report.counts.issue.created).toBe(2);
  });

  it("predicts in a dry run what the server will adopt", async () => {
    const convex = fakeConvex({
      target: {
        ...TARGET,
        statuses: [{ id: "st-1", teamId: "team-rmk", name: " backlog ", category: "backlog" }],
        labels: [{ id: "lb-1", scopeKey: "ws", name: "BUG" }],
      },
    });
    const report = await upload(convex, { dryRun: true });
    expect(report.counts.status.adopted).toBe(1);
    expect(report.counts.label.adopted).toBe(1);
    expect(formatReport(report)).toContain("would adopt");
  });
});

describe("uploadBundle: real run", () => {
  it("imports in dependency order and returns the new keys", async () => {
    const convex = fakeConvex();
    const report = await upload(convex);
    const kinds = convex.batches.flat().map((i) => i.kind);
    const firstIndex = (kind: ImportKind) => kinds.indexOf(kind);
    expect(firstIndex("status")).toBeLessThan(firstIndex("label"));
    expect(firstIndex("label")).toBeLessThan(firstIndex("project"));
    expect(firstIndex("project")).toBeLessThan(firstIndex("issue"));
    expect(firstIndex("issue")).toBeLessThan(firstIndex("comment"));
    expect(report.counts.issue).toMatchObject({ planned: 2, created: 2, failed: 0 });
    expect(report.counts.comment.created).toBe(3);
    expect(report.keys).toEqual(["RMK-" + (3 + 3 + 2 + 1), "RMK-" + (3 + 3 + 2 + 2)]);
  });

  it("sends the owner's acting member and workspace with every batch", async () => {
    const convex = fakeConvex();
    await upload(convex, { actingEmail: "owner@example.com" });
    for (const call of writes(convex)) {
      expect(call.args).toMatchObject({
        workspaceId: TARGET.workspaceId,
        actingMemberId: TARGET.actingMemberId,
      });
    }
    const describe = convex.calls.find((c) => c.fn === "linearImport:describeTarget")!;
    expect(describe.args).toEqual({ workspaceSlug: "acme", actingEmail: "owner@example.com" });
  });

  it("sends many items per call, not one call per record", async () => {
    const convex = fakeConvex();
    await upload(convex);
    const total = convex.batches.flat().length;
    expect(total).toBe(3 + 3 + 2 + 2 + 3);
    expect(writes(convex).length).toBe(1);
  });

  it("splits into batches by item count and by size", async () => {
    const byCount = fakeConvex();
    await upload(byCount, { maxBatchItems: 4 });
    expect(byCount.batches.map((b) => b.length)).toEqual([4, 4, 4, 1]);
    const bySize = fakeConvex();
    await upload(bySize, { maxBatchBytes: 2000 });
    expect(bySize.batches.length).toBeGreaterThan(1);
    expect(bySize.batches.flat()).toHaveLength(13);
  });

  it("is idempotent: a second run creates nothing and sends nothing", async () => {
    const convex = fakeConvex();
    await upload(convex);
    const callsAfterFirst = writes(convex).length;
    const second = await upload(convex);
    expect(writes(convex)).toHaveLength(callsAfterFirst);
    expect(second.counts.issue).toMatchObject({ planned: 2, existing: 2, created: 0 });
    expect(second.counts.comment).toMatchObject({ existing: 3, created: 0 });
    expect(second.keys).toEqual([]);
    expect(convex.mapped.size).toBe(13);
  });

  it("retries a batch that fails as a whole and then finishes", async () => {
    const convex = fakeConvex({ failFirstBatches: 2 });
    const lines: string[] = [];
    const report = await upload(convex, { log: (l) => lines.push(l) });
    expect(lines.filter((l) => l.startsWith("Batch failed"))).toHaveLength(2);
    expect(report.counts.issue.created).toBe(2);
    expect(convex.mapped.size).toBe(13);
  });

  it("gives up on a batch after three failed attempts, keeping what earlier batches imported", async () => {
    const convex = fakeConvex({ failFirstBatches: 3 });
    await expect(upload(convex)).rejects.toThrow("connection reset");
    expect(convex.mapped.size).toBe(0);
    // A later run starts over and imports everything: nothing was half written.
    const report = await upload(convex);
    expect(report.counts.issue.created).toBe(2);
  });

  it("skips items that already have a mapping, so a half-finished run resumes where it stopped", async () => {
    const convex = fakeConvex();
    convex.mapped.add("status:s-backlog");
    convex.mapped.add("issue:i-parent");
    const report = await upload(convex);
    const sent = convex.batches.flat().map((i) => `${i.kind}:${i.linearId}`);
    expect(sent).not.toContain("status:s-backlog");
    expect(sent).not.toContain("issue:i-parent");
    expect(report.counts.status).toMatchObject({ planned: 3, existing: 1, created: 2 });
    expect(report.counts.issue).toMatchObject({ planned: 2, existing: 1, created: 1 });
  });

  it("records an item the server rejected and goes on with the rest", async () => {
    const convex = fakeConvex({ failItem: "i-child" });
    const report = await upload(convex);
    expect(report.counts.issue).toMatchObject({ created: 1, failed: 1 });
    expect(report.failures).toEqual([{ kind: "issue", linearId: "i-child", error: "rejected" }]);
    expect(formatReport(report)).toContain("issue i-child: rejected");
  });

  it("refuses to write while the mapping has an error", async () => {
    const convex = fakeConvex();
    const error = await upload(convex, { teamMap: { ENG: "MISSING" } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ImportBlockedError);
    expect((error as ImportBlockedError).report.gaps.some((g) => g.level === "error")).toBe(true);
    expect(writes(convex)).toHaveLength(0);
  });
});
