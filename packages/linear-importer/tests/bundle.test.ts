import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUNDLE_VERSION, readBundle, writeBundle } from "../src/bundle";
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

const clientWithRequests = () => {
  const linear = fakeLinear();
  return {
    client: createLinearClient({ apiKey: "k", fetch: linear.fetch, sleep: async () => undefined }),
    requests: linear.requests,
  };
};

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

  it("throws away a non-bundle folder", async () => {
    const out = join(dir, "notes");
    mkdirSync(out);
    writeFileSync(join(out, "keep.txt"), "keep me");
    const { client: linear, requests } = clientWithRequests();
    await expect(
      prepareBundle({ linear, teamKeys: ["ENG"], includeClosed: false, outDir: out }),
    ).rejects.toThrow(/not a Linear bundle.*pass a different --out path/i);
    expect(requests).toHaveLength(0);
    expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("keep me");
  });

  it("refuses a folder with an unrelated manifest.json only", async () => {
    const out = join(dir, "other");
    mkdirSync(out);
    writeFileSync(join(out, "manifest.json"), JSON.stringify({ hello: "world" }));
    const { client: linear, requests } = clientWithRequests();
    await expect(
      prepareBundle({ linear, teamKeys: ["ENG"], includeClosed: false, outDir: out }),
    ).rejects.toThrow(/not a Linear bundle/i);
    expect(requests).toHaveLength(0);
    expect(existsSync(join(out, "manifest.json"))).toBe(true);
  });

  it("refuses a bundle folder that has an extra unrelated file", async () => {
    const out = join(dir, "bundle");
    await prepareBundle({ linear: client(), teamKeys: ["ENG"], includeClosed: false, outDir: out });
    writeFileSync(join(out, "notes.txt"), "keep me");
    const { client: linear, requests } = clientWithRequests();
    await expect(
      prepareBundle({ linear, teamKeys: ["ENG"], includeClosed: false, outDir: out }),
    ).rejects.toThrow(/not a Linear bundle/i);
    expect(requests).toHaveLength(0);
    expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("keep me");
  });

  it("refuses a regular file and a symbolic link", async () => {
    const file = join(dir, "bundle-file");
    writeFileSync(file, "keep me");
    const first = clientWithRequests();
    await expect(
      prepareBundle({
        linear: first.client,
        teamKeys: ["ENG"],
        includeClosed: false,
        outDir: file,
      }),
    ).rejects.toThrow(/not a Linear bundle/i);
    expect(first.requests).toHaveLength(0);
    expect(readFileSync(file, "utf8")).toBe("keep me");

    const target = join(dir, "target");
    mkdirSync(target);
    writeFileSync(join(target, "keep.txt"), "keep me");
    const link = join(dir, "link");
    symlinkSync(target, link);
    const second = clientWithRequests();
    await expect(
      prepareBundle({
        linear: second.client,
        teamKeys: ["ENG"],
        includeClosed: false,
        outDir: link,
      }),
    ).rejects.toThrow(/not a Linear bundle/i);
    expect(second.requests).toHaveLength(0);
    expect(readFileSync(join(target, "keep.txt"), "utf8")).toBe("keep me");
  });

  it("accepts an empty folder and replaces an existing bundle", async () => {
    const empty = join(dir, "empty");
    mkdirSync(empty);
    await prepareBundle({
      linear: client(),
      teamKeys: ["ENG"],
      includeClosed: false,
      outDir: empty,
    });
    expect(readBundle(empty).data.issues).toHaveLength(2);

    await prepareBundle({
      linear: client(),
      teamKeys: ["ENG"],
      includeClosed: true,
      outDir: empty,
    });
    expect(readBundle(empty).data.issues).toHaveLength(3);
  });

  it("writeBundle itself refuses a folder it does not own", async () => {
    const out = join(dir, "bundle");
    await prepareBundle({ linear: client(), teamKeys: ["ENG"], includeClosed: false, outDir: out });
    const bundle = readBundle(out);
    writeFileSync(join(out, "notes.txt"), "keep me");
    expect(() => writeBundle(out, bundle)).toThrow(/not a Linear bundle/i);
    expect(readFileSync(join(out, "notes.txt"), "utf8")).toBe("keep me");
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
