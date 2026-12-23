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
    title: { type: "string", placeholder: "text", description: "" },
    body: { type: "string", placeholder: "markdown", description: "" },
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
  it("accepts dash-leading values that are not known options", () => {
    expect(parseCommandLine(["--body", "- [ ] task"], specs).opts.str("body")).toBe("- [ ] task");
    expect(parseCommandLine(["--body", "---\nhr"], specs).opts.str("body")).toBe("---\nhr");
    expect(parseCommandLine(["--limit", "-5"], specs).opts.str("limit")).toBe("-5");
    expect(parseCommandLine(["--body", "-"], specs).opts.str("body")).toBe("-");
  });
  it("keeps known options, -- and a trailing flag as missing values with a hint", () => {
    const errorOf = (argv: string[]) => {
      try {
        parseCommandLine(argv, specs);
      } catch (error) {
        return error as { message: string; field?: string; reason?: string };
      }
      throw new Error(`expected ${argv.join(" ")} to fail`);
    };
    for (const [argv, field] of [
      [["--body", "--help"], "body"],
      [["--team", "--json"], "team"],
      [["--body", "--"], "body"],
    ] as const) {
      const error = errorOf([...argv]);
      expect(error.reason).toBe("missing_value");
      expect(error.field).toBe(field);
      expect(error.message).toContain(`Use --${field}=<value> if the value starts with a dash.`);
    }
    const trailing = errorOf(["--body"]);
    expect(trailing.reason).toBe("missing_value");
    expect(trailing.field).toBe("body");
    for (const argv of [
      ["--title", "--bodyy"],
      ["--title", "--descripton=foo"],
    ]) {
      const error = errorOf(argv);
      expect(error.reason).toBe("missing_value");
      expect(error.field).toBe("title");
      expect(error.message).toContain("Use --title=<value> if the value starts with a dash.");
    }
  });
  it("keeps everything after a bare -- as positionals", () => {
    const parsed = parseCommandLine(["--", "--body", "- x"], specs);
    expect(parsed.opts.has("body")).toBe(false);
    expect(parsed.positionals).toEqual(["--body", "- x"]);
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
