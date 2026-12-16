import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  MAX_MARKDOWN_PASTE_BYTES,
  parseMarkdownFragment,
  pasteLiteral,
  pasteMarkdown,
} from "./editor-markdown-paste";
import {
  blocks,
  createEditor,
  mockLayout,
  normalized,
  paragraph,
  text,
  types,
} from "./editor-test-helpers";

beforeAll(mockLayout);

const SAMPLE = [
  "## Plan",
  "",
  "A **bold** word and a [link](https://example.com).",
  "",
  "- one",
  "- two",
  "",
  "Then:",
  "",
  "- [x] done",
  "",
  "> quote",
  "",
  "```ts",
  "const a = 1;",
  "```",
  "",
  "| a | b |",
  "| - | - |",
  "| 1 | 2 |",
].join("\n");

describe("pasteMarkdown", () => {
  it("inserts every supported construct through the shared parser", () => {
    const editor = createEditor();
    expect(pasteMarkdown(editor, SAMPLE)).toEqual({
      status: "inserted",
      ignoredFrontmatter: false,
    });
    expect(types(editor)).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "paragraph",
      "taskList",
      "blockquote",
      "codeBlock",
      "table",
    ]);
    expect(JSON.stringify(editor.getJSON())).toContain('"checked":true');
    expect(JSON.stringify(editor.getJSON())).toContain("https://example.com");
  });

  it("replaces the selection with the pasted blocks", () => {
    const editor = createEditor([paragraph("keep "), paragraph("drop me"), paragraph(" tail")]);
    editor.commands.setTextSelection({ from: 8, to: 15 });
    expect(editor.state.doc.textBetween(8, 15)).toBe("drop me");
    expect(pasteMarkdown(editor, "## New").status).toBe("inserted");
    expect(text(editor)).toContain("New");
    expect(text(editor)).not.toContain("drop me");
    expect(text(editor)).toContain("keep ");
    expect(text(editor)).toContain(" tail");
  });

  it("pastes inline Markdown into the middle of a paragraph", () => {
    const editor = createEditor([paragraph("ab")]);
    editor.commands.setTextSelection(2);
    expect(pasteMarkdown(editor, "**x**").status).toBe("inserted");
    expect(text(editor)).toBe("axb");
    expect(JSON.stringify(editor.getJSON())).toContain('"bold"');
  });

  it("is one undo step", () => {
    const editor = createEditor([paragraph("start")]);
    const before = JSON.stringify(editor.getJSON());
    pasteMarkdown(editor, SAMPLE);
    editor.commands.undo();
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });

  it("leaves the selection and the body alone on unsupported syntax", () => {
    const editor = createEditor([paragraph("selected text")]);
    editor.commands.setTextSelection({ from: 1, to: 9 });
    const before = JSON.stringify(editor.getJSON());
    const selection = { from: editor.state.selection.from, to: editor.state.selection.to };
    const result = pasteMarkdown(editor, "fine\n\n<div>raw html</div>\n\nmore");
    expect(result.status).toBe("unsupported");
    expect(result).toMatchObject({ construct: expect.any(String), line: expect.any(Number) });
    expect(JSON.stringify(editor.getJSON())).toBe(before);
    expect({ from: editor.state.selection.from, to: editor.state.selection.to }).toEqual(selection);
  });

  it("rejects the whole fragment when one block is unsupported, not just that block", () => {
    const editor = createEditor([paragraph("x")]);
    const result = pasteMarkdown(editor, "# Good\n\n[^1]: footnote\n\ntail");
    expect(result.status).toBe("unsupported");
    expect(text(editor)).toBe("x");
  });

  it("never applies pasted frontmatter and says it was left out", () => {
    const editor = createEditor();
    const result = pasteMarkdown(
      editor,
      "---\ntitle: Hijack\ntags: [a]\nstatus: published\n---\n\nBody text",
    );
    expect(result).toEqual({ status: "inserted", ignoredFrontmatter: true });
    expect(text(editor)).toBe("Body text");
    expect(text(editor)).not.toContain("Hijack");
  });

  it("refuses empty, oversized and read-only pastes", () => {
    const editor = createEditor([paragraph("x")]);
    expect(pasteMarkdown(editor, "   \n ").status).toBe("empty");
    expect(pasteMarkdown(editor, "a".repeat(MAX_MARKDOWN_PASTE_BYTES + 1)).status).toBe(
      "too-large",
    );
    // Multi-byte characters count by bytes, not by characters.
    expect(pasteMarkdown(editor, "é".repeat(MAX_MARKDOWN_PASTE_BYTES / 2 + 1)).status).toBe(
      "too-large",
    );
    expect(text(editor)).toBe("x");
    const readOnly = createEditor([paragraph("x")], {}, false);
    expect(pasteMarkdown(readOnly, "# h")).toEqual({ status: "read-only" });
    expect(text(readOnly)).toBe("x");
  });

  it("normalizes whitespace but keeps the content equal to typing it", () => {
    const pasted = createEditor();
    pasteMarkdown(pasted, "## Plan\r\n\r\n-   one\r\n-   two");
    const other = createEditor();
    pasteMarkdown(other, "## Plan\n\n- one\n- two");
    expect(normalized(pasted)).toEqual(normalized(other));
  });

  it("keeps a typed trigger look-alike literal: code, email and escapes survive", () => {
    const editor = createEditor();
    pasteMarkdown(editor, "Mail me@example.com or `@Plan` and \\#tag\n\n```\n/head #x @y\n```");
    const serialized = JSON.stringify(editor.getJSON());
    expect(serialized).toContain("me@example.com");
    expect(serialized).toContain("/head #x @y");
    expect(blocks(editor).some((node) => node.type === "wikiLink")).toBe(false);
  });

  it("neutralizes pasted mention display names and rejects unsafe link or image URLs", () => {
    const editor = createEditor([paragraph("keep")]);
    expect(
      pasteMarkdown(editor, "Ask [@Private Person](https://mention.rumik.invalid/v1/member/m_9)."),
    ).toEqual({ status: "inserted", ignoredFrontmatter: false });
    const json = JSON.stringify(editor.getJSON());
    expect(json).not.toContain("Private Person");
    expect(json).toContain('"@member"');

    const before = JSON.stringify(editor.getJSON());
    expect(pasteMarkdown(editor, "[click](javascript:alert(1))")).toEqual({ status: "rejected" });
    expect(pasteMarkdown(editor, "![x](data:image/svg+xml,evil)")).toEqual({ status: "rejected" });
    expect(JSON.stringify(editor.getJSON())).toBe(before);
  });
});

describe("parseMarkdownFragment", () => {
  it("does not touch the document", () => {
    const editor = createEditor([paragraph("x")]);
    const onTransaction = vi.fn();
    editor.on("transaction", onTransaction);
    expect(parseMarkdownFragment(editor, "# a").status).toBe("ok");
    expect(parseMarkdownFragment(editor, "<div>").status).toBe("unsupported");
    expect(onTransaction).not.toHaveBeenCalled();
  });
});

describe("pasteLiteral", () => {
  it("inserts the text as written, one paragraph per line, with no Markdown or HTML parsing", () => {
    const editor = createEditor();
    expect(pasteLiteral(editor, "# not a heading\n<b>bold</b> & **x**\n\n- no list")).toBe(true);
    expect(types(editor)).toEqual(["paragraph", "paragraph", "paragraph", "paragraph"]);
    expect(text(editor)).toBe("# not a heading<b>bold</b> & **x**- no list");
    expect(JSON.stringify(editor.getJSON())).not.toContain('"bold"');
  });

  it("replaces the selection", () => {
    const editor = createEditor([paragraph("hello world")]);
    editor.commands.setTextSelection({ from: 1, to: 6 });
    pasteLiteral(editor, "bye");
    expect(text(editor)).toBe("bye world");
  });

  it("keeps newlines inside a code block", () => {
    const editor = createEditor([{ type: "codeBlock", content: [] }]);
    editor.commands.setTextSelection(1);
    pasteLiteral(editor, "a\nb");
    expect(blocks(editor)[0]).toMatchObject({ type: "codeBlock", content: [{ text: "a\nb" }] });
  });

  it("does nothing for empty text or a read-only editor", () => {
    expect(pasteLiteral(createEditor(), "")).toBe(false);
    const readOnly = createEditor([paragraph("x")], {}, false);
    expect(pasteLiteral(readOnly, "y")).toBe(false);
    expect(text(readOnly)).toBe("x");
  });
});
