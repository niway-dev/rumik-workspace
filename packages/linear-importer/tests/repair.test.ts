import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { editorSchema, markdownToProsemirror, prosemirrorToMarkdown } from "@rumik/markdown";
import { describe, expect, it } from "vitest";
import { KEPT_AS_CODE, LEFT_AS_TEXT, toDocument, type ProseDoc } from "../src/convert";
import { FIXTURES, type RepairFixture } from "./fixtures/repairs";

type Json = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: Json[];
};

const fixtures = Object.entries(FIXTURES) as [keyof typeof FIXTURES, RepairFixture][];
const source = (name: keyof typeof FIXTURES) => FIXTURES[name].lines.join("\n");
const convert = (name: keyof typeof FIXTURES) => {
  const { content, repairs } = toDocument(source(name));
  return { blocks: (content as Json).content!, repairs, content };
};

const nodes = (node: Json): Json[] => [node, ...(node.content ?? []).flatMap(nodes)];
const all = (blocks: Json[]) => blocks.flatMap(nodes);
const textOf = (node: Json): string => node.text ?? (node.content ?? []).map(textOf).join("");
const types = (blocks: Json[]) => blocks.map((block) => block.type);
const marked = (blocks: Json[], type: string) =>
  all(blocks).filter((node) => node.marks?.some((mark) => mark.type === type));
const check = (content: ProseDoc) => editorSchema.nodeFromJSON(content).check();

const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const count = (list: string[]) =>
  list.reduce((map, word) => map.set(word, (map.get(word) ?? 0) + 1), new Map<string, number>());

const heldBy = (blocks: Json[]) =>
  all(blocks).flatMap((node) => [
    node.text ?? "",
    ...Object.values(node.attrs ?? {}).filter((value) => typeof value === "string"),
    ...(node.marks ?? []).flatMap((mark) =>
      Object.values(mark.attrs ?? {}).filter((value) => typeof value === "string"),
    ),
  ]);

function expectedWords(fixture: RepairFixture): string[] {
  const outsideFences = fixture.lines
    .join("\n")
    .split(/(```[\s\S]*?```)/)
    .map((part) =>
      part.startsWith("```")
        ? part.replace(/^```\w*/, "")
        : part.replace(/`[^`]*`|<!--[\s\S]*?-->/g, (match) => (match[0] === "`" ? match : " ")),
    )
    .join("");
  const syntax = new Set((fixture.syntax ?? []).map((word) => word.toLowerCase()));
  return words(outsideFences).filter((word) => !syntax.has(word));
}

describe("toDocument: every fixture", () => {
  it.each(fixtures)("%s gives a document the editor schema accepts", (name) => {
    const { content, repairs } = convert(name);
    expect(() => check(content)).not.toThrow();
    expect(repairs.length).toBeGreaterThan(0);
  });

  it.each(fixtures)("%s loses no words", (name, fixture) => {
    const held = count(words(heldBy(convert(name).blocks).join(" ")));
    const missing = [...count(expectedWords(fixture))].filter(
      ([word, times]) => (held.get(word) ?? 0) < times,
    );
    expect(missing).toEqual([]);
  });

  it.each(fixtures)("%s survives being saved as Markdown and read again", (name) => {
    const { content } = convert(name);
    const markdown = prosemirrorToMarkdown({ frontmatter: null, content: content as never });
    expect(markdownToProsemirror(markdown).content).toEqual(content);
  });
});

describe("toDocument: each repair", () => {
  it("escapes prose placeholders and leaves code, autolinks and `a < b` alone", () => {
    const { blocks, repairs } = convert("placeholders");
    expect(textOf(blocks[1]!)).toBe(
      "Ship from <date> using the <hub page> and return Promise<User> when a < b.",
    );
    expect(marked(blocks, "code").map(textOf)).toEqual(["<code-span>"]);
    expect(marked(blocks, "link").map(textOf)).toEqual(["https://example.com/a", "me@example.com"]);
    expect(blocks[3]).toMatchObject({ type: "codeBlock", content: [{ type: "text" }] });
    expect(textOf(blocks[3]!)).toBe("<!-- kept --> <date>");
    expect(repairs).toEqual(
      Array(3).fill({ line: 3, construct: "html", action: "escaped as text" }),
    );
  });

  it("removes HTML comments and counts each one on its original line", () => {
    const { blocks, repairs } = convert("comment");
    expect(types(blocks)).toEqual(["paragraph", "blockquote"]);
    expect(textOf(blocks[0]!).trim()).toBe("Steps to reproduce.");
    expect(textOf(blocks[1]!)).toBe("Quoted text.");
    expect(repairs).toEqual(
      [1, 3, 5].map((line) => ({ line, construct: "htmlComment", action: "removed" })),
    );
  });

  it("turns br, kbd, img and details into what Markdown can hold", () => {
    const { blocks, repairs } = convert("htmlTags");
    expect(types(blocks)).toEqual([
      "paragraph",
      "paragraph",
      "heading",
      "paragraph",
      "bulletList",
      "heading",
      "paragraph",
      "table",
    ]);
    expect(textOf(blocks[5]!)).toBe("Worker trace");
    expect(types(blocks[0]!.content!)).toContain("hardBreak");
    expect(marked(blocks, "code").map(textOf)).toEqual(["Ctrl", "K"]);
    expect(blocks[1]!.content![0]).toMatchObject({
      type: "image",
      attrs: { src: "https://example.com/shot.png", alt: "Screenshot", title: "Board" },
    });
    expect(textOf(blocks[2]!)).toBe("Server logs");
    expect(marked(blocks, "bold").map(textOf)).toEqual(["unusual"]);
    expect(textOf(blocks[7]!)).toBe("KeyActionKOpen search");
    expect(repairs.map((repair) => `${repair.line} ${repair.construct}`)).toEqual([
      "1 html:br",
      "1 html:kbd",
      "1 html:kbd",
      "3 html:img",
      "5 html:details",
      "6 html:summary",
      "12 html:details",
      "12 html:summary",
      "20 html:br",
    ]);
  });

  it("moves marks off inline code and keeps a link's URL", () => {
    const { blocks, repairs } = convert("markedCode");
    const code = marked(blocks, "code");
    expect(code.map(textOf)).toEqual(["bun test", "git push", "rm", "config.ts", "env"]);
    expect(code.every((node) => node.marks!.length === 1)).toBe(true);
    expect(textOf(blocks[1]!)).toBe("Read config.ts (https://example.com/config) or the env file.");
    expect(marked(blocks, "link").map(textOf)).toEqual([
      "https://example.com/config",
      "the ",
      " file",
    ]);
    expect(repairs.map((repair) => `${repair.line} ${repair.construct}`)).toEqual([
      "1 codeWithMarks",
      "1 codeWithMarks",
      "1 codeWithMarks",
      "3 codeWithMarks",
      "3 codeWithMarks",
    ]);
  });

  it("splits bullets and checkboxes into lists, keeping order and nesting", () => {
    const { blocks, repairs } = convert("mixedList");
    expect(types(blocks)).toEqual(["bulletList", "taskList", "bulletList"]);
    expect(blocks[0]!.content!.map(textOf)).toEqual(["Context for the change", "Second bullet"]);
    expect(blocks[1]!.content!.map((item) => item.attrs!.checked)).toEqual([false, true]);
    expect(types(blocks[1]!.content![1]!.content!)).toEqual([
      "paragraph",
      "bulletList",
      "taskList",
    ]);
    expect(textOf(blocks[2]!)).toBe("Closing bullet");
    expect(repairs).toEqual([
      { line: 1, construct: "taskListMixed", action: "split into 3 lists" },
      { line: 5, construct: "taskListMixed", action: "split into 2 lists" },
    ]);
  });

  it("drops table alignment and adds header cells for a long row", () => {
    const { blocks, repairs } = convert("tableShape");
    const rows = blocks[0]!.content!;
    expect(rows.map((row) => row.content!.map(textOf))).toEqual([
      ["Name", "Count", ""],
      ["alpha", "1", "surplus"],
      ["beta", "", ""],
    ]);
    expect(repairs).toEqual([
      { line: 1, construct: "tableAlign", action: "dropped the alignment" },
      { line: 3, construct: "tableExtraCell", action: "added header cells" },
    ]);
  });

  it("writes footnotes, reference links and reference images inline", () => {
    const { blocks, repairs } = convert("references");
    expect(types(blocks)).toEqual(["paragraph", "table"]);
    expect(textOf(blocks[0]!)).toContain("See the note (Because the cache | was cold.)");
    expect(marked(blocks, "link").map((node) => node.marks![0]!.attrs)).toEqual(
      Array(3).fill({ href: "https://example.com/guide", title: "Handbook" }),
    );
    expect(all(blocks).find((node) => node.type === "image")!.attrs).toMatchObject({
      src: "https://example.com/logo.png",
      alt: "logo",
    });
    expect(repairs.map((repair) => `${repair.line} ${repair.construct}`)).toEqual([
      "1 footnoteReference",
      "1 linkReference",
      "1 linkReference",
      "1 imageReference",
      "5 linkReference",
    ]);
  });

  it("upper-cases callout markers, maps INFO to NOTE and moves a table below", () => {
    const { blocks, repairs } = convert("callouts");
    expect(types(blocks)).toEqual(["callout", "callout", "table"]);
    expect(blocks[0]!.attrs).toEqual({ kind: "note", title: null });
    expect(blocks[1]!.attrs).toEqual({ kind: "note", title: "Heads up" });
    expect(repairs).toEqual([
      { line: 1, construct: "callout:note", action: "upper-cased" },
      { line: 4, construct: "callout:INFO", action: "changed to NOTE" },
      { line: 7, construct: "tableInCallout", action: "moved below the callout" },
    ]);
  });

  it("keeps only the block it cannot repair as code, with its own text", () => {
    const { blocks, repairs } = convert("anythingElse");
    expect(types(blocks)).toEqual([
      "paragraph",
      "codeBlock",
      "codeBlock",
      "codeBlock",
      "bulletList",
      "paragraph",
    ]);
    expect(textOf(blocks[1]!)).toBe('<div align="center">\nCentered block\n</div>');
    expect(textOf(blocks[2]!)).toBe("A <span>spanned</span> sentence.");
    expect(textOf(blocks[3]!)).toBe("1. [ ] numbered task\n2. numbered item");
    expect(blocks[4]!.content![1]!.content!.at(-1)).toMatchObject({
      type: "codeBlock",
      content: [{ text: "<sup>raised</sup> item" }],
    });
    expect(marked(blocks, "bold").map(textOf)).toEqual(["bold"]);
    expect(marked(blocks, "italic").map(textOf)).toEqual(["italic"]);
    expect(repairs).toEqual([
      { line: 3, construct: "html", action: KEPT_AS_CODE },
      { line: 7, construct: "html", action: KEPT_AS_CODE },
      { line: 9, construct: "taskListMixed", action: KEPT_AS_CODE },
      { line: 13, construct: "html", action: KEPT_AS_CODE },
    ]);
  });
});

describe("toDocument: the real shapes", () => {
  it("keeps prose placeholders readable", () => {
    const { blocks } = convert("realPlaceholders");
    expect(blocks.map(textOf)).toEqual([
      "Export the report from <date> to <date>.",
      "Link it on the <team page>.",
    ]);
  });

  it("drops a marker comment and keeps the formatting below it", () => {
    const { blocks, repairs } = convert("realMarker");
    expect(types(blocks)).toEqual(["paragraph"]);
    expect(marked(blocks, "bold").map(textOf)).toEqual(["failed"]);
    expect(repairs).toEqual([{ line: 1, construct: "htmlComment", action: "removed" }]);
  });

  it("splits bullets followed by checkboxes, blank line or not", () => {
    const { blocks } = convert("realMixedList");
    expect(types(blocks)).toEqual(["paragraph", "bulletList", "taskList"]);
  });

  it("applies five repairs in one document and leaves the rest as written", () => {
    const { blocks, repairs } = convert("mixedFive");
    expect(types(blocks)).toEqual([
      "paragraph",
      "bulletList",
      "taskList",
      "table",
      "callout",
      "paragraph",
    ]);
    expect(repairs.map((repair) => `${repair.line} ${repair.construct}`)).toEqual([
      "1 htmlComment",
      "3 html",
      "3 codeWithMarks",
      "5 taskListMixed",
      "8 tableAlign",
      "12 callout:warning",
    ]);
    expect(blocks.at(-1)).toEqual(
      (
        markdownToProsemirror("Untouched *paragraph* with a [link](https://example.com).")
          .content as Json
      ).content![0],
    );
  });
});

describe("toDocument: input that needs no repair", () => {
  const folder = join(
    dirname(fileURLToPath(import.meta.url)),
    "../../markdown/src/__tests__/fixtures",
  );
  // file-block.md uses a refused scheme: docs/features/linear-importer.md
  const files = readdirSync(folder).filter(
    (name) => name.endsWith(".md") && name !== "file-block.md",
  );

  it.each(files)("%s gives the same document as the strict converter", (name) => {
    const markdown = readFileSync(join(folder, name), "utf8");
    expect(toDocument(markdown)).toEqual({
      content: markdownToProsemirror(`\n${markdown}`).content,
      repairs: [],
    });
  });
});

describe("toDocument: losses that only show in the edges", () => {
  const converted = (...lines: string[]) => {
    const result = toDocument(lines.join("\n"));
    check(result.content);
    return { ...result, held: heldBy((result.content as Json).content!).join(" ") };
  };

  it("keeps a footnote that only another footnote cites", () => {
    const { held } = converted("Start[^a].", "", "[^a]: first[^b]", "", "[^b]: second");
    expect(held).toContain("first");
    expect(held).toContain("second");
  });

  it("keeps a definition nothing points at", () => {
    const { held } = converted(
      "<date>",
      "",
      "[^lonely]: forgotten note[^lonely]",
      "",
      "[unused]: https://example.com/unused",
    );
    expect(held).toContain("forgotten note");
    expect(held).toContain("https://example.com/unused");
  });

  it("keeps the URL of a reference inside a block that stays code", () => {
    const { held } = converted("<span>x</span> see [docs][d]", "", "[d]: https://example.com/docs");
    expect(held).toContain("https://example.com/docs");
  });

  it("reads a placeholder that opens a line without swallowing what follows", () => {
    const { content } = converted("<style>", "- one **two**", "", "Three <!-- never closed");
    expect(types((content as Json).content!)).toEqual(["paragraph", "bulletList", "paragraph"]);
  });

  it("keeps the words around a details section whose piece cannot convert", () => {
    const { held } = converted("word<br><??></details><details>");
    expect(held).toContain("word");
  });

  it("keeps HTML that a code fence after a comment swallows", () => {
    const { held } = converted("<!---->```", "<div </span>foot<span>");
    expect(held).toContain("<div </span>foot<span>");
  });

  it("removes a comment that shares its line with text", () => {
    const { content, repairs } = toDocument("<!-- a --> tail **bold**");
    expect((content as Json).content!.map(textOf)).toEqual(["tail bold"]);
    expect(repairs).toEqual([{ line: 1, construct: "htmlComment", action: "removed" }]);
  });

  it("counts lines the same with Windows line endings", () => {
    expect(toDocument("a\r\n\r\nb <date>").repairs).toEqual([
      { line: 3, construct: "html", action: "escaped as text" },
    ]);
  });

  // A ceiling for a loaded runner, not the target: docs/features/linear-importer.md
  it("converts a 200 KB description with many constructs without slowing down badly", () => {
    const one = fixtures
      .filter(([name]) => name !== "references")
      .map(([name]) => source(name))
      .join("\n\n");
    const prose = "The importer reads every issue and writes it once, in creation order. ".repeat(
      12,
    );
    const parts: string[] = [];
    let size = 0;
    for (let i = 0; size < 200_000; i += 1) {
      const part = `${one}\n\n${prose}\n\n${prose}\n\nNote ${i}[^n${i}] and [ref ${i}][r${i}].\n\n[^n${i}]: note ${i}\n\n[r${i}]: https://example.com/${i}`;
      parts.push(part);
      size += part.length + 2;
    }
    const markdown = parts.join("\n\n");
    const started = performance.now();
    const { content, repairs } = toDocument(markdown);
    const elapsed = performance.now() - started;
    check(content);
    expect(repairs.some((repair) => repair.construct === "conversionError")).toBe(false);
    expect(repairs.length).toBeGreaterThan(500);
    expect(elapsed).toBeLessThan(8000);
  }, 20_000);
});

const urlsOf = (content: ProseDoc) =>
  all((content as Json).content!).flatMap((node) => [
    ...(node.type === "image" ? [node.attrs!.src as string] : []),
    ...(node.marks ?? [])
      .filter((mark) => mark.type === "link")
      .map((mark) => mark.attrs!.href as string),
  ]);
const textsOf = (content: ProseDoc) => (content as Json).content!.map(textOf);
const checked = (...lines: string[]) => {
  const result = toDocument(lines.join("\n"));
  check(result.content);
  return result;
};

describe("toDocument: URLs", () => {
  const refused: [string, string, string, string?][] = [
    ["a link the strict converter accepts", "[label](javascript:alert(1))", "javascript"],
    ["an autolink", "<javascript:alert(1)>", "javascript", "javascript:alert(1)"],
    ["an upper-case scheme", "[label](JavaScript:alert(1))", "javascript"],
    ["a character reference", "[label](&#106;avascript:alert(1))", "javascript"],
    ["a data image", "![label](data:text/html,x)", "data"],
    ["vbscript", "[label](vbscript:msgbox)", "vbscript"],
    ["an attachment link", "[label](attachment:abc)", "attachment"],
    ["an img tag", '<img src="javascript:alert(1)" alt="label">', "javascript"],
    ["an encoded img tag", '<img src="jav&#x09;ascript&colon;alert(1)" alt="label">', "javascript"],
    ["a reference link", "[label][r]\n\n[r]: javascript:alert(1)", "javascript"],
    ["a reference image", "![label][r]\n\n[r]: data:text/html,x", "data"],
    ["a link on inline code", "[`label`](javascript:alert(1))", "javascript"],
    ["a footnote", "x[^f]\n\n[^f]: [label](javascript:alert(1))", "javascript"],
    ["a table cell", "| a |\n|:-:|\n| [label](javascript:alert(1)) |", "javascript"],
    [
      "a summary anchor",
      '<details><summary><a href="javascript:alert(1)">label</a></summary>\n\nbody\n\n</details>',
      "javascript",
    ],
    ["a callout", "> [!NOTE]\n> [label](javascript:alert(1))", "javascript"],
  ];

  it.each(refused)("refuses %s and keeps its text", (_, markdown, scheme, visible = "label") => {
    const { content, repairs } = checked(markdown);
    expect(urlsOf(content)).toEqual([]);
    expect((content as Json).content!.map(textOf).join(" ")).toContain(visible);
    expect(repairs.map((repair) => repair.construct)).toContain(`url:${scheme}`);
  });

  it("keeps http, https, mailto and relative URLs untouched", () => {
    const urls = [
      "http://example.com",
      "HTTPS://example.com",
      "mailto:a@example.com",
      "/docs/a:b",
      "../notes",
      "#part",
      "//example.com/x",
    ];
    const { content, repairs } = checked(urls.map((url) => `[x](${url})`).join(" "));
    expect(repairs).toEqual([]);
    expect(urlsOf(content)).toEqual(urls);
  });

  it("decodes character references in an img attribute", () => {
    const { content } = checked('<img src="https://example.com/a?b=1&amp;c=2" alt="A &amp; B">');
    expect(urlsOf(content)).toEqual(["https://example.com/a?b=1&c=2"]);
    expect(all((content as Json).content!).find((n) => n.type === "image")!.attrs!.alt).toBe(
      "A & B",
    );
  });
});

describe("toDocument: review cases", () => {
  it("reports nothing for a repair that ends as a code block", () => {
    const { content, repairs } = checked("[<!-- hi -->](https://example.com)");
    expect(textsOf(content)).toEqual(["[<!-- hi -->](https://example.com)"]);
    expect(repairs).toEqual([{ line: 1, construct: "emptyLink", action: KEPT_AS_CODE }]);
  });

  it.each([
    ["after a removed comment", "<!-- c -->\n\n# \uE0000\uE000", "\uE0000\uE000"],
    ["naming a block that does not exist", "<date>\n\n# \uE0009\uE000", "\uE0009\uE000"],
    ["written as references", "<!-- c -->\n\n# &#xE000;0&#xE000;", "\uE0000\uE000"],
  ])("keeps a heading that looks like a placeholder, %s", (_, markdown, heading) => {
    const { content, repairs } = checked(markdown);
    expect((content as Json).content!.at(-1)).toMatchObject({ type: "heading" });
    expect(textsOf(content).at(-1)).toBe(heading);
    expect(repairs.some((repair) => repair.construct === "conversionError")).toBe(false);
  });

  it("removes many comment blocks and keeps every line number", () => {
    const { content, repairs } = checked(
      ...Array.from({ length: 200 }, (_, i) => `> <!-- a ${i}\n> b -->\n> kept ${i}\n`),
      "<date>",
    );
    expect(repairs.filter((repair) => repair.construct === "htmlComment")).toHaveLength(200);
    expect(repairs.at(-2)).toMatchObject({ line: 199 * 4 + 1 });
    expect(repairs.at(-1)).toMatchObject({ line: 801, construct: "html" });
    expect(textsOf(content)).toHaveLength(201);
  });

  it("stays fast with thousands of unclosed tags", () => {
    const started = performance.now();
    const { repairs } = toDocument(`${"<kbd> x ".repeat(8000)}</kbd>`);
    expect(performance.now() - started).toBeLessThan(8000);
    expect(repairs.map((repair) => repair.construct)).not.toContain("conversionError");
  }, 20_000);

  it("keeps the URL of a link written as HTML in a summary", () => {
    const { content } = checked(
      '<details><summary><b><a href="https://example.com/docs" title="T">Docs</a></b></summary>',
      "",
      "body",
      "",
      "</details>",
    );
    expect((content as Json).content![0]).toMatchObject({
      type: "heading",
      content: [
        {
          text: "Docs",
          marks: [{ type: "link", attrs: { href: "https://example.com/docs", title: "T" } }],
        },
      ],
    });
  });

  it.each([
    '<summary><a href="https://example.com/open">Docs</summary>',
    '<summary><video src="https://example.com/clip">Clip</video></summary>',
  ])("keeps %s as code rather than lose its URL", (summary) => {
    const { content } = checked(`<details>${summary}`, "", "body", "", "</details>");
    expect(textsOf(content).join("\n")).toContain("https://example.com/");
  });

  it("leaves an empty img as text, and reports no code or heading for empty tags", () => {
    expect(textsOf(checked('<img src="">').content)).toEqual(['<img src="">']);
    expect(checked("a <kbd></kbd> b").repairs).toEqual([
      { line: 1, construct: "html:kbd", action: "removed the tags" },
    ]);
    const summary = checked("<details><summary></summary>", "", "body", "", "</details>");
    expect((summary.content as Json).content!.map((node) => node.type)).toEqual(["paragraph"]);
    expect(summary.repairs).toContainEqual({
      line: 1,
      construct: "html:summary",
      action: "removed the tags",
    });
  });

  it("reads tag names in any case", () => {
    const { content } = checked(
      "Press <KBD>K</kbd>.",
      "",
      '<DIV align="center">',
      "x",
      "</DIV>",
      "",
      "<Details><Summary>More</Summary>",
      "",
      "body",
      "",
      "</Details>",
    );
    expect((content as Json).content!.map((node) => node.type)).toEqual([
      "paragraph",
      "codeBlock",
      "heading",
      "paragraph",
    ]);
    expect(marked((content as Json).content!, "code").map(textOf)).toEqual(["K"]);
  });
});

describe("toDocument: a comment opener made by nesting", () => {
  it.each([
    ["<!<!-- -->-- x -->", "<!-- x -->"],
    ["text <!<!-- -->-- x --> end", "text <!-- x --> end"],
    ["<!-- a --><!<!-- b -->-- visible words -->", "<!-- visible words -->"],
    ["<!-<!-- -->- x -->", "<!-- x -->"],
  ])("keeps what a reader sees of %s, as text that stays text", (markdown, visible) => {
    const { content } = checked(markdown);
    expect((content as Json).content!.map(textOf).join("")).toBe(visible);
    const exported = prosemirrorToMarkdown({ frontmatter: null, content: content as never });
    expect(exported).toContain("\\<!--");
    expect(toDocument(exported)).toEqual({ content, repairs: [] });
  });
});

describe("a description cannot grow without bound", () => {
  const convertText = (markdown: string) => {
    const { content, repairs } = toDocument(markdown);
    check(content);
    const blocks = (content as Json).content!;
    return {
      blocks,
      repairs,
      held: heldBy(blocks).join(" "),
      size: JSON.stringify(content).length,
      left: repairs.filter((repair) => repair.action === LEFT_AS_TEXT),
      failed: repairs.some((repair) => repair.construct === "conversionError"),
    };
  };
  const long = (word: string) => `${word} `.repeat(1_000);
  const times = (value: string, word: string) =>
    words(value).filter((held) => held === word).length;

  it.each([15, 40])("bounds %i footnotes that each cite the next one twice", (depth) => {
    const chain = Array.from(
      { length: depth },
      (_, i) => `[^a${i}]: link${i} [^a${i + 1}][^a${i + 1}]`,
    );
    const { held, size, left, failed } = convertText(
      ["Start[^a0].", "", ...chain, `[^a${depth}]: end`].join("\n"),
    );
    expect(failed).toBe(false);
    expect(left.length).toBeGreaterThan(0);
    expect(size).toBeLessThan(1_000_000);
    for (let i = 0; i < depth; i += 1) expect(times(held, `link${i}`)).toBeGreaterThan(0);
    expect(times(held, "end")).toBeGreaterThan(0);
  });

  it("writes a long footnote cited often as its label once the limit is reached", () => {
    const { held, size, left, failed } = convertText(
      `${"Point[^n]. ".repeat(500)}\n\n[^n]: ${long("reason")}`,
    );
    expect(failed).toBe(false);
    expect(size).toBeLessThan(100_000);
    expect(times(held, "point")).toBe(500);
    expect(times(held, "reason")).toBeGreaterThanOrEqual(1_000);
    expect(held).toContain("[^n]");
    expect(left[0]).toEqual({ line: 1, construct: "footnoteReference", action: LEFT_AS_TEXT });
  });

  it("writes a long link or image reference as it was once the limit is reached", () => {
    const url = `https://example.com/${"a".repeat(10_000)}`;
    const { held, size, left, failed } = convertText(
      `${"[see][r] ![shot][r] ".repeat(250)}\n\n[r]: ${url}`,
    );
    expect(failed).toBe(false);
    expect(size).toBeLessThan(100_000);
    expect(times(held, "see")).toBe(250);
    expect(times(held, "shot")).toBe(250);
    expect(held).toContain("[see][r]");
    expect(held).toContain("![shot][r]");
    expect(held).toContain(url);
    expect(new Set(left.map((repair) => repair.construct))).toEqual(
      new Set(["linkReference", "imageReference"]),
    );
  });

  it("keeps a definition that is only cited over the limit, in a last code block", () => {
    const { blocks, left, failed } = convertText(
      [
        `${"Again[^big]. ".repeat(40)}Then[^late] and [there][far].`,
        "",
        `[^big]: ${long("early")}`,
        "",
        `[^late]: ${long("never")}${long("never")}[^deeper]`,
        "",
        "[^deeper]: innermost",
        "",
        `[far]: https://example.com/${"b".repeat(30_000)}`,
      ].join("\n"),
    );
    expect(failed).toBe(false);
    expect(left.length).toBeGreaterThan(0);
    const last = blocks.at(-1)!;
    expect(last.type).toBe("codeBlock");
    expect(textOf(last)).toContain("[^late]: never");
    expect(textOf(last)).toContain("[^deeper]: innermost");
    expect(textOf(last)).toContain("[far]: https://example.com/");
  });

  it("prints a definition under one code block, not under each that cites it", () => {
    const { held, size, failed } = convertText(
      `${"<span>Draft</span> notes[^n].\n\n".repeat(300)}[^n]: ${long("reason")}`,
    );
    expect(failed).toBe(false);
    expect(size).toBeLessThan(100_000);
    expect(times(held, "draft")).toBe(300);
    expect(times(held, "reason")).toBe(1_000);
  });

  it("keeps a table as code rather than adding thousands of cells", () => {
    const { blocks, size, repairs } = convertText(
      ["| a |", "| - |", `| ${"wide | ".repeat(400)}`, ...Array(400).fill("| b |")].join("\n"),
    );
    expect(types(blocks)).toEqual(["codeBlock"]);
    expect(size).toBeLessThan(20_000);
    expect(repairs).toEqual([{ line: 1, construct: "tableExtraCell", action: KEPT_AS_CODE }]);
  });
});
