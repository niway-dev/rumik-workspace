/**
 * Every accepted "turn into" must write Markdown that opens again as the same document. The corpus
 * crosses every block that can be converted (nested, empty and mixed) with every target.
 */
import {
  editorSchema,
  markdownToProsemirror,
  prosemirrorToMarkdown,
  UnsupportedMarkdownError,
} from "@rumik/markdown";
import { EditorState } from "@tiptap/pm/state";
import type { JSONContent } from "@tiptap/react";
import { describe, expect, it } from "vitest";
import { applyConversion, BLOCK_TARGETS, isConvertible } from "./block-convert";

const text = (value: string, mark?: string): JSONContent => ({
  type: "text",
  text: value,
  ...(mark
    ? { marks: [{ type: mark, ...(mark === "link" ? { attrs: { href: "https://a.dev" } } : {}) }] }
    : {}),
});
const node = (
  type: string,
  content?: JSONContent[],
  attrs?: JSONContent["attrs"],
): JSONContent => ({
  type,
  ...(attrs ? { attrs } : {}),
  ...(content && content.length > 0 ? { content } : {}),
});
const p = (...content: JSONContent[]) => node("paragraph", content);
const h = (level: number, ...content: JSONContent[]) => node("heading", content, { level });
const code = (value: string) => node("codeBlock", value === "" ? [] : [text(value)]);
const li = (...content: JSONContent[]) => node("listItem", content);
const ti = (checked: boolean, ...content: JSONContent[]) => node("taskItem", content, { checked });
const ul = (...items: JSONContent[]) => node("bulletList", items);
const ol = (...items: JSONContent[]) => node("orderedList", items);
const todo = (...items: JSONContent[]) => node("taskList", items);
const quote = (...content: JSONContent[]) => node("blockquote", content);
const callout = (title: string | null, ...content: JSONContent[]) =>
  node("callout", content, { kind: "note", title });

const table = node("table", [
  node("tableRow", [node("tableHeader", [p(text("h"))])]),
  node("tableRow", [node("tableCell", [p(text("c"))])]),
]);
const hardBreak = { type: "hardBreak" };

/** What a block can hold one level down. */
const PARTS: Record<string, JSONContent> = {
  text: p(text("a")),
  empty: p(),
  break: p(text("a"), hardBreak, text("b")),
  bold: p(text("a", "bold")),
  link: p(text("a", "link")),
  wiki: p({ type: "wikiLink", attrs: { key: "RMK-1" } }),
  image: p({ type: "image", attrs: { src: "a.png", alt: "" } }),
  heading: h(2, text("h")),
  emptyHeading: h(1),
  code: code("x\n\ny"),
  emptyCode: code(""),
  rule: node("horizontalRule"),
  table,
  file: node("fileBlock", [], { src: "attachment:abc", name: "f.pdf" }),
  bullets: ul(li(p(text("n")))),
  numbers: ol(li(p(text("n")))),
  todos: todo(ti(true, p(text("n")))),
  emptyBullet: ul(li(p())),
  emptyWithChild: ul(li(p(), ul(li(p(text("n")))))),
  emptyWithCode: ul(li(p(), code("x"))),
  emptyUnderText: ul(li(p(text("n")), ul(li(p())))),
  emptyNumberUnderText: ul(li(p(text("n")), ol(li(p())))),
  quote: quote(p(text("q"))),
  quoteInQuote: quote(quote(p(text("q")))),
  callout: callout(null, p(text("c"))),
  titled: callout("T", p()),
};

const leading = [p(text("a")), p()];
const pairs = (build: (name: string, parts: JSONContent[]) => [string, JSONContent]) => {
  const out: [string, JSONContent][] = [];
  for (const [name, part] of Object.entries(PARTS)) {
    out.push(build(name, [part]));
    for (const first of leading) {
      out.push(build(`${first.content ? "text" : "empty"}+${name}`, [first, part]));
    }
    out.push(build(`${name}+text`, [part, p(text("z"))]));
  }
  return out;
};

function corpus(): [string, JSONContent][] {
  const sources: [string, JSONContent][] = [
    ...Object.entries(PARTS),
    ...pairs((name, parts) => [`quote(${name})`, quote(...parts)]),
    ...pairs((name, parts) => [`callout(${name})`, callout(null, ...parts)]),
    ...pairs((name, parts) => [`titled(${name})`, callout("T", ...parts)]),
    ...pairs((name, parts) => [`bullets(${name})`, ul(li(...parts))]),
    ...pairs((name, parts) => [`bullets(x,${name})`, ul(li(p(text("x"))), li(...parts))]),
    ...pairs((name, parts) => [`todos(${name})`, todo(ti(false, ...parts))]),
    ...pairs((name, parts) => [
      `todos(x,${name})`,
      todo(ti(true, p(text("x"))), ti(false, ...parts)),
    ]),
    ...pairs((name, parts) => [`quote(bullets(${name}))`, quote(ul(li(...parts)))]),
    ...pairs((name, parts) => [`quote(todos(${name}))`, quote(todo(ti(false, ...parts)))]),
    ...pairs((name, parts) => [`bullets(todos(${name}))`, ul(li(p(), todo(ti(false, ...parts))))]),
    ...pairs((name, parts) => [
      `bullets(x+todos(${name}))`,
      ul(li(p(text("x")), todo(ti(false, ...parts)))),
    ]),
  ];
  return sources;
}

/** Markdown has no way to write an empty paragraph between two top-level blocks. */
const normal = (doc: JSONContent): JSONContent[] =>
  ((editorSchema.nodeFromJSON(doc).toJSON() as JSONContent).content ?? []).filter(
    (block) => block.type !== "paragraph" || block.content !== undefined,
  );

/** What comes back from the document's Markdown, or why it cannot be opened. */
function reopened(doc: JSONContent): JSONContent[] | string {
  const markdown = prosemirrorToMarkdown({ frontmatter: null, content: doc });
  try {
    return normal(markdownToProsemirror(markdown).content);
  } catch (error) {
    if (!(error instanceof UnsupportedMarkdownError)) throw error;
    return `${error.construct}: ${JSON.stringify(markdown)}`;
  }
}

const around = (block: JSONContent): JSONContent => ({
  type: "doc",
  content: [p(text("before")), block, p(text("after"))],
});

describe("every accepted conversion over a corpus of blocks", () => {
  const sources = corpus().flatMap(([name, block]) => {
    let doc;
    try {
      doc = editorSchema.nodeFromJSON(around(block));
      doc.check();
    } catch {
      return []; // Not a document the editor can hold (a table in a callout, say).
    }
    if (!isConvertible(doc.child(1))) return [];
    const back = reopened(doc.toJSON() as JSONContent);
    const faithful =
      typeof back !== "string" && JSON.stringify(back) === JSON.stringify(normal(doc.toJSON()));
    return [{ name, doc, faithful }];
  });

  it("covers a wide corpus", () => {
    expect(sources.length).toBeGreaterThan(500);
    expect(sources.filter((source) => source.faithful).length).toBeGreaterThan(400);
  });

  it.each([...BLOCK_TARGETS])("to %s: opens again, and unchanged when the source did", (target) => {
    const broken: string[] = [];
    for (const { name, doc, faithful } of sources) {
      const tr = EditorState.create({ doc }).tr;
      if (!applyConversion(tr, 1, target).ok) continue;
      tr.doc.check();
      const result = tr.doc.toJSON() as JSONContent;
      const back = reopened(result);
      if (typeof back === "string") broken.push(`${name}: ${back}`);
      else if (faithful && JSON.stringify(back) !== JSON.stringify(normal(result))) {
        broken.push(
          `${name}: changed ${JSON.stringify(prosemirrorToMarkdown({ frontmatter: null, content: result }))}`,
        );
      }
    }
    expect(`${broken.length} broken\n${broken.slice(0, 60).join("\n")}`).toBe("0 broken\n");
  });
});
