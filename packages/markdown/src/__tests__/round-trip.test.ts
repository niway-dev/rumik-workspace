import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JSONContent } from "@tiptap/core";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  editorSchema,
  markdownToProsemirror,
  prosemirrorToMarkdown,
  UnsupportedMarkdownError,
} from "../index";
import { documentArbitrary, normalize } from "./arbitraries";

const fixturesDir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
const fixtureNames = readdirSync(fixturesDir)
  .filter((name) => name.endsWith(".md"))
  .sort();

/**
 * The node and mark names each fixture must produce. They keep the round trip from passing
 * vacuously (a fixture that parses to plain paragraphs would round-trip too) and tie every row
 * of the schema table to the file that covers it.
 */
const covers: Record<string, readonly string[]> = {
  "headings-paragraphs.md": ["heading", "paragraph", "hardBreak"],
  "lists.md": ["bulletList", "orderedList", "listItem"],
  "task-list.md": ["taskList", "taskItem"],
  "blockquote.md": ["blockquote", "bulletList"],
  "callout.md": ["callout"],
  "code-block.md": ["codeBlock"],
  "horizontal-rule.md": ["horizontalRule"],
  "table.md": ["table", "tableRow", "tableHeader", "tableCell"],
  "image.md": ["image"],
  "file-block.md": ["fileBlock", "paragraph", "link"],
  "recording-block.md": ["recordingBlock", "heading", "taskList"],
  "wiki-link.md": ["wikiLink", "table"],
  "marks.md": ["bold", "italic", "strike", "code", "link"],
  "frontmatter.md": ["paragraph"],
  "escaping.md": ["paragraph"],
};

/** Every node and mark type name found anywhere in a ProseMirror JSON tree. */
function typesIn(node: JSONContent, found = new Set<string>()): Set<string> {
  if (node.type) found.add(node.type);
  for (const mark of node.marks ?? []) found.add(mark.type);
  for (const child of node.content ?? []) typesIn(child, found);
  return found;
}

function textIn(node: JSONContent): string {
  return (node.text ?? "") + (node.content ?? []).map(textIn).join("");
}

describe("fixtures", () => {
  it("has a fixture for every row of the schema table and no uncovered file", () => {
    expect(fixtureNames).toEqual(Object.keys(covers).sort());
  });
});

describe("markdown round trip", () => {
  it.each(fixtureNames)("file direction round-trips %s", (name) => {
    const md = readFileSync(join(fixturesDir, name), "utf8");

    const j1 = markdownToProsemirror(md);
    const md2 = prosemirrorToMarkdown(j1);
    const j2 = markdownToProsemirror(md2);

    // The fixtures are written in the serializer's canonical form.
    expect(md2).toBe(md);
    expect(j2).toEqual(j1);
    expect(prosemirrorToMarkdown(j2)).toBe(md2);

    // The document is valid for the editor schema, not just stable.
    expect(() => editorSchema.nodeFromJSON(j1.content).check()).not.toThrow();

    const found = typesIn(j1.content);
    for (const type of covers[name] ?? []) expect(found, `${name} lacks ${type}`).toContain(type);
  });

  it("keeps the frontmatter as the raw YAML string", () => {
    const doc = markdownToProsemirror(readFileSync(join(fixturesDir, "frontmatter.md"), "utf8"));
    expect(doc.frontmatter).toBe("title: A document\nid: doc-1");
  });

  it("keeps double brackets that are neither a key nor a ghost title as plain text", () => {
    const doc = markdownToProsemirror(readFileSync(join(fixturesDir, "escaping.md"), "utf8"));
    expect(typesIn(doc.content).has("wikiLink")).toBe(false);
    expect(textIn(doc.content)).toContain("*not bold*");
    expect(textIn(doc.content)).toContain("[[a/b]]");
  });

  it("editor direction round-trips arbitrary documents", () => {
    fc.assert(
      fc.property(documentArbitrary, (doc) => {
        const back = markdownToProsemirror(prosemirrorToMarkdown(doc));
        expect(back.frontmatter).toBe(doc.frontmatter);
        expect(normalize(back.content)).toEqual(normalize(doc.content));
        // The imported document is valid for the editor schema, not just equal to the input.
        expect(() => editorSchema.nodeFromJSON(back.content).check()).not.toThrow();
      }),
      { numRuns: Number(process.env.MARKDOWN_PROPERTY_RUNS ?? 500) },
    );
    // 500 runs of the whole converter take seconds, and `verify` runs every package's tests at once.
  }, 60_000);

  // Round-trip failures the property found in the converters, kept as small cases. Each names the
  // node or mark that must survive, so a case cannot pass by turning into plain paragraphs.
  it.each([
    [
      "an ordered list that does not start at 1 after a paragraph",
      "- a\n\n  2. b\n",
      "orderedList",
    ],
    ["a strike-through that closes after punctuation before a letter", "~~a)~~&#x61;\n", "strike"],
    ["a leading rule with no closing frontmatter fence", "---\n\n- a\n", "horizontalRule"],
    [
      "a leading rule before a recording, whose separator is also `---`",
      "---\n\n```rumik-recording\nid: r1\nkind: voice\n---\n```\n",
      "recordingBlock",
    ],
  ])("keeps %s", (_name, md, type) => {
    const first = markdownToProsemirror(md);
    expect(typesIn(first.content)).toContain(type);
    const again = markdownToProsemirror(prosemirrorToMarkdown(first));
    expect(typesIn(again.content)).toContain(type);
    expect(normalize(again.content)).toEqual(normalize(first.content));
  });

  describe("an empty paragraph", () => {
    const a: JSONContent = { type: "paragraph", content: [{ type: "text", text: "a" }] };
    const empty: JSONContent = { type: "paragraph" };
    const write = (...content: JSONContent[]) =>
      prosemirrorToMarkdown({ frontmatter: null, content: { type: "doc", content } });

    it("writes a document that is only one as an empty file", () => {
      expect(write(empty)).toBe("");
      expect(write()).toBe("");
    });

    it("ends the file with a blank line when it is the last block, and is not read back", () => {
      expect(write(a, empty)).toBe("a\n\n");
      expect(markdownToProsemirror("a\n\n").content.content).toEqual([a]);
    });
  });

  describe("a list item with an empty first paragraph", () => {
    const p = (value?: string): JSONContent =>
      value
        ? { type: "paragraph", content: [{ type: "text", text: value }] }
        : { type: "paragraph" };
    const item = (...content: JSONContent[]): JSONContent => ({ type: "listItem", content });
    const task = (...content: JSONContent[]): JSONContent => ({
      type: "taskItem",
      attrs: { checked: false },
      content,
    });
    const bullets = (...content: JSONContent[]): JSONContent => ({ type: "bulletList", content });
    const numbers = (start: number, ...content: JSONContent[]): JSONContent => ({
      type: "orderedList",
      attrs: { start },
      content,
    });
    const todos = (...content: JSONContent[]): JSONContent => ({ type: "taskList", content });
    const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
    const write = (content: JSONContent) => prosemirrorToMarkdown({ frontmatter: null, content });
    const keeps = (input: JSONContent, label: string) => {
      const markdown = write(input);
      const back = markdownToProsemirror(markdown).content;
      expect(normalize(back), `${label}: ${JSON.stringify(markdown)}`).toEqual(normalize(input));
      expect(write(back), label).toBe(markdown);
    };

    /** What may follow the empty paragraph of an item. */
    const followers: Record<string, JSONContent[]> = {
      nothing: [],
      paragraph: [p("z")],
      "two paragraphs": [p("y"), p("z")],
      "checkbox text": [p("[x] a")],
      heading: [{ type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "h" }] }],
      "empty heading": [{ type: "heading", attrs: { level: 1 } }],
      "heading with a break": [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [
            { type: "text", text: "a" },
            { type: "hardBreak" },
            { type: "text", text: "b" },
          ],
        },
      ],
      code: [{ type: "codeBlock", content: [{ type: "text", text: "x\n\ny" }] }],
      "empty code": [{ type: "codeBlock" }],
      quote: [{ type: "blockquote", content: [p("q")] }],
      callout: [{ type: "callout", attrs: { kind: "note", title: "T" }, content: [p("c")] }],
      rule: [{ type: "horizontalRule" }],
      table: [
        {
          type: "table",
          content: [{ type: "tableRow", content: [{ type: "tableHeader", content: [p("h")] }] }],
        },
      ],
      file: [
        {
          type: "fileBlock",
          attrs: { src: "attachment:0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b", name: "f.pdf" },
        },
      ],
      recording: [
        {
          type: "recordingBlock",
          attrs: {
            recordingId: "r1",
            kind: "voice",
            title: "",
            startedAt: null,
            durationMs: 0,
            segments: 1,
            resumedAt: [],
            lines: [],
          },
        },
      ],
      bullets: [bullets(item(p("c")))],
      "empty bullet": [bullets(item(p()))],
      "twice empty bullet": [bullets(item(p(), bullets(item(p()))))],
      "numbers from 3": [numbers(3, item(p("c")))],
      "empty number": [numbers(1, item(p()))],
      "empty to-do": [todos(task(p()))],
      "bullets and a paragraph": [bullets(item(p("c"))), p("z")],
      "heading and a list": [
        { type: "heading", attrs: { level: 3 }, content: [{ type: "text", text: "h" }] },
        bullets(item(p())),
      ],
    };

    const lists: Record<string, (content: JSONContent[]) => JSONContent> = {
      bullet: (content) => bullets(item(p(), ...content)),
      "bullet between items": (content) =>
        bullets(item(p("a")), item(p(), ...content), item(p("b"))),
      "tenth number": (content) => numbers(10, item(p(), ...content)),
      "to-do": (content) => todos(task(p(), ...content)),
    };

    /** Where the list may sit: the last two put it right under a line of text. */
    const places: Record<string, (list: JSONContent) => JSONContent> = {
      body: (list) => doc(list),
      quote: (list) => doc({ type: "blockquote", content: [list] }),
      callout: (list) => doc({ type: "callout", attrs: { kind: "note" }, content: [list] }),
      "under an empty item": (list) => doc(bullets(item(p(), list))),
      "under text": (list) => doc(bullets(item(p("a"), list))),
      "under a to-do": (list) => doc(todos(task(p(), list))),
    };

    it.each(Object.keys(followers))("keeps %s after it, in every list and place", (name) => {
      for (const [listName, list] of Object.entries(lists)) {
        for (const [placeName, place] of Object.entries(places)) {
          // A callout holds neither a table nor, through the Markdown reader, a file or recording.
          const input = place(list(followers[name]!));
          if (placeName === "callout" && ["table", "file", "recording"].includes(name)) continue;
          editorSchema.nodeFromJSON(input).check();
          keeps(input, `${listName} in ${placeName}`);
        }
      }
    });

    it.each([
      ["a nested list", doc(bullets(item(p(), bullets(item(p("c")))))), "-\n  - c\n"],
      ["an empty item under text", doc(bullets(item(p("a"), bullets(item(p()))))), "- a\n\n  -\n"],
      [
        "an empty number under text",
        doc(bullets(item(p("a"), numbers(1, item(p()))))),
        "- a\n\n  1.\n",
      ],
      [
        "an empty item under an empty to-do",
        doc(todos(task(p(), bullets(item(p()))))),
        "- [ ]\n\n  -\n",
      ],
      ["an empty to-do under text", doc(bullets(item(p("a"), todos(task(p()))))), "- a\n  - [ ]\n"],
    ])("writes %s", (_name, input, markdown) => {
      expect(write(input)).toBe(markdown);
      keeps(input, "written");
    });

    it("drops the other empty paragraphs that would push its content out of the item", () => {
      const heading = followers.heading![0]!;
      const input = doc(bullets(item(p(), p(), heading)));
      expect(write(input)).toBe("-\n  ## h\n");
      expect(markdownToProsemirror(write(input)).content).toEqual(doc(bullets(item(p(), heading))));
    });

    it.each([
      ["a heading on the marker line", "- # h\n", ["paragraph", "heading"]],
      ["a list on the marker line", "- - a\n", ["paragraph", "bulletList"]],
      ["text under an empty marker line", "-\n  a\n", ["paragraph", "paragraph"]],
      ["text on the marker line", "- a\n  b\n", ["paragraph"]],
      ["a to-do with its text on the next line", "- [x]\n  a\n", ["paragraph"]],
    ])("imports %s", (_name, md, types) => {
      const { content } = markdownToProsemirror(md);
      const first = content.content?.[0]?.content?.[0];
      expect(first?.content?.map((node) => node.type)).toEqual(types);
      expect(() => editorSchema.nodeFromJSON(content).check()).not.toThrow();
    });
  });

  it.each([
    ["italic inside italic", "*a *b* c*\n"],
    ["bold inside bold", "**a **b** c**\n"],
    ["strike inside strike", "~~a ~~b~~ c~~\n"],
  ])("imports %s as one mark the editor schema accepts", (_name, md) => {
    const doc = markdownToProsemirror(md);
    expect(() => editorSchema.nodeFromJSON(doc.content).check()).not.toThrow();
  });

  describe("a wiki link label", () => {
    const link = (label: string | null): JSONContent => ({
      type: "wikiLink",
      attrs: { key: "RMK-1", label },
    });
    const paragraph = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });
    const roundTrip = (content: JSONContent[]) =>
      markdownToProsemirror(
        prosemirrorToMarkdown({ frontmatter: null, content: { type: "doc", content } }),
      ).content;

    it.each(["a *b* c", "a_b_c", "a `b` c", "a <b> c"])(
      "keeps the label %j as one link",
      (label) => {
        const doc = { type: "doc", content: [paragraph(link(label))] };
        expect(normalize(roundTrip(doc.content))).toEqual(normalize(doc));
      },
    );

    it("keeps a label with a pipe inside a table cell", () => {
      const cell = (type: string): JSONContent => ({
        type,
        content: [paragraph(link("x|y"))],
      });
      const doc = {
        type: "doc",
        content: [
          { type: "table", content: [{ type: "tableRow", content: [cell("tableHeader")] }] },
        ],
      };
      expect(normalize(roundTrip(doc.content))).toEqual(normalize(doc));
    });

    it("keeps the link, with no label, when the label is empty", () => {
      const back = roundTrip([paragraph(link(""))]);
      expect(back.content?.[0]?.content).toEqual([
        { type: "wikiLink", attrs: { key: "RMK-1", label: null } },
      ]);
    });
  });

  // A quote is a callout only when the file writes the marker itself, not when the text reads like one.
  it.each(["[!NOTE] x", "[!INFO] x", "[!NOTE]"])("keeps an editor quote that says %s", (text) => {
    const doc = {
      type: "doc",
      content: [
        {
          type: "blockquote",
          content: [{ type: "paragraph", content: [{ type: "text", text }] }],
        },
      ],
    };
    const back = markdownToProsemirror(prosemirrorToMarkdown({ frontmatter: null, content: doc }));
    expect(normalize(back.content)).toEqual(normalize(doc));
  });

  it.each([
    ["a linked image", "> [![[!x]](https://example.com/a.png)](https://example.com)\n"],
    ["a marker split by a hard break", "> [!NOTE\\\n> ]\n"],
  ])("keeps %s as a plain quote", (_name, md) => {
    const result = markdownToProsemirror(md).content;
    expect(result.content?.map((node) => node.type)).toEqual(["blockquote"]);
    expect(typesIn(result).has("callout")).toBe(false);
  });

  describe("a table whose rows differ in width", () => {
    it("pads a short row with empty cells", () => {
      const result = markdownToProsemirror("| a | b |\n| --- | --- |\n| 1 |\n").content;
      const rows = result.content?.[0]?.content ?? [];
      expect(rows.map((row) => row.content?.length)).toEqual([2, 2]);
      expect(rows[1]?.content?.map((cell) => `${cell.type}:${textIn(cell)}`)).toEqual([
        "tableCell:1",
        "tableCell:",
      ]);
      const again = markdownToProsemirror(
        prosemirrorToMarkdown({ frontmatter: null, content: result }),
      );
      expect(again.content).toEqual(result);
    });

    it("rejects a row with more cells than the header", () => {
      let error: unknown;
      try {
        markdownToProsemirror("| a | b |\n| --- | --- |\n| 1 | 2 | 3 |\n");
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(UnsupportedMarkdownError);
      expect(error).toMatchObject({ construct: "tableExtraCell", line: 3 });
    });
  });

  it.each(["> **[!NOTE]** x\n", "> `[!NOTE]` x\n"])("imports %j as a plain quote", (md) => {
    expect(markdownToProsemirror(md).content.content?.[0]?.type).toBe("blockquote");
  });

  // Every construct outside the schema, with the 1-based line where it starts.
  const unsupported: ReadonlyArray<readonly [string, string, string, number]> = [
    ["raw html", "a\n\n<div>x</div>\n", "html", 3],
    ["a callout of an unknown kind", "> [!INFO]\n", "callout:INFO", 1],
    ["a callout of a lowercase kind", "> [!note]\n", "callout:note", 1],
    ["a callout title with markup", "a\n\n> [!NOTE] **x**\n", "callout:markup", 3],
    [
      "a table with aligned columns",
      "a\n\n| a | b |\n| :---: | --- |\n| 1 | 2 |\n",
      "tableAlign",
      3,
    ],
    ["a footnote definition", "a\n\n[^1]: note\n", "footnoteDefinition", 3],
    ["a footnote reference", "a [^1]\n\n[^1]: note\n", "footnoteReference", 1],
    ["a link reference", "a\n\n[b][c]\n\n[c]: http://x\n", "linkReference", 3],
    ["an image reference", "a\n\n![b][c]\n\n[c]: http://x\n", "imageReference", 3],
    ["a link definition", "a\n\n[c]: http://x\n", "definition", 3],
    ["a task list with a plain item", "a\n\n- [x] a\n- b\n", "taskListMixed", 3],
    ["an ordered task list", "a\n\n1. [x] a\n2. [ ] b\n", "orderedTaskList", 3],
    ["a code fence with an info string", "a\n\n```js title=x\ncode\n```\n", "codeMeta", 3],
    ["inline code inside bold", "a\n\n**b `c`**\n", "codeWithMarks", 3],
    // The callout schema holds neither a table nor another callout.
    [
      "a table inside a callout",
      "a\n\n> [!NOTE]\n>\n> | a |\n> | --- |\n> | 1 |\n",
      "tableInCallout",
      5,
    ],
    ["a callout inside a callout", "a\n\n> [!NOTE]\n>\n> > [!TIP]\n> > x\n", "calloutInCallout", 5],
  ];

  it("unsupported constructs raise a typed import error", () => {
    for (const [name, md, construct, line] of unsupported) {
      try {
        markdownToProsemirror(md);
      } catch (error) {
        expect(error, name).toBeInstanceOf(UnsupportedMarkdownError);
        expect(error, name).toMatchObject({ construct, line });
        continue;
      }
      expect.fail(`${name} did not throw`);
    }
  });

  it("reports the first unsupported construct in document order", () => {
    const first = (md: string) => {
      try {
        markdownToProsemirror(md);
      } catch (error) {
        return error;
      }
      return undefined;
    };
    // Raw html comes first, so the later unknown callout kind is not reported.
    expect(first("a\n\n<div>x</div>\n\n> [!INFO]\n")).toMatchObject({ construct: "html", line: 3 });
    // The callout kind is checked in document order too, not before every other construct.
    expect(first("> [!INFO]\n\n<div>x</div>\n")).toMatchObject({
      construct: "callout:INFO",
      line: 1,
    });
    // So is a callout title with markup, in a later or an outer callout.
    expect(first("<div>x</div>\n\n> [!NOTE] **bold**\n")).toMatchObject({
      construct: "html",
      line: 1,
    });
    expect(first("> [!NOTE] **outer**\n>\n> > [!TIP] **inner**\n")).toMatchObject({
      construct: "callout:markup",
      line: 1,
    });
    expect(first("> [!NOTE] **x**\n\n<div>x</div>\n")).toMatchObject({
      construct: "callout:markup",
      line: 1,
    });
  });

  describe("editor documents the reviewer found corrupted", () => {
    type M = { type: string; attrs?: Record<string, unknown> };
    const t = (text: string, ...marks: M[]): JSONContent =>
      marks.length > 0 ? { type: "text", text, marks } : { type: "text", text };
    const p = (...content: JSONContent[]): JSONContent =>
      content.length > 0 ? { type: "paragraph", content } : { type: "paragraph" };
    const strike: M = { type: "strike" };
    const bold: M = { type: "bold" };
    const hardBreak: JSONContent = { type: "hardBreak" };
    const doc = (...content: JSONContent[]): JSONContent => ({ type: "doc", content });
    const back = (content: JSONContent) =>
      markdownToProsemirror(prosemirrorToMarkdown({ frontmatter: null, content })).content;

    describe("a strike next to other text", () => {
      it.each([
        [
          "a strike whose text ends in a space, between two plain texts",
          [t("a"), t("b ", strike), t("c")],
        ],
        [
          "bold, plain text, then a strike that starts with a space",
          [t("x", bold), t("a"), t(" b", strike)],
        ],
      ])("keeps %s", (_name, inline) => {
        const input = doc(p(...inline));
        expect(normalize(back(input))).toEqual(normalize(input));
      });
    });

    describe("a callout title", () => {
      it.each(["a *b* c", "a _b_ c", "a `b` c", "a ~~b~~ c", "a [b](https://x.com) c", "a <b> c"])(
        "keeps the callout title %j",
        (title) => {
          const input = doc({
            type: "callout",
            attrs: { kind: "note", title },
            content: [p(t("body"))],
          });
          expect(normalize(back(input))).toEqual(normalize(input));
        },
      );

      it("keeps a callout title that ends in a backslash", () => {
        const input = doc({
          type: "callout",
          attrs: { kind: "note", title: "foo\\" },
          content: [p(t("body"))],
        });
        expect(normalize(back(input))).toEqual(normalize(input));
      });
    });

    describe("an empty task item", () => {
      it("keeps a bullet whose text is a checkbox as text", () => {
        const input = doc({
          type: "bulletList",
          content: [{ type: "listItem", content: [p(t("[ ]"))] }],
        });
        const result = back(input);
        expect(typesIn(result).has("taskList")).toBe(false);
        expect(normalize(result)).toEqual(normalize(input));
      });

      it("keeps an empty task item", () => {
        const item = (checked: boolean, ...content: JSONContent[]): JSONContent => ({
          type: "taskItem",
          attrs: { checked },
          content: [p(...content)],
        });
        for (const items of [[item(false)], [item(true, t("done")), item(false)], [item(true)]]) {
          const input = doc({ type: "taskList", content: items });
          const result = back(input);
          expect(result.content?.[0]?.type).toBe("taskList");
          expect(normalize(result)).toEqual(normalize(input));
        }
      });
    });

    describe("an empty link", () => {
      it("does not drop an empty link", () => {
        for (const md of ["See [](https://example.com) here.\n", "**[](https://example.com)**\n"]) {
          let error: unknown;
          try {
            markdownToProsemirror(md);
          } catch (caught) {
            error = caught;
          }
          expect(error, md).toBeInstanceOf(UnsupportedMarkdownError);
          expect(error, md).toMatchObject({ construct: "emptyLink", line: 1 });
        }
      });
    });

    describe("a bare address", () => {
      it("is still a link when the author wrote it bare", () => {
        const result = markdownToProsemirror("Visit https://example.com today\n").content;
        expect(typesIn(result)).toContain("link");
      });

      it.each([
        "Visit https://example.com today",
        "www.example.com",
        "user@example.com",
        "http://example.com",
      ])("keeps %j as plain text", (text) => {
        const input = doc(p(t(text)));
        const result = back(input);
        expect(typesIn(result).has("link")).toBe(false);
        expect(normalize(result)).toEqual(normalize(input));
      });

      it.each(["https://example.com", "a@b.com", "www.example.com"])(
        "keeps a wiki link labelled %j",
        (label) => {
          const input = doc(p({ type: "wikiLink", attrs: { key: "RMK-1", label } }));
          const result = back(input);
          expect(typesIn(result)).toContain("wikiLink");
          expect(normalize(result)).toEqual(normalize(input));
        },
      );
    });

    describe("a hard break inside a mark", () => {
      it.each([
        ["bold", [t("a", bold), { ...hardBreak, marks: [bold] }, t("b")]],
        ["bold and code", [t("a"), { ...hardBreak, marks: [{ type: "code" }] }, t("b")]],
        ["a strike", [t("a", strike), { ...hardBreak, marks: [strike] }, t("b", strike)]],
      ])("writes a break marked %s as a plain break", (_name, inline) => {
        const markdown = prosemirrorToMarkdown({
          frontmatter: null,
          content: doc(p(...inline)),
        });
        expect(markdown).not.toContain("&#x");
        const kinds = back(doc(p(...inline))).content?.[0]?.content?.map((node) => node.type);
        expect(kinds).toContain("hardBreak");
        const result = back(doc(p(...inline)));
        const breaks = result.content?.[0]?.content?.filter((node) => node.type === "hardBreak");
        expect(breaks).toEqual([{ type: "hardBreak" }]);
      });
    });

    describe("a mark Markdown cannot write on an atom", () => {
      const wiki: JSONContent = { type: "wikiLink", attrs: { key: "RMK-1", label: null } };
      const image: JSONContent = {
        type: "image",
        attrs: { src: "https://example.com/a.png", alt: "", title: null },
      };
      const href: M = { type: "link", attrs: { href: "https://example.com", title: null } };
      const code: M = { type: "code" };

      it.each([
        ["code on a wiki link", { ...wiki, marks: [code] }, wiki],
        ["a link on a wiki link", { ...wiki, marks: [href] }, wiki],
        ["code on an image", { ...image, marks: [code] }, image],
      ])("writes %s without the mark", (_name, marked, plain) => {
        const result = back(doc(p(t("a"), marked, t("b"))));
        expect(result.content?.[0]?.content?.map((node) => node.type)).toEqual([
          "text",
          plain.type,
          "text",
        ]);
        expect(normalize(result)).toEqual(normalize(doc(p(t("a"), plain, t("b")))));
      });

      it("keeps bold on a wiki link and a link on an image", () => {
        const input = doc(
          p(t("a"), { ...wiki, marks: [bold] }, { ...image, marks: [href] }, t("b")),
        );
        expect(normalize(back(input))).toEqual(normalize(input));
      });
    });

    describe("a table header", () => {
      it("is always the first row of the file", () => {
        const cellOf = (type: string, value: string): JSONContent => ({
          type,
          content: [p(t(value))],
        });
        const input = doc({
          type: "table",
          content: [
            { type: "tableRow", content: [cellOf("tableCell", "a"), cellOf("tableCell", "b")] },
            {
              type: "tableRow",
              content: [cellOf("tableHeader", "c"), cellOf("tableCell", "d")],
            },
          ],
        });
        const rows = back(input).content?.[0]?.content ?? [];
        const grid = rows.map((row) =>
          (row.content ?? []).map((cell) => `${cell.type}:${textIn(cell)}`),
        );
        expect(grid).toEqual([
          ["tableHeader:a", "tableHeader:b"],
          ["tableCell:c", "tableCell:d"],
        ]);
      });
    });

    describe("a strike next to an emoji", () => {
      it.each([
        ["before", [t("\u{1F389}"), t("()", strike), t("b")]],
        ["after", [t("a"), t("()", strike), t("\u{1F389}")]],
      ])("does not split a surrogate pair %s a strike", (_side, inline) => {
        const input = doc(p(...inline));
        const result = back(input);
        expect(typesIn(result)).toContain("strike");
        expect(normalize(result)).toEqual(normalize(input));
      });
    });
  });
  describe("the editor schema", () => {
    const check = (json: JSONContent) => () => editorSchema.nodeFromJSON(json).check();
    const wikiLink = (attrs?: Record<string, unknown>): JSONContent =>
      attrs ? { type: "wikiLink", attrs } : { type: "wikiLink" };
    const para = (...content: JSONContent[]): JSONContent => ({ type: "paragraph", content });

    it("requires the key of a wiki link", () => {
      expect(check({ type: "doc", content: [para(wikiLink())] })).toThrow();
      expect(check({ type: "doc", content: [para(wikiLink({ key: "RMK-1" }))] })).not.toThrow();
    });

    const inDoc = (...content: JSONContent[]) => ({ type: "doc", content });
    const text = (value: string, ...marks: string[]): JSONContent => ({
      type: "text",
      text: value,
      marks: marks.map((type) => ({ type })),
    });
    const cell = (...content: JSONContent[]): JSONContent => ({ type: "tableCell", content });
    const table = (...cells: JSONContent[]) =>
      inDoc({ type: "table", content: [{ type: "tableRow", content: cells }] });

    it("holds one paragraph in a table cell", () => {
      expect(check(table(cell(para(text("a")))))).not.toThrow();
      expect(check(table(cell(para(text("a")), para(text("b")))))).toThrow();
      const list = {
        type: "bulletList",
        content: [{ type: "listItem", content: [para(text("a"))] }],
      };
      expect(check(table(cell(list)))).toThrow();
      expect(check(table(cell({ type: "horizontalRule" })))).toThrow();
      const header = { type: "tableHeader", content: [para(text("a")), para(text("b"))] };
      expect(check(table(header))).toThrow();
    });

    it("imports a linked image, a bold wiki link and a bold break as valid nodes", () => {
      for (const md of [
        "[![a](https://example.com/a.png)](https://example.com)\n",
        "**[[RMK-1]]**\n",
      ]) {
        const result = markdownToProsemirror(md).content;
        expect(() => editorSchema.nodeFromJSON(result).check(), md).not.toThrow();
      }
    });

    it("imports a break inside bold without a mark on the break", () => {
      const result = markdownToProsemirror("**a\\\nb**\n").content;
      expect(() => editorSchema.nodeFromJSON(result).check()).not.toThrow();
      const inlines = result.content?.[0]?.content ?? [];
      expect(inlines.map((node) => node.type)).toEqual(["text", "hardBreak", "text"]);
      expect(inlines[1]?.marks).toBeUndefined();
    });
  });
});
