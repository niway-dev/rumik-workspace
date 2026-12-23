import { describe, expect, it } from "vitest";
import { markdownToProsemirror } from "../from-markdown";
import { sameMirrorBody } from "../mirror/same-body";

const doc = (...content: unknown[]) => ({ type: "doc", content });
const para = (...content: unknown[]) => ({ type: "paragraph", content });
const text = (value: string, marks?: unknown[]) => ({ type: "text", text: value, marks });
const empty = { type: "paragraph" };
const file = (markdown: string) => markdownToProsemirror(markdown).content;
const HREF = "https://mention.rumik.invalid/v1/member/m1";

describe("sameMirrorBody", () => {
  it("ignores defaults, stored mention names and structure Markdown cannot write", () => {
    const stored = doc(
      { type: "codeBlock", attrs: { language: null }, content: [text("x")] },
      empty,
      para(
        text("@Ana", [{ type: "link", attrs: { href: HREF } }]),
        { type: "hardBreak" },
        text("b"),
      ),
      empty,
    );
    expect(sameMirrorBody(file(`\`\`\`\nx\n\`\`\`\n\n[@member](${HREF})\\\nb\n`), stored)).toBe(
      true,
    );
    expect(sameMirrorBody(file(""), doc(empty, empty))).toBe(true);
  });

  it("tells a wiki link from the same characters as text, and a mark from none", () => {
    expect(sameMirrorBody(file("[[RMK-1]]\n"), doc(para(text("[[RMK-1]]"))))).toBe(false);
    expect(sameMirrorBody(file("**a**\n"), doc(para(text("a"))))).toBe(false);
    expect(sameMirrorBody(file("a\n"), { type: "nothing" })).toBe(false);
  });
});
