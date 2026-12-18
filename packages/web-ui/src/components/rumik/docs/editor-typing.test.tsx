import { markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { beforeAll, describe, expect, it } from "vitest";
import {
  blocks,
  createEditor,
  mockLayout,
  normalized,
  paragraph,
  press,
  text,
  typeText,
  types,
} from "./editor-test-helpers";

beforeAll(mockLayout);

describe("Markdown typing", () => {
  it.each([
    ["# ", 1],
    ["## ", 2],
    ["### ", 3],
    ["#### ", 4],
    ["##### ", 5],
    ["###### ", 6],
  ])("%j at the start of a paragraph makes a level %i heading", (typed, level) => {
    const editor = createEditor();
    typeText(editor, `${typed}Title`);
    expect(blocks(editor)[0]).toMatchObject({ type: "heading", attrs: { level } });
    expect(text(editor)).toBe("Title");
  });

  it("keeps seven hashes and a lone hash literal", () => {
    const seven = createEditor();
    typeText(seven, "####### x");
    expect(types(seven)).toEqual(["paragraph"]);
    expect(text(seven)).toBe("####### x");

    const lone = createEditor();
    typeText(lone, "#");
    expect(types(lone)).toEqual(["paragraph"]);
  });

  it("does not make a heading in the middle of a paragraph", () => {
    const editor = createEditor();
    typeText(editor, "see ## here");
    expect(types(editor)).toEqual(["paragraph"]);
  });

  it("starts body text after Enter on a heading, and soft breaks stay in the block", () => {
    const editor = createEditor();
    typeText(editor, "## Plan");
    press(editor, "Enter");
    typeText(editor, "Body");
    expect(types(editor)).toEqual(["heading", "paragraph"]);
    press(editor, "Enter", { shift: true });
    typeText(editor, "next line");
    expect(types(editor)).toEqual(["heading", "paragraph"]);
    expect(blocks(editor)[1]?.content?.map((node) => node.type)).toEqual([
      "text",
      "hardBreak",
      "text",
    ]);
  });

  it("restores a paragraph with Backspace at the start of a heading", () => {
    const editor = createEditor([
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Plan" }] },
    ]);
    editor.commands.setTextSelection(1);
    expect(press(editor, "Backspace")).toBe(true);
    expect(blocks(editor)[0]).toMatchObject({ type: "paragraph" });
    expect(text(editor)).toBe("Plan");
  });

  it("undoes a shortcut in one step", () => {
    const editor = createEditor();
    typeText(editor, "## ");
    expect(types(editor)).toEqual(["heading"]);
    editor.commands.undo();
    expect(types(editor)).toEqual(["paragraph"]);
  });

  it("makes lists, quotes and to-do items", () => {
    const bullets = createEditor();
    typeText(bullets, "- one");
    expect(types(bullets)).toEqual(["bulletList"]);
    const star = createEditor();
    typeText(star, "* one");
    expect(types(star)).toEqual(["bulletList"]);
    const numbered = createEditor();
    typeText(numbered, "1. one");
    expect(types(numbered)).toEqual(["orderedList"]);
    const quote = createEditor();
    typeText(quote, "> said");
    expect(types(quote)).toEqual(["blockquote"]);

    const todo = createEditor();
    typeText(todo, "[ ] item");
    expect(types(todo)).toEqual(["taskList"]);
  });

  it.each([
    ["- [ ] ", false],
    ["- [x] ", true],
  ])("makes a to-do list from %j, including after the bullet rule fired", (typed, checked) => {
    const editor = createEditor();
    typeText(editor, `${typed}ship`);
    expect(blocks(editor)[0]).toMatchObject({
      type: "taskList",
      content: [{ type: "taskItem", attrs: { checked } }],
    });
    expect(text(editor)).toBe("ship");
  });

  it("keeps a checkbox literal in a non-empty bullet item", () => {
    const editor = createEditor();
    typeText(editor, "- note [ ] ");
    expect(types(editor)).toEqual(["bulletList"]);
    expect(text(editor)).toBe("note [ ] ");
  });

  it("continues a list on Enter and exits it on an empty item", () => {
    const editor = createEditor();
    typeText(editor, "- a");
    press(editor, "Enter");
    typeText(editor, "b");
    expect(blocks(editor)[0]?.content).toHaveLength(2);
    press(editor, "Enter");
    press(editor, "Enter");
    expect(types(editor)).toEqual(["bulletList", "paragraph"]);
    expect(text(editor)).toBe("ab");
  });

  it("indents and outdents only inside a list", () => {
    const outside = createEditor();
    typeText(outside, "plain");
    expect(press(outside, "Tab")).toBe(false);
    expect(press(outside, "Tab", { shift: true })).toBe(false);
    expect(text(outside)).toBe("plain");

    const inList = createEditor();
    typeText(inList, "- a");
    press(inList, "Enter");
    typeText(inList, "b");
    expect(press(inList, "Tab")).toBe(true);
    const outer = blocks(inList)[0]?.content?.[0];
    expect(outer?.content?.map((node) => node.type)).toEqual(["paragraph", "bulletList"]);
    expect(press(inList, "Tab", { shift: true })).toBe(true);
    expect(blocks(inList)[0]?.content).toHaveLength(2);
  });

  it("makes a divider from --- and Enter, not before", () => {
    const editor = createEditor();
    typeText(editor, "---");
    expect(types(editor)).toEqual(["paragraph"]);
    expect(text(editor)).toBe("---");
    expect(press(editor, "Enter")).toBe(true);
    expect(types(editor)).toContain("horizontalRule");
    expect(text(editor)).not.toContain("---");
  });

  it.each(["*** ", "___ "])("makes a divider from %j and Enter, not before", (line) => {
    const editor = createEditor();
    typeText(editor, line);
    expect(types(editor)).toEqual(["paragraph"]);
    expect(press(editor, "Enter")).toBe(true);
    expect(types(editor)).toContain("horizontalRule");
  });

  it("does not turn --- into a divider when the line holds other text", () => {
    const editor = createEditor();
    typeText(editor, "a---");
    press(editor, "Enter");
    expect(blocks(editor).map((node) => node.type)).toEqual(["paragraph", "paragraph"]);
    expect(text(editor)).toBe("a---");
  });

  it("makes a code block from a fence and Enter, with or without a language", () => {
    const plain = createEditor();
    typeText(plain, "```");
    press(plain, "Enter");
    expect(types(plain)).toEqual(["codeBlock"]);

    const typed = createEditor();
    typeText(typed, "```ts");
    press(typed, "Enter");
    expect(blocks(typed)[0]).toMatchObject({ type: "codeBlock", attrs: { language: "ts" } });

    const odd = createEditor();
    typeText(odd, "```c++");
    press(odd, "Enter");
    expect(blocks(odd)[0]).toMatchObject({ type: "codeBlock", attrs: { language: "c++" } });
  });

  it("applies bold, italic, strike and code on the closing delimiter", () => {
    const editor = createEditor();
    typeText(editor, "a **b** *c* ~~d~~ `e`");
    const marks = (blocks(editor)[0]?.content ?? [])
      .filter((node) => node.marks)
      .map((node) => `${node.text}:${node.marks!.map((m) => m.type).join("+")}`);
    expect(marks).toEqual(["b:bold", "c:italic", "d:strike", "e:code"]);
  });

  it("turns [text](url) into a link on the closing parenthesis", () => {
    const editor = createEditor();
    typeText(editor, "go [docs](https://example.com/a) now");
    const nodes = blocks(editor)[0]?.content ?? [];
    expect(nodes[1]).toMatchObject({
      text: "docs",
      marks: [{ type: "link", attrs: { href: "https://example.com/a" } }],
    });
    // The text typed after the link is not part of it.
    expect(nodes[2]?.marks).toBeUndefined();
    expect(text(editor)).toBe("go docs now");
  });

  it.each([
    ["[x](javascript:alert(1))"],
    ["[x](data:text/html;base64,AAAA)"],
    ["[x](notaurl)"],
    ["\\[x](https://example.com)"],
    ["![x](javascript:alert(1))"],
    ["![x](data:image/svg+xml;base64,AAAA)"],
  ])("keeps %j literal", (typed) => {
    const editor = createEditor();
    typeText(editor, typed);
    expect(text(editor)).toContain("](");
    expect(JSON.stringify(editor.getJSON())).not.toContain('"link"');
  });

  it("still turns ![alt](https url) into an image, and refuses other schemes", () => {
    const editor = createEditor();
    typeText(editor, "![logo](https://example.com/a.png)");
    expect(JSON.stringify(editor.getJSON())).toContain('"type":"image"');
    expect(JSON.stringify(editor.getJSON())).toContain("https://example.com/a.png");
  });

  it("does not apply Markdown rules inside a code block or inline code", () => {
    const block = createEditor([{ type: "codeBlock", content: [] }]);
    typeText(block, "## [a](https://example.com) **b**");
    expect(types(block)).toEqual(["codeBlock"]);
    expect(text(block)).toBe("## [a](https://example.com) **b**");

    const inline = createEditor([
      { type: "paragraph", content: [{ type: "text", text: "x ", marks: [{ type: "code" }] }] },
    ]);
    typeText(inline, "[a](https://example.com)");
    expect(JSON.stringify(inline.getJSON())).not.toContain('"link"');
    expect(text(inline)).toBe("x [a](https://example.com)");
  });

  it("leaves rules off when markdownShortcuts is false", () => {
    const editor = createEditor([paragraph()], { markdownShortcuts: false });
    typeText(editor, "[a](https://example.com)");
    expect(JSON.stringify(editor.getJSON())).not.toContain('"link"');
    typeText(editor, "---");
    press(editor, "Enter");
    expect(types(editor)).not.toContain("horizontalRule");
    expect(text(editor)).toBe("[a](https://example.com)---");
  });

  it("round-trips every shortcut through Markdown export and import", () => {
    const editor = createEditor();
    typeText(editor, "## Plan");
    press(editor, "Enter");
    typeText(editor, "a **b** [c](https://example.com)");
    press(editor, "Enter");
    typeText(editor, "- one");
    press(editor, "Enter");
    typeText(editor, "two");
    press(editor, "Enter");
    press(editor, "Enter");
    typeText(editor, "- [x] done");
    press(editor, "Enter");
    press(editor, "Enter");
    typeText(editor, "> quote");
    press(editor, "Enter");
    press(editor, "Enter");
    typeText(editor, "---");
    press(editor, "Enter");
    typeText(editor, "```js");
    press(editor, "Enter");
    typeText(editor, "const a = 1;");

    const withoutTrailing = (json: { content?: { type?: string; content?: unknown[] }[] }) => {
      const content = [...(json.content ?? [])];
      const last = content[content.length - 1];
      if (last?.type === "paragraph" && !last.content?.length) content.pop();
      return { ...json, content };
    };
    const before = withoutTrailing(normalized(editor));
    const markdown = prosemirrorToMarkdown({
      frontmatter: null,
      content: editor.getJSON() as never,
    });
    const after = markdownToProsemirror(markdown).content;
    expect(withoutTrailing(editor.schema.nodeFromJSON(after).toJSON())).toEqual(before);
  });
});
