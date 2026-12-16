import { describe, expect, it } from "vitest";
import { classifyMirrorScan, exportDocMarkdown, readFrontmatterId } from "../index";

const ID = "0192f3a4-0000-7000-8000-000000000011";
const body = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Plan" }] },
    { type: "paragraph", content: [{ type: "text", text: "Ship it." }] },
  ],
};
const fields = { id: ID, key: "DOC-7", title: "Launch: plan", status: "draft" as const, tags: [] };

const sha = (text: string) => `h:${text.length}:${text}`;

describe("exportDocMarkdown", () => {
  it("writes the id first so a file finds its doc again", () => {
    const text = exportDocMarkdown(fields, body);
    expect(
      text.startsWith(`---\nid: ${ID}\nkey: DOC-7\ntitle: "Launch: plan"\nstatus: draft\n---\n`),
    ).toBe(true);
    expect(readFrontmatterId(text)).toBe(ID);
    expect(text).toContain("# Plan");
  });

  it("leaves the title out for an untitled doc, so the file parses again after an edit", () => {
    const text = exportDocMarkdown({ ...fields, title: "" }, body);
    expect(text).not.toContain("title:");
    const edited = text.replace("Ship it.", "Ship it twice.");
    const result = classifyMirrorScan({
      manifest: [{ path: "a.md", documentId: ID, exportedRev: 3, contentHash: sha(text) }],
      files: [{ path: "a.md", content: edited }],
      heads: new Map([[ID, 3]]),
      hash: sha,
    });
    expect(result.some((entry) => entry.kind === "importError")).toBe(false);
  });

  it("round-trips: an exported file the user did not touch classifies as unchanged", () => {
    const text = exportDocMarkdown(fields, body);
    const result = classifyMirrorScan({
      manifest: [{ path: "a.md", documentId: ID, exportedRev: 3, contentHash: sha(text) }],
      files: [{ path: "a.md", content: text }],
      heads: new Map([[ID, 3]]),
      hash: sha,
    });
    expect(result).toEqual([{ kind: "unchanged", path: "a.md", documentId: ID }]);
  });

  it("writes only the frontmatter for a doc with no body", () => {
    const text = exportDocMarkdown(fields, null);
    expect(text).toBe(`---\nid: ${ID}\nkey: DOC-7\ntitle: "Launch: plan"\nstatus: draft\n---\n`);
  });

  it("omits empty tags and keeps non-empty ones", () => {
    expect(exportDocMarkdown({ ...fields, tags: ["a", "b"] }, null)).toContain("tags: [a, b]");
    expect(exportDocMarkdown(fields, null)).not.toContain("tags:");
  });

  it("neutralizes mention display names so mirror files never store private names", () => {
    const withName = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Ping " },
            {
              type: "text",
              text: "@Secret Name",
              marks: [
                {
                  type: "link",
                  attrs: { href: "https://mention.rumik.invalid/v1/member/m_42" },
                },
              ],
            },
          ],
        },
      ],
    };
    const exported = exportDocMarkdown(fields, withName);
    expect(exported).not.toContain("Secret Name");
    expect(exported).toContain("[@member](https://mention.rumik.invalid/v1/member/m_42)");
  });
});
