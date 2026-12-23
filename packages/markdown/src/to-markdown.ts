import type { JSONContent } from "@tiptap/core";
import type {
  BlockContent,
  Code,
  Delete,
  InlineCode,
  ListItem,
  PhrasingContent,
  Root,
  RootContent,
  Table,
  TableCell,
  TableRow,
} from "mdast";
import type { ConstructName, Handle, Join } from "mdast-util-to-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import type { MarkdownDocument } from "./from-markdown";
import type { Callout, WikiLink } from "./mdast";
import { isGhostTitle } from "./links";
import { RECORDING_FENCE_LANGUAGE, serializeRecordingBlock } from "./recording-block";
import { markRank } from "./schema";

type Mark = { type: string; attrs?: Record<string, unknown> };
type Inline = { node: JSONContent; marks: Mark[] };

const callout: Handle = (node: Callout, _parent, state, info) => {
  const exit = state.enter("blockquote");
  const tracker = state.createTracker(info);
  tracker.move("> ");
  tracker.shift(2);

  // The title is phrasing text on the marker line: it is escaped like any other text, and a line
  // break would move the rest of it into the body, so it is written as a space.
  let title = "";
  if (node.title) {
    const exitPhrasing = state.enter("phrasing");
    title = ` ${state.safe(node.title.replace(/\s*\n\s*/g, " "), { before: " ", after: "\n", ...tracker.current() })}`;
    exitPhrasing();
  }
  const heading = `[!${node.kind.toUpperCase()}]${title}`;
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
  // An empty label has no `[[KEY|]]` form that parses back, so it is written as the bare key.
  if (!node.label) return `[[${node.key}]]`;
  // GFM tables escape the pipe; the parser removes the backslash before the text transform runs.
  const pipe = state.stack.includes("tableCell") ? "\\|" : "|";
  // The label is text to the parser, so its punctuation is escaped like any other text; a `]` is
  // the one that cannot be (see the docs-bank Gotchas).
  const label = state.safe(node.label, { before: "|", after: "]" });
  return `[[${node.key}${pipe}${label}]]`;
};

type CharKind = "whitespace" | "punctuation" | "letter";

/** The classes CommonMark flanking rules tell apart; an empty edge counts as whitespace. */
function classify(char: string | undefined): CharKind {
  if (char === undefined || char === "" || /\s/u.test(char)) return "whitespace";
  return /[\p{P}\p{S}]/u.test(char) ? "punctuation" : "letter";
}

const characterReference = (char: string) =>
  `&#x${char.codePointAt(0)!.toString(16).toUpperCase()};`;

/**
 * `~~` strike-through. `remark-gfm`'s own handler does not do what `emphasis` and `strong` do:
 * a closing `~~` after punctuation and before a letter (`~~a)~~b`), or an opening one after a letter
 * and before punctuation, is not a delimiter run that can close or open. As they do, this encodes
 * the inner whitespace as a character reference and asks the neighbouring text to encode a
 * letter outside (`state.attentionEncodeSurroundingInfo`).
 */
const strike: Handle & { peek?: () => string } = (node, _parent, state, info) => {
  const tracker = state.createTracker(info);
  const exit = state.enter("strikethrough" as ConstructName);
  const open = tracker.move("~~");
  let between = tracker.move(
    state.containerPhrasing(node as Delete, { ...tracker.current(), before: open, after: "~" }),
  );

  const edge = (outside: string | undefined, inside: string | undefined) => {
    const outsideKind = classify(outside);
    const insideKind = classify(inside);
    if (insideKind === "punctuation") return { inside: false, outside: outsideKind === "letter" };
    if (insideKind === "whitespace") {
      return { inside: true, outside: outsideKind !== "punctuation" };
    }
    return { inside: false, outside: false };
  };

  const head = edge(info.before.slice(-1), between[0]);
  if (head.inside) between = characterReference(between[0]!) + between.slice(1);
  const tail = edge(info.after[0], between.slice(-1));
  if (tail.inside) between = between.slice(0, -1) + characterReference(between.slice(-1));

  tracker.move("~~");
  exit();
  state.attentionEncodeSurroundingInfo = { before: head.outside, after: tail.outside };
  return open + between + "~~";
};

// Without a peek, mdast-util-to-markdown runs the handler on the next sibling with an empty
// `before`/`after` to learn its first character, and that run leaves its encode request behind.
strike.peek = () => "~";

/** What follows an empty opening paragraph starts on the next line, inside the item. */
const joinEmptyOpening: Join = (left, _right, parent) =>
  parent.type === "listItem" &&
  left === parent.children[0] &&
  left.type === "paragraph" &&
  left.children.length === 0
    ? 0
    : undefined;

const serializer = unified()
  .use(remarkGfm)
  .use(remarkFrontmatter)
  .use(remarkStringify, {
    bullet: "-",
    emphasis: "_",
    strong: "*",
    rule: "-",
    fences: true,
    listItemIndent: "one",
    incrementListMarker: true,
    handlers: { callout, wikiLink, delete: strike },
    join: [joinEmptyOpening],
  });

const text = (node: JSONContent): string => node.text ?? (node.content ?? []).map(text).join("");

/** Schema order, except `code`, which is always innermost: an inlineCode node is a leaf. */
function orderedMarks(marks: readonly Mark[] | undefined): Mark[] {
  const rank = (mark: Mark) =>
    mark.type === "code" ? Number.MAX_SAFE_INTEGER : markRank(mark.type);
  return [...(marks ?? [])].sort((a, b) => rank(a) - rank(b));
}

/**
 * The marks of a node that Markdown can write. A line break has no formatting (inside `**` it
 * would be written as `&#xA;`), `code` cannot wrap an image or a wiki link (it writes an empty code
 * span), and a link around a wiki link is skipped on import: a wiki link already is a link.
 */
function writableMarks(node: JSONContent): Mark[] {
  const marks = orderedMarks(node.marks as Mark[] | undefined);
  if (node.type === "text") return marks;
  if (node.type === "hardBreak") return [];
  return marks.filter(
    (mark) => mark.type !== "code" && !(node.type === "wikiLink" && mark.type === "link"),
  );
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
        kind: ghostKind(node),
      };
    default:
      throw new Error(`Unsupported inline node: ${node.type}`);
  }
}

/** `ghost` only for a ghost whose title reads back as one; any other title would corrupt the file. */
function ghostKind(node: JSONContent): "key" | "ghost" {
  if (node.attrs?.kind !== "ghost") return "key";
  const title = String(node.attrs.key ?? "");
  if (!isGhostTitle(title))
    throw new Error(`Unsupported ghost link title: ${JSON.stringify(title)}`);
  return "ghost";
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
    const marks = writableMarks(node);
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

const isEmptyParagraph = (node: JSONContent | undefined): boolean =>
  node?.type === "paragraph" && !node.content?.length;

/**
 * Whether the item's marker line holds the marker alone. A to-do item writes `[ ]` there. See the
 * list rows of the dialect table in docs/features/docs-bank.md.
 */
const opensBlank = (item: JSONContent | undefined): boolean =>
  item?.type === "listItem" && isEmptyParagraph(item.content?.[0]);

/**
 * A list item stays tight only when it is one paragraph, optionally followed by one list. Under a
 * line of text, a list whose first marker is blank, or whose number is not 1, cannot interrupt the
 * paragraph (CommonMark): it needs a blank line, or it reads as a heading underline or as text.
 */
function isTight(item: JSONContent): boolean {
  const content = item.content ?? [];
  if (content.length <= 1) return true;
  const second = content[1]!;
  if (second.type === "orderedList" && Number(second.attrs?.start ?? 1) !== 1) return false;
  if (!opensBlank(item) && opensBlank(second.content?.[0])) return false;
  return content.length === 2 && (second.type ?? "").endsWith("List");
}

function listItem(node: JSONContent, checked?: boolean): ListItem {
  // An item may open with one blank line only: a second one would leave its content outside it.
  const content = opensBlank(node)
    ? node.content!.filter((child, index) => index === 0 || !isEmptyParagraph(child))
    : (node.content ?? []);
  const item = { ...node, content };
  const result: ListItem = {
    type: "listItem",
    spread: !isTight(item),
    ...(checked === undefined ? {} : { checked }),
    children: children(item) as ListItem["children"],
  };
  const [first] = result.children;
  if (checked !== undefined && first?.type === "paragraph" && first.children.length === 0) {
    // remark-gfm leaves the checkbox out of an empty item, which would write a plain `-`. The
    // marker is written as raw text instead; the importer reads it back (remark-empty-task.ts).
    delete result.checked;
    first.children = [{ type: "html", value: checked ? "[x]" : "[ ]" }];
  }
  return result;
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
    case "recordingBlock":
      return {
        type: "code",
        lang: RECORDING_FENCE_LANGUAGE,
        value: serializeRecordingBlock(node.attrs),
      };
    case "horizontalRule":
      return { type: "thematicBreak" };
    case "table":
      return table(node);
    case "fileBlock":
      // A paragraph that holds only the link: how the file reads back as a block.
      return {
        type: "paragraph",
        children: [
          {
            type: "link",
            url: String(node.attrs?.src ?? ""),
            title: null,
            // An empty name would read back as an empty link, and the file would be orphaned.
            children: [{ type: "text", value: String(node.attrs?.name ?? "") || "File" }],
          },
        ],
      };
    default:
      throw new Error(`Unsupported block node: ${node.type}`);
  }
}

/**
 * Output ends with one "\n", except the empty doc, which serializes to `""`, and a doc whose last
 * block is an empty paragraph, which ends with a blank line more. An empty document is one empty
 * paragraph (or no content): it writes no body, only the frontmatter.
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
  // The parser classifies a neighbour one UTF-16 unit at a time, so `strike` may ask for half of a
  // surrogate pair to be encoded, and upstream writes `\uD83C&#xDF89;`. Join the halves back into
  // one character reference.
  return serializer
    .stringify(root)
    .replace(/([\uD800-\uDBFF])&#x(D[C-F][0-9A-F]{2});/g, (_, high: string, low: string) =>
      characterReference(String.fromCharCode(high.charCodeAt(0), Number.parseInt(low, 16))),
    )
    .replace(/&#x(D[89AB][0-9A-F]{2});([\uDC00-\uDFFF])/g, (_, high: string, low: string) =>
      characterReference(String.fromCharCode(Number.parseInt(high, 16), low.charCodeAt(0))),
    );
}
