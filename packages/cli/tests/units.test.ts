import { describe, expect, it } from "vitest";
import { Opts, parseCommandLine } from "../src/args";
import { diffLines, renderHunks } from "../src/diff";
import { parsePriority, table, truncate } from "../src/format";
import { stableStringify } from "../src/json";

describe("stableStringify", () => {
  it("sorts keys at every depth, drops undefined and has no whitespace", () => {
    expect(stableStringify({ b: 1, a: { d: [3, { z: 1, y: undefined }], c: null } })).toBe(
      '{"a":{"c":null,"d":[3,{"z":1}]},"b":1}',
    );
  });
  it("is independent of insertion order", () => {
    expect(stableStringify({ x: 1, y: 2 })).toBe(stableStringify({ y: 2, x: 1 }));
  });
});

describe("diffLines", () => {
  it("returns nothing for equal text", () => {
    expect(diffLines("a\nb\n", "a\nb\n")).toEqual([]);
  });
  it("marks added, removed and changed lines with context", () => {
    const hunks = diffLines(
      "one\ntwo\nthree\nfour\nfive\n",
      "one\ntwo\nTHREE\nfour\nfive\nsix\n",
      1,
    );
    const text = renderHunks(hunks);
    expect(text).toContain("-three");
    expect(text).toContain("+THREE");
    expect(text).toContain("+six");
    expect(text).toContain(" two");
  });
  it("handles a whole-document replacement and an empty side", () => {
    expect(renderHunks(diffLines("", "a\nb\n"))).toContain("+a");
    expect(renderHunks(diffLines("a\nb\n", ""))).toContain("-b");
  });
  it("copes with very large inputs without hanging", () => {
    const a = Array.from({ length: 6000 }, (_, i) => `line ${i}`).join("\n");
    const b = Array.from({ length: 6000 }, (_, i) =>
      i % 2 === 0 ? `line ${i}` : `other ${i}`,
    ).join("\n");
    expect(diffLines(a, b).length).toBeGreaterThan(0);
  });
});

describe("args", () => {
  const specs = {
    team: { type: "string", placeholder: "KEY", description: "" },
    all: { type: "boolean", description: "" },
    limit: { type: "string", placeholder: "N", description: "" },
  } as const;

  it("parses options and positionals", () => {
    const { opts, positionals } = parseCommandLine(
      ["CORE-1", "--team", "CORE", "--all", "--json"],
      specs,
    );
    expect(positionals).toEqual(["CORE-1"]);
    expect(opts.str("team")).toBe("CORE");
    expect(opts.bool("all")).toBe(true);
    expect(opts.bool("json")).toBe(true);
    expect(opts.has("limit")).toBe(false);
  });
  it("supports --opt=value", () => {
    expect(parseCommandLine(["--team=CORE"], specs).opts.str("team")).toBe("CORE");
  });
  it("rejects an unknown option as a usage error", () => {
    expect(() => parseCommandLine(["--nope"], specs)).toThrow(/nope/);
  });
  it("int enforces bounds", () => {
    const opts = new Opts({ limit: "5" });
    expect(opts.int("limit", { min: 1, max: 10 })).toBe(5);
    expect(() => new Opts({ limit: "11" }).int("limit", { min: 1, max: 10 })).toThrow();
    expect(() => new Opts({ limit: "1.5" }).int("limit", { min: 0 })).toThrow();
    expect(new Opts({}).int("limit", { min: 0 })).toBeUndefined();
  });
  it("csv trims and drops empty entries", () => {
    expect(new Opts({ labels: " a, b ,,c" }).csv("labels")).toEqual(["a", "b", "c"]);
  });
  it("oneOf names the choices", () => {
    expect(() => new Opts({ c: "x" }).oneOf("c", ["a", "b"])).toThrow(/a, b/);
    expect(new Opts({ c: "a" }).oneOf("c", ["a", "b"])).toBe("a");
  });
});

describe("format", () => {
  it("parses priorities by name or number", () => {
    expect(parsePriority("High")).toBe(2);
    expect(parsePriority("0")).toBe(0);
    expect(parsePriority("4")).toBe(4);
    expect(parsePriority("9")).toBeUndefined();
    expect(parsePriority("huge")).toBeUndefined();
  });
  it("aligns table columns and truncates with an ellipsis", () => {
    expect(
      table([
        ["a", "bb"],
        ["ccc", "d"],
      ]),
    ).toBe("a    bb\nccc  d");
    expect(truncate("abcdefghij", 5)).toHaveLength(5);
    expect(truncate("abc", 5)).toBe("abc");
  });
});
