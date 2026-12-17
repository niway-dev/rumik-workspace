import { describe, expect, it } from "vitest";
import { RumikApiError } from "../src/errors";
import { bodyToMarkdown, parseMarkdown, resolveBodyInput } from "../src/markdown";

describe("parseMarkdown", () => {
  it("converts Markdown to a ProseMirror doc the editor schema accepts", () => {
    const { content, frontmatter } = parseMarkdown("# Title\n\n- one\n- two\n\n`code`\n", "body");
    expect(frontmatter).toBeNull();
    expect(content.type).toBe("doc");
    expect(content.content?.length).toBeGreaterThan(1);
  });

  it("reports the exact line and construct of a construct the editor cannot hold", () => {
    const markdown = "Fine paragraph.\n\nStill fine.\n\n<div>raw html</div>\n";
    const error = (() => {
      try {
        parseMarkdown(markdown, "description");
      } catch (e) {
        return e as RumikApiError;
      }
    })();
    expect(error).toBeInstanceOf(RumikApiError);
    expect(error).toMatchObject({
      code: "VALIDATION",
      origin: "local",
      status: 0,
      field: "description",
      reason: "unsupported_markdown",
      line: 5,
      construct: "html",
    });
    expect(error!.message).toContain("line 5");
    expect(error!.message).toContain('"html"');
  });

  it("names a specific reason such as a code fence with meta", () => {
    try {
      parseMarkdown("```ts title=x\ncode\n```\n", "body");
      throw new Error("expected a failure");
    } catch (e) {
      expect(e).toMatchObject({ construct: "codeMeta", line: 1 });
    }
  });

  it("returns the raw frontmatter apart from the body", () => {
    const parsed = parseMarkdown("---\ntitle: A\n---\n\nBody\n", "body");
    expect(parsed.frontmatter).toContain("title: A");
  });
});

describe("resolveBodyInput", () => {
  it("accepts markdown or ready-made content, not both and not neither", () => {
    const doc = { type: "doc" as const, content: [{ type: "paragraph" }] };
    expect(resolveBodyInput({ content: doc }, "body")).toBe(doc);
    expect(resolveBodyInput({ markdown: "Hello\n" }, "body").type).toBe("doc");
    expect(() => resolveBodyInput({ markdown: "x", content: doc }, "body")).toThrow(/not both/);
    expect(() => resolveBodyInput({}, "body")).toThrow(/send markdown or content/);
  });

  it("refuses frontmatter instead of dropping it", () => {
    expect(() => resolveBodyInput({ markdown: "---\ntitle: A\n---\n\nBody\n" }, "body")).toThrow(
      expect.objectContaining({ reason: "frontmatter", field: "body" }),
    );
  });

  it("refuses content that is not a doc", () => {
    expect(() => resolveBodyInput({ content: { type: "paragraph" } as never }, "body")).toThrow(
      expect.objectContaining({ reason: "schema" }),
    );
  });
});

describe("bodyToMarkdown", () => {
  it("round-trips a body and returns an empty string for a missing one", () => {
    const { content } = parseMarkdown("# Hi\n\nSome *text*.\n", "body");
    const markdown = bodyToMarkdown(content);
    expect(markdown).toContain("# Hi");
    expect(parseMarkdown(markdown, "body").content).toEqual(content);
    expect(bodyToMarkdown(null)).toBe("");
    expect(bodyToMarkdown({ type: "nope" })).toBe("");
  });
});
