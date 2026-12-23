import type { Editor, JSONContent } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { convertBlock } from "./block-actions";
import { BLOCK_TARGETS, conversionRefusal, currentTarget, isConvertible } from "./block-convert";
import { createEditor, paragraph } from "./editor-test-helpers";
import { roundTrip } from "./markdown-round-trip-test-kit";

const bold = (text: string): JSONContent => ({ type: "text", text, marks: [{ type: "bold" }] });
const plain = (text: string): JSONContent => ({ type: "text", text });
const heading = (level: number, text: string): JSONContent => ({
  type: "heading",
  attrs: { level },
  content: [plain(text)],
});
const item = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
const task = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
  type: "taskItem",
  attrs: { checked },
  content,
});
const list = (type: "bulletList" | "orderedList" | "taskList", ...content: JSONContent[]) => ({
  type,
  content,
});
const code = (text: string): JSONContent => ({ type: "codeBlock", content: [plain(text)] });
const quote = (...content: JSONContent[]): JSONContent => ({ type: "blockquote", content });
const callout = (title: string | null, ...content: JSONContent[]): JSONContent => ({
  type: "callout",
  attrs: { kind: "note", title },
  content,
});
const tableBlock: JSONContent = {
  type: "table",
  content: [
    { type: "tableRow", content: [{ type: "tableHeader", content: [paragraph("h")] }] },
    { type: "tableRow", content: [{ type: "tableCell", content: [paragraph("c")] }] },
  ],
};

/** `type(child,child)` with text nodes as their text, marks as `*`. Small enough to assert on. */
function outline(node: JSONContent): string {
  if (node.type === "text") return node.marks?.length ? `*${node.text}*` : (node.text ?? "");
  if (node.type === "hardBreak") return "\\n";
  const name =
    node.type === "heading" ? `h${node.attrs?.level}` : (node.type ?? "").replace("List", "");
  const flag = node.type === "taskItem" ? (node.attrs?.checked ? "[x]" : "[ ]") : "";
  return `${name}${flag}(${(node.content ?? []).map(outline).join(",")})`;
}

const first = (editor: Editor): string => outline((editor.getJSON().content ?? [])[0]!);

/** Every top-level block but the trailing empty paragraph the editor keeps. */
function all(editor: Editor): string {
  const content = [...(editor.getJSON().content ?? [])];
  const last = content[content.length - 1];
  if (content.length > 1 && last?.type === "paragraph" && !last.content?.length) content.pop();
  return content.map(outline).join(" ");
}

function convert(block: JSONContent, target: Parameters<typeof convertBlock>[2]): Editor {
  const editor = createEditor([block]);
  const result = convertBlock(editor, 0, target);
  expect(result).toEqual({ ok: true, index: 0 });
  const [held, reopened] = roundTrip(editor);
  expect(reopened).toEqual(held);
  // A raw newline in a text node outside code would not survive the Markdown round trip.
  editor.state.doc.descendants((node) => {
    if (node.isTextblock && node.type.name !== "codeBlock") {
      expect(node.textContent).not.toContain("\n");
    }
  });
  editor.state.doc.check();
  return editor;
}

describe("turning a block into another type", () => {
  it("turns a paragraph into every other type and keeps its marks", () => {
    const source = { type: "paragraph", content: [plain("a "), bold("b")] };
    const expected: Record<string, string> = {
      "heading-1": "h1(a ,*b*)",
      "heading-2": "h2(a ,*b*)",
      "heading-3": "h3(a ,*b*)",
      "bulleted-list": "bullet(listItem(paragraph(a ,*b*)))",
      "numbered-list": "ordered(listItem(paragraph(a ,*b*)))",
      "todo-list": "task(taskItem[ ](paragraph(a ,*b*)))",
      quote: "blockquote(paragraph(a ,*b*))",
      callout: "callout(paragraph(a ,*b*))",
      "code-block": "codeBlock(a b)",
    };
    for (const [target, shape] of Object.entries(expected)) {
      expect(first(convert(source, target as never)), target).toBe(shape);
    }
  });

  it("keeps every item of a list turned into text or headings", () => {
    const source = list(
      "bulletList",
      item({ type: "paragraph", content: [bold("one")] }),
      item(paragraph("two"), list("orderedList", item(paragraph("deep")))),
    );
    expect(all(convert(source, "text"))).toBe("paragraph(*one*) paragraph(two) paragraph(deep)");
    expect(all(convert(source, "heading-2"))).toBe("h2(*one*) h2(two) h2(deep)");
  });

  it("changes a list's type and leaves nested lists as they were", () => {
    const source = list(
      "bulletList",
      item(paragraph("one"), list("bulletList", item(paragraph("deep")))),
      item(paragraph("two")),
    );
    expect(first(convert(source, "numbered-list"))).toBe(
      "ordered(listItem(paragraph(one),bullet(listItem(paragraph(deep)))),listItem(paragraph(two)))",
    );
    expect(first(convert(source, "todo-list"))).toBe(
      "task(taskItem[ ](paragraph(one),bullet(listItem(paragraph(deep)))),taskItem[ ](paragraph(two)))",
    );
  });

  it("drops the checkboxes of a to-do list turned into a bulleted list", () => {
    const source = list("taskList", task(true, paragraph("done")), task(false, paragraph("open")));
    expect(first(convert(source, "bulleted-list"))).toBe(
      "bullet(listItem(paragraph(done)),listItem(paragraph(open)))",
    );
  });

  it("turns a list into a quote and a callout with every item as a paragraph", () => {
    const source = list("orderedList", item(paragraph("one")), item(paragraph("two")));
    expect(first(convert(source, "quote"))).toBe("blockquote(paragraph(one),paragraph(two))");
    expect(first(convert(source, "callout"))).toBe("callout(paragraph(one),paragraph(two))");
    expect(first(convert(source, "code-block"))).toBe("codeBlock(one\ntwo)");
  });

  it("splits a multi-line code block into lines", () => {
    const source = code("one\n\n  two\nthree");
    expect(all(convert(source, "text"))).toBe("paragraph(one) paragraph(  two) paragraph(three)");
    expect(all(convert(source, "heading-1"))).toBe("h1(one) h1(  two) h1(three)");
    expect(first(convert(source, "bulleted-list"))).toBe(
      "bullet(listItem(paragraph(one)),listItem(paragraph(  two)),listItem(paragraph(three)))",
    );
    expect(first(convert(source, "quote"))).toBe(
      "blockquote(paragraph(one),paragraph(  two),paragraph(three))",
    );
  });

  it("turns an empty code block into one empty paragraph", () => {
    expect(first(convert({ type: "codeBlock" }, "text"))).toBe("paragraph()");
  });

  it("unwraps a quote or a callout instead of nesting it", () => {
    const source = quote(paragraph("one"), list("bulletList", item(paragraph("two"))));
    expect(all(convert(source, "text"))).toBe("paragraph(one) bullet(listItem(paragraph(two)))");
    expect(first(convert(source, "callout"))).toBe(
      "callout(paragraph(one),bullet(listItem(paragraph(two))))",
    );
    expect(first(convert(source, "code-block"))).toBe("codeBlock(one\ntwo)");
    expect(first(convert(source, "bulleted-list"))).toBe(
      "bullet(listItem(paragraph(one),bullet(listItem(paragraph(two)))))",
    );
  });

  it("keeps a callout's title as its first line", () => {
    const source = callout("Careful", paragraph("body"));
    expect(all(convert(source, "text"))).toBe("paragraph(Careful) paragraph(body)");
    expect(first(convert(source, "quote"))).toBe("blockquote(paragraph(Careful),paragraph(body))");
  });

  it("turns line breaks into code lines", () => {
    const source = {
      type: "paragraph",
      content: [plain("a"), { type: "hardBreak" }, plain("b")],
    };
    expect(first(convert(source, "code-block"))).toBe("codeBlock(a\nb)");
    expect(first(convert(source, "heading-2"))).toBe("h2(a,\\n,b)");
  });

  it("changes only the block asked for, in one undo step", () => {
    const editor = createEditor([paragraph("one"), paragraph("two"), paragraph("three")]);
    editor.commands.setTextSelection(2);
    expect(convertBlock(editor, 1, "todo-list").ok).toBe(true);
    expect(all(editor)).toBe("paragraph(one) task(taskItem[ ](paragraph(two))) paragraph(three)");
    editor.commands.undo();
    expect(all(editor)).toBe("paragraph(one) paragraph(two) paragraph(three)");
  });

  it("leaves the caret at the same place in the converted block", () => {
    const editor = createEditor([
      list("bulletList", item(paragraph("one")), item(paragraph("two"))),
    ]);
    let pos = 0;
    editor.state.doc.descendants((node, at) => {
      if (node.isText && node.text === "two") pos = at;
    });
    editor.commands.setTextSelection(pos + 2);
    convertBlock(editor, 0, "text");
    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe("two");
    expect($from.parentOffset).toBe(2);
  });

  it("joins a converted list with the same kind of list beside it", () => {
    const editor = createEditor([list("orderedList", item(paragraph("one"))), paragraph("two")]);
    const result = convertBlock(editor, 1, "numbered-list");
    expect(result).toEqual({ ok: true, index: 0 });
    expect(all(editor)).toBe("ordered(listItem(paragraph(one)),listItem(paragraph(two)))");
  });

  it("refuses what would lose content, and changes nothing", () => {
    const cases: [JSONContent, Parameters<typeof convertBlock>[2], string][] = [
      [
        {
          type: "paragraph",
          content: [plain("a"), { type: "wikiLink", attrs: { key: "other-doc" } }],
        },
        "code-block",
        "code-plain-text",
      ],
      [
        { type: "paragraph", content: [plain("a"), { type: "hardBreak" }, plain("b")] },
        "heading-3",
        "heading-line-break",
      ],
      [quote(tableBlock), "callout", "callout-content"],
      [quote(tableBlock), "code-block", "code-plain-text"],
      [paragraph("a"), "text", "same-type"],
    ];
    for (const [block, target, reason] of cases) {
      const editor = createEditor([block]);
      const before = editor.state.doc;
      expect(conversionRefusal(editor.state.doc, 0, target), reason).toBe(reason);
      expect(convertBlock(editor, 0, target)).toEqual({ ok: false, reason });
      expect(editor.state.doc.eq(before)).toBe(true);
    }
  });

  it("is offered only for the types it knows", () => {
    const image = { type: "paragraph", content: [{ type: "image", attrs: { src: "a.png" } }] };
    const editor = createEditor([tableBlock, { type: "horizontalRule" }, image, paragraph("x")]);
    const { doc } = editor.state;
    expect([0, 1, 2, 3].map((i) => isConvertible(doc.child(i)))).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(convertBlock(editor, 0, "text")).toEqual({ ok: false, reason: "unsupported" });
  });

  it("knows which type a block already is", () => {
    const editor = createEditor([paragraph("a"), heading(2, "b"), heading(5, "c"), code("d")]);
    const { doc } = editor.state;
    expect([0, 1, 2, 3].map((i) => currentTarget(doc.child(i)))).toEqual([
      "text",
      "heading-2",
      null,
      "code-block",
    ]);
    expect(BLOCK_TARGETS).toHaveLength(10);
  });

  it("does nothing in a read-only editor", () => {
    const editor = createEditor([paragraph("a")], {}, false);
    expect(convertBlock(editor, 0, "quote")).toEqual({ ok: false, reason: "read-only" });
  });
});

describe("a converted list beside another kind of list", () => {
  it("stays a separate list after saving", () => {
    const editor = createEditor([list("bulletList", item(paragraph("one"))), paragraph("two")]);
    expect(convertBlock(editor, 1, "todo-list").ok).toBe(true);
    const [held, reopened] = roundTrip(editor);
    expect(reopened).toEqual(held);
  });
});

describe("a list item with no text of its own", () => {
  const empty = paragraph("");
  const nested = list("bulletList", item(paragraph("child")));

  it("keeps its nested items under it", () => {
    const todo = list("taskList", task(true, empty, nested));
    const inside: JSONContent[] = [quote(empty, nested), callout(null, empty, nested)];
    for (const source of [todo, ...inside]) {
      for (const target of ["bulleted-list", "numbered-list"] as const) {
        const name = target === "bulleted-list" ? "bullet" : "ordered";
        expect(first(convert(source, target))).toContain(
          `${name}(listItem(paragraph(),bullet(listItem(paragraph(child))))`,
        );
      }
    }
  });

  it("keeps what follows it, and the other blocks it holds", () => {
    const source = list("bulletList", item(empty, nested, code("x")), item(paragraph("z")));
    expect(first(convert(source, "numbered-list"))).toBe(
      "ordered(listItem(paragraph(),bullet(listItem(paragraph(child))),codeBlock(x)),listItem(paragraph(z)))",
    );
    const tasks = list("taskList", task(false, paragraph("a")), task(false, empty, code("x")));
    expect(first(convert(tasks, "bulleted-list"))).toBe(
      "bullet(listItem(paragraph(a)),listItem(paragraph(),codeBlock(x)))",
    );
  });

  it("holds a block that has no line of text above it", () => {
    expect(first(convert(quote(tableBlock), "bulleted-list"))).toBe(
      "bullet(listItem(paragraph(),table(tableRow(tableHeader(paragraph(h))),tableRow(tableCell(paragraph(c))))))",
    );
    const source = callout(null, code("x"), paragraph("a"));
    expect(first(convert(source, "todo-list"))).toBe(
      "task(taskItem[ ](paragraph(),codeBlock(x)),taskItem[ ](paragraph(a)))",
    );
  });

  it("stays when it is nested right under a line of text", () => {
    const source = quote(paragraph("a"), list("bulletList", item(empty)));
    expect(first(convert(source, "todo-list"))).toBe(
      "task(taskItem[ ](paragraph(a),bullet(listItem(paragraph()))))",
    );
  });
});

describe("a conversion Markdown could not read back as it stands", () => {
  const empty = paragraph("");

  it("drops the empty paragraph an empty item would leave in a quote or a callout", () => {
    const source = list("bulletList", item(paragraph("x")), item(empty), item(paragraph("y")));
    expect(first(convert(source, "quote"))).toBe("blockquote(paragraph(x),paragraph(y))");
    expect(first(convert(source, "callout"))).toBe("callout(paragraph(x),paragraph(y))");
  });

  it("drops the empty body of a callout that only has a title", () => {
    const source = callout("T", { type: "paragraph" });
    expect(all(convert(source, "text"))).toBe("paragraph(T)");
    expect(all(convert(source, "heading-1"))).toBe("h1(T)");
    expect(first(convert(source, "quote"))).toBe("blockquote(paragraph(T))");
    expect(first(convert(source, "bulleted-list"))).toBe("bullet(listItem(paragraph(T)))");
  });

  it("does not put a quote inside a quote", () => {
    const source = callout(null, quote(quote(paragraph("q"))), paragraph("z"));
    expect(first(convert(source, "quote"))).toBe("blockquote(paragraph(q),paragraph(z))");
  });

  it("refuses to drop a link's address into a code block", () => {
    const link = { type: "link", attrs: { href: "https://example.com" } };
    const source = { type: "paragraph", content: [{ type: "text", text: "here", marks: [link] }] };
    for (const block of [source, quote(source), list("bulletList", item(source))]) {
      const editor = createEditor([block]);
      expect(conversionRefusal(editor.state.doc, 0, "code-block")).toBe("code-plain-text");
    }
  });

  it("keeps the caret on its line when empty lines are dropped", () => {
    const caretAt = (block: JSONContent, pick: (name: string, text: string) => boolean) => {
      const editor = createEditor([block]);
      let pos = 0;
      editor.state.doc.descendants((node, at) => {
        if (!pos && node.isTextblock && pick(node.type.name, node.textContent)) pos = at + 1;
      });
      editor.commands.setTextSelection(pos);
      return editor;
    };
    const after = caretAt(quote(empty, paragraph("abc")), (_, text) => text === "abc");
    expect(convertBlock(after, 0, "callout").ok).toBe(true);
    expect(after.state.selection.$from.parent.textContent).toBe("abc");

    const kept = caretAt(
      list("bulletList", item(paragraph("x")), item(empty), item(paragraph("y"))),
      (name, text) => name === "paragraph" && text === "",
    );
    expect(convertBlock(kept, 0, "text").ok).toBe(true);
    expect(kept.state.selection.$from.parent.textContent).toBe("");
    expect(kept.state.selection.$from.index(0)).toBe(1);
  });
});
