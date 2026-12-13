import { describe, expect, it } from "vitest";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "../index";
import { isGhostTitle } from "../links";

const roundTrip = (md: string) => prosemirrorToMarkdown(markdownToProsemirror(md));
const firstInline = (md: string) => markdownToProsemirror(md).content.content?.[0]?.content ?? [];

describe("wiki links to documents and ghosts", () => {
  it("reads a DOC-N key as an ordinary key link", () => {
    expect(firstInline("See [[DOC-42]] and [[DOC-7|the spec]].\n")).toEqual([
      { type: "text", text: "See " },
      { type: "wikiLink", attrs: { key: "DOC-42", label: null } },
      { type: "text", text: " and " },
      { type: "wikiLink", attrs: { key: "DOC-7", label: "the spec" } },
      { type: "text", text: "." },
    ]);
  });

  it("reads [[Ghost Title]] as a ghost link", () => {
    expect(firstInline("[[Uncreated Doc]]\n")).toEqual([
      { type: "wikiLink", attrs: { key: "Uncreated Doc", label: null, kind: "ghost" } },
    ]);
  });

  it("reads a ghost link with a label", () => {
    expect(firstInline("[[Uncreated Doc|read this]]\n")).toEqual([
      { type: "wikiLink", attrs: { key: "Uncreated Doc", label: "read this", kind: "ghost" } },
    ]);
  });

  it.each(["[[Uncreated Doc]]\n", "A [[Plan v1.2]] and [[DOC-3]] here.\n", "[[Café notes|x]]\n"])(
    "round-trips %j byte for byte",
    (md) => {
      expect(roundTrip(md)).toBe(md);
    },
  );

  it("keeps a title with markup characters as plain text instead of a broken link", () => {
    const inline = firstInline("[[a *b* c]]\n");
    expect(inline.some((node) => node.type === "wikiLink")).toBe(false);
  });

  it("produces nodes the editor schema accepts", () => {
    const { content } = markdownToProsemirror("[[Ghost]] and [[DOC-1]]\n");
    expect(() => editorSchema.nodeFromJSON(content).check()).not.toThrow();
  });

  it("refuses to write a ghost whose title would not read back", () => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "wikiLink", attrs: { key: "a *b* c", label: null, kind: "ghost" } }],
        },
      ],
    };
    expect(() => prosemirrorToMarkdown({ frontmatter: null, content: doc })).toThrow(/ghost/i);
  });
});

describe("isGhostTitle", () => {
  it.each(["Roadmap", "Q3 plan (draft)", "Plan v1.2", "Café", "日本語 メモ"])("accepts %j", (t) => {
    expect(isGhostTitle(t)).toBe(true);
  });
  it.each([
    "",
    " lead",
    "trail ",
    "two  spaces",
    "a*b",
    "a_b",
    "a|b",
    "a]b",
    "a[b",
    "a/b",
    "http://x",
    "www.x.com",
    "x".repeat(201),
    "DOC-5",
    "RMK-12",
    "line\nbreak",
  ])("rejects %j", (t) => {
    expect(isGhostTitle(t)).toBe(false);
  });
});
