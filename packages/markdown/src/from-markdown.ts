import type { JSONContent } from "@tiptap/core";
import type {
  Code,
  ListItem,
  List,
  Paragraph,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  TableRow,
} from "mdast";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { attachmentIdOf } from "./attachments";
import { CALLOUT_KINDS } from "./callout";
import { UnsupportedMarkdownError } from "./errors";
import { parseRecordingBlock, RECORDING_FENCE_LANGUAGE } from "./recording-block";
import type { Callout } from "./mdast";
import { remarkCallout } from "./remark-callout";
import { remarkEmptyTask } from "./remark-empty-task";
import { remarkEscapedAutolink } from "./remark-escaped-autolink";
import { remarkWikiLink } from "./remark-wiki-link";
import { markRank } from "./schema";

export type MarkdownDocument = { frontmatter: string | null; content: JSONContent }; // content.type === "doc"

type Mark = { type: string; attrs?: Record<string, unknown> };

const processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkEscapedAutolink)
  .use(remarkEmptyTask)
  .use(remarkCallout)
  .use(remarkWikiLink);

/**
 * The same pipeline without frontmatter. With the plugin, a document that opens with a `---`
 * thematic break and never closes a fence (`---\n\n- x`) loses its block structure: the lines
 * after the break come back as plain paragraphs. So the plugin runs only when the source opens a
 * fence that a later `---` line closes.
 */
const bodyProcessor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkEscapedAutolink)
  .use(remarkEmptyTask)
  .use(remarkCallout)
  .use(remarkWikiLink);

const inlineHtmlProcessor = bodyProcessor().use(function () {
  (this.data().micromarkExtensions ??= []).push({ disable: { null: ["htmlFlow"] } });
});
// No line of a YAML block starts with a code fence, so a `---` inside one (a recording block has
// one) never closes a frontmatter block that was only a leading rule.
const HAS_FRONTMATTER = /^---[ \t]*\n(?:(?!```|~~~)[^\n]*\n)*?---[ \t]*(?:\n|$)/;

const emptyParagraph = (): JSONContent => ({ type: "paragraph" });

function fail(construct: string, node: object): never {
  const position =
    "position" in node ? (node.position as { start: { line: number } } | undefined) : undefined;
  throw new UnsupportedMarkdownError(construct, position?.start.line ?? 1);
}

/** A block container needs at least one block: an empty one gets an empty paragraph. */
function atLeastOneBlock(blocks: JSONContent[]): JSONContent[] {
  return blocks.length > 0 ? blocks : [emptyParagraph()];
}

function withMark(marks: readonly Mark[], mark: Mark): Mark[] {
  // `*a *b* c*` nests one emphasis in another; a text node holds each mark type once.
  if (marks.some((existing) => existing.type === mark.type)) return [...marks];
  return [...marks, mark].sort((a, b) => markRank(a.type) - markRank(b.type));
}

function sameMarks(a: readonly Mark[] | undefined, b: readonly Mark[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

function inlineNode(base: JSONContent, marks: readonly Mark[]): JSONContent {
  return marks.length > 0 ? { ...base, marks: [...marks] } : base;
}

function phrasing(nodes: readonly PhrasingContent[], marks: readonly Mark[] = []): JSONContent[] {
  const out: JSONContent[] = [];
  for (const node of nodes) {
    for (const item of phrasingNode(node, marks)) {
      const previous = out[out.length - 1];
      if (
        item.type === "text" &&
        previous?.type === "text" &&
        sameMarks(previous.marks, item.marks)
      ) {
        previous.text = (previous.text ?? "") + (item.text ?? "");
      } else {
        out.push(item);
      }
    }
  }
  return out;
}

function phrasingNode(node: PhrasingContent, marks: readonly Mark[]): JSONContent[] {
  switch (node.type) {
    case "text":
      return node.value === "" ? [] : [inlineNode({ type: "text", text: node.value }, marks)];
    case "emphasis":
      return phrasing(node.children, withMark(marks, { type: "italic" }));
    case "strong":
      return phrasing(node.children, withMark(marks, { type: "bold" }));
    case "delete":
      return phrasing(node.children, withMark(marks, { type: "strike" }));
    case "link": {
      const linked = phrasing(
        node.children,
        withMark(marks, { type: "link", attrs: { href: node.url, title: node.title ?? null } }),
      );
      // A link is a mark on text: with no text there is nowhere to keep the url and title.
      if (linked.length === 0) fail("emptyLink", node);
      return linked;
    }
    case "inlineCode":
      // The code mark excludes every other mark in the schema.
      if (marks.length > 0) fail("codeWithMarks", node);
      return node.value === ""
        ? []
        : [{ type: "text", text: node.value, marks: [{ type: "code" }] }];
    case "break":
      // A line break has no formatting: the schema would keep a mark on it, the file cannot.
      return [{ type: "hardBreak" }];
    case "image":
      return [
        inlineNode(
          {
            type: "image",
            attrs: { src: node.url, alt: node.alt ?? "", title: node.title ?? null },
          },
          marks,
        ),
      ];
    case "wikiLink":
      return [
        inlineNode(
          {
            type: "wikiLink",
            attrs: {
              key: node.key,
              label: node.label,
              ...(node.kind === "ghost" ? { kind: "ghost" } : {}),
            },
          },
          marks,
        ),
      ];
    default:
      // html, footnoteReference, linkReference, imageReference and anything else.
      return fail(node.type, node);
  }
}

function inlineContent(nodes: readonly PhrasingContent[]): JSONContent[] | undefined {
  const content = phrasing(nodes);
  return content.length > 0 ? content : undefined;
}

function withContent(node: JSONContent, content: JSONContent[] | undefined): JSONContent {
  return content ? { ...node, content } : node;
}

/**
 * `[name](attachment:<id>)` alone in a paragraph is a `fileBlock`. The paragraph must hold exactly
 * that link, its text plain and non-empty and with no title: anything else would lose text, a
 * title or a mark on the way back, so it stays an ordinary paragraph with a link.
 */
function fileBlockOf(node: Paragraph): JSONContent | null {
  const [link, ...rest] = node.children;
  if (link?.type !== "link" || rest.length > 0 || link.title) return null;
  if (attachmentIdOf(link.url) === null || link.url !== link.url.trim()) return null;
  if (link.children.length === 0 || !link.children.every((child) => child.type === "text")) {
    return null;
  }
  const name = link.children.map((child) => (child.type === "text" ? child.value : "")).join("");
  return name === "" ? null : { type: "fileBlock", attrs: { src: link.url, name } };
}

/** Where a block may sit decides whether a lone attachment link can become a `fileBlock`. */
type Place = "body" | "item-first" | "callout";

function blocks(nodes: readonly RootContent[], place: Place = "body"): JSONContent[] {
  return nodes.map((node, index) =>
    block(node, place === "item-first" && index > 0 ? "body" : place),
  );
}

/**
 * Whether the item's first paragraph is empty: the schema is `paragraph block*`, and the file says
 * so by leaving the marker line blank or by starting the item with another block. A to-do item's
 * checkbox already stands for its first paragraph.
 */
function opensEmpty(item: ListItem): boolean {
  const first = item.children[0];
  if (!first) return false;
  if (first.type !== "paragraph") return true;
  if (typeof item.checked === "boolean" || !first.position || !item.position) return false;
  return first.position.start.line > item.position.start.line;
}

function listItemBlocks(item: ListItem): JSONContent[] {
  if (opensEmpty(item)) return [emptyParagraph(), ...blocks(item.children)];
  // The item's first paragraph stays a paragraph: the item needs one to open with.
  return atLeastOneBlock(blocks(item.children, "item-first"));
}

function list(node: List): JSONContent {
  const checks = node.children.map((item) => typeof item.checked === "boolean");
  if (checks.every(Boolean)) {
    // A task list has no numbering: keeping it would drop the numbers.
    if (node.ordered) fail("orderedTaskList", node);
    return {
      type: "taskList",
      content: node.children.map((item) => ({
        type: "taskItem",
        attrs: { checked: item.checked === true },
        content: listItemBlocks(item),
      })),
    };
  }
  // Some items carry a checkbox and some do not: a bulletList would drop the checkboxes.
  if (checks.some(Boolean)) fail("taskListMixed", node);

  const content = node.children.map((item) => ({
    type: "listItem",
    content: listItemBlocks(item),
  }));
  return node.ordered
    ? { type: "orderedList", attrs: { start: node.start ?? 1 }, content }
    : { type: "bulletList", content };
}

function table(node: Table): JSONContent {
  if (node.align?.some((align) => align !== null)) fail("tableAlign", node);
  const columns = node.children[0]?.children.length ?? 0;
  const row = (tableRow: TableRow, index: number): JSONContent => {
    // GFM: a short row is padded with empty cells; the cells past the header would be dropped.
    const extra = tableRow.children[columns];
    if (extra) fail("tableExtraCell", extra);
    const cells = [...tableRow.children];
    while (cells.length < columns) cells.push({ type: "tableCell", children: [] });
    return {
      type: "tableRow",
      content: cells.map((cell) => ({
        type: index === 0 ? "tableHeader" : "tableCell",
        content: [withContent({ type: "paragraph" }, inlineContent(cell.children))],
      })),
    };
  };
  return { type: "table", content: node.children.map(row) };
}

function callout(node: Callout): JSONContent {
  if (node.markupLine !== undefined) {
    throw new UnsupportedMarkdownError("callout:markup", node.markupLine);
  }
  const kind = node.kind;
  // Case-sensitive: the marker is `[!NOTE]`, never `[!note]`.
  if (!CALLOUT_KINDS.some((known) => known.toUpperCase() === kind)) fail(`callout:${kind}`, node);
  return {
    type: "callout",
    attrs: { kind: kind.toLowerCase(), title: node.title },
    content: atLeastOneBlock(
      node.children.map((child) => {
        // The callout schema holds neither a table nor another callout.
        if (child.type === "table") fail("tableInCallout", child);
        if (child.type === "callout") fail("calloutInCallout", child);
        // A callout's content list holds no file block.
        return block(child, "callout");
      }),
    ),
  };
}

/** A `rumik-recording` fence. A callout's content list holds no recording block. */
function recordingBlock(node: Code, place: Place): JSONContent {
  if (node.meta || place === "callout") fail("recordingBlock", node);
  const parsed = parseRecordingBlock(node.value);
  if (!parsed.ok) {
    // The fence line, then the content line that does not read.
    const fence = node.position?.start.line ?? 1;
    throw new UnsupportedMarkdownError("recordingBlock", fence + 1 + parsed.line);
  }
  return { type: "recordingBlock", attrs: parsed.attrs };
}

function block(node: RootContent, place: Place = "body"): JSONContent {
  switch (node.type) {
    case "paragraph":
      return (
        (place === "body" ? fileBlockOf(node) : null) ??
        withContent({ type: "paragraph" }, inlineContent(node.children))
      );
    case "heading":
      return withContent(
        { type: "heading", attrs: { level: node.depth } },
        inlineContent(node.children),
      );
    case "list":
      return list(node);
    case "blockquote":
      return { type: "blockquote", content: atLeastOneBlock(blocks(node.children)) };
    case "callout":
      return callout(node);
    case "code": {
      if (node.lang === RECORDING_FENCE_LANGUAGE) return recordingBlock(node, place);
      // The info string after the language would be dropped.
      if (node.meta) fail("codeMeta", node);
      const code: JSONContent = { type: "codeBlock", attrs: { language: node.lang ?? null } };
      return node.value === "" ? code : { ...code, content: [{ type: "text", text: node.value }] };
    }
    case "thematicBreak":
      return { type: "horizontalRule" };
    case "table":
      return table(node);
    default:
      // html, footnoteDefinition, definition, math, yaml after the first node, and the rest.
      return fail(node.type, node);
  }
}

// `htmlBlocks: false` is for the import repair: docs/features/linear-importer.md
export function parseMarkdownTree(markdown: string, options: { htmlBlocks?: boolean } = {}): Root {
  const source = markdown.replace(/\r\n?/g, "\n");
  const pipeline =
    options.htmlBlocks === false
      ? inlineHtmlProcessor
      : HAS_FRONTMATTER.test(source)
        ? processor
        : bodyProcessor;
  return pipeline.runSync(pipeline.parse(source), source) as Root;
}

export function mdastToProsemirrorBlocks(nodes: readonly RootContent[]): JSONContent[] {
  return blocks(nodes);
}

/**
 * Throws UnsupportedMarkdownError on the first construct, by position in the file, that is outside
 * the schema. No construct is dropped silently; the docs-bank Gotchas list the text that changes.
 */
export function markdownToProsemirror(markdown: string): MarkdownDocument {
  const tree = parseMarkdownTree(markdown);

  let frontmatter: string | null = null;
  let body = tree.children;
  const head = body[0];
  if (head?.type === "yaml") {
    frontmatter = head.value.replace(/\n+$/, "");
    body = body.slice(1);
  }

  return { frontmatter, content: { type: "doc", content: atLeastOneBlock(blocks(body)) } };
}
