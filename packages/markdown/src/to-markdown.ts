import type { JSONContent } from "@tiptap/core";
import type {
  BlockContent,
  Code,
  InlineCode,
  ListItem,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  TableCell,
  TableRow,
} from "mdast";
import type { Handle } from "mdast-util-to-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import type { MarkdownDocument } from "./from-markdown";
import type { Callout, WikiLink } from "./mdast";
import { markRank } from "./schema";

type Mark = { type: string; attrs?: Record<string, unknown> };
type Inline = { node: JSONContent; marks: Mark[] };

const callout: Handle = (node: Callout, _parent, state, info) => {
  const exit = state.enter("blockquote");
  const tracker = state.createTracker(info);
  tracker.move("> ");
  tracker.shift(2);

  const heading = `[!${node.kind.toUpperCase()}]${
    node.title ? ` ${state.safe(node.title, { before: " ", after: "", ...tracker.current() })}` : ""
  }`;
  const [first] = node.children;
  const onlyEmptyParagraph =
    node.children.length === 1 && first?.type === "paragraph" && first.children.length === 0;

  let value = heading;
  if (!onlyEmptyParagraph && node.children.length > 0) {
    // A body that starts with anything but a paragraph needs a blank line after the marker:
    // `---` would turn the marker into a setext heading, and `3.` cannot interrupt a paragraph.
    value +=
      (first?.type === "paragraph" ? "\n" : "\n\n") + state.containerFlow(node, tracker.current());
  }
  exit();
  return state.indentLines(value, (line, _index, blank) => ">" + (blank ? "" : " ") + line);
};

const wikiLink: Handle = (node: WikiLink, _parent, state) => {
  // GFM tables escape the pipe; the parser removes the backslash before the text transform runs.
  const pipe = state.stack.includes("tableCell") ? "\\|" : "|";
  return node.label === null ? `[[${node.key}]]` : `[[${node.key}${pipe}${node.label}]]`;
};

const serializer = unified().use(remarkGfm).use(remarkFrontmatter).use(remarkStringify, {
  bullet: "-",
  emphasis: "_",
  strong: "*",
  rule: "-",
  fences: true,
  listItemIndent: "one",
  incrementListMarker: true,
  handlers: { callout, wikiLink },
});

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join("");

/** Schema order, except `code`, which is always innermost: an inlineCode node is a leaf. */
function orderedMarks(marks: readonly Mark[] | undefined): Mark[] {
  const rank = (mark: Mark) =>
    mark.type === "code" ? Number.MAX_SAFE_INTEGER : markRank(mark.type);
  return [...(marks ?? [])].sort((a, b) => rank(a) - rank(b));
}

const sameMark = (a: Mark, b: Mark) => JSON.stringify(a) === JSON.stringify(b);

function leaf(item: Inline): PhrasingContent {
  const { node } = item;
  switch (node.type) {
    case "text":
      return { type: "text", value: node.text ?? "" };
    case "hardBreak":
      return { type: "break" };
    case "image":
      return {
        type: "image",
        url: String(node.attrs?.src ?? ""),
        alt: (node.attrs?.alt as string | null) ?? "",
        title: (node.attrs?.title as string | null) ?? null,
      };
    case "wikiLink":
      return {
        type: "wikiLink",
        key: String(node.attrs?.key ?? ""),
        label: (node.attrs?.label as string | null) ?? null,
      };
    default:
      throw new Error(`Unsupported inline node: ${node.type}`);
  }
}

function wrap(mark: Mark, children: PhrasingContent[]): PhrasingContent {
  switch (mark.type) {
    case "bold":
      return { type: "strong", children };
    case "italic":
      return { type: "emphasis", children };
    case "strike":
      return { type: "delete", children };
    case "link":
      return {
        type: "link",
        url: String(mark.attrs?.href ?? ""),
        title: (mark.attrs?.title as string | null) ?? null,
        children,
      };
    default:
      throw new Error(`Unsupported mark: ${mark.type}`);
  }
}

/** Groups consecutive items that share their outermost mark, then recurses on what is left. */
function group(items: Inline[]): PhrasingContent[] {
  const out: PhrasingContent[] = [];
  for (let i = 0; i < items.length; ) {
    const item = items[i]!;
    const [outer] = item.marks;
    if (!outer) {
      out.push(leaf(item));
      i++;
      continue;
    }
    if (outer.type === "code") {
      const code: InlineCode = { type: "inlineCode", value: item.node.text ?? "" };
      out.push(code);
      i++;
      continue;
    }
    let end = i;
    const inner: Inline[] = [];
    while (end < items.length) {
      const next = items[end]!;
      const [head, ...rest] = next.marks;
      if (!head || !sameMark(head, outer)) break;
      inner.push({ node: next.node, marks: rest });
      end++;
    }
    out.push(wrap(outer, group(inner)));
    i = end;
  }
  return out;
}

function inline(nodes: readonly JSONContent[] | undefined): PhrasingContent[] {
  const items: Inline[] = [];
  for (const node of nodes ?? []) {
    const marks = orderedMarks(node.marks as Mark[] | undefined);
    const previous = items[items.length - 1];
    if (
      node.type === "text" &&
      previous?.node.type === "text" &&
      JSON.stringify(previous.marks) === JSON.stringify(marks)
    ) {
      previous.node = { ...previous.node, text: (previous.node.text ?? "") + (node.text ?? "") };
    } else {
      items.push({ node, marks });
    }
  }
  return group(items);
}

function children(node: JSONContent): RootContent[] {
  return (node.content ?? []).map(block);
}

/** A list item stays tight only when it is one paragraph, optionally followed by one list. */
function isTight(content: readonly JSONContent[]): boolean {
  if (content.length <= 1) return true;
  return content.length === 2 && (content[1]!.type ?? "").endsWith("List");
}

function listItem(node: JSONContent, checked?: boolean): ListItem {
  const content = node.content ?? [];
  return {
    type: "listItem",
    spread: !isTight(content),
    ...(checked === undefined ? {} : { checked }),
    children: children(node) as ListItem["children"],
  };
}

function table(node: JSONContent): Table {
  const rows: TableRow[] = (node.content ?? []).map((row) => ({
    type: "tableRow",
    children: (row.content ?? []).map(
      (cell): TableCell => ({
        type: "tableCell",
        children: (cell.content ?? []).flatMap((paragraph) => inline(paragraph.content)),
      }),
    ),
  }));
  const columns = Math.max(0, ...rows.map((row) => row.children.length));
  return { type: "table", align: Array.from({ length: columns }, () => null), children: rows };
}

function block(node: JSONContent): RootContent {
  switch (node.type) {
    case "paragraph":
      return { type: "paragraph", children: inline(node.content) };
    case "heading":
      return {
        type: "heading",
        depth: Number(node.attrs?.level ?? 1) as 1 | 2 | 3 | 4 | 5 | 6,
        children: inline(node.content),
      };
    case "bulletList":
      return {
        type: "list",
        ordered: false,
        spread: false,
        children: (node.content ?? []).map((item) => listItem(item)),
      };
    case "orderedList":
      return {
        type: "list",
        ordered: true,
        start: Number(node.attrs?.start ?? 1),
        spread: false,
        children: (node.content ?? []).map((item) => listItem(item)),
      };
    case "taskList":
      return {
        type: "list",
        ordered: false,
        spread: false,
        children: (node.content ?? []).map((item) => listItem(item, item.attrs?.checked === true)),
      };
    case "blockquote":
      return { type: "blockquote", children: children(node) as BlockContent[] };
    case "callout":
      return {
        type: "callout",
        kind: String(node.attrs?.kind ?? "note"),
        title: (node.attrs?.title as string | null) ?? null,
        children: children(node) as BlockContent[],
      };
    case "codeBlock": {
      const code: Code = {
        type: "code",
        lang: (node.attrs?.language as string | null) || null,
        value: text(node),
      };
      return code;
    }
    case "horizontalRule":
      return { type: "thematicBreak" };
    case "table":
      return table(node);
    default:
      throw new Error(`Unsupported block node: ${node.type}`);
  }
}

/**
 * Output ends with exactly one "\n", except the empty doc, which serializes to `""`. An empty
 * document is one empty paragraph (or no content): it writes no body, only the frontmatter.
 */
export function prosemirrorToMarkdown(doc: MarkdownDocument): string {
  const content = doc.content.content ?? [];
  const isEmptyBody =
    content.length === 0 ||
    (content.length === 1 && content[0]?.type === "paragraph" && !content[0].content?.length);

  const root: Root = {
    type: "root",
    children: [
      ...(doc.frontmatter === null ? [] : [{ type: "yaml" as const, value: doc.frontmatter }]),
      ...(isEmptyBody ? [] : content.map(block)),
    ],
  };
  return serializer.stringify(root);
}
