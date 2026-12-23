import type { JSONContent } from "@tiptap/core";
import fc from "fast-check";
import type { MarkdownDocument } from "../index";
import { CALLOUT_KINDS } from "../callout";
import { markRank } from "../schema";

/**
 * Arbitrary editor documents for the editor-direction property. They stay inside the schema. What
 * the generators leave out, and why:
 *
 * - Text: `\` (upstream writes `\&#x61;` when it encodes the letter after a backslash, and the
 *   parser then reads a literal `&#x61;`), `@` (upstream does not escape `<1@a>`, which is an
 *   email autolink), a line break, a first character that is not a letter, double spaces, and a
 *   space at the start or end of a line (Markdown strips it). Wiki link labels hold no `]` (see the
 *   docs-bank Gotchas). Everything else in the alphabet, and bare web, `www.` and email addresses,
 *   is generated.
 * - Inline: a `hardBreak` is never first or last in its run (CommonMark keeps a trailing `\`
 *   literal) and never in a heading or a table cell (one line of Markdown). It carries no mark.
 *   `code` marks only text, and excludes every other mark; a link is not put on a wiki link.
 *   Attributes come from small sets: link `href`s are `https://example.com/<word>`, and an image
 *   `src` is one of two addresses.
 * - Blocks: a list item, a quote and a callout hold only paragraphs and lists, and an item whose
 *   first paragraph is empty may also hold a heading, code block, rule or file block after it; no
 *   table anywhere but the top level; a table cell holds one paragraph, rows have the same width,
 *   and no column is aligned; no empty paragraph, heading or code block, except the first paragraph
 *   of a list item. Two adjacent blocks of one kind never occur, and a document that opens with a
 *   rule and holds another rule is skipped (a Gotcha).
 */

const TEXT_ALPHABET = [
  ..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 .,;:()-*_~[]<>`#|!&+=/$'\"",
];
const LETTERS = [..."abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"];
const MAX_LIST_DEPTH = 3;

const ADDRESSES = [
  "https://example.com/a",
  "http://example.org",
  "www.example.com",
  "user@example.com",
];

/** 1-40 characters from the alphabet, first a letter, no double or trailing space. */
const plain = fc
  .tuple(
    fc.constantFrom(...LETTERS),
    fc.array(fc.constantFrom(...TEXT_ALPHABET), { maxLength: 39 }),
  )
  .map(([first, rest]) => (first + rest.join("")).replace(/ {2,}/g, " ").replace(/ +$/, ""));

/** Plain text, or text that holds or is a bare web address, email or `www.` address. */
const text = fc.oneof(
  { weight: 4, arbitrary: plain },
  {
    weight: 1,
    arbitrary: fc
      .tuple(plain, fc.constantFrom(...ADDRESSES), fc.boolean())
      .map(([words, address, before]) => (before ? `${words} ${address}` : `${address} ${words}`)),
  },
  { weight: 1, arbitrary: fc.constantFrom(...ADDRESSES) },
);

const word = fc
  .array(fc.constantFrom(...LETTERS, ..."0123456789"), { minLength: 1, maxLength: 8 })
  .map((chars) => chars.join(""));
const optionalText = fc.option(text, { nil: null });

type MarkJson = { type: string; attrs?: Record<string, unknown> };

const link = fc.tuple(word, optionalText).map(
  ([slug, title]): MarkJson => ({
    type: "link",
    attrs: { href: `https://example.com/${slug}`, title },
  }),
);

/** A set of marks in arbitrary order. `code` excludes every other mark in the schema. */
const FREE_MARKS: Record<string, fc.Arbitrary<MarkJson>> = {
  bold: fc.constant({ type: "bold" }),
  italic: fc.constant({ type: "italic" }),
  strike: fc.constant({ type: "strike" }),
  link,
};

function markSet(names: readonly string[]): fc.Arbitrary<MarkJson[]> {
  return fc
    .uniqueArray(fc.constantFrom(...names), { maxLength: names.length })
    .chain((picked) => fc.tuple(...picked.map((name) => FREE_MARKS[name]!)))
    .chain((marks) => fc.shuffledSubarray(marks, { minLength: marks.length }));
}

/** Text that may start or end with one space; `inlines` trims the ones the file cannot keep. */
const textNode = (marks: fc.Arbitrary<MarkJson[]>): fc.Arbitrary<JSONContent> =>
  fc.tuple(text, marks, fc.boolean(), fc.boolean()).map(([value, set, before, after]) => ({
    type: "text",
    text: `${before ? " " : ""}${value}${after ? " " : ""}`,
    ...(set.length > 0 ? { marks: set } : {}),
  }));

const codeText: fc.Arbitrary<JSONContent> = text.map((value) => ({
  type: "text",
  text: value,
  marks: [{ type: "code" }],
}));

/** A wiki link label cannot hold `]` (see the docs-bank Gotchas). */
const optionalLabel = fc.option(
  text.map((value) => value.replace(/\]/g, "")),
  { nil: null },
);

const wikiLink = (marks: fc.Arbitrary<MarkJson[]>): fc.Arbitrary<JSONContent> =>
  fc
    .tuple(
      fc.stringMatching(/^[A-Z]{2,5}$/),
      fc.stringMatching(/^[1-9][0-9]{0,3}$/),
      optionalLabel,
      marks,
    )
    .map(([prefix, number, label, set]) => ({
      type: "wikiLink",
      attrs: { key: `${prefix}-${number}`, label },
      ...(set.length > 0 ? { marks: set } : {}),
    }));

/** `[[Ghost Title]]`: words of letters and digits joined by one space (`isGhostTitle`). */
const ghostLink = (marks: fc.Arbitrary<MarkJson[]>): fc.Arbitrary<JSONContent> =>
  fc
    .tuple(
      fc.array(fc.stringMatching(/^[A-Za-z][a-z0-9]{0,8}$/), { minLength: 1, maxLength: 4 }),
      optionalLabel,
      marks,
    )
    .map(([words, label, set]) => ({
      type: "wikiLink",
      attrs: { key: words.join(" "), label, kind: "ghost" },
      ...(set.length > 0 ? { marks: set } : {}),
    }));

const image = (marks: fc.Arbitrary<MarkJson[]>): fc.Arbitrary<JSONContent> =>
  fc
    .tuple(
      fc.constantFrom("https://example.com/a.png", "https://example.com/b.jpg"),
      fc.option(text, { nil: "" }),
      optionalText,
      marks,
    )
    .map(([src, alt, title, set]) => ({
      type: "image",
      attrs: { src, alt, title },
      ...(set.length > 0 ? { marks: set } : {}),
    }));

const hardBreak: fc.Arbitrary<JSONContent> = fc.constant({ type: "hardBreak" });

/**
 * Inline content. A `hardBreak` is never the first or last inline: CommonMark keeps a trailing `\`
 * literal. `allowedMarks` are the marks beside `code` a text node may carry. A table cell and a
 * heading are one line of Markdown, so `allowHardBreak` is false there: the serializer has no way to
 * write the break and writes a space.
 */
function inlines(
  allowedMarks: readonly string[],
  allowHardBreak = true,
): fc.Arbitrary<JSONContent[]> {
  const nonBreak = fc.oneof(
    { weight: 6, arbitrary: textNode(markSet(allowedMarks)) },
    { weight: 2, arbitrary: codeText },
    wikiLink(markSet(allowedMarks.filter((name) => name !== "link"))),
    ghostLink(markSet(allowedMarks.filter((name) => name !== "link"))),
    image(markSet(allowedMarks)),
  );
  const any = allowHardBreak
    ? fc.oneof({ weight: 5, arbitrary: nonBreak }, { weight: 1, arbitrary: hardBreak })
    : nonBreak;
  return fc
    .tuple(nonBreak, fc.array(any, { maxLength: 3 }), fc.option(nonBreak, { nil: null }))
    .map(([head, middle, tail]) => {
      const content = [head, ...middle, ...(tail ? [tail] : [])];
      // Without a tail the last middle inline could be a hardBreak: drop it so none ends the run.
      while (content[content.length - 1]?.type === "hardBreak") content.pop();
      // A line starts and ends without spaces: at the edges of the run and next to a break.
      const trim = (node: JSONContent | undefined, side: "start" | "end") => {
        if (node?.type !== "text" || node.marks?.some((mark) => mark.type === "code")) return;
        node.text = side === "start" ? node.text!.trimStart() : node.text!.trimEnd();
      };
      trim(content[0], "start");
      trim(content[content.length - 1], "end");
      content.forEach((node, i) => {
        if (node.type !== "hardBreak") return;
        trim(content[i - 1], "end");
        trim(content[i + 1], "start");
      });
      return content;
    });
}

const FULL_MARKS = ["bold", "italic", "strike", "link"] as const;
const paragraph: fc.Arbitrary<JSONContent> = inlines(FULL_MARKS).map((content) => ({
  type: "paragraph",
  content,
}));
// An ATX heading is one line, so a heading holds no hardBreak (see `inlines`).
const heading: fc.Arbitrary<JSONContent> = fc
  .tuple(fc.integer({ min: 1, max: 6 }), inlines(FULL_MARKS, false))
  .map(([level, content]) => ({ type: "heading", attrs: { level }, content }));

const codeBlock: fc.Arbitrary<JSONContent> = fc
  .tuple(fc.constantFrom("", "ts", "rust", "json"), text)
  .map(([language, value]) => ({
    type: "codeBlock",
    attrs: { language: language === "" ? null : language },
    content: [{ type: "text", text: value }],
  }));

const horizontalRule: fc.Arbitrary<JSONContent> = fc.constant({ type: "horizontalRule" });

/** An uploaded file on its own: a name of plain text and an `attachment:` source. */
const fileBlock: fc.Arbitrary<JSONContent> = fc
  .tuple(
    fc
      .array(fc.constantFrom(...TEXT_ALPHABET), { minLength: 1, maxLength: 12 })
      .map((chars) => chars.join(""))
      .filter((name) => name.trim() === name && name !== ""),
    fc.constantFrom("0192a3b4-c5d6-7e8f-9a0b-1c2d3e4f5a6b", "0192a3b4-c5d6-7e8f-9a0b-aaaaaaaaaaaa"),
  )
  .map(([name, id]) => ({ type: "fileBlock", attrs: { src: `attachment:${id}`, name } }));

/** Adjacent blocks of one kind merge in Markdown, so the grammar never places them side by side. */
const KIND: Record<string, string> = {
  bulletList: "bullet",
  taskList: "bullet",
  orderedList: "ordered",
  blockquote: "blockquote",
  callout: "callout",
};

function noAdjacentSameKind(blocks: JSONContent[]): boolean {
  return blocks.every((block, i) => {
    const kind = KIND[block.type ?? ""];
    return kind === undefined || i === 0 || KIND[blocks[i - 1]?.type ?? ""] !== kind;
  });
}

/** Paragraphs and lists, the only blocks inside a list item, a blockquote or a callout. */
function containerBlocks(
  depth: number,
  minLength: number,
  maxLength: number,
  leadWithParagraph: boolean,
): fc.Arbitrary<JSONContent[]> {
  const lists =
    depth < MAX_LIST_DEPTH
      ? [bulletList(depth + 1), orderedList(depth + 1), taskList(depth + 1)]
      : [];
  const block = fc.oneof({ weight: 3, arbitrary: paragraph }, ...lists);
  const rest = fc.array(block, { minLength, maxLength }).filter(noAdjacentSameKind);
  return leadWithParagraph
    ? fc
        .tuple(paragraph, rest)
        .map(([first, others]) => [first, ...others])
        .filter(noAdjacentSameKind)
    : rest;
}

/** The blocks of an item whose first paragraph is empty (see the file header). */
function emptyOpening(depth: number): fc.Arbitrary<JSONContent[]> {
  const lists =
    depth < MAX_LIST_DEPTH
      ? [bulletList(depth + 1), orderedList(depth + 1), taskList(depth + 1)]
      : [];
  const block = fc.oneof(
    { weight: 2, arbitrary: paragraph },
    heading,
    codeBlock,
    horizontalRule,
    fileBlock,
    ...lists.map((arbitrary) => ({ weight: 2, arbitrary })),
  );
  return fc
    .array(block, { maxLength: 2 })
    .filter(noAdjacentSameKind)
    .map((others) => [{ type: "paragraph" }, ...others]);
}

function listItems(depth: number, type: "listItem" | "taskItem"): fc.Arbitrary<JSONContent[]> {
  const item = fc
    .tuple(
      fc.oneof(
        { weight: 2, arbitrary: containerBlocks(depth, 0, 2, true) },
        { weight: 1, arbitrary: emptyOpening(depth) },
      ),
      type === "taskItem" ? fc.boolean() : fc.constant(false),
    )
    .map(
      ([content, checked]): JSONContent => ({
        type,
        ...(type === "taskItem" ? { attrs: { checked } } : {}),
        content,
      }),
    );
  return fc.array(item, { minLength: 1, maxLength: 3 });
}

function bulletList(depth: number): fc.Arbitrary<JSONContent> {
  return listItems(depth, "listItem").map((content) => ({ type: "bulletList", content }));
}
function taskList(depth: number): fc.Arbitrary<JSONContent> {
  return listItems(depth, "taskItem").map((content) => ({ type: "taskList", content }));
}
function orderedList(depth: number): fc.Arbitrary<JSONContent> {
  return fc
    .tuple(fc.integer({ min: 1, max: 20 }), listItems(depth, "listItem"))
    .map(([start, content]) => ({ type: "orderedList", attrs: { start }, content }));
}

const blockquote: fc.Arbitrary<JSONContent> = containerBlocks(0, 1, 3, false).map((content) => ({
  type: "blockquote",
  content,
}));

const callout: fc.Arbitrary<JSONContent> = fc
  .tuple(fc.constantFrom(...CALLOUT_KINDS), optionalText, containerBlocks(0, 1, 3, false))
  .map(([kind, title, content]) => ({ type: "callout", attrs: { kind, title }, content }));

/** A table is 1-3 rows by 1-3 columns of one-paragraph cells with the same inline content as a paragraph, but no hard break. */
const tableCellParagraph: fc.Arbitrary<JSONContent> = inlines(FULL_MARKS, false).map((content) => ({
  type: "paragraph",
  content,
}));
const table: fc.Arbitrary<JSONContent> = fc
  .tuple(fc.integer({ min: 1, max: 3 }), fc.integer({ min: 1, max: 3 }))
  .chain(([rows, columns]) =>
    fc.array(fc.array(tableCellParagraph, { minLength: columns, maxLength: columns }), {
      minLength: rows,
      maxLength: rows,
    }),
  )
  .map((grid) => ({
    type: "table",
    content: grid.map((cells, rowIndex) => ({
      type: "tableRow",
      content: cells.map((cell) => ({
        type: rowIndex === 0 ? "tableHeader" : "tableCell",
        content: [cell],
      })),
    })),
  }));

/** Any characters a title, a speaker or a spoken line may hold, escapes and line breaks included. */
const spoken = fc
  .array(
    fc.constantFrom(...TEXT_ALPHABET, "\\", "\n", "\r", "\u2028", "\u2029", "\t", "@", "é", "会"),
    {
      maxLength: 24,
    },
  )
  .map((chars) => chars.join(""));
const epoch = fc.integer({ min: 0, max: 2_000_000_000_000 });

/** A recording with any attributes the schema holds. */
const recordingBlock: fc.Arbitrary<JSONContent> = fc
  .record({
    recordingId: word,
    kind: fc.constantFrom("voice", "meeting"),
    title: spoken,
    startedAt: fc.option(epoch, { nil: null }),
    durationMs: fc.integer({ min: 0, max: 36_000_000 }),
    segments: fc.integer({ min: 1, max: 9 }),
    resumedAt: fc.array(epoch, { maxLength: 3 }),
    pauses: fc.array(
      fc.record({
        offsetMs: fc.integer({ min: 0, max: 36_000_000 }),
        durationMs: fc.integer({ min: 0, max: 36_000_000 }),
      }),
      { maxLength: 3 },
    ),
    lines: fc.array(
      fc.record({
        speaker: fc.oneof(fc.constantFrom("me", "them", "ME", "THEM", "Lucía: QA", ""), spoken),
        text: spoken,
        offsetMs: fc.integer({ min: 0, max: 36_000_000 }),
      }),
      { maxLength: 4 },
    ),
  })
  .map((attrs) => ({ type: "recordingBlock", attrs }));

const block: fc.Arbitrary<JSONContent> = fc.oneof(
  paragraph,
  fileBlock,
  recordingBlock,
  heading,
  bulletList(1),
  orderedList(1),
  taskList(1),
  blockquote,
  callout,
  codeBlock,
  horizontalRule,
  table,
);

/**
 * A document whose first block is a horizontal rule and that holds a second one serializes to
 * `---` ... `---`, which `remark-frontmatter` reads as an (empty or odd) frontmatter block. How to
 * write a leading rule is a dialect decision still open, so the grammar does not generate it.
 */
function notReadAsFrontmatter(blocks: JSONContent[]): boolean {
  return !(
    blocks[0]?.type === "horizontalRule" && blocks.slice(1).some((b) => b.type === "horizontalRule")
  );
}

/** A document of 1-6 blocks, as the editor would hold it, with or without frontmatter. */
export const documentArbitrary: fc.Arbitrary<MarkdownDocument> = fc
  .tuple(
    fc
      .array(block, { minLength: 1, maxLength: 6 })
      .filter(noAdjacentSameKind)
      .filter(notReadAsFrontmatter),
    fc.option(fc.constantFrom("title: A document", "id: doc-1\ntags: [a, b]"), { nil: null }),
  )
  .map(([content, frontmatter]) => ({ frontmatter, content: { type: "doc", content } }));

/** Attribute values the schema supplies when none is given; `normalize` drops them. */
const NODE_DEFAULTS: Record<string, Record<string, unknown>> = {
  orderedList: { start: 1 },
  callout: { kind: "note", title: null },
  wikiLink: { label: null, kind: null },
  codeBlock: { language: null },
  taskItem: { checked: false },
  image: { title: null },
};
const MARK_DEFAULTS: Record<string, Record<string, unknown>> = { link: { title: null } };

function withoutDefaults(
  attrs: Record<string, unknown> | undefined,
  defaults: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined {
  const kept = Object.entries(attrs ?? {}).filter(
    ([name, value]) => !(defaults && name in defaults && defaults[name] === value),
  );
  return kept.length > 0 ? Object.fromEntries(kept) : undefined;
}

function normalizeMarks(marks: JSONContent["marks"]): JSONContent["marks"] {
  const normalized = (marks ?? []).map((mark) => {
    const attrs = withoutDefaults(mark.attrs, MARK_DEFAULTS[mark.type]);
    return attrs ? { type: mark.type, attrs } : { type: mark.type };
  });
  normalized.sort((a, b) => markRank(a.type) - markRank(b.type));
  return normalized.length > 0 ? normalized : undefined;
}

/**
 * The comparison form of an editor document: (1) attributes equal to their schema default are
 * dropped, (2) adjacent text nodes with equal marks are merged, (3) marks are sorted in schema order.
 */
export function normalize(node: JSONContent): JSONContent {
  const out: JSONContent = { type: node.type };
  const attrs = withoutDefaults(node.attrs, NODE_DEFAULTS[node.type ?? ""]);
  if (attrs) out.attrs = attrs;
  if (node.text !== undefined) out.text = node.text;
  const marks = normalizeMarks(node.marks);
  if (marks) out.marks = marks;

  const children: JSONContent[] = [];
  for (const child of (node.content ?? []).map(normalize)) {
    const previous = children[children.length - 1];
    if (
      previous?.type === "text" &&
      child.type === "text" &&
      JSON.stringify(previous.marks ?? null) === JSON.stringify(child.marks ?? null)
    ) {
      previous.text = (previous.text ?? "") + (child.text ?? "");
    } else {
      children.push(child);
    }
  }
  if (children.length > 0) out.content = children;
  return out;
}
