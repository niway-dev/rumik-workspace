import { describe, expect, it } from "vitest";
import {
  importFields,
  inspectMarkdownFile,
  MAX_IMPORT_BYTES,
  tooLargeInspection,
} from "../import-file";

const raw = (lines: string[]) => lines.join("\n");

describe("inspectMarkdownFile", () => {
  it("takes the title from the frontmatter first", () => {
    const result = inspectMarkdownFile(
      "notes.md",
      raw(["---", "title: From frontmatter", "---", "", "# A heading", "", "Body"]),
    );
    expect(result).toMatchObject({
      status: "ready",
      title: "From frontmatter",
      titleSource: "frontmatter",
      fileName: "notes.md",
    });
  });

  it("falls back to the first heading, then to the file name", () => {
    expect(inspectMarkdownFile("notes.md", "Intro\n\n## Second\n\n# First h1")).toMatchObject({
      status: "ready",
      title: "Second",
      titleSource: "heading",
    });
    expect(inspectMarkdownFile("release-plan.md", "Just text")).toMatchObject({
      status: "ready",
      title: "release-plan",
      titleSource: "fileName",
    });
    expect(inspectMarkdownFile("README.markdown", "")).toMatchObject({
      title: "README",
      titleSource: "fileName",
    });
  });

  it("reads the heading text through marks and caps the title length", () => {
    const long = "x".repeat(300);
    const result = inspectMarkdownFile("a.md", `# **Bold** and \`code\`\n\n## ${long}`);
    expect(result).toMatchObject({ status: "ready", title: "Bold and code" });
    const capped = inspectMarkdownFile("a.md", `# ${long}`);
    expect(capped.status === "ready" && capped.title.length).toBe(200);
  });

  it("shows the typed frontmatter read-only and counts the ignored keys", () => {
    const result = inspectMarkdownFile(
      "a.md",
      raw([
        "---",
        "id: abc",
        "key: DOC-9",
        "status: in_review",
        "tags: [Spec, api]",
        "team: dev",
        "---",
        "Body",
      ]),
    );
    expect(result).toMatchObject({
      status: "ready",
      frontmatter: { id: "abc", key: "DOC-9", status: "in_review", tags: ["spec", "api"] },
      ignoredKeys: ["team"],
    });
  });

  it("blocks a file with raw HTML on line 9 and shows the lines around it", () => {
    const lines = [
      "# Title",
      "",
      "one",
      "two",
      "three",
      "four",
      "five",
      "six",
      "<div>x</div>",
      "ten",
      "eleven",
    ];
    const result = inspectMarkdownFile("bad.md", raw(lines));
    expect(result).toMatchObject({
      status: "blocked",
      line: 9,
      construct: "html",
      reason: "raw HTML at line 9 (html)",
    });
    if (result.status !== "blocked") throw new Error("expected blocked");
    expect(result.context.map((row) => row.line)).toEqual([7, 8, 9, 10, 11]);
    expect(result.context.filter((row) => row.highlight)).toEqual([
      { line: 9, text: "<div>x</div>", highlight: true },
    ]);
  });

  it("names a frontmatter error by its field and line", () => {
    const result = inspectMarkdownFile("a.md", raw(["---", "status: nope", "---", "Body"]));
    expect(result).toMatchObject({ status: "blocked", line: 2, construct: "frontmatter:status" });
  });

  it("blocks a file over the size cap and a binary file without parsing them", () => {
    const big = inspectMarkdownFile("big.md", "a".repeat(MAX_IMPORT_BYTES + 1));
    expect(big).toMatchObject({
      status: "blocked",
      construct: "tooLarge",
      reason: "file over 512 KiB (tooLarge)",
    });
    const bin = inspectMarkdownFile("bin.md", "ab\u0000cd");
    expect(bin).toMatchObject({ status: "blocked", construct: "binary", line: 1 });
  });

  it("normalizes CRLF and keeps the line numbers", () => {
    const result = inspectMarkdownFile("a.md", "# T\r\n\r\n<span>x</span>\r\n");
    expect(result).toMatchObject({ status: "blocked", line: 3, construct: "html" });
  });
});

describe("importFields", () => {
  const ready = inspectMarkdownFile(
    "a.md",
    raw([
      "---",
      "title: T",
      "icon: book-open",
      "status: published",
      "tags: [one, two]",
      "id: x",
      "key: DOC-1",
      "---",
      "Body",
    ]),
  );
  if (ready.status !== "ready") throw new Error("expected ready");

  it("applies the title only by default, never id or key", () => {
    expect(importFields(ready, { applyStatusAndTags: false })).toEqual({ title: "T" });
  });

  it("applies status and tags when asked, still never id or key", () => {
    expect(importFields(ready, { applyStatusAndTags: true })).toEqual({
      title: "T",
      status: "published",
      tags: ["one", "two"],
    });
  });
});

describe("unreadable and oversized files", () => {
  it("blocks text with a replacement character, the trace of invalid UTF-8", () => {
    expect(inspectMarkdownFile("latin1.md", "caf\u{fffd} au lait")).toMatchObject({
      status: "blocked",
      construct: "invalidUtf8",
    });
  });

  it("describes a file known to be too large without its text", () => {
    expect(tooLargeInspection("huge.md", MAX_IMPORT_BYTES * 4)).toMatchObject({
      status: "blocked",
      construct: "tooLarge",
      fileName: "huge.md",
      sizeBytes: MAX_IMPORT_BYTES * 4,
    });
  });

  it("keeps a title the server accepts: at most 200 UTF-16 units", () => {
    const result = inspectMarkdownFile("t.md", `# ${"😀".repeat(150)}\n`);
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.title.length).toBeLessThanOrEqual(200);
  });
});
