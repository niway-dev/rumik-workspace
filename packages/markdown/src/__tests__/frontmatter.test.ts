import { describe, expect, it } from "vitest";
import { UnsupportedMarkdownError } from "../errors";
import { parseDocFrontmatter, serializeDocFrontmatter } from "../frontmatter";

describe("typed document frontmatter", () => {
  it("reads the typed fields", () => {
    const parsed = parseDocFrontmatter(
      [
        "id: 0190a3b2-7c4d-7e5f-8a9b-0c1d2e3f4a5b",
        "key: DOC-42",
        'title: "Launch: plan"',
        "icon: book-open",
        "status: in_review",
        "owner: 0190a3b2-7c4d-7e5f-8a9b-0c1d2e3f4a5c",
        "tags: [Design, api-v2]",
      ].join("\n"),
    );
    expect(parsed.fields).toEqual({
      id: "0190a3b2-7c4d-7e5f-8a9b-0c1d2e3f4a5b",
      key: "DOC-42",
      title: "Launch: plan",
      icon: "book-open",
      status: "in_review",
      owner: "0190a3b2-7c4d-7e5f-8a9b-0c1d2e3f4a5c",
      tags: ["design", "api-v2"],
    });
    expect(parsed.extra).toEqual([]);
  });

  it("reads block tags and an emoji icon", () => {
    const parsed = parseDocFrontmatter("icon: 📘\ntags:\n  - one\n  - two\n");
    expect(parsed.fields.icon).toBe("📘");
    expect(parsed.fields.tags).toEqual(["one", "two"]);
  });

  it("trims the title before the length check, like the server", () => {
    const padded = ` ${"x".repeat(200)} `;
    expect(parseDocFrontmatter(`title: "${padded}"`).fields.title).toBe("x".repeat(200));
    expect(parseDocFrontmatter(`icon: ${"x".repeat(32)}`).fields.icon).toBe("x".repeat(32));
    expect(parseDocFrontmatter("key: DOC-10").fields.key).toBe("DOC-10");
  });

  it("treats null as an empty document", () => {
    expect(parseDocFrontmatter(null)).toEqual({ fields: {}, extra: [] });
  });

  it("preserves unknown keys byte for byte, in order, after the typed keys", () => {
    const raw = "zeta: 1\ntitle: T\nnested:\n  a: 1\n  b: [x, y]\nstatus: draft\nalpha: yes";
    const parsed = parseDocFrontmatter(raw);
    expect(parsed.extra).toEqual(["zeta: 1", "nested:\n  a: 1\n  b: [x, y]", "alpha: yes"]);
    expect(serializeDocFrontmatter(parsed.fields, parsed.extra)).toBe(
      "title: T\nstatus: draft\nzeta: 1\nnested:\n  a: 1\n  b: [x, y]\nalpha: yes",
    );
  });

  it("serializes in one canonical order and is a fixed point", () => {
    const out = serializeDocFrontmatter(
      { tags: ["b", "a"], status: "draft", title: 'Say "hi": ok', icon: "file-text", id: "x-1" },
      [],
    );
    expect(out).toBe(
      'id: x-1\ntitle: "Say \\"hi\\": ok"\nicon: file-text\nstatus: draft\ntags: [b, a]',
    );
    const again = parseDocFrontmatter(out);
    expect(serializeDocFrontmatter(again.fields, again.extra)).toBe(out);
  });

  it.each([
    ["status: finished", "frontmatter:status"],
    ["icon: has space", "frontmatter:icon"],
    ["icon: A", "frontmatter:icon"],
    ["icon: '!'", "frontmatter:icon"],
    ["tags: [a, b, c, d, e, f, g, h, i, j, k, l, m]", "frontmatter:tags"],
    ["tags: [Bad Tag!]", "frontmatter:tags"],
    ["title: ''", "frontmatter:title"],
    ["key: lower-1", "frontmatter:key"],
    ["key: DOC-0", "frontmatter:key"],
    ["key: DOC-007", "frontmatter:key"],
    [`title: "${"x".repeat(201)}"`, "frontmatter:title"],
    [`icon: ${"x".repeat(33)}`, "frontmatter:icon"],
    ["status: draft\nstatus: draft", "frontmatter:duplicate"],
    ["title: [unterminated", "frontmatter:title"],
    ["\ttabbed: 1", "frontmatter:syntax"],
  ])("rejects %j", (raw, construct) => {
    let error: unknown;
    try {
      parseDocFrontmatter(raw);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(UnsupportedMarkdownError);
    expect((error as UnsupportedMarkdownError).construct).toBe(construct);
  });

  it("reports the file line of the offending key", () => {
    try {
      parseDocFrontmatter("title: ok\nstatus: nope");
      throw new Error("expected a throw");
    } catch (error) {
      expect((error as UnsupportedMarkdownError).line).toBe(3);
    }
  });
});
