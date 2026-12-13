import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLE_VERSION, readBundle } from "../src/bundle";
import { createLinearClient } from "../src/linear";
import { prepareBundle } from "../src/prepare";
import { fakeLinear } from "./fixtures/linear";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "linear-bundle-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const client = () =>
  createLinearClient({ apiKey: "k", fetch: fakeLinear().fetch, sleep: async () => undefined });

describe("prepareBundle", () => {
  it("writes an inspectable bundle: manifest, JSON without long text, and Markdown files", async () => {
    const out = join(dir, "bundle");
    const manifest = await prepareBundle({
      linear: client(),
      teamKeys: ["ENG"],
      includeClosed: false,
      outDir: out,
      now: () => new Date("2026-12-12T10:00:00.000Z"),
    });
    expect(manifest).toEqual({
      version: BUNDLE_VERSION,
      fetchedAt: "2026-12-12T10:00:00.000Z",
      teamKeys: ["ENG"],
      includeClosed: false,
      counts: { teams: 2, states: 5, labels: 5, projects: 3, issues: 2, comments: 4 },
    });
    expect(existsSync(join(out, "manifest.json"))).toBe(true);
    expect(readFileSync(join(out, "issues", "ENG-1.md"), "utf8")).toContain("# Plan");
    expect(existsSync(join(out, "issues", "ENG-2.md"))).toBe(false);
    expect(readFileSync(join(out, "comments", "c-1.md"), "utf8")).toBe("Comment c-1");
    const linearJson = readFileSync(join(out, "linear.json"), "utf8");
    expect(linearJson).not.toContain("# Plan");
    expect(linearJson).toContain('"descriptionFile": "issues/ENG-1.md"');
  });

  it("reads back exactly what it fetched", async () => {
    const out = join(dir, "bundle");
    await prepareBundle({ linear: client(), teamKeys: ["ENG"], includeClosed: true, outDir: out });
    const { manifest, data } = readBundle(out);
    expect(manifest.includeClosed).toBe(true);
    expect(data.issues.map((i) => i.identifier).sort()).toEqual(["ENG-1", "ENG-2", "ENG-3"]);
    expect(data.issues.find((i) => i.identifier === "ENG-1")?.description).toContain("**docs**");
    expect(data.issues.find((i) => i.identifier === "ENG-2")?.description).toBeNull();
    expect(data.issues.find((i) => i.identifier === "ENG-1")?.comments).toHaveLength(3);
  });

  it("replaces an older bundle in the same folder", async () => {
    const out = join(dir, "bundle");
    await prepareBundle({ linear: client(), teamKeys: ["ENG"], includeClosed: true, outDir: out });
    await prepareBundle({ linear: client(), teamKeys: ["ENG"], includeClosed: false, outDir: out });
    expect(existsSync(join(out, "issues", "ENG-3.md"))).toBe(false);
    expect(readBundle(out).data.issues).toHaveLength(2);
  });

  it("names the known keys when a team does not exist, and writes nothing", async () => {
    const out = join(dir, "bundle");
    await expect(
      prepareBundle({
        linear: client(),
        teamKeys: ["ENG", "NOPE"],
        includeClosed: false,
        outDir: out,
      }),
    ).rejects.toThrow(/no team with key NOPE.*ENG, OPS/);
    expect(existsSync(out)).toBe(false);
  });
});

describe("readBundle", () => {
  it("tells the owner to run prepare when there is no bundle", () => {
    expect(() => readBundle(join(dir, "missing"))).toThrow(/run the prepare stage first/);
  });

  it("refuses a bundle of another version", () => {
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({ version: 99 }));
    writeFileSync(join(dir, "linear.json"), "{}");
    expect(() => readBundle(dir)).toThrow(/version 99 is not supported/);
  });
});
