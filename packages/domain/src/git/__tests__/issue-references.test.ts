import { describe, expect, it } from "vitest";
import {
  MAX_ISSUE_REFERENCES,
  extractIssueReferences,
  type ExtractIssueReferencesInput,
} from "../index";

const prefixes = ["RMK", "OLD"];

function run(input: Partial<ExtractIssueReferencesInput>) {
  return extractIssueReferences({ prefixes, ...input });
}

/** `RMK-12:closing`, `RMK-13:ref`, in result order. */
function summary(input: Partial<ExtractIssueReferencesInput>): string[] {
  return run(input).references.map((r) => `${r.key}:${r.isClosing ? "closing" : "ref"}`);
}

describe("matching", () => {
  it.each([
    ["feat/rmk-12-sign-in", ["RMK-12:closing"]],
    ["user_rmk-12_fix", ["RMK-12:closing"]],
    ["RMK-12", ["RMK-12:closing"]],
    ["rmk-12/slug", ["RMK-12:closing"]],
    ["feat/rmk-123", ["RMK-123:closing"]],
    ["feat/xrmk-12", []],
    ["feat/rmk-12a", []],
    ["feat/rmk-012", []],
    ["feat/rmk-0", []],
    ["feat/rmk-", []],
    ["feat/rmk12", []],
    ["feat/utf-8-sha-256-iso-8601", []],
    ["feat/ENG-12", []],
    ["feat/old-7-migrate", ["RMK-7:closing"]],
    ["feat/9rmk-12", []],
    ["feat/rmk-99999999999999999999", []],
  ])("branch %s", (branch, expected) => {
    expect(summary({ branch })).toEqual(expected);
  });

  it("matches in brackets and after underscores in a title", () => {
    expect(summary({ title: "[RMK-12] Sign in" })).toEqual(["RMK-12:closing"]);
    expect(summary({ title: "[[RMK-12]] Sign in" })).toEqual(["RMK-12:closing"]);
    expect(summary({ title: "fix_rmk-12_thing" })).toEqual(["RMK-12:closing"]);
    expect(summary({ title: "RMK-12: Sign in" })).toEqual(["RMK-12:closing"]);
  });

  it("rejects look-alike boundaries in the body", () => {
    expect(summary({ body: "xRMK-12 RMK-12a RMK-012 RMK-123x" })).toEqual([]);
  });

  it("returns canonical keys for previous prefixes and merges them", () => {
    const result = run({ branch: "feat/old-7-x", title: "OLD-7 and RMK-7" });
    expect(result.references).toEqual([
      { key: "RMK-7", number: 7, isClosing: true, sources: ["branch", "title"] },
    ]);
  });

  it("prefers the longest prefix", () => {
    const result = extractIssueReferences({
      prefixes: ["AB", "RAB"],
      body: "RAB-5 and AB-6 and xAB-7",
    });
    expect(result.references.map((r) => r.key)).toEqual(["AB-5", "AB-6"]);
  });

  it("returns nothing without prefixes or text", () => {
    expect(extractIssueReferences({ prefixes: [], branch: "rmk-1" }).references).toEqual([]);
    expect(run({}).references).toEqual([]);
  });
});

describe("body sanitization", () => {
  it("ignores HTML comments, including multi-line and unterminated ones", () => {
    expect(summary({ body: "<!-- Fixes RMK-1 -->\nReal text" })).toEqual([]);
    expect(summary({ body: "<!--\nFixes RMK-1\nRMK-2\n-->\nRMK-3" })).toEqual(["RMK-3:ref"]);
    expect(summary({ body: "ok RMK-4 <!-- never closed RMK-5" })).toEqual(["RMK-4:ref"]);
  });

  it("does not fuse text across a stripped comment", () => {
    expect(summary({ body: "RMK-1<!-- x -->2" })).toEqual(["RMK-1:ref"]);
  });

  it("ignores fenced code blocks, backtick and tilde, keeps inline code", () => {
    expect(summary({ body: "```\nFixes RMK-1\n```\nafter RMK-2" })).toEqual(["RMK-2:ref"]);
    expect(summary({ body: "~~~sh\nRMK-1\n~~~\nRMK-2" })).toEqual(["RMK-2:ref"]);
    expect(summary({ body: "````\n```\nRMK-1\n```\n````\nRMK-2" })).toEqual(["RMK-2:ref"]);
    expect(summary({ body: "Fixes `RMK-3`" })).toEqual(["RMK-3:closing"]);
  });

  it("an unclosed fence hides the rest of the body", () => {
    expect(summary({ body: "RMK-1\n```\nRMK-2\nRMK-3" })).toEqual(["RMK-1:ref"]);
  });

  it("a fence inside a comment, and a comment inside a fence, are inert", () => {
    expect(summary({ body: "<!--\n```\n-->\nRMK-1" })).toEqual(["RMK-1:ref"]);
    expect(summary({ body: "```\n<!--\n```\nRMK-1" })).toEqual(["RMK-1:ref"]);
  });

  it("a fence needs a line start, so inline triple backticks are inline code", () => {
    expect(summary({ body: "use ```RMK-1``` here\nRMK-2" })).toEqual(["RMK-1:ref", "RMK-2:ref"]);
  });

  it("handles CRLF line endings", () => {
    expect(summary({ body: "```\r\nRMK-1\r\n```\r\nRMK-2" })).toEqual(["RMK-2:ref"]);
  });

  it("ignores third-party URLs and recognizes this deployment's", () => {
    const rumikOrigins = ["https://app.rumik.dev"];
    expect(
      summary({
        body: "see https://linear.app/x/issue/RMK-1-title and https://github.com/o/r/issues/RMK-2",
        rumikOrigins,
      }),
    ).toEqual([]);
    expect(
      summary({ body: "Fixes https://app.rumik.dev/w/acme/t/rmk?peek=RMK-5", rumikOrigins }),
    ).toEqual(["RMK-5:closing"]);
    expect(summary({ body: "[RMK-6](https://example.com/RMK-7)", rumikOrigins })).toEqual([
      "RMK-6:ref",
    ]);
    expect(summary({ body: "https://app.rumik.dev.evil.com/RMK-9", rumikOrigins })).toEqual([]);
    expect(summary({ body: "https://app.rumik.dev/RMK-8" })).toEqual([]);
  });
});

describe("directives", () => {
  it.each([
    ["Fixes RMK-1", "RMK-1:closing"],
    ["fixed RMK-1", "RMK-1:closing"],
    ["FIX: RMK-1", "RMK-1:closing"],
    ["Closes [RMK-1]", "RMK-1:closing"],
    ["closed `RMK-1`", "RMK-1:closing"],
    ["Resolves **RMK-1**", "RMK-1:closing"],
    ["resolved (RMK-1)", "RMK-1:closing"],
    ["Refs RMK-1", "RMK-1:ref"],
    ["Part of RMK-1", "RMK-1:ref"],
    ["part  of  RMK-1", "RMK-1:ref"],
    ["Relates to RMK-1", "RMK-1:ref"],
    ["Related to: RMK-1", "RMK-1:ref"],
    ["Towards RMK-1", "RMK-1:ref"],
    ["See RMK-1", "RMK-1:ref"],
    ["RMK-1", "RMK-1:ref"],
  ])("body %j -> %s", (body, expected) => {
    expect(summary({ body })).toEqual([expected]);
  });

  it("applies one keyword to a comma/and list", () => {
    expect(summary({ body: "Fixes RMK-1, RMK-2 and RMK-3" })).toEqual([
      "RMK-1:closing",
      "RMK-2:closing",
      "RMK-3:closing",
    ]);
    expect(summary({ body: "Closes RMK-1, and RMK-2 & RMK-3" })).toEqual([
      "RMK-1:closing",
      "RMK-2:closing",
      "RMK-3:closing",
    ]);
    // The list ends at the first word that is not a separator.
    expect(summary({ body: "Fixes RMK-1 then RMK-2" })).toEqual(["RMK-1:closing", "RMK-2:ref"]);
  });

  it("a keyword needs word boundaries and a key right after it", () => {
    expect(summary({ body: "prefixes RMK-1" })).toEqual(["RMK-1:ref"]);
    expect(summary({ body: "this fixes the bug. RMK-1" })).toEqual(["RMK-1:ref"]);
    expect(summary({ body: "seeing RMK-1" })).toEqual(["RMK-1:ref"]);
  });

  it("skip, ignore and no-link win over everything, in branch, title and body", () => {
    const base = { branch: "feat/rmk-1-a", title: "RMK-1 thing" };
    expect(summary({ ...base, body: "skip RMK-1" })).toEqual([]);
    expect(summary({ ...base, body: "ignore: RMK-1" })).toEqual([]);
    expect(summary({ ...base, body: "no-link RMK-1" })).toEqual([]);
    expect(summary({ ...base, body: "Fixes RMK-1\nskip RMK-1" })).toEqual([]);
    expect(summary({ branch: "feat/rmk-2", title: "ignore RMK-2: wip" })).toEqual([]);
  });

  it("skip affects only the keys it names and does not consume the cap", () => {
    const body = ["skip RMK-1", ...Array.from({ length: 10 }, (_, i) => `RMK-${i + 2}`)].join(" ");
    const result = run({ body });
    expect(result.references).toHaveLength(10);
    expect(result.references.map((r) => r.key)).not.toContain("RMK-1");
    expect(result.truncated).toBe(false);
  });

  it("skip works through a previous prefix", () => {
    expect(summary({ branch: "feat/old-1", body: "skip RMK-1" })).toEqual([]);
  });
});

describe("precedence", () => {
  it("branch or title match closes by default", () => {
    expect(summary({ branch: "feat/rmk-1-x" })).toEqual(["RMK-1:closing"]);
    expect(summary({ title: "RMK-1 x" })).toEqual(["RMK-1:closing"]);
  });

  it("a bare body mention does not close", () => {
    expect(summary({ body: "RMK-1" })).toEqual(["RMK-1:ref"]);
  });

  it("explicit Refs / Part of downgrades an implicit branch or title match (stacked PRs)", () => {
    expect(summary({ branch: "feat/rmk-12-part-1", body: "Part of RMK-12" })).toEqual([
      "RMK-12:ref",
    ]);
    expect(summary({ title: "RMK-12 step 2", body: "Refs RMK-12" })).toEqual(["RMK-12:ref"]);
    expect(summary({ title: "Towards RMK-12: step 2" })).toEqual(["RMK-12:ref"]);
  });

  it("an explicit closing keyword beats an explicit non-closing one", () => {
    expect(summary({ body: "Refs RMK-1\nFixes RMK-1" })).toEqual(["RMK-1:closing"]);
  });

  it("an explicit closing keyword in the body closes", () => {
    expect(summary({ body: "Closes RMK-1" })).toEqual(["RMK-1:closing"]);
  });

  it("one key can be closing while another in the same PR is not", () => {
    expect(summary({ branch: "feat/rmk-1-x", body: "Fixes RMK-1\nRelates to RMK-2" })).toEqual([
      "RMK-1:closing",
      "RMK-2:ref",
    ]);
  });

  it("a key in a code block does not create a directive", () => {
    expect(summary({ branch: "feat/rmk-1", body: "```\nRefs RMK-1\n```" })).toEqual([
      "RMK-1:closing",
    ]);
  });

  it("reports every place a key was found, in priority order", () => {
    const [ref] = run({ branch: "rmk-1", title: "RMK-1", body: "RMK-1" }).references;
    expect(ref?.sources).toEqual(["branch", "title", "body"]);
  });
});

describe("dedupe and cap", () => {
  const many = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) => `RMK-${from + i}`).join(" ");

  it("dedupes the same key across case and sources", () => {
    const result = run({ branch: "rmk-1", title: "rmk-1 RMK-1", body: "Rmk-1 RMK-1" });
    expect(result.references).toHaveLength(1);
  });

  it("dedupes canonical keys before capping", () => {
    // 10 distinct issues, each written twice (current and previous prefix): no truncation.
    const body = Array.from({ length: 10 }, (_, i) => `RMK-${i + 1} OLD-${i + 1}`).join(" ");
    const result = run({ body });
    expect(result.references).toHaveLength(10);
    expect(result.truncated).toBe(false);
  });

  it("caps at 10 and orders branch, then title, then body", () => {
    const result = run({
      branch: "feat/rmk-99",
      title: "RMK-50 and RMK-51",
      body: many(1, 20),
    });
    expect(result.references).toHaveLength(MAX_ISSUE_REFERENCES);
    expect(result.truncated).toBe(true);
    expect(result.references.map((r) => r.key)).toEqual([
      "RMK-99",
      "RMK-50",
      "RMK-51",
      "RMK-1",
      "RMK-2",
      "RMK-3",
      "RMK-4",
      "RMK-5",
      "RMK-6",
      "RMK-7",
    ]);
  });

  it("a key in the branch survives the cap even when the body lists it last", () => {
    const result = run({ branch: "feat/rmk-30", body: many(1, 20) + " RMK-30" });
    expect(result.references[0]?.key).toBe("RMK-30");
    expect(result.references.map((r) => r.key)).toContain("RMK-30");
  });

  it("orders by first appearance inside a source", () => {
    expect(run({ body: "RMK-3 RMK-1 RMK-2 RMK-1" }).references.map((r) => r.key)).toEqual([
      "RMK-3",
      "RMK-1",
      "RMK-2",
    ]);
  });
});

describe("robustness", () => {
  it("handles pathological input in linear-ish time", () => {
    const body = "RMK-".repeat(20_000) + "\n" + "<!--".repeat(20_000) + "```".repeat(5_000);
    const started = Date.now();
    run({ body, title: "a".repeat(100_000), branch: "-".repeat(1_000) });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  it("regex-special prefixes are matched literally", () => {
    const result = extractIssueReferences({ prefixes: ["A.B"], body: "A.B-1 AXB-2" });
    expect(result.references.map((r) => r.key)).toEqual(["A.B-1"]);
  });
});

describe("golden pull request", () => {
  it("a typical PR from a template", () => {
    const body = [
      "<!-- Describe your change. Example: Fixes RMK-999 -->",
      "## Summary",
      "Adds the branch generator. Part of RMK-12.",
      "",
      "Closes RMK-13, RMK-14",
      "",
      "```sh",
      "git checkout -b feat/rmk-77-example",
      "```",
      "",
      "Encoded as UTF-8 with SHA-256 per ISO-8601; see https://example.com/issues/RMK-88.",
      "Related to `RMK-15` and [RMK-16](https://github.com/o/r/pull/1).",
      "skip RMK-17",
    ].join("\n");
    const result = run({
      branch: "feat/rmk-12-branch-generator",
      title: "feat(domain): branch names [RMK-12] (RMK-17)",
      body,
    });
    expect(result.references.map((r) => `${r.key}:${r.isClosing}:${r.sources.join("+")}`)).toEqual([
      "RMK-12:false:branch+title+body",
      "RMK-13:true:body",
      "RMK-14:true:body",
      "RMK-15:false:body",
      "RMK-16:false:body",
    ]);
    expect(result.truncated).toBe(false);
  });
});
